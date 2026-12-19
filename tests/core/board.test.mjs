// jshint esversion: 6

import {
  Board,
  DRAW_HALFMOVE_LIMIT,
  EngineOutcome,
  computeWinOdds,
  computeSacrificePower,
  computePositionKey
} from '../../core/board.mjs';
import {Rook} from '../../core/rook.mjs';
import {King} from '../../core/king.mjs';
import {Knight} from '../../core/knight.mjs';
import {Pawn} from '../../core/pawn.mjs';
import {PieceType, Side, GameStatus} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import utils from '../../core/utils.mjs';


addTest('Can create board', () => {
  // given
  // when
  const board = new Board();
  // then
  assert.notNull(board);
  assert.areSame(board.gameStatus, GameStatus.IN_PROGRESS);
});

addTest('Can get piece', () => {
  // given
  const knight = new Knight();
  const board = new Board({
    squares: [
      [ null ],
      [ knight ],
    ]
  });
  // when
  const actualPiece = board.getPieceAt(0, 1);
  // then
  assert.areSame(actualPiece, knight);
});

addTest('Can get row', () => {
  // given
  const squares = [
    [ null ],
    [ new Knight() ],
  ];
  const board = new Board({ squares });
  // when
  const row0 = board.getRow(0);
  const row1 = board.getRow(1);
  // then
  assert.areSame(row0, squares[0]);
  assert.areSame(row1, squares[1]);
});

addTest('Can move piece', () => {
  // given
  const knight = new Knight({position: [0, 1]});
  const board = new Board({
    squares: [
      [ null ],
      [ knight ],
    ]
  });
  assert.areSame(board.getPieceAt(0, 1), knight);
  assert.equals(board.getPieceAt(0, 0), null);
  // when
  const actualBoard = board.makeMove([0, 1], [0, 0]);
  // then
  assert.areSame(actualBoard.getPieceAt(0, 0).type, PieceType.KNIGHT);
});

addTest('Can kill piece', () => {
  // given
  const attacker = new Knight({position: [0, 0], side: Side.WHITE});
  const ignored = new Knight({position: [0, 1], side: Side.BLACK});
  const defender = new Knight({position: [0, 2], side: Side.BLACK});
  const board = new Board({
    squares: [
      [ attacker ],
      [ ignored ],
      [ defender ],
    ]
  });
  assert.areSame(board.getPieceAt(0, 0), attacker);
  assert.areSame(board.getPieceAt(0, 1), ignored);
  assert.areSame(board.getPieceAt(0, 2), defender);
  // when
  const actualBoard = board.makeMove([0, 0], [0, 2]);
  // then
  assert.areSame(actualBoard.getPieceAt(0, 2).power, -1);
});

addTest('Can compute win odds', () => {
  // given
  [
    [-2, -2, 0.5],
    [-1, -1, 0.5],
    [0, 0, 0.5],
    [1, 1, 0.5],
    [2, 2, 0.5],

    [-2, -1, 0.25],
    [-1, 0, 0.25],
    [0, 1, 0.25],
    [1, 2, 0.25],
    [2, 3, 0.25],

    [-1, 1, 0.125],
    [-2, 0, 0.125],
    [0, 2, 0.125],
    [1, 3, 0.125],
    [2, 4, 0.125],

    [-2, -3, 0.75],
    [-1, -2, 0.75],
    [0, -1, 0.75],
    [1, 0, 0.75],
    [2, 1, 0.75],

    [-2, -4, 0.875],
    [-1, -3, 0.875],
    [0, -2, 0.875],
    [1, -1, 0.875],
    [2, 0, 0.875],
  ].map(([attackPower, defendPower, expectedOdds]) => {
    // when
    const actualOdds = computeWinOdds(attackPower, defendPower);
    // then
    assert.equals(actualOdds, expectedOdds);
  });
});

addTest('Can sacrifice piece', () => {
  // given
  const attacker = new Knight({position: [0, 0], side: Side.WHITE});
  const ignored = new Knight({position: [0, 1], side: Side.BLACK});
  const sacrificed = new Knight({position: [0, 2], side: Side.WHITE});
  const board = new Board({
    squares: [
      [ attacker ],
      [ ignored ],
      [ sacrificed ],
    ]
  });
  assert.areSame(board.getPieceAt(0, 0), attacker);
  assert.areSame(board.getPieceAt(0, 1), ignored);
  assert.areSame(board.getPieceAt(0, 2), sacrificed);
  // when
  const actualBoard = board.makeMove([0, 0], [0, 2]);
  // then
  assert.equals(actualBoard.getPieceAt(0, 2).power, 1);
});

