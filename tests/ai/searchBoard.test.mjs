// jshint esversion: 8

import {Board, DRAW_HALFMOVE_LIMIT, EngineOutcome, computePositionKey} from '../../core/board.mjs';
import {King} from '../../core/king.mjs';
import {Knight} from '../../core/knight.mjs';
import {Pawn} from '../../core/pawn.mjs';
import {Rook} from '../../core/rook.mjs';
import {GameStatus, MoveType, PieceType, Side} from '../../core/power.common.mjs';
import utils from '../../core/utils.mjs';
import {computeBoardHash, computeBoardHashParts} from '../../ai/boardHash.mjs';
import {evaluate, genActions} from '../../ai/eval.mjs';
import {SearchBoard, fromBoard} from '../../ai/searchBoard.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';

utils.disableWarning();

const emptySquares = () => (
  Array.from({ length: 8 }, () => [null, null, null, null, null])
);

const createBoardWithPieces = (pieces, extra = {}) => {
  const squares = emptySquares();
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board(Object.assign({ squares }, extra));
};

const serializeAction = (action) => (
  `${action.type}:${action.src[0]},${action.src[1]}->${action.dst[0]},${action.dst[1]}`
);

const sortActions = (actions) => actions.map(serializeAction).sort();

const assertParity = (coreBoard, searchBoard, context = '') => {
  const prefix = context ? `[${context}] ` : '';
  assert.equals(searchBoard.gameStatus, coreBoard.gameStatus, `${prefix}gameStatus`);
  assert.equals(searchBoard.halfMoveClock, coreBoard.halfMoveClock, `${prefix}halfMoveClock`);
  assert.equals(searchBoard.sideToMove, coreBoard.sideToMove, `${prefix}sideToMove`);
  assert.equals(
    Boolean(searchBoard.pendingPromotion),
    Boolean(coreBoard.pendingPromotion),
    `${prefix}pendingPromotion`
  );

  if (coreBoard.enPassant === null) {
    assert.equals(searchBoard.enPassant, null, `${prefix}enPassant should be null`);
  } else {
    assert.notNull(searchBoard.enPassant, `${prefix}enPassant should be non-null`);
    assert.equals(searchBoard.enPassant.x, coreBoard.enPassant.x, `${prefix}enPassant.x`);
    assert.equals(searchBoard.enPassant.y, coreBoard.enPassant.y, `${prefix}enPassant.y`);
    assert.equals(searchBoard.enPassant.side, coreBoard.enPassant.side, `${prefix}enPassant.side`);
  }

  const coreRows = coreBoard.getRows();
  const searchRows = searchBoard.getRows();
  assert.equals(searchRows.length, coreRows.length, `${prefix}row count`);
  for (let y = 0; y < coreRows.length; y++) {
    assert.equals(searchRows[y].length, coreRows[y].length, `${prefix}col count row ${y}`);
    for (let x = 0; x < coreRows[y].length; x++) {
      const cp = coreRows[y][x];
      const sp = searchRows[y][x];
      if (cp === null) {
        assert.equals(sp, null, `${prefix}cell (${x},${y}) should be null`);
      } else {
        assert.notNull(sp, `${prefix}cell (${x},${y}) should be non-null`);
        assert.equals(sp.type, cp.type, `${prefix}cell (${x},${y}).type`);
        assert.equals(sp.side, cp.side, `${prefix}cell (${x},${y}).side`);
        assert.equals(sp.power, cp.power, `${prefix}cell (${x},${y}).power`);
        assert.equals(Boolean(sp.canCastle), Boolean(cp.canCastle), `${prefix}cell (${x},${y}).canCastle`);
      }
    }
  }

  assert.equals(
    evaluate(searchBoard, Side.WHITE),
    evaluate(coreBoard, Side.WHITE),
    `${prefix}evaluate(WHITE)`
  );
  assert.equals(
    evaluate(searchBoard, Side.BLACK),
    evaluate(coreBoard, Side.BLACK),
    `${prefix}evaluate(BLACK)`
  );
  assert.deepEquals(
    sortActions(genActions(searchBoard, Side.WHITE)),
    sortActions(genActions(coreBoard, Side.WHITE)),
    `${prefix}genActions(WHITE)`
  );
  assert.deepEquals(
    sortActions(genActions(searchBoard, Side.BLACK)),
    sortActions(genActions(coreBoard, Side.BLACK)),
    `${prefix}genActions(BLACK)`
  );
  assert.equals(
    computeBoardHash(searchBoard),
    computeBoardHash(coreBoard),
    `${prefix}computeBoardHash`
  );
  const hashParts = new Uint32Array(2);
  computeBoardHashParts(coreBoard, hashParts);
  assert.equals(searchBoard._h1, hashParts[0], `${prefix}incremental _h1`);
  assert.equals(searchBoard._h2, hashParts[1], `${prefix}incremental _h2`);
};

// Deterministic Mulberry32 PRNG for reproducible differential testing.
const makeRng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

