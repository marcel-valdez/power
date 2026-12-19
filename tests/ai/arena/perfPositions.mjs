// jshint esversion: 8

import { Board } from '../../../core/board.mjs';
import { King } from '../../../core/king.mjs';
import { Knight } from '../../../core/knight.mjs';
import { Pawn } from '../../../core/pawn.mjs';
import { Rook } from '../../../core/rook.mjs';
import { Side } from '../../../core/power.common.mjs';

function makeBoard(pieces, extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board({ squares, ...extra });
}

const pawn = (side, x, y, { power = 0 } = {}) => new Pawn({ side, position: [x, y], power });
const knight = (side, x, y, { power = 0 } = {}) => new Knight({ side, position: [x, y], power });
const rook = (side, x, y, { power = 0, canCastle = false } = {}) =>
  new Rook({ side, position: [x, y], power, canCastle });
const king = (side, x, y, { power = 0, canCastle = false } = {}) =>
  new King({ side, position: [x, y], power, canCastle });

function buildEntry(id, label, board) {
  return Object.freeze({
    id,
    label,
    boardJson: board.toJson(),
  });
}

const enPassantTarget = pawn(Side.BLACK, 2, 3);

const WARMUP_POSITION = buildEntry(
  'warmup',
  'Warmup: starting position after single white pawn push',
  new Board().makeMove([2, 6], [2, 4])
);