addTest('Can compute sacrifice power', () => {
  // given
  [
    [-2, -2, -1],
    [-1, -1, 0],
    [0, 0, 1],
    [1, 1, 3],
    [2, 2, 5],

    [-2, -1, -1],
    [-1, 0, 0],
    [0, 1, 2],
    [1, 2, 4],
    [2, 3, 6],

    [-1, 1, 1],
    [-2, 0, 0],
    [0, 2, 3],
    [1, 3, 5],
    [2, 4, 7],

    [-2, -3, -2],
    [-1, -2, -1],
    [0, -1, 0],
    [1, 0, 2],
    [2, 1, 4],

    [-2, -4, -2],
    [-1, -3, -1],
    [0, -2, 0],
    [1, -1, 1],
    [2, 0, 3],
    [2, 1, 4],
  ].map(([attackPower, sacrificedPower, expectedPower]) => {
    // when
    const actualPower = computeSacrificePower(attackPower, sacrificedPower);
    // then
    assert.equals(
      actualPower,
      expectedPower,
      `owner: ${attackPower}, sacrifice: ${sacrificedPower}`);
  });
});

// TODO: Add test for en-passant attack (pawn)

addTest('Can promote piece', () => {
  // given
  const pawn = new Pawn({ position: [0, 1]});
  const board = new Board({
    squares: [
      [ null ],
      [ pawn ],
    ]
  });
  // when
  const actualBoard = board.makeMove([0, 1], [0, 0]);
  // then
  assert.equals(actualBoard.getPieceAt(0, 0).type, PieceType.PAWN);
  assert.equals(actualBoard.pendingPromotion, true);
});

addTest('Can set promoted piece', () => {
  // given
  const pawn = new Pawn({ position: [0, 1]});
  const board = new Board({
    squares: [
      [ null ],
      [ pawn ],
    ]
  });
  const promotionBoard = board.makeMove([0, 1], [0, 0]);
  // when
  const promotedBoard = promotionBoard.setPromotion(PieceType.KNIGHT);
  // then
  assert.equals(promotedBoard.getPieceAt(0, 0).type, PieceType.KNIGHT);
  assert.equals(promotedBoard.pendingPromotion, false);
});

addTest('Can promote piece via attack', () => {
  // given
  const blackPawn = new Pawn({ side: Side.BLACK, position: [0, 0]});
  const whitePawn = new Pawn({ position: [1, 1]});
  const board = new Board({
    squares: [
      [ blackPawn, null ],
      [ null, whitePawn ],
    ]
  });
  // when
  const actualBoard = board.makeMove([1, 1], [0, 0]);
  // then
  // 1. the pawn should be moved to the top
  assert.equals(actualBoard.getPieceAt(0, 0).type, PieceType.PAWN);
  // 2. an external field called "promotion" should be set to true
  assert.equals(actualBoard.pendingPromotion, true);
});

addTest('Can castle the king', () => {
  // given
  const king = new King({ position: [2, 0]});
  const leftRook = new Rook({ position: [0, 0]});
  const rightRook = new Rook({ position: [4, 0]});
  const board = new Board({
    squares: [
      [ leftRook, null, king, null, rightRook ],
    ]
  });

  [
    { kingDst: [0, 0], rookDst: [1,0] },
    { kingDst: [4, 0], rookDst: [3,0] }
  ].forEach(({ kingDst, rookDst }) => {
    const [kingX, kingY] = kingDst;
    const [rookX, rookY] = rookDst;
    // when
    const actualBoard = board.makeMove([2, 0], kingDst);
    // then
    const actualRook = actualBoard.getPieceAt(rookX, rookY);
    const actualKing = actualBoard.getPieceAt(kingX, kingY);

    assert.equals(actualRook.type, PieceType.ROOK);
    assert.equals(actualKing.type, PieceType.KING);
    assert.equals(actualRook.canCastle, false);
    assert.equals(actualKing.canCastle, false);
  });
});

addTest('Can set game ending King vs King (black win)', () => {
  // given
  const whiteKing = new King({
    position: [0, 0],
    side: Side.WHITE,
    power: -200
  });
  const blackKing = new King({
    position: [0, 1],
    side: Side.BLACK,
    power: 200
  });
  const board = new Board({
    squares: [
      [ whiteKing ],
      [ blackKing ],
    ]
  });
  // when
  const endBoard = board.makeMove([0, 1], [0, 0]);
  // then
  assert.equals(endBoard.gameStatus, GameStatus.BLACK_WON);
});