addTest('fromBoard: returns null for non-8x5, 1D, and pendingPromotion boards', () => {
  const board3x3 = new Board({
    squares: [
      [new King({ position: [0, 0], side: Side.BLACK }), null, null],
      [null, null, null],
      [new King({ position: [0, 2], side: Side.WHITE }), null, null]
    ]
  });
  assert.equals(fromBoard(board3x3), null);

  const board1d = new Board({
    squares: [new Pawn({ position: [0, 0], side: Side.WHITE })]
  });
  assert.equals(fromBoard(board1d), null);

  const pendingBoard = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [4, 0], side: Side.BLACK }),
    new Pawn({ position: [0, 1], side: Side.WHITE })
  ]).makeMove([0, 1], [0, 0]);
  assert.equals(pendingBoard.pendingPromotion, true);
  assert.equals(fromBoard(pendingBoard), null);

  const std = new Board();
  const sBoard = fromBoard(std);
  assert.equals(sBoard instanceof SearchBoard, true);
  assert.areSame(fromBoard(sBoard), sBoard);
});

addTest('fromBoard: returns null for unconvertible positionHistory keys and non-numeric counts', () => {
  const std = new Board();
  const validKey = computePositionKey(std.getRows(), null, Side.WHITE);

  assert.equals(fromBoard(std.copy({ positionHistory: { 'not-json': 1 } })), null);
  assert.equals(fromBoard(std.copy({ positionHistory: { '{}': 1 } })), null);
  const badEpKey = JSON.stringify({
    s: Array.from({ length: 8 }, () => [null, null, null, null, null]),
    e: ['0', 3, Side.BLACK],
    t: Side.WHITE
  });
  assert.equals(fromBoard(std.copy({ positionHistory: { [badEpKey]: 1 } })), null);

  assert.equals(fromBoard(std.copy({ positionHistory: { [validKey]: '2' } })), null);
  assert.equals(fromBoard(std.copy({ positionHistory: { [validKey]: null } })), null);
  assert.equals(fromBoard(std.copy({ positionHistory: { [validKey]: NaN } })), null);
});

addTest('SearchBoard: castling queenside and kingside for white and black', () => {
  const base = createBoardWithPieces([
    new Rook({ position: [0, 0], side: Side.BLACK, canCastle: true }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: true }),
    new Rook({ position: [4, 0], side: Side.BLACK, canCastle: true }),
    new Rook({ position: [0, 7], side: Side.WHITE, canCastle: true }),
    new King({ position: [2, 7], side: Side.WHITE, canCastle: true }),
    new Rook({ position: [4, 7], side: Side.WHITE, canCastle: true }),
    new Pawn({ position: [0, 3], side: Side.BLACK })
  ], {
    enPassant: new Pawn({ position: [0, 3], side: Side.BLACK }),
    halfMoveClock: 5
  });

  const cases = [
    { src: [2, 7], dst: [0, 7], label: 'white queenside' },
    { src: [2, 7], dst: [4, 7], label: 'white kingside' },
    { src: [2, 0], dst: [0, 0], label: 'black queenside' },
    { src: [2, 0], dst: [4, 0], label: 'black kingside' }
  ];

  for (const c of cases) {
    const sb = fromBoard(base);
    const cbNext = base.makeMove(c.src, c.dst);
    const sbNext = sb.applyAction({ src: c.src, dst: c.dst, type: MoveType.CASTLE });
    assertParity(cbNext, sbNext, c.label);
    assert.equals(sbNext.enPassant, null, `${c.label} clears enPassant`);
    assert.equals(sbNext.halfMoveClock, 6, `${c.label} increments halfMoveClock`);
  }
});

addTest('SearchBoard: en passant win, lose, and clearing', () => {
  const start = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [2, 0], side: Side.BLACK }),
    new Pawn({ position: [1, 3], side: Side.WHITE, power: 2 }),
    new Pawn({ position: [2, 1], side: Side.BLACK, power: 1 })
  ], { sideToMove: Side.BLACK, halfMoveClock: 7 });

  const afterDouble = start.makeMove([2, 1], [2, 3]);
  const sAfterDouble = fromBoard(start).applyAction({
    src: [2, 1], dst: [2, 3], type: MoveType.MOVE
  });
  assertParity(afterDouble, sAfterDouble, 'double step sets ep');

  const epAction = { src: [1, 3], dst: [2, 2], type: MoveType.EN_PASSANT_ATTACK };
  assertParity(
    afterDouble.makeMove(epAction.src, epAction.dst, EngineOutcome.ALWAYS_WIN),
    sAfterDouble.applyAction(epAction, EngineOutcome.ALWAYS_WIN),
    'ep win'
  );
  assertParity(
    afterDouble.makeMove(epAction.src, epAction.dst, EngineOutcome.ALWAYS_LOSE),
    sAfterDouble.applyAction(epAction, EngineOutcome.ALWAYS_LOSE),
    'ep lose'
  );

  // Moving another piece clears enPassant.
  const quietAction = { src: [2, 7], dst: [2, 6], type: MoveType.MOVE };
  assertParity(
    afterDouble.makeMove(quietAction.src, quietAction.dst),
    sAfterDouble.applyAction(quietAction),
    'ep cleared by quiet move'
  );
});

