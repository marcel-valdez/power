// jshint esversion: 6

import { addTest, assert } from '../test_framework.mjs';
import { Board } from '../../core/board.mjs';
import { Pawn } from '../../core/pawn.mjs';
import { Knight } from '../../core/knight.mjs';
import { Rook } from '../../core/rook.mjs';
import { King } from '../../core/king.mjs';
import { Side } from '../../core/power.common.mjs';
import {
  getInvalidMoveReason,
  getInvalidSelectionReason
} from '../../ui/invalidMoveFeedback.mjs';

function makeEmptyBoard(pieces = [], extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board(Object.assign({ squares }, extra));
}

addTest('getInvalidSelectionReason returns null for empty or own piece and message for opponent piece', () => {
  const board = new Board();

  // Empty square
  assert.isNull(getInvalidSelectionReason(board, [2, 4], Side.WHITE));
  // Own piece (White pawn at [0, 6])
  assert.isNull(getInvalidSelectionReason(board, [0, 6], Side.WHITE));
  // Own piece (Black pawn at [0, 1])
  assert.isNull(getInvalidSelectionReason(board, [0, 1], Side.BLACK));
  // Out-of-bounds
  assert.isNull(getInvalidSelectionReason(board, [9, 9], Side.WHITE));

  // Opponent piece on White's turn
  assert.equals(
    getInvalidSelectionReason(board, [0, 1], Side.WHITE),
    "It's White's turn — select a White piece."
  );
  // Opponent piece on Black's turn
  assert.equals(
    getInvalidSelectionReason(board, [0, 6], Side.BLACK),
    "It's Black's turn — select a Black piece."
  );
});

addTest('getInvalidMoveReason returns generic fallback for invalid inputs, empty src, same square, or out of bounds', () => {
  const board = makeEmptyBoard([new Rook({ position: [2, 4], side: Side.WHITE })]);

  assert.equals(getInvalidMoveReason(board, [2, 3], [2, 2]), 'Invalid move.');
  assert.equals(getInvalidMoveReason(board, [2, 4], [2, 4]), 'Invalid move.');
  assert.equals(getInvalidMoveReason(board, [2, 4], [5, 4]), 'Invalid move.');
  assert.equals(getInvalidMoveReason(board, [-1, 4], [2, 4]), 'Invalid move.');
  assert.equals(getInvalidMoveReason(null, [2, 4], [2, 3]), 'Invalid move.');
});

addTest('getInvalidMoveReason rejects sacrificing an ally King and King sacrificing allies', () => {
  const board = makeEmptyBoard([
    new King({ position: [2, 4], side: Side.WHITE }),
    new Pawn({ position: [1, 5], side: Side.WHITE }),
    new Rook({ position: [2, 6], side: Side.WHITE }),
    new Knight({ position: [4, 4], side: Side.WHITE }),
    new Pawn({ position: [3, 4], side: Side.WHITE })
  ]);

  // Pawn diagonal onto ally King
  assert.equals(getInvalidMoveReason(board, [1, 5], [2, 4]), 'The King cannot be sacrificed.');
  // Rook straight onto ally King
  assert.equals(getInvalidMoveReason(board, [2, 6], [2, 4]), 'The King cannot be sacrificed.');
  // Knight leaping over [3, 4] onto ally King
  assert.equals(getInvalidMoveReason(board, [4, 4], [2, 4]), 'The King cannot be sacrificed.');

  // King attempting to sacrifice allies
  assert.equals(getInvalidMoveReason(board, [2, 4], [1, 5]), 'The King cannot sacrifice allies.');
  assert.equals(getInvalidMoveReason(board, [2, 4], [3, 4]), 'The King cannot sacrifice allies.');
});