addTest('Can set game ending King vs King (white win)', () => {
  // given
  const whiteKing = new King({
    position: [0, 0],
    side: Side.WHITE,
    power: 200
  });
  const blackKing = new King({
    position: [0, 1],
    side: Side.BLACK,
    power: -200
  });
  const board = new Board({
    squares: [
      [ whiteKing ],
      [ blackKing ],
    ]
  });
  // when
  const endBoard = board.makeMove([0, 1], [0, 0]);
  // then
  assert.equals(endBoard.gameStatus, GameStatus.WHITE_WON);
});


addTest('Can set game ending Rook vs King (white win)', () => {
  // given
  const whiteTower = new Rook({
    position: [0, 0],
    side: Side.WHITE
  });
  const blackKing = new King({
    position: [0, 1],
    side: Side.BLACK,
    power: -200
  });
  const board = new Board({
    squares: [
      [ whiteTower ],
      [ blackKing ],
    ]
  });
  // when
  const endBoard = board.makeMove([0, 1], [0, 0]);
  // then
  assert.equals(endBoard.gameStatus, GameStatus.WHITE_WON);
});

addTest('Can set game ending Rook vs King (black win)', () => {
  // given
  const blackRook = new Rook({
    position: [0, 0],
    side: Side.BLACK
  });
  const whiteKing = new King({
    position: [0, 1],
    side: Side.WHITE,
    power: -200
  });
  const board = new Board({
    squares: [
      [ blackRook ],
      [ whiteKing ],
    ]
  });
  // when
  const endBoard = board.makeMove([0, 0], [0, 1]);
  // then
  assert.equals(endBoard.gameStatus, GameStatus.BLACK_WON);
});

addTest('Can serialize to JSON', () => {
  // given
  const pawn = new Pawn({ side: Side.WHITE });
  const knight = new Knight();
  const rook = new Rook({ side: Side.BLACK });
  const king = new King();
  const squares = [
    [null, pawn, null],
    [rook, null, king]
  ];
  const initialKey = computePositionKey(squares, knight, Side.WHITE);
  const expected = {
    gameStatus: GameStatus.IN_PROGRESS,
    squares: [
      [ null, pawn.toJson(), null ],
      [ rook.toJson(), null, king.toJson() ],
    ],
    enPassant: knight.toJson(),
    promotion: null,
    sideToMove: Side.WHITE,
    positionHistory: { [initialKey]: 1 },
    halfMoveClock: 0
  };
  const board = new Board({
    squares,
    enPassant: knight,
    promotion: null
  });
  // when
  const serialized = board.toJson();
  // then
  assert.deepEquals(serialized, expected);
});


addTest('Can deserialize from JSON', () => {
  // given
  const pawn = new Pawn({ side: Side.WHITE });
  const knight = new Knight();
  const rook = new Rook({ side: Side.BLACK });
  const king = new King();
  const expectedRows = [
    [null, pawn, null],
    [rook, null, king]
  ];
  const input = {
    gameStatus: GameStatus.IN_PROGRESS,
    squares: [
      [ null, pawn.toJson(), null ],
      [ rook.toJson(), null, king.toJson() ]
    ],
    enPassant: knight.toJson(),
    promotion: null
  };
  // when
  const board = Board.fromJson(input);
  // then
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(board.pendingPromotion, false);
  utils.enableDebug();
  assert.deepEquals(board.enPassant, knight);
  assert.deepEquals(board.getRows(), expectedRows);
});

addTest('Can serialize and deserialize and serialize back', () => {
  // given
  const pawn = new Pawn({ side: Side.WHITE });
  const knight = new Knight();
  const rook = new Rook({ side: Side.BLACK });
  const king = new King();
  const board = new Board({
    gameStatus: GameStatus.IN_PROGRESS,
    squares: [
      [null, pawn, null],
      [rook, null, king]
    ],
    enPassant: knight,
    promotion: null
  });
  const jsonBoard = board.toJson();
  // when
  const actual = Board.fromJson(jsonBoard);
  // then
  assert.deepEquals(actual, board);
});

addTest('Threefold repetition triggers DRAW and two occurrences stay IN_PROGRESS', () => {
  // given
  let board = new Board();
  // Cycle 1: move white and black knights out and back
  board = board.makeMove([1, 7], [1, 5]); // W out
  board = board.makeMove([1, 0], [1, 2]); // B out
  board = board.makeMove([1, 5], [1, 7]); // W back
  board = board.makeMove([1, 2], [1, 0]); // B back -> 2nd occurrence
  // then
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(
    board.positionHistory[computePositionKey(board.getRows(), board.enPassant, Side.WHITE)],
    2
  );

  // when - Cycle 2: repeat again -> 3rd occurrence
  board = board.makeMove([1, 7], [1, 5]); // W out (2nd time)
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([1, 0], [1, 2]); // B out (2nd time)
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([1, 5], [1, 7]); // W back (2nd time)
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([1, 2], [1, 0]); // B back -> 3rd occurrence
  // then
  assert.equals(board.gameStatus, GameStatus.DRAW);
});