addTest('SearchBoard: promotions reset power to 0, clear canCastle, and match 1-step & 2-step', () => {
  for (const pawnPower of [-3, 0, 4]) {
    for (const promoType of [PieceType.ROOK, PieceType.KNIGHT]) {
      const board = createBoardWithPieces([
        new King({ position: [4, 7], side: Side.WHITE }),
        new King({ position: [4, 0], side: Side.BLACK }),
        new Pawn({ position: [0, 1], side: Side.WHITE, power: pawnPower })
      ], { halfMoveClock: 12 });

      const action = { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION };
      const cNext = board.makeMove(action.src, action.dst).setPromotion(promoType);
      const sOneStep = fromBoard(board).applyAction(action, EngineOutcome.NONE, promoType);
      const sTwoStep = fromBoard(board).applyAction(action).setPromotion(promoType);

      assertParity(cNext, sOneStep, `promo 1-step power=${pawnPower} type=${promoType}`);
      assertParity(cNext, sTwoStep, `promo 2-step power=${pawnPower} type=${promoType}`);
      assert.equals(sOneStep.getPieceAt(0, 0).power, 0);
      assert.equals(sOneStep.getPieceAt(0, 0).canCastle, false);
      assert.equals(sOneStep.halfMoveClock, 0);
    }
  }

  // Double-step promotion onto back rank preserves enPassant matching core/board.mjs.
  const doublePromoBoard = createBoardWithPieces([
    new King({ position: [4, 7], side: Side.WHITE }),
    new King({ position: [4, 0], side: Side.BLACK }),
    new Pawn({ position: [0, 2], side: Side.WHITE, power: 2 })
  ]);
  const dblAction = { src: [0, 2], dst: [0, 0], type: MoveType.PROMOTION };
  assertParity(
    doublePromoBoard.makeMove(dblAction.src, dblAction.dst).setPromotion(PieceType.ROOK),
    fromBoard(doublePromoBoard).applyAction(dblAction, EngineOutcome.NONE, PieceType.ROOK),
    'double-step promotion preserves enPassant'
  );
});

addTest('SearchBoard: promotion attacks (win, lose vs non-pawn, lose vs pawn, capture king)', () => {
  for (const pawnPower of [-2, 3]) {
    const board = createBoardWithPieces([
      new King({ position: [4, 7], side: Side.WHITE }),
      new King({ position: [4, 0], side: Side.BLACK }),
      new Pawn({ position: [0, 1], side: Side.WHITE, power: pawnPower }),
      new Rook({ position: [1, 0], side: Side.BLACK, power: 2, canCastle: true })
    ], { halfMoveClock: 9 });

    const action = { src: [0, 1], dst: [1, 0], type: MoveType.PROMOTION_ATTACK };
    for (const promoType of [PieceType.ROOK, PieceType.KNIGHT]) {
      const cWin = board.makeMove(action.src, action.dst, EngineOutcome.ALWAYS_WIN)
        .setPromotion(promoType);
      const sWin = fromBoard(board).applyAction(action, EngineOutcome.ALWAYS_WIN, promoType);
      assertParity(cWin, sWin, `promoAttack win p=${pawnPower} t=${promoType}`);
      assert.equals(sWin.getPieceAt(1, 0).power, 0);
      assert.equals(sWin.getPieceAt(1, 0).canCastle, false);
    }

    const cLose = board.makeMove(action.src, action.dst, EngineOutcome.ALWAYS_LOSE);
    const sLose = fromBoard(board).applyAction(action, EngineOutcome.ALWAYS_LOSE);
    assertParity(cLose, sLose, `promoAttack lose p=${pawnPower}`);
    assert.equals(sLose.getPieceAt(1, 0).canCastle, false);
  }

  // Capturing enemy King via PROMOTION_ATTACK preserves winner status and skips completeTurn.
  const kingPromoBoard = createBoardWithPieces([
    new King({ position: [4, 7], side: Side.WHITE }),
    new Pawn({ position: [0, 1], side: Side.WHITE, power: 2 }),
    new King({ position: [1, 0], side: Side.BLACK, power: 0, canCastle: true })
  ], { halfMoveClock: 39 });
  const kpAction = { src: [0, 1], dst: [1, 0], type: MoveType.PROMOTION_ATTACK };
  const cKpWin = kingPromoBoard.makeMove(kpAction.src, kpAction.dst, EngineOutcome.ALWAYS_WIN)
    .setPromotion(PieceType.ROOK);
  const sKpWin = fromBoard(kingPromoBoard).applyAction(
    kpAction,
    EngineOutcome.ALWAYS_WIN,
    PieceType.ROOK
  );
  assertParity(cKpWin, sKpWin, 'promoAttack captures king');
  assert.equals(sKpWin.gameStatus, GameStatus.WHITE_WON);
  assert.equals(sKpWin.halfMoveClock, 39);

  // Synthetic enemy pawn on back rank losing defense matches core/board.mjs quirk.
  const pawnBackRank = createBoardWithPieces([
    new King({ position: [4, 7], side: Side.WHITE }),
    new King({ position: [4, 0], side: Side.BLACK }),
    new Pawn({ position: [0, 1], side: Side.WHITE, power: 1 }),
    new Pawn({ position: [1, 0], side: Side.BLACK, power: 3 })
  ]);
  const ppAction = { src: [0, 1], dst: [1, 0], type: MoveType.PROMOTION_ATTACK };
  assertParity(
    pawnBackRank.makeMove(ppAction.src, ppAction.dst, EngineOutcome.ALWAYS_LOSE),
    fromBoard(pawnBackRank).applyAction(ppAction, EngineOutcome.ALWAYS_LOSE),
    'promoAttack lose vs pawn pending'
  );
  assertParity(
    pawnBackRank.makeMove(ppAction.src, ppAction.dst, EngineOutcome.ALWAYS_LOSE)
      .setPromotion(PieceType.KNIGHT),
    fromBoard(pawnBackRank).applyAction(ppAction, EngineOutcome.ALWAYS_LOSE, PieceType.KNIGHT),
    'promoAttack lose vs pawn promoted'
  );
});