const PERF_POSITIONS = Object.freeze([
  buildEntry(
    'pos-01-start',
    'Starting position',
    new Board()
  ),
  buildEntry(
    'pos-02-opening-pawns',
    'Early opening after pawn pushes',
    new Board()
      .makeMove([1, 6], [1, 4])
      .makeMove([3, 1], [3, 3])
      .makeMove([4, 6], [4, 5])
      .makeMove([0, 1], [0, 3])
  ),
  buildEntry(
    'pos-03-midgame-en-passant',
    'Asymmetric midgame with pawn tensions and en passant available',
    makeBoard(
      [
        king(Side.BLACK, 2, 0),
        rook(Side.BLACK, 0, 0),
        rook(Side.BLACK, 4, 1),
        knight(Side.BLACK, 1, 2),
        pawn(Side.BLACK, 0, 2),
        enPassantTarget,
        pawn(Side.BLACK, 3, 2),
        pawn(Side.BLACK, 4, 3),
        pawn(Side.WHITE, 1, 3),
        pawn(Side.WHITE, 3, 4),
        pawn(Side.WHITE, 0, 5),
        pawn(Side.WHITE, 4, 6),
        knight(Side.WHITE, 3, 5),
        rook(Side.WHITE, 0, 6),
        rook(Side.WHITE, 4, 7),
        king(Side.WHITE, 2, 7),
      ],
      { enPassant: enPassantTarget }
    )
  ),
  buildEntry(
    'pos-04-midgame-knight-sacrifice',
    'Midgame Knight leap and sacrifice setup',
    makeBoard([
      king(Side.BLACK, 2, 0),
      rook(Side.BLACK, 0, 0),
      rook(Side.BLACK, 4, 1),
      knight(Side.BLACK, 2, 1),
      knight(Side.BLACK, 4, 3),
      pawn(Side.BLACK, 0, 2),
      pawn(Side.BLACK, 1, 2),
      pawn(Side.BLACK, 3, 2),
      pawn(Side.WHITE, 2, 3),
      pawn(Side.WHITE, 2, 4),
      pawn(Side.WHITE, 3, 4),
      pawn(Side.WHITE, 4, 4),
      pawn(Side.WHITE, 1, 5),
      knight(Side.WHITE, 0, 4),
      knight(Side.WHITE, 2, 5),
      rook(Side.WHITE, 4, 6),
      rook(Side.WHITE, 0, 7),
      king(Side.WHITE, 2, 7),
    ])
  ),
  buildEntry(
    'pos-05-midgame-rook-open-file-castle',
    'Midgame Rook open file and castling still available',
    makeBoard([
      rook(Side.BLACK, 0, 0, { canCastle: true }),
      king(Side.BLACK, 2, 0, { canCastle: true }),
      rook(Side.BLACK, 3, 1),
      knight(Side.BLACK, 4, 2),
      pawn(Side.BLACK, 0, 2),
      pawn(Side.BLACK, 1, 2),
      pawn(Side.BLACK, 2, 2),
      pawn(Side.BLACK, 4, 3),
      pawn(Side.WHITE, 4, 4),
      pawn(Side.WHITE, 0, 5),
      pawn(Side.WHITE, 1, 5),
      pawn(Side.WHITE, 2, 5),
      knight(Side.WHITE, 4, 5),
      rook(Side.WHITE, 3, 6),
      rook(Side.WHITE, 0, 7, { canCastle: true }),
      king(Side.WHITE, 2, 7, { canCastle: true }),
    ])
  ),
  buildEntry(
    'pos-06-midgame-power-modifiers',
    'Midgame with weakened (-1, -2) and buffed (+1) pieces',
    makeBoard([
      king(Side.BLACK, 2, 0),
      rook(Side.BLACK, 4, 1, { power: -1 }),
      pawn(Side.BLACK, 0, 2, { power: -2 }),
      pawn(Side.BLACK, 3, 2, { power: -1 }),
      pawn(Side.BLACK, 4, 2),
      knight(Side.BLACK, 1, 3, { power: 1 }),
      pawn(Side.BLACK, 2, 3),
      pawn(Side.WHITE, 1, 4, { power: -2 }),
      pawn(Side.WHITE, 0, 5),
      pawn(Side.WHITE, 2, 5),
      pawn(Side.WHITE, 4, 5, { power: 1 }),
      knight(Side.WHITE, 3, 5, { power: -1 }),
      rook(Side.WHITE, 0, 6, { power: 1 }),
      king(Side.WHITE, 2, 7),
    ])
  ),
  buildEntry(
    'pos-07-tactical-black-king-threat',
    'Tactical King threat: weakened Black King under attack',
    makeBoard([
      king(Side.BLACK, 2, 0, { power: -2 }),
      rook(Side.BLACK, 4, 0),
      rook(Side.BLACK, 0, 1),
      knight(Side.BLACK, 1, 2),
      pawn(Side.BLACK, 0, 3),
      pawn(Side.BLACK, 1, 3),
      pawn(Side.BLACK, 3, 3),
      pawn(Side.BLACK, 4, 3),
      pawn(Side.WHITE, 3, 1),
      knight(Side.WHITE, 4, 2),
      rook(Side.WHITE, 2, 3),
      pawn(Side.WHITE, 1, 4),
      pawn(Side.WHITE, 0, 5),
      pawn(Side.WHITE, 4, 5),
      rook(Side.WHITE, 0, 6),
      king(Side.WHITE, 2, 7),
    ])
  ),
  buildEntry(
    'pos-08-tactical-white-king-threat',
    'Tactical King threat: weakened White King under attack',
    makeBoard([
      king(Side.BLACK, 2, 0),
      rook(Side.BLACK, 4, 1),
      pawn(Side.BLACK, 0, 2),
      pawn(Side.BLACK, 3, 2),
      pawn(Side.BLACK, 4, 2),
      rook(Side.BLACK, 2, 4),
      knight(Side.BLACK, 0, 5),
      pawn(Side.BLACK, 1, 6),
      pawn(Side.WHITE, 0, 4),
      pawn(Side.WHITE, 1, 4),
      pawn(Side.WHITE, 3, 4),
      pawn(Side.WHITE, 4, 4),
      knight(Side.WHITE, 3, 5),
      rook(Side.WHITE, 0, 6),
      rook(Side.WHITE, 4, 6),
      king(Side.WHITE, 2, 7, { power: -2 }),
    ])
  ),
  buildEntry(
    'pos-09-promotion-race',
    'Pawn promotion race (pawns 1 square from back rank)',
    makeBoard([
      king(Side.BLACK, 2, 0),
      knight(Side.BLACK, 4, 0),
      pawn(Side.WHITE, 0, 1),
      pawn(Side.WHITE, 3, 1),
      rook(Side.BLACK, 2, 2),
      pawn(Side.BLACK, 3, 3),
      pawn(Side.WHITE, 1, 4),
      knight(Side.WHITE, 4, 4),
      rook(Side.WHITE, 2, 5),
      pawn(Side.BLACK, 1, 6),
      pawn(Side.BLACK, 4, 6),
      king(Side.WHITE, 2, 7),
    ])
  ),
  buildEntry(
    'pos-10-transition-11-pieces',
    'Balanced 11-piece midgame-to-endgame transition',
    makeBoard([
      king(Side.BLACK, 2, 0),
      rook(Side.BLACK, 4, 1),
      pawn(Side.BLACK, 0, 2),
      pawn(Side.BLACK, 3, 2),
      knight(Side.BLACK, 1, 3),
      pawn(Side.WHITE, 2, 4),
      knight(Side.WHITE, 3, 4),
      pawn(Side.WHITE, 1, 5),
      pawn(Side.WHITE, 4, 5),
      rook(Side.WHITE, 0, 6),
      king(Side.WHITE, 2, 7),
    ])
  ),
  buildEntry(
    'pos-11-endgame-8-pieces',
    '8-piece endgame (<= 10 depth tier)',
    makeBoard([
      king(Side.BLACK, 2, 1),
      rook(Side.BLACK, 3, 2),
      knight(Side.BLACK, 1, 3),
      pawn(Side.WHITE, 4, 3),
      pawn(Side.BLACK, 0, 4),
      knight(Side.WHITE, 3, 4),
      rook(Side.WHITE, 1, 5),
      king(Side.WHITE, 2, 6),
    ])
  ),
  buildEntry(
    'pos-12-endgame-5-pieces',
    '5-piece sparse endgame (<= 5 depth tier)',
    makeBoard([
      king(Side.BLACK, 3, 1),
      knight(Side.BLACK, 1, 2),
      pawn(Side.WHITE, 3, 3),
      rook(Side.WHITE, 0, 4),
      king(Side.WHITE, 2, 6),
    ])
  ),
]);

export { WARMUP_POSITION, PERF_POSITIONS };