addTest('getInvalidMoveReason explains invalid Pawn moves', () => {
  const whitePawn = new Pawn({ position: [2, 4], side: Side.WHITE });
  const blackPawn = new Pawn({ position: [2, 3], side: Side.BLACK });
  const blocker = new Pawn({ position: [0, 5], side: Side.WHITE });
  const whiteForwardPawn = new Pawn({ position: [0, 6], side: Side.WHITE });
  const enemyAhead = new Pawn({ position: [1, 3], side: Side.BLACK });
  const whiteChecker = new Pawn({ position: [1, 4], side: Side.WHITE });

  const board = makeEmptyBoard([
    whitePawn,
    blackPawn,
    blocker,
    whiteForwardPawn,
    enemyAhead,
    whiteChecker
  ]);

  // Moving backwards
  assert.equals(getInvalidMoveReason(board, [2, 4], [2, 5]), 'Pawns cannot move backwards.');
  assert.equals(getInvalidMoveReason(board, [2, 3], [2, 2]), 'Pawns cannot move backwards.');

  // Moving sideways
  assert.equals(getInvalidMoveReason(board, [2, 4], [3, 4]), 'Pawns cannot move sideways.');

  // Attacking straight ahead
  assert.equals(
    getInvalidMoveReason(board, [1, 4], [1, 3]),
    'Pawns cannot attack straight ahead; attack diagonally.'
  );

  // Sacrificing straight ahead
  assert.equals(
    getInvalidMoveReason(board, [0, 6], [0, 5]),
    'Pawns cannot sacrifice straight ahead; sacrifice diagonally.'
  );

  // Diagonal to empty square (non-en-passant)
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [3, 3]),
    'Pawns can only move diagonally to attack, sacrifice, or capture en passant.'
  );

  // Skipping a piece on 2-square push
  assert.equals(
    getInvalidMoveReason(board, [0, 6], [0, 4]),
    'Pawns cannot skip over pieces.'
  );

  // Moving >2 squares
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [2, 1]),
    'Pawns cannot move more than 2 squares.'
  );

  // L-pattern move
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [3, 2]),
    'Pawns cannot move in an L-pattern.'
  );
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [4, 3]),
    'Pawns cannot move in an L-pattern.'
  );
});

addTest('getInvalidMoveReason returns null for valid Pawn moves, attacks, sacrifices, and en passant', () => {
  const enPassantTarget = new Pawn({ position: [3, 4], side: Side.BLACK });
  const board = makeEmptyBoard([
    new Pawn({ position: [2, 6], side: Side.WHITE }),
    new Pawn({ position: [4, 4], side: Side.WHITE }),
    enPassantTarget,
    new Pawn({ position: [3, 3], side: Side.BLACK }),
    new Pawn({ position: [1, 5], side: Side.WHITE }),
    new Pawn({ position: [0, 1], side: Side.WHITE }),
    new Pawn({ position: [1, 0], side: Side.BLACK })
  ], { enPassant: enPassantTarget });

  // 1-square and 2-square push
  assert.isNull(getInvalidMoveReason(board, [2, 6], [2, 5]));
  assert.isNull(getInvalidMoveReason(board, [2, 6], [2, 4]));
  // Diagonal attack
  assert.isNull(getInvalidMoveReason(board, [4, 4], [3, 3]));
  // Diagonal sacrifice (non-King)
  assert.isNull(getInvalidMoveReason(board, [2, 6], [1, 5]));
  // En passant attack (enPassantTarget is at [3, 4], pawn at [4, 4] captures to [3, 3] if empty)
  const epBoard = makeEmptyBoard([
    new Pawn({ position: [4, 4], side: Side.WHITE }),
    enPassantTarget
  ], { enPassant: enPassantTarget });
  assert.isNull(getInvalidMoveReason(epBoard, [4, 4], [3, 3]));
  // Promotion and promotion attack
  assert.isNull(getInvalidMoveReason(board, [0, 1], [0, 0]));
  assert.isNull(getInvalidMoveReason(board, [0, 1], [1, 0]));
});