addTest('SearchBoard: sacrifices (positive, negative, friendly king forbidden)', () => {
  const powerPairs = [
    [0, 0],
    [2, 1],
    [-1, -3],
    [-2, -2],
    [-3, 1],
    [2, -2]
  ];
  for (const [srcPower, dstPower] of powerPairs) {
    const board = createBoardWithPieces([
      new King({ position: [4, 7], side: Side.WHITE }),
      new King({ position: [4, 0], side: Side.BLACK }),
      new Rook({ position: [0, 5], side: Side.WHITE, power: srcPower, canCastle: true }),
      new Pawn({ position: [0, 3], side: Side.WHITE, power: dstPower })
    ], { halfMoveClock: 11 });

    const action = { src: [0, 5], dst: [0, 3], type: MoveType.SACRIFICE };
    assertParity(
      board.makeMove(action.src, action.dst),
      fromBoard(board).applyAction(action),
      `sacrifice ${srcPower} onto ${dstPower}`
    );
  }

  // Friendly King sacrifice returns board unchanged.
  const kingSacBoard = createBoardWithPieces([
    new King({ position: [0, 7], side: Side.WHITE }),
    new King({ position: [4, 0], side: Side.BLACK }),
    new Rook({ position: [0, 5], side: Side.WHITE, power: 1 })
  ]);
  const sBoard = fromBoard(kingSacBoard);
  const forbidden = { src: [0, 5], dst: [0, 7], type: MoveType.SACRIFICE };
  assert.areSame(sBoard.applyAction(forbidden), sBoard);
});

addTest('SearchBoard: defender surviving attack clears canCastle', () => {
  const board = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE, canCastle: true }),
    new Rook({ position: [0, 7], side: Side.WHITE, canCastle: true }),
    new King({ position: [4, 0], side: Side.BLACK, canCastle: true }),
    new Rook({ position: [0, 2], side: Side.BLACK, power: 1 })
  ]);
  const action = { src: [0, 2], dst: [0, 7], type: MoveType.ATTACK };
  const cNext = board.makeMove(action.src, action.dst, EngineOutcome.ALWAYS_LOSE);
  const sNext = fromBoard(board).applyAction(action, EngineOutcome.ALWAYS_LOSE);
  assertParity(cNext, sNext, 'defender rook survives');
  assert.equals(sNext.getPieceAt(0, 7).canCastle, false);
});

addTest('SearchBoard: King capture win takes precedence over 3-fold repetition and halfmove draw', () => {
  const board = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE }),
    new Rook({ position: [0, 2], side: Side.WHITE, power: 3 }),
    new King({ position: [0, 0], side: Side.BLACK, power: 0 })
  ], { halfMoveClock: DRAW_HALFMOVE_LIMIT - 1 });

  // Capture enemy King on what would be the 40th ply -> WHITE_WON.
  const attackKing = { src: [0, 2], dst: [0, 0], type: MoveType.ATTACK };
  const cWin = board.makeMove(attackKing.src, attackKing.dst, EngineOutcome.ALWAYS_WIN);
  const sWin = fromBoard(board).applyAction(attackKing, EngineOutcome.ALWAYS_WIN);
  assertParity(cWin, sWin, 'king capture overrides halfmove draw');
  assert.equals(sWin.gameStatus, GameStatus.WHITE_WON);

  // Also test King attacking and losing on halfmove 39 -> BLACK_WON.
  const suicideBoard = createBoardWithPieces([
    new King({ position: [0, 1], side: Side.WHITE, power: 0 }),
    new Rook({ position: [0, 0], side: Side.BLACK, power: 5 }),
    new King({ position: [4, 0], side: Side.BLACK })
  ], { halfMoveClock: DRAW_HALFMOVE_LIMIT - 1 });
  const suicide = { src: [0, 1], dst: [0, 0], type: MoveType.ATTACK };
  const cLose = suicideBoard.makeMove(suicide.src, suicide.dst, EngineOutcome.ALWAYS_LOSE);
  const sLose = fromBoard(suicideBoard).applyAction(suicide, EngineOutcome.ALWAYS_LOSE);
  assertParity(cLose, sLose, 'king death overrides halfmove draw');
  assert.equals(sLose.gameStatus, GameStatus.BLACK_WON);

  // Pre-seed positionHistory so resulting board after King capture would be count 3.
  const targetSquares = emptySquares();
  targetSquares[7][2] = new King({ position: [2, 7], side: Side.WHITE });
  targetSquares[0][0] = new Rook({ position: [0, 0], side: Side.WHITE, power: 2 });
  const repKey = computePositionKey(targetSquares, null, Side.BLACK);
  const repBoard = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE }),
    new Rook({ position: [0, 2], side: Side.WHITE, power: 3 }),
    new King({ position: [0, 0], side: Side.BLACK, power: 0 })
  ], { positionHistory: { [repKey]: 2 }, halfMoveClock: 39 });
  assertParity(
    repBoard.makeMove(attackKing.src, attackKing.dst, EngineOutcome.ALWAYS_WIN),
    fromBoard(repBoard).applyAction(attackKing, EngineOutcome.ALWAYS_WIN),
    'king capture overrides 3-fold repetition'
  );
  assert.equals(
    fromBoard(repBoard).applyAction(attackKing, EngineOutcome.ALWAYS_WIN).gameStatus,
    GameStatus.WHITE_WON
  );
});