addTest('Invalid move does not increment repetition count', () => {
  // given
  const board = new Board();
  // when - attempt invalid move (moving from empty square)
  const sameBoard = board.makeMove([2, 3], [2, 4]);
  const sameBoard2 = sameBoard.makeMove([2, 3], [2, 4]);
  // then
  assert.areSame(sameBoard2, board);
  assert.equals(sameBoard2.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(
    sameBoard2.positionHistory[computePositionKey(board.getRows(), board.enPassant, Side.WHITE)],
    1
  );
});

addTest('computePositionKey distinguishes power, enPassant, canCastle, and sideToMove', () => {
  const mkBoard = (piece, enPassant = null) =>
    new Board({ squares: [[piece, null]], enPassant });

  const keyPow0 = computePositionKey(
    mkBoard(new Knight({ position: [0, 0], power: 0 })).getRows(),
    null,
    Side.WHITE
  );
  const keyPowNeg1 = computePositionKey(
    mkBoard(new Knight({ position: [0, 0], power: -1 })).getRows(),
    null,
    Side.WHITE
  );
  const keyPowNeg2 = computePositionKey(
    mkBoard(new Knight({ position: [0, 0], power: -2 })).getRows(),
    null,
    Side.WHITE
  );
  const keyPow5 = computePositionKey(
    mkBoard(new Knight({ position: [0, 0], power: 5 })).getRows(),
    null,
    Side.WHITE
  );
  assert.notEquals(keyPow0, keyPowNeg1);
  assert.notEquals(keyPowNeg1, keyPowNeg2);
  assert.notEquals(keyPow0, keyPow5);

  const epWhite = new Pawn({ position: [0, 0], side: Side.WHITE });
  const epBlack = new Pawn({ position: [0, 0], side: Side.BLACK });
  const epWhiteMoved = new Pawn({ position: [1, 0], side: Side.WHITE });
  const rows = [[epWhite, null]];
  assert.notEquals(
    computePositionKey(rows, null, Side.WHITE),
    computePositionKey(rows, epWhite, Side.WHITE)
  );
  assert.notEquals(
    computePositionKey(rows, epWhite, Side.WHITE),
    computePositionKey(rows, epBlack, Side.WHITE)
  );
  assert.notEquals(
    computePositionKey(rows, epWhite, Side.WHITE),
    computePositionKey(rows, epWhiteMoved, Side.WHITE)
  );

  const rookCanCastle = [[new Rook({ position: [0, 0], canCastle: true }), null]];
  const rookCannotCastle = [[new Rook({ position: [0, 0], canCastle: false }), null]];
  assert.notEquals(
    computePositionKey(rookCanCastle, null, Side.WHITE),
    computePositionKey(rookCannotCastle, null, Side.WHITE)
  );

  assert.notEquals(
    computePositionKey(rows, null, Side.WHITE),
    computePositionKey(rows, null, Side.BLACK)
  );
});

addTest('Moving a castling-eligible piece back does not falsely match initial canCastle position', () => {
  // given
  let board = new Board({
    squares: [
      [new Rook({ position: [0, 0], side: Side.WHITE, canCastle: true }), null],
      [null, null],
      [new Rook({ position: [0, 2], side: Side.BLACK, canCastle: true }), null],
      [null, null],
    ]
  });
  // First out-and-back loses canCastle on both rooks, so count at origin is 1, not 2
  board = board.makeMove([0, 0], [1, 0]);
  board = board.makeMove([0, 2], [1, 2]);
  board = board.makeMove([1, 0], [0, 0]);
  board = board.makeMove([1, 2], [0, 2]);
  const keyAfterLoss = computePositionKey(board.getRows(), board.enPassant, Side.WHITE);
  assert.equals(board.positionHistory[keyAfterLoss], 1);
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);

  // Second out-and-back reaches count 2 (still IN_PROGRESS, NOT DRAW!)
  board = board.makeMove([0, 0], [1, 0]);
  board = board.makeMove([0, 2], [1, 2]);
  board = board.makeMove([1, 0], [0, 0]);
  board = board.makeMove([1, 2], [0, 2]);
  assert.equals(board.positionHistory[keyAfterLoss], 2);
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);

  // Third out-and-back via alternate squares avoids repeating the intermediate [1, 0] position first,
  // so the origin position itself reaches count 3 -> DRAW
  board = board.makeMove([0, 0], [0, 1]);
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([0, 2], [0, 3]);
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([0, 1], [0, 0]);
  assert.equals(board.gameStatus, GameStatus.IN_PROGRESS);
  board = board.makeMove([0, 3], [0, 2]);
  assert.equals(board.positionHistory[keyAfterLoss], 3);
  assert.equals(board.gameStatus, GameStatus.DRAW);
});