addTest('getInvalidMoveReason explains invalid Knight moves and returns null for valid ones', () => {
  const board = makeEmptyBoard([
    new Knight({ position: [2, 4], side: Side.WHITE }),
    new Pawn({ position: [2, 3], side: Side.BLACK }),
    new Pawn({ position: [3, 4], side: Side.WHITE }),
    new Pawn({ position: [2, 2], side: Side.BLACK }),
    new Pawn({ position: [4, 4], side: Side.WHITE })
  ]);

  // Attacking/sacrificing adjacent square
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [2, 3]),
    'Knights can only attack or sacrifice over another piece.'
  );
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [3, 4]),
    'Knights can only attack or sacrifice over another piece.'
  );

  // Leaping 2 squares without piece in between (orthogonal & diagonal)
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [0, 4]),
    'Knights cannot leap 2 squares without a piece in between.'
  );
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [4, 2]),
    'Knights cannot leap 2 squares without a piece in between.'
  );

  // L-move
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [3, 2]),
    'Knights cannot move in an L-pattern.'
  );

  // >2 squares
  assert.equals(
    getInvalidMoveReason(board, [2, 4], [2, 1]),
    'Knights cannot move more than 2 squares away.'
  );

  // Valid 1-square move to empty square
  assert.isNull(getInvalidMoveReason(board, [2, 4], [1, 4]));
  // Valid 2-square attack over piece [2, 3]
  assert.isNull(getInvalidMoveReason(board, [2, 4], [2, 2]));
  // Valid 2-square sacrifice over piece [3, 4]
  assert.isNull(getInvalidMoveReason(board, [2, 4], [4, 4]));
  // Valid 2-square move over piece [2, 3] to empty? Make a board with empty dst
  const moveOverBoard = makeEmptyBoard([
    new Knight({ position: [2, 4], side: Side.WHITE }),
    new Pawn({ position: [2, 3], side: Side.WHITE })
  ]);
  assert.isNull(getInvalidMoveReason(moveOverBoard, [2, 4], [2, 2]));
});

addTest('getInvalidMoveReason explains invalid Rook moves and returns null for valid ones', () => {
  const board = makeEmptyBoard([
    new Rook({ position: [1, 4], side: Side.WHITE }),
    new Pawn({ position: [1, 2], side: Side.WHITE }),
    new Pawn({ position: [3, 4], side: Side.BLACK })
  ]);

  // Non-straight line
  assert.equals(
    getInvalidMoveReason(board, [1, 4], [2, 3]),
    'Rooks can only move in a straight line (horizontally or vertically).'
  );

  // Skipping pieces vertically and horizontally
  assert.equals(
    getInvalidMoveReason(board, [1, 4], [1, 0]),
    'Rooks cannot skip over pieces.'
  );
  assert.equals(
    getInvalidMoveReason(board, [1, 4], [4, 4]),
    'Rooks cannot skip over pieces.'
  );

  // Valid moves, attack, and sacrifice
  assert.isNull(getInvalidMoveReason(board, [1, 4], [1, 3]));
  assert.isNull(getInvalidMoveReason(board, [1, 4], [1, 2]));
  assert.isNull(getInvalidMoveReason(board, [1, 4], [3, 4]));
});

addTest('getInvalidMoveReason explains invalid King moves/castles and returns null for valid ones', () => {
  // Fresh starting-style back rank for castling
  const castleBoard = makeEmptyBoard([
    new Rook({ position: [0, 7], side: Side.WHITE }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new Rook({ position: [4, 7], side: Side.WHITE }),
    new Pawn({ position: [1, 7], side: Side.WHITE }), // blocks queenside castle
    new Pawn({ position: [2, 6], side: Side.BLACK })
  ]);

  // Valid 1-square moves and attack
  assert.isNull(getInvalidMoveReason(castleBoard, [2, 7], [3, 7]));
  assert.isNull(getInvalidMoveReason(castleBoard, [2, 7], [2, 6]));

  // Valid kingside castle
  assert.isNull(getInvalidMoveReason(castleBoard, [2, 7], [4, 7]));

  // Blocked queenside castle
  assert.equals(
    getInvalidMoveReason(castleBoard, [2, 7], [0, 7]),
    'Kings cannot castle through another piece.'
  );

  // Moving >1 square when not a valid castle
  assert.equals(
    getInvalidMoveReason(castleBoard, [2, 7], [2, 5]),
    'Kings can only move 1 square in any direction (unless castling).'
  );
  assert.equals(
    getInvalidMoveReason(castleBoard, [2, 7], [0, 5]),
    'Kings can only move 1 square in any direction (unless castling).'
  );

  // Moved king cannot castle
  const movedKingBoard = makeEmptyBoard([
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new Rook({ position: [4, 7], side: Side.WHITE })
  ]);
  assert.equals(
    getInvalidMoveReason(movedKingBoard, [2, 7], [4, 7]),
    'Kings can only move 1 square in any direction (unless castling).'
  );
});