addTest('SearchBoard: 3-fold repetition from midgame positionHistory', () => {
  const pieces = [
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    new Rook({ position: [0, 5], side: Side.WHITE, canCastle: false }),
    new Rook({ position: [4, 2], side: Side.BLACK, canCastle: false })
  ];
  const baseBoard = createBoardWithPieces(pieces, { sideToMove: Side.WHITE });
  const startKey = computePositionKey(baseBoard.getRows(), null, Side.WHITE);
  const midgame = createBoardWithPieces(pieces, {
    sideToMove: Side.WHITE,
    positionHistory: { [startKey]: 2 },
    halfMoveClock: 4
  });

  const moves = [
    { src: [0, 5], dst: [0, 4], type: MoveType.MOVE },
    { src: [4, 2], dst: [4, 3], type: MoveType.MOVE },
    { src: [0, 4], dst: [0, 5], type: MoveType.MOVE },
    { src: [4, 3], dst: [4, 2], type: MoveType.MOVE }
  ];

  let cb = midgame;
  let sb = fromBoard(midgame);
  for (let i = 0; i < moves.length; i++) {
    cb = cb.makeMove(moves[i].src, moves[i].dst);
    sb = sb.applyAction(moves[i]);
    assertParity(cb, sb, `repetition ply ${i + 1}`);
  }
  assert.equals(sb.gameStatus, GameStatus.DRAW);

  // Also check lazy positionHistory getter returns snapshot without breaking parent.
  const parentHistoryKeys = Object.keys(fromBoard(midgame).positionHistory);
  assert.equals(parentHistoryKeys.length, 1);
  assert.equals(Object.keys(sb.positionHistory).length >= 3, true);
  assert.equals(sb._rowKeys, undefined);
  assert.equals(typeof sb._historyNode.h1, 'number');
  assert.equals(typeof sb._historyNode.h2, 'number');
  assert.equals(sb._historyNode.key, undefined);
});

addTest('SearchBoard: incremental hash handles out-of-range power and repetition distinguishes canCastle/ep/side', () => {
  // Power boundary crossings: 31 -> 32, -32 -> -33, and |power| > 32.
  const powerCases = [
    { p1: 31, p2: 0, label: '31+0+1=32' },
    { p1: 45, p2: 2, label: '45+2+1=48' },
    { p1: -32, p2: -32, label: '-32 eq -32 => -31' },
    { p1: -40, p2: -45, label: '-40 gt -45 => -40' }
  ];
  for (const c of powerCases) {
    const board = createBoardWithPieces([
      new King({ position: [4, 7], side: Side.WHITE }),
      new King({ position: [4, 0], side: Side.BLACK }),
      new Rook({ position: [0, 5], side: Side.WHITE, power: c.p1, canCastle: true }),
      new Pawn({ position: [0, 3], side: Side.WHITE, power: c.p2 })
    ]);
    const action = { src: [0, 5], dst: [0, 3], type: MoveType.SACRIFICE };
    assertParity(board.makeMove(action.src, action.dst), fromBoard(board).applyAction(action), c.label);
  }

  // Attack decrementing power across -32 -> -33 and 32 -> 31.
  for (const p of [-32, 32, -40, 45]) {
    const board = createBoardWithPieces([
      new King({ position: [4, 7], side: Side.WHITE }),
      new King({ position: [4, 0], side: Side.BLACK }),
      new Rook({ position: [0, 5], side: Side.WHITE, power: p }),
      new Pawn({ position: [0, 3], side: Side.BLACK, power: p })
    ]);
    const action = { src: [0, 5], dst: [0, 3], type: MoveType.ATTACK };
    assertParity(
      board.makeMove(action.src, action.dst, EngineOutcome.ALWAYS_WIN),
      fromBoard(board).applyAction(action, EngineOutcome.ALWAYS_WIN),
      `attack win p=${p}`
    );
    assertParity(
      board.makeMove(action.src, action.dst, EngineOutcome.ALWAYS_LOSE),
      fromBoard(board).applyAction(action, EngineOutcome.ALWAYS_LOSE),
      `attack lose p=${p}`
    );
  }

  // Same board layout except canCastle differs -> MUST NOT trigger 3-fold repetition.
  const noCastlePieces = [
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    new Rook({ position: [0, 5], side: Side.WHITE, canCastle: false }),
    new Rook({ position: [4, 2], side: Side.BLACK, canCastle: false })
  ];
  const withCastlePieces = [
    new King({ position: [2, 7], side: Side.WHITE, canCastle: true }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    new Rook({ position: [0, 5], side: Side.WHITE, canCastle: false }),
    new Rook({ position: [4, 2], side: Side.BLACK, canCastle: false })
  ];
  const noCastleKey = computePositionKey(createBoardWithPieces(noCastlePieces).getRows(), null, Side.WHITE);
  const castleTestBoard = createBoardWithPieces(withCastlePieces, {
    sideToMove: Side.WHITE,
    positionHistory: { [noCastleKey]: 2 }
  });
  const sCastleNext = fromBoard(castleTestBoard)
    .applyAction({ src: [0, 5], dst: [0, 4], type: MoveType.MOVE })
    .applyAction({ src: [4, 2], dst: [4, 3], type: MoveType.MOVE })
    .applyAction({ src: [0, 4], dst: [0, 5], type: MoveType.MOVE })
    .applyAction({ src: [4, 3], dst: [4, 2], type: MoveType.MOVE });
  assert.equals(sCastleNext.gameStatus, GameStatus.IN_PROGRESS, 'canCastle mismatch must not draw');

  // Same board layout except sideToMove differs -> MUST NOT trigger 3-fold repetition.
  const wrongSideKey = computePositionKey(createBoardWithPieces(noCastlePieces).getRows(), null, Side.BLACK);
  const sideTestBoard = createBoardWithPieces(noCastlePieces, {
    sideToMove: Side.WHITE,
    positionHistory: { [wrongSideKey]: 2 }
  });
  const sSideNext = fromBoard(sideTestBoard)
    .applyAction({ src: [0, 5], dst: [0, 4], type: MoveType.MOVE })
    .applyAction({ src: [4, 2], dst: [4, 3], type: MoveType.MOVE })
    .applyAction({ src: [0, 4], dst: [0, 5], type: MoveType.MOVE })
    .applyAction({ src: [4, 3], dst: [4, 2], type: MoveType.MOVE });
  assert.equals(sSideNext.gameStatus, GameStatus.IN_PROGRESS, 'sideToMove mismatch must not draw');

  // Same board layout except enPassant differs -> MUST NOT trigger 3-fold repetition.
  const epPawn = new Pawn({ position: [2, 3], side: Side.BLACK });
  const postDoubleBase = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    epPawn
  ], { sideToMove: Side.WHITE, enPassant: epPawn });
  const withoutEpKey = computePositionKey(postDoubleBase.getRows(), null, Side.WHITE);
  const beforeDoubleNoEp = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    new Pawn({ position: [2, 1], side: Side.BLACK })
  ], { sideToMove: Side.BLACK, positionHistory: { [withoutEpKey]: 2 } });
  const sDoubleNoDraw = fromBoard(beforeDoubleNoEp)
    .applyAction({ src: [2, 1], dst: [2, 3], type: MoveType.MOVE });
  assert.equals(sDoubleNoDraw.gameStatus, GameStatus.IN_PROGRESS, 'enPassant mismatch must not draw');

  // Same board layout WITH matching enPassant -> double-step into seeded ep key DOES trigger draw.
  const withEpKey = computePositionKey(postDoubleBase.getRows(), epPawn, Side.WHITE);
  const beforeDouble = createBoardWithPieces([
    new King({ position: [2, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [2, 0], side: Side.BLACK, canCastle: false }),
    new Pawn({ position: [2, 1], side: Side.BLACK })
  ], { sideToMove: Side.BLACK, positionHistory: { [withEpKey]: 2 } });
  const sDouble = fromBoard(beforeDouble)
    .applyAction({ src: [2, 1], dst: [2, 3], type: MoveType.MOVE });
  assert.equals(sDouble.gameStatus, GameStatus.DRAW, 'matching ep repetition must draw');
});