addTest('Same board with opposite sideToMove does not trigger DRAW', () => {
  // given
  const squares = [
    [new Knight({ position: [0, 0], side: Side.WHITE }), null],
  ];
  const blackToMoveKey = computePositionKey(squares, null, Side.BLACK);
  const board = new Board({
    squares,
    sideToMove: Side.WHITE,
    positionHistory: { [blackToMoveKey]: 2 }
  });
  // when - move away and return as BLACK's turn next? No: moving white piece makes nextSide=BLACK
  const away = board.makeMove([0, 0], [1, 0]);
  assert.equals(away.sideToMove, Side.BLACK);
  assert.equals(away.gameStatus, GameStatus.IN_PROGRESS);
  // White moves back; nextSide is BLACK again, matching blackToMoveKey -> 3rd occurrence
  const back = away.makeMove([1, 0], [0, 0]);
  assert.equals(back.gameStatus, GameStatus.DRAW);

  // Contrast: if seeded history had WHITE to move twice, returning with BLACK to move stays IN_PROGRESS
  const whiteToMoveKey = computePositionKey(squares, null, Side.WHITE);
  const diffSideBoard = new Board({
    squares,
    sideToMove: Side.WHITE,
    positionHistory: { [whiteToMoveKey]: 2 }
  });
  const backDiffSide = diffSideBoard.makeMove([0, 0], [1, 0]).makeMove([1, 0], [0, 0]);
  assert.equals(backDiffSide.sideToMove, Side.BLACK);
  assert.equals(backDiffSide.gameStatus, GameStatus.IN_PROGRESS);
});

addTest('Promotion pending state is not recorded, completed promotion is recorded', () => {
  // given
  const pawn = new Pawn({ position: [0, 1], side: Side.WHITE });
  const board = new Board({
    squares: [
      [null],
      [pawn],
    ]
  });
  const initialKey = computePositionKey(board.getRows(), null, Side.WHITE);
  // when
  const pendingBoard = board.makeMove([0, 1], [0, 0]);
  // then - pending promotion position is not recorded
  assert.equals(pendingBoard.pendingPromotion, true);
  assert.deepEquals(pendingBoard.positionHistory, { [initialKey]: 1 });

  // when - complete promotion
  const promotedBoard = pendingBoard.setPromotion(PieceType.KNIGHT);
  const promotedKey = computePositionKey(promotedBoard.getRows(), null, Side.BLACK);
  // then
  assert.equals(promotedBoard.pendingPromotion, false);
  assert.equals(promotedBoard.sideToMove, Side.BLACK);
  assert.equals(promotedBoard.positionHistory[promotedKey], 1);
});