addTest('SearchBoard: 40-ply DRAW_HALFMOVE_LIMIT draw and resets', () => {
  const board = createBoardWithPieces([
    new King({ position: [0, 7], side: Side.WHITE, canCastle: false }),
    new King({ position: [4, 0], side: Side.BLACK, canCastle: false }),
    new Rook({ position: [0, 5], side: Side.WHITE, canCastle: false }),
    new Rook({ position: [4, 2], side: Side.BLACK, canCastle: false }),
    new Pawn({ position: [2, 6], side: Side.WHITE })
  ], { sideToMove: Side.WHITE, halfMoveClock: DRAW_HALFMOVE_LIMIT - 2 });

  const wQuiet = { src: [0, 5], dst: [1, 5], type: MoveType.MOVE };
  const bQuiet = { src: [4, 2], dst: [3, 2], type: MoveType.MOVE };
  const wPawn = { src: [2, 6], dst: [2, 5], type: MoveType.MOVE };

  const c39 = board.makeMove(wQuiet.src, wQuiet.dst);
  const s39 = fromBoard(board).applyAction(wQuiet);
  assertParity(c39, s39, 'ply 39');
  assert.equals(s39.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(s39.halfMoveClock, 39);

  const c40 = c39.makeMove(bQuiet.src, bQuiet.dst);
  const s40 = s39.applyAction(bQuiet);
  assertParity(c40, s40, 'ply 40');
  assert.equals(s40.gameStatus, GameStatus.DRAW);
  assert.equals(s40.halfMoveClock, DRAW_HALFMOVE_LIMIT);

  // Pawn move resets halfMoveClock to 0.
  const cReset = board.makeMove(wPawn.src, wPawn.dst);
  const sReset = fromBoard(board).applyAction(wPawn);
  assertParity(cReset, sReset, 'pawn move resets clock');
  assert.equals(sReset.halfMoveClock, 0);
});

addTest('SearchBoard: randomized differential test (>= 100 games) matches core/board.mjs 100%', () => {
  const NUM_GAMES = 100;
  const MAX_PLIES = 200;
  const rng = makeRng(0x504F5745);
  let totalPlies = 0;
  const moveTypeCounts = {};

  for (let g = 0; g < NUM_GAMES; g++) {
    let cb = new Board();
    let sb = fromBoard(cb);
    assertParity(cb, sb, `game ${g} start`);

    for (let ply = 0; ply < MAX_PLIES; ply++) {
      if (cb.gameStatus !== GameStatus.IN_PROGRESS) {
        break;
      }

      const side = cb.sideToMove;
      const actions = genActions(cb, side);
      if (actions.length === 0) {
        break;
      }

      const action = actions[Math.floor(rng() * actions.length)];
      moveTypeCounts[action.type] = (moveTypeCounts[action.type] || 0) + 1;

      const outcome = (
        action.type === MoveType.ATTACK ||
        action.type === MoveType.EN_PASSANT_ATTACK ||
        action.type === MoveType.PROMOTION_ATTACK
      )
        ? (rng() < 0.5 ? EngineOutcome.ALWAYS_WIN : EngineOutcome.ALWAYS_LOSE)
        : EngineOutcome.NONE;

      let cNext = cb.makeMove(action.src, action.dst, outcome);
      let sNext;
      if (cNext.pendingPromotion) {
        const promoType = rng() < 0.5 ? PieceType.ROOK : PieceType.KNIGHT;
        // Exercise both 1-step applyAction(..., promoType) and 2-step setPromotion().
        if (rng() < 0.5) {
          sNext = sb.applyAction(action, outcome, promoType);
        } else {
          sNext = sb.applyAction(action, outcome);
          assertParity(cNext, sNext, `game ${g} ply ${ply} pendingPromo ${action.type}`);
          sNext = sNext.setPromotion(promoType);
        }
        cNext = cNext.setPromotion(promoType);
      } else {
        sNext = sb.applyAction(action, outcome);
      }

      cb = cNext;
      sb = sNext;
      totalPlies++;
      assertParity(cb, sb, `game ${g} ply ${ply} ${action.type} ${outcome}`);
    }
  }

  utils.log(
    `[diff-test] verified ${NUM_GAMES} games, ${totalPlies} plies; moveTypes=${JSON.stringify(moveTypeCounts)}`
  );
  assert.equals(totalPlies >= 1000, true, `expected >= 1000 plies, got ${totalPlies}`);
});

addTest('SearchBoard._hasRepRisk tracks active 2-fold risk and clears on irreversible moves', () => {
  // 1. Fresh starting board has no repetition risk.
  const startSb = fromBoard(new Board());
  assert.equals(startSb._hasRepRisk, false);

  // 2. Active 2-fold matching root piece count and pawn layout sets _hasRepRisk = true.
  const basePieces = [
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 6], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ];
  const baseBoard = createBoardWithPieces(basePieces, { sideToMove: Side.WHITE });
  const shiftedBoard = baseBoard.makeMove([0, 5], [1, 5]);
  const shiftedKey = computePositionKey(
    shiftedBoard.getRows(), shiftedBoard.enPassant, shiftedBoard.sideToMove);
  const currentKey = computePositionKey(
    baseBoard.getRows(), baseBoard.enPassant, baseBoard.sideToMove);
  const activeTwofoldBoard = baseBoard.copy({
    positionHistory: { [currentKey]: 1, [shiftedKey]: 2 },
  });
  assert.equals(fromBoard(activeTwofoldBoard)._hasRepRisk, true);

  // 3. Stale 2-fold from before a capture (different piece count) must NOT trigger _hasRepRisk.
  const preCaptureBoard = createBoardWithPieces([
    ...basePieces,
    new Pawn({ side: Side.BLACK, position: [4, 2], power: 0 }),
  ], { sideToMove: Side.WHITE });
  const preCaptureKey = computePositionKey(
    preCaptureBoard.getRows(), preCaptureBoard.enPassant, preCaptureBoard.sideToMove);
  const staleCaptureBoard = baseBoard.copy({
    positionHistory: { [currentKey]: 1, [preCaptureKey]: 2 },
  });
  assert.equals(fromBoard(staleCaptureBoard)._hasRepRisk, false);

  // 4. Stale 2-fold from before a pawn move (same piece count, different pawn square) must NOT trigger.
  const prePawnBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 5], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.WHITE });
  const prePawnKey = computePositionKey(
    prePawnBoard.getRows(), prePawnBoard.enPassant, prePawnBoard.sideToMove);
  const stalePawnBoard = baseBoard.copy({
    positionHistory: { [currentKey]: 1, [prePawnKey]: 2 },
  });
  assert.equals(fromBoard(stalePawnBoard)._hasRepRisk, false);

  // 5. Repetition transitions during search: quiet cycle sets & preserves, irreversible resets.
  let sb = fromBoard(baseBoard);
  assert.equals(sb._hasRepRisk, false);
  // White R (0,5)->(1,5), Black K (2,0)->(3,0), White R (1,5)->(0,5), Black K (3,0)->(2,0) => count 2!
  sb = sb.applyAction({ src: [0, 5], dst: [1, 5], type: MoveType.MOVE });
  assert.equals(sb._hasRepRisk, false);
  sb = sb.applyAction({ src: [2, 0], dst: [3, 0], type: MoveType.MOVE });
  sb = sb.applyAction({ src: [1, 5], dst: [0, 5], type: MoveType.MOVE });
  sb = sb.applyAction({ src: [3, 0], dst: [2, 0], type: MoveType.MOVE });
  assert.equals(sb._hasRepRisk, true, 'repeating root position to count 2 sets _hasRepRisk');

  // Quiet reversible move preserves _hasRepRisk.
  const afterQuiet = sb.applyAction({ src: [2, 7], dst: [3, 7], type: MoveType.MOVE });
  assert.equals(afterQuiet._hasRepRisk, true, 'quiet reversible move preserves _hasRepRisk');

  // Irreversible pawn push clears _hasRepRisk.
  const afterPawnPush = sb.applyAction({ src: [1, 6], dst: [1, 4], type: MoveType.MOVE });
  assert.equals(afterPawnPush._hasRepRisk, false, 'pawn move clears _hasRepRisk');

  // Irreversible sacrifice clears _hasRepRisk.
  const afterSac = sb.applyAction({ src: [0, 5], dst: [1, 6], type: MoveType.SACRIFICE });
  assert.equals(afterSac._hasRepRisk, false, 'sacrifice clears _hasRepRisk');

  // Irreversible capture clears _hasRepRisk.
  const capBase = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Rook({ side: Side.BLACK, position: [0, 2], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.WHITE });
  const capAlt = capBase.makeMove([2, 7], [3, 7]);
  const capRiskBoard = capBase.copy({
    positionHistory: {
      [computePositionKey(capBase.getRows(), capBase.enPassant, capBase.sideToMove)]: 1,
      [computePositionKey(capAlt.getRows(), capAlt.enPassant, capAlt.sideToMove)]: 2,
    },
  });
  const capRiskSb = fromBoard(capRiskBoard);
  assert.equals(capRiskSb._hasRepRisk, true);
  const afterCapture = capRiskSb.applyAction(
    { src: [0, 5], dst: [0, 2], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_WIN);
  assert.equals(afterCapture._hasRepRisk, false, 'capture clears _hasRepRisk');
});

addTest('SearchBoard._isSearchRep detects 2-fold cycles back to root or intermediate search nodes', () => {
  const baseBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 6], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.WHITE });

  // Fresh root has _isSearchRep === false.
  const rootSb = fromBoard(baseBoard);
  assert.equals(rootSb._isSearchRep, false);

  // 4-ply cycle returning to root: gameStatus stays IN_PROGRESS (count 2), _isSearchRep === true.
  let sb = rootSb.applyAction({ src: [0, 5], dst: [1, 5], type: MoveType.MOVE });
  assert.equals(sb._isSearchRep, false);
  const ply1Sb = sb;
  sb = sb.applyAction({ src: [2, 0], dst: [3, 0], type: MoveType.MOVE });
  sb = sb.applyAction({ src: [1, 5], dst: [0, 5], type: MoveType.MOVE });
  const cycleToRoot = sb.applyAction({ src: [3, 0], dst: [2, 0], type: MoveType.MOVE });
  assert.equals(cycleToRoot.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(cycleToRoot._isSearchRep, true, '4-ply cycle back to root sets _isSearchRep');
  assert.equals(cycleToRoot._hasRepRisk, true);

  // Non-repeating quiet move from a _isSearchRep node clears _isSearchRep while keeping _hasRepRisk.
  const exitCycle = cycleToRoot.applyAction({ src: [2, 7], dst: [3, 7], type: MoveType.MOVE });
  assert.equals(exitCycle._isSearchRep, false, 'non-repeating move clears _isSearchRep');
  assert.equals(exitCycle._hasRepRisk, true, 'quiet move keeps _hasRepRisk');

  // Irreversible pawn push from a _isSearchRep node clears both flags.
  const irrevExit = cycleToRoot.applyAction({ src: [1, 6], dst: [1, 4], type: MoveType.MOVE });
  assert.equals(irrevExit._isSearchRep, false);
  assert.equals(irrevExit._hasRepRisk, false);

  // 4-ply cycle returning to intermediate search node (ply 1 -> ply 5).
  let mid = ply1Sb.applyAction({ src: [2, 0], dst: [3, 0], type: MoveType.MOVE });
  mid = mid.applyAction({ src: [1, 5], dst: [2, 5], type: MoveType.MOVE });
  mid = mid.applyAction({ src: [3, 0], dst: [2, 0], type: MoveType.MOVE });
  const cycleToPly1 = mid.applyAction({ src: [2, 5], dst: [1, 5], type: MoveType.MOVE });
  assert.equals(cycleToPly1.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(cycleToPly1._isSearchRep, true, '4-ply cycle back to ply 1 sets _isSearchRep');
});