addTest('toJson and fromJson preserve repetition history across draw detection', () => {
  // given
  let board = new Board();
  board = board.makeMove([1, 7], [1, 5]);
  board = board.makeMove([1, 0], [1, 2]);
  board = board.makeMove([1, 5], [1, 7]);
  board = board.makeMove([1, 2], [1, 0]); // 2nd occurrence
  board = board.makeMove([1, 7], [1, 5]);
  board = board.makeMove([1, 0], [1, 2]);
  board = board.makeMove([1, 5], [1, 7]);

  // when - round-trip serialize/deserialize before the drawing move
  const restored = Board.fromJson(JSON.parse(JSON.stringify(board.toJson())));
  const finalBoard = restored.makeMove([1, 2], [1, 0]); // 3rd occurrence

  // then
  assert.equals(restored.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(finalBoard.gameStatus, GameStatus.DRAW);
});

addTest('fromJson falls back cleanly when legacy JSON omits positionHistory and sideToMove', () => {
  // given
  const pawn = new Pawn({ position: [0, 0], side: Side.WHITE });
  const legacyJson = {
    gameStatus: GameStatus.IN_PROGRESS,
    squares: [[pawn.toJson()]],
    enPassant: null,
    promotion: null
  };
  // when
  const board = Board.fromJson(legacyJson);
  const expectedKey = computePositionKey(board.getRows(), null, Side.WHITE);
  // then
  assert.equals(board.sideToMove, Side.WHITE);
  assert.deepEquals(board.positionHistory, { [expectedKey]: 1 });
  assert.equals(board.halfMoveClock, 0);
});

addTest('Power differences prevent false threefold draw', () => {
  // given
  const initialSquares = [
    [new Knight({ position: [0, 0], side: Side.WHITE, power: 0 }), null],
  ];
  const weakerSquares = [
    [new Knight({ position: [0, 0], side: Side.WHITE, power: -1 }), null],
  ];
  const initialKey = computePositionKey(initialSquares, null, Side.BLACK);
  const board = new Board({
    squares: weakerSquares,
    sideToMove: Side.WHITE,
    positionHistory: { [initialKey]: 2 }
  });
  // when - move away and return with power -1 (different from power 0)
  const returned = board.makeMove([0, 0], [1, 0]).makeMove([1, 0], [0, 0]);
  // then
  assert.equals(returned.gameStatus, GameStatus.IN_PROGRESS);
});

addTest('En passant differences prevent false threefold draw', () => {
  // given - board with identical piece layout whose history has enPassant set twice
  const whiteKnight = new Knight({ position: [0, 0], side: Side.WHITE });
  const blackPawn = new Pawn({ position: [0, 4], side: Side.BLACK });
  const squares = [
    [whiteKnight, null],
    [null, null],
    [null, null],
    [null, null],
    [blackPawn, null],
  ];
  const keyWithEp = computePositionKey(squares, blackPawn, Side.BLACK);
  const board = new Board({
    squares,
    enPassant: null,
    sideToMove: Side.WHITE,
    positionHistory: { [keyWithEp]: 2 }
  });
  // when - move knight away and back with enPassant cleared
  const returned = board.makeMove([0, 0], [1, 0]).makeMove([1, 0], [0, 0]);
  // then - does not collide with the enPassant-bearing history entry
  assert.equals(returned.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(returned.positionHistory[keyWithEp], 2);

  // Verify a pawn double-step records enPassant in the position key
  const pawnStart = new Board({
    squares: [
      [null],
      [new Pawn({ position: [0, 1], side: Side.BLACK })],
      [null],
      [null],
    ]
  });
  const afterDoubleStep = pawnStart.makeMove([0, 1], [0, 3]);
  const doubleStepKey = computePositionKey(
    afterDoubleStep.getRows(),
    afterDoubleStep.enPassant,
    Side.WHITE
  );
  const keyWithoutEp = computePositionKey(afterDoubleStep.getRows(), null, Side.WHITE);
  assert.notEquals(doubleStepKey, keyWithoutEp);
  assert.equals(afterDoubleStep.positionHistory[doubleStepKey], 1);
  assert.equals(afterDoubleStep.positionHistory[keyWithoutEp], undefined);
});

addTest('DRAW_HALFMOVE_LIMIT is 40 and quiet non-pawn moves draw at 40 half-moves', () => {
  assert.equals(DRAW_HALFMOVE_LIMIT, 40);

  const squares = [
    [new Knight({ position: [0, 0], side: Side.WHITE }), null, null, null, null],
    [null, null, null, null, null],
    [null, null, null, null, new Knight({ position: [4, 2], side: Side.BLACK })],
  ];

  // From 0, quiet moves increment halfMoveClock
  const start = new Board({ squares, sideToMove: Side.WHITE });
  assert.equals(start.halfMoveClock, 0);
  const afterOne = start.makeMove([0, 0], [1, 0]);
  assert.equals(afterOne.halfMoveClock, 1);
  assert.equals(afterOne.gameStatus, GameStatus.IN_PROGRESS);
  const afterTwo = afterOne.makeMove([4, 2], [3, 2]);
  assert.equals(afterTwo.halfMoveClock, 2);
  assert.equals(afterTwo.gameStatus, GameStatus.IN_PROGRESS);

  // Pre-seeded at 38 -> ply 39 stays IN_PROGRESS -> ply 40 triggers DRAW
  const nearLimit = new Board({ squares, sideToMove: Side.WHITE, halfMoveClock: 38 });
  const at39 = nearLimit.makeMove([0, 0], [1, 0]);
  assert.equals(at39.halfMoveClock, 39);
  assert.equals(at39.gameStatus, GameStatus.IN_PROGRESS);

  const at40 = at39.makeMove([4, 2], [3, 2]);
  assert.equals(at40.halfMoveClock, 40);
  assert.equals(at40.gameStatus, GameStatus.DRAW);
});

addTest('Castling increments halfMoveClock and draws when reaching 40', () => {
  const king = new King({ position: [2, 0], side: Side.WHITE });
  const rightRook = new Rook({ position: [4, 0], side: Side.WHITE });
  const squares = [
    [null, null, king, null, rightRook],
  ];

  const board = new Board({ squares, sideToMove: Side.WHITE, halfMoveClock: 5 });
  const afterCastle = board.makeMove([2, 0], [4, 0]);
  assert.equals(afterCastle.halfMoveClock, 6);
  assert.equals(afterCastle.gameStatus, GameStatus.IN_PROGRESS);

  const boardAt39 = new Board({ squares, sideToMove: Side.WHITE, halfMoveClock: 39 });
  const drawAfterCastle = boardAt39.makeMove([2, 0], [4, 0]);
  assert.equals(drawAfterCastle.halfMoveClock, 40);
  assert.equals(drawAfterCastle.gameStatus, GameStatus.DRAW);
});

addTest('Pawn move, attack, en passant, sacrifice, and promotion reset halfMoveClock to 0', () => {
  // Pawn MOVE
  const pawnMoveBoard = new Board({
    squares: [
      [null],
      [null],
      [new Pawn({ position: [0, 2], side: Side.WHITE })],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 10,
  });
  const afterPawnMove = pawnMoveBoard.makeMove([0, 2], [0, 1]);
  assert.equals(afterPawnMove.halfMoveClock, 0);

  // ATTACK (both win and lose)
  const attackSquares = [
    [
      new Knight({ position: [0, 0], side: Side.WHITE }),
      new Knight({ position: [1, 0], side: Side.BLACK }),
      new Knight({ position: [2, 0], side: Side.BLACK }),
    ],
  ];
  const attackBoard = new Board({
    squares: attackSquares,
    sideToMove: Side.WHITE,
    halfMoveClock: 15,
  });
  assert.equals(attackBoard.makeMove([0, 0], [2, 0], EngineOutcome.ALWAYS_WIN).halfMoveClock, 0);
  assert.equals(attackBoard.makeMove([0, 0], [2, 0], EngineOutcome.ALWAYS_LOSE).halfMoveClock, 0);

  // EN_PASSANT_ATTACK
  const blackEpPawn = new Pawn({ position: [0, 3], side: Side.BLACK });
  const epBoard = new Board({
    squares: [
      [null, null],
      [null, null],
      [null, null],
      [blackEpPawn, new Pawn({ position: [1, 3], side: Side.WHITE })],
    ],
    enPassant: blackEpPawn,
    sideToMove: Side.WHITE,
    halfMoveClock: 15,
  });
  const afterEpWin = epBoard.makeMove([1, 3], [0, 2], EngineOutcome.ALWAYS_WIN);
  assert.equals(afterEpWin.halfMoveClock, 0);

  // SACRIFICE
  const sacrificeBoard = new Board({
    squares: [
      [
        new Knight({ position: [0, 0], side: Side.WHITE }),
        new Knight({ position: [1, 0], side: Side.BLACK }),
        new Knight({ position: [2, 0], side: Side.WHITE }),
      ],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 15,
  });
  const afterSacrifice = sacrificeBoard.makeMove([0, 0], [2, 0]);
  assert.equals(afterSacrifice.halfMoveClock, 0);

  // PROMOTION + setPromotion
  const promoBoard = new Board({
    squares: [
      [null],
      [new Pawn({ position: [0, 1], side: Side.WHITE })],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 15,
  });
  const pendingPromo = promoBoard.makeMove([0, 1], [0, 0]);
  assert.equals(pendingPromo.pendingPromotion, true);
  const afterPromo = pendingPromo.setPromotion(PieceType.ROOK);
  assert.equals(afterPromo.halfMoveClock, 0);

  // PROMOTION_ATTACK (win -> setPromotion, and lose)
  const promoAttackBoard = new Board({
    squares: [
      [new Rook({ position: [0, 0], side: Side.BLACK }), null],
      [null, new Pawn({ position: [1, 1], side: Side.WHITE })],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 15,
  });
  const pendingPromoAtk = promoAttackBoard.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_WIN);
  assert.equals(pendingPromoAtk.pendingPromotion, true);
  assert.equals(pendingPromoAtk.setPromotion(PieceType.KNIGHT).halfMoveClock, 0);
  const lostPromoAtk = promoAttackBoard.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_LOSE);
  assert.equals(lostPromoAtk.pendingPromotion, false);
  assert.equals(lostPromoAtk.halfMoveClock, 0);
});

addTest('Invalid moves do not increment halfMoveClock', () => {
  const board = new Board({
    squares: [
      [
        new Knight({ position: [0, 0], side: Side.WHITE }),
        new Knight({ position: [1, 0], side: Side.BLACK }),
        new King({ position: [2, 0], side: Side.WHITE }),
      ],
      [null, null, null],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 12,
  });

  // Empty square
  const afterEmpty = board.makeMove([0, 1], [1, 1]);
  assert.equals(afterEmpty.halfMoveClock, 12);

  // Illegal move (L-move)
  const afterIllegal = board.makeMove([0, 0], [2, 1]);
  assert.equals(afterIllegal.halfMoveClock, 12);

  // Sacrificing onto King
  const afterKingSac = board.makeMove([0, 0], [2, 0]);
  assert.equals(afterKingSac.halfMoveClock, 12);
});

addTest('King capture on ply 40 wins instead of drawing', () => {
  const whiteWinBoard = new Board({
    squares: [
      [new King({ position: [0, 0], side: Side.BLACK })],
      [new Rook({ position: [0, 1], side: Side.WHITE })],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 39,
  });
  const whiteWon = whiteWinBoard.makeMove([0, 1], [0, 0], EngineOutcome.ALWAYS_WIN);
  assert.equals(whiteWon.gameStatus, GameStatus.WHITE_WON);

  const blackWinBoard = new Board({
    squares: [
      [new King({ position: [0, 0], side: Side.WHITE })],
      [new Rook({ position: [0, 1], side: Side.BLACK })],
    ],
    sideToMove: Side.BLACK,
    halfMoveClock: 39,
  });
  const blackWon = blackWinBoard.makeMove([0, 1], [0, 0], EngineOutcome.ALWAYS_WIN);
  assert.equals(blackWon.gameStatus, GameStatus.BLACK_WON);
});

addTest('toJson and fromJson preserve halfMoveClock across round-trip and draw at 40', () => {
  const board = new Board({
    squares: [
      [new Knight({ position: [0, 0], side: Side.WHITE }), null, null],
      [null, null, null],
    ],
    sideToMove: Side.WHITE,
    halfMoveClock: 39,
  });

  const restored = Board.fromJson(board.toJson());
  assert.equals(restored.halfMoveClock, 39);
  assert.equals(restored.gameStatus, GameStatus.IN_PROGRESS);

  const finalBoard = restored.makeMove([0, 0], [1, 0]);
  assert.equals(finalBoard.halfMoveClock, 40);
  assert.equals(finalBoard.gameStatus, GameStatus.DRAW);
});

addTest('Sacrificing an ally onto the promotion rank promotes pawn with 0 power', () => {
  const pawnPowers = [-2, -1, 0, 1, 2];
  const allyPowers = [-1, 0, 2];
  const promoChoices = [PieceType.ROOK, PieceType.KNIGHT];

  for (const side of [Side.WHITE, Side.BLACK]) {
    const startY = side === Side.WHITE ? 1 : 6;
    const promoY = side === Side.WHITE ? 0 : 7;
    const nextSide = side === Side.WHITE ? Side.BLACK : Side.WHITE;

    for (const pawnPower of pawnPowers) {
      for (const allyPower of allyPowers) {
        const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
        squares[startY][1] = new Pawn({ position: [1, startY], side, power: pawnPower });
        squares[promoY][0] = new Rook({ position: [0, promoY], side, power: allyPower, canCastle: true });
        squares[promoY][2] = new King({ position: [2, promoY], side, power: 0, canCastle: false });

        const board = new Board({ squares, sideToMove: side, halfMoveClock: 10 });

        // Friendly king on promotion rank cannot be sacrificed.
        const rejectedKing = board.makeMove([1, startY], [2, promoY]);
        assert.areSame(rejectedKing, board, `${side} king sacrifice rejected`);
        assert.equals(rejectedKing.pendingPromotion, false);

        const pending = board.makeMove([1, startY], [0, promoY]);
        assert.equals(pending.pendingPromotion, true, `${side} p=${pawnPower} ally=${allyPower} pending`);
        assert.equals(pending.sideToMove, side, 'turn does not advance before choosing promotion');

        for (const promoType of promoChoices) {
          const promoted = pending.setPromotion(promoType);
          const piece = promoted.getPieceAt(0, promoY);
          assert.equals(promoted.pendingPromotion, false);
          assert.equals(promoted.halfMoveClock, 0);
          assert.equals(promoted.sideToMove, nextSide);
          assert.isNull(promoted.getPieceAt(1, startY));
          assert.equals(piece.type, promoType, `${side} p=${pawnPower} ally=${allyPower} type`);
          assert.equals(piece.side, side);
          assert.equals(piece.power, 0, `${side} p=${pawnPower} ally=${allyPower} power reset to 0`);
        }
      }
    }
  }
});