addTest('SearchBoard: exact parity when pawn sacrifices ally Rook onto promotion rank', () => {
  for (const pawnPower of [-2, 2]) {
    const board = createBoardWithPieces([
      new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
      new Pawn({ side: Side.WHITE, position: [1, 1], power: pawnPower }),
      new Rook({ side: Side.WHITE, position: [0, 0], power: 2, canCastle: true }),
      new King({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: false }),
    ], { sideToMove: Side.WHITE, halfMoveClock: 7 });

    const sb = fromBoard(board);
    const action = { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION };
    assert.equals(sb.getPieceAt(1, 1).computeMoveType(sb, 0, 0), MoveType.PROMOTION);

    const cPending = board.makeMove([1, 1], [0, 0]);
    const sPending = sb.applyAction(action);
    assertParity(cPending, sPending, `pawnPower=${pawnPower} pending`);

    for (const promoType of [PieceType.ROOK, PieceType.KNIGHT]) {
      const cPromoted = cPending.setPromotion(promoType);
      const sTwoStep = sPending.setPromotion(promoType);
      const sOneStep = sb.applyAction(action, EngineOutcome.NONE, promoType);
      assertParity(cPromoted, sTwoStep, `pawnPower=${pawnPower} 2-step ${promoType}`);
      assertParity(cPromoted, sOneStep, `pawnPower=${pawnPower} 1-step ${promoType}`);
      assert.equals(sOneStep.getPieceAt(0, 0).power, 0);
      assert.equals(sOneStep.getPieceAt(0, 0).canCastle, false);
    }
  }
});
