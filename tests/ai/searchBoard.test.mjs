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
import {SearchBoard, MutableSearchBoard, fromBoard} from '../../ai/searchBoard.mjs';
import {MOVE_TYPE_CODE} from '../../ai/transpositionTable.mjs';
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

const assertBoardStateParity = (sb, mb, context = '') => {
  const prefix = context ? `[${context}] ` : '';
  assert.equals(mb._h1, sb._h1, `${prefix}_h1`);
  assert.equals(mb._h2, sb._h2, `${prefix}_h2`);
  assert.equals(mb.gameStatus, sb.gameStatus, `${prefix}gameStatus`);
  assert.equals(mb.sideToMove, sb.sideToMove, `${prefix}sideToMove`);
  assert.equals(mb._stmBit, sb.sideToMove === Side.BLACK ? 1 : 0, `${prefix}_stmBit`);
  assert.equals(mb.halfMoveClock, sb.halfMoveClock, `${prefix}halfMoveClock`);
  assert.equals(mb._hasRepRisk, sb._hasRepRisk, `${prefix}_hasRepRisk`);
  assert.equals(mb._isSearchRep, sb._isSearchRep, `${prefix}_isSearchRep`);
  if (sb.enPassant === null) {
    assert.equals(mb.enPassant, null, `${prefix}enPassant should be null`);
  } else {
    assert.notNull(mb.enPassant, `${prefix}enPassant should be non-null`);
    assert.equals(mb.enPassant.x, sb.enPassant.x, `${prefix}enPassant.x`);
    assert.equals(mb.enPassant.y, sb.enPassant.y, `${prefix}enPassant.y`);
    assert.equals(mb.enPassant.side, sb.enPassant.side, `${prefix}enPassant.side`);
    assert.equals(mb.enPassant.type, sb.enPassant.type, `${prefix}enPassant.type`);
    assert.equals(mb.enPassant.power, sb.enPassant.power, `${prefix}enPassant.power`);
  }
  const sRows = sb.getRows();
  const mRows = mb.getRows();
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 5; x++) {
      const sp = sRows[y][x];
      const mp = mRows[y][x];
      if (sp === null) {
        assert.equals(mp, null, `${prefix}cell (${x},${y}) null`);
      } else {
        assert.notNull(mp, `${prefix}cell (${x},${y}) non-null`);
        assert.equals(mp.type, sp.type, `${prefix}(${x},${y}).type`);
        assert.equals(mp.side, sp.side, `${prefix}(${x},${y}).side`);
        assert.equals(mp.power, sp.power, `${prefix}(${x},${y}).power`);
        assert.equals(mp.x, sp.x, `${prefix}(${x},${y}).x`);
        assert.equals(mp.y, sp.y, `${prefix}(${x},${y}).y`);
        assert.equals(Boolean(mp.canCastle), Boolean(sp.canCastle), `${prefix}(${x},${y}).canCastle`);
      }
    }
  }
};

addTest('MutableSearchBoard: exact make/unmake parity across all 7 move types and repetition flags', () => {
  const mb = new MutableSearchBoard();
  const checkMove = (board, action, outcome = EngineOutcome.NONE, promo = null, label = '') => {
    const sb0 = fromBoard(board);
    assert.equals(mb.loadFromBoard(board), true, `${label} loadFromBoard`);
    assertBoardStateParity(sb0, mb, `${label} loaded`);
    const sb1 = sb0.applyAction(action, outcome, promo);
    mb.makeMoveCoords(
      action.src[0], action.src[1], action.dst[0], action.dst[1],
      MOVE_TYPE_CODE[action.type], outcome, promo
    );
    assertBoardStateParity(sb1, mb, `${label} after make`);
    mb.unmakeMove();
    assertBoardStateParity(sb0, mb, `${label} after unmake`);
    assert.equals(mb._ply, 0, `${label} ply restored`);
    assert.equals(mb._histLen, 0, `${label} histLen restored`);
  };

  // MOVE: quiet, single pawn push, double pawn push (enPassant)
  const start = new Board();
  checkMove(start, { src: [0, 6], dst: [0, 5], type: MoveType.MOVE }, EngineOutcome.NONE, null, 'single pawn');
  checkMove(start, { src: [0, 6], dst: [0, 4], type: MoveType.MOVE }, EngineOutcome.NONE, null, 'double pawn');
  checkMove(createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]), { src: [0, 5], dst: [1, 5], type: MoveType.MOVE }, EngineOutcome.NONE, null, 'quiet rook');

  // CASTLE: White & Black, queenside & kingside
  const castleW = createBoardWithPieces([
    new Rook({ side: Side.WHITE, position: [0, 7], power: 0, canCastle: true }),
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: true }),
    new Rook({ side: Side.WHITE, position: [4, 7], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
  ]);
  checkMove(castleW, { src: [2, 7], dst: [0, 7], type: MoveType.CASTLE }, EngineOutcome.NONE, null, 'W queenside');
  checkMove(castleW, { src: [2, 7], dst: [4, 7], type: MoveType.CASTLE }, EngineOutcome.NONE, null, 'W kingside');
  const castleB = createBoardWithPieces([
    new Rook({ side: Side.BLACK, position: [0, 0], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
    new Rook({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: true }),
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
  ], { sideToMove: Side.BLACK });
  checkMove(castleB, { src: [2, 0], dst: [0, 0], type: MoveType.CASTLE }, EngineOutcome.NONE, null, 'B queenside');
  checkMove(castleB, { src: [2, 0], dst: [4, 0], type: MoveType.CASTLE }, EngineOutcome.NONE, null, 'B kingside');

  // SACRIFICE: keeps srcPiece.type with computeSacrificePower
  const sacBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Knight({ side: Side.WHITE, position: [1, 5], power: 1, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [3, 5], power: -1, canCastle: true }),
    new Pawn({ side: Side.WHITE, position: [2, 5], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  checkMove(sacBoard, { src: [3, 5], dst: [1, 5], type: MoveType.SACRIFICE }, EngineOutcome.NONE, null, 'sac R->N');
  checkMove(sacBoard, { src: [3, 5], dst: [2, 5], type: MoveType.SACRIFICE }, EngineOutcome.NONE, null, 'sac R->P');

  // ATTACK: win, lose, king capture, defender loses canCastle
  const atkBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: true }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 1, canCastle: true }),
    new Rook({ side: Side.BLACK, position: [0, 1], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
  ]);
  checkMove(atkBoard, { src: [0, 5], dst: [0, 1], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_WIN, null, 'atk win');
  checkMove(atkBoard, { src: [0, 5], dst: [0, 1], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'atk lose');
  const kingAtkBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [2, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  checkMove(kingAtkBoard, { src: [2, 5], dst: [2, 0], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_WIN, null, 'atk king win');
  checkMove(kingAtkBoard, { src: [2, 5], dst: [2, 0], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'atk king lose');

  // EN_PASSANT_ATTACK: win & lose
  const epPawn = new Pawn({ side: Side.BLACK, position: [1, 3], power: 0 });
  const epBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 3], power: 0 }),
    epPawn,
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { enPassant: epPawn, sideToMove: Side.WHITE });
  checkMove(epBoard, { src: [0, 3], dst: [1, 2], type: MoveType.EN_PASSANT_ATTACK }, EngineOutcome.ALWAYS_WIN, null, 'ep win');
  checkMove(epBoard, { src: [0, 3], dst: [1, 2], type: MoveType.EN_PASSANT_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'ep lose');

  // PROMOTION: 1-step & 2-step double-push preserving enPassant
  const promoBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 1], power: 2 }),
    new Pawn({ side: Side.WHITE, position: [1, 2], power: -1 }),
    new King({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: false }),
  ]);
  checkMove(promoBoard, { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.ROOK, 'promo1 R');
  checkMove(promoBoard, { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.KNIGHT, 'promo1 N');
  checkMove(promoBoard, { src: [1, 2], dst: [1, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.ROOK, 'promo2 R');
  checkMove(promoBoard, { src: [1, 2], dst: [1, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.KNIGHT, 'promo2 N');

  // PROMOTION via sacrificing a friendly Rook onto the promotion rank (white & black, R/N/null pending)
  const promoSacW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 1], power: 2 }),
    new Rook({ side: Side.WHITE, position: [0, 0], power: 2, canCastle: true }),
    new King({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: false }),
  ]);
  checkMove(promoSacW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.ROOK, 'promoSac W R');
  checkMove(promoSacW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.KNIGHT, 'promoSac W N');
  checkMove(promoSacW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, null, 'promoSac W null');
  const promoSacB = createBoardWithPieces([
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.BLACK, position: [1, 6], power: -2 }),
    new Rook({ side: Side.BLACK, position: [0, 7], power: 2, canCastle: true }),
    new King({ side: Side.WHITE, position: [4, 7], power: 0, canCastle: false }),
  ], { sideToMove: Side.BLACK });
  checkMove(promoSacB, { src: [1, 6], dst: [0, 7], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.ROOK, 'promoSac B R');
  checkMove(promoSacB, { src: [1, 6], dst: [0, 7], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.KNIGHT, 'promoSac B N');
  checkMove(promoSacB, { src: [1, 6], dst: [0, 7], type: MoveType.PROMOTION }, EngineOutcome.NONE, null, 'promoSac B null');

  // PROMOTION_ATTACK: win R/N, win vs King, lose vs non-Pawn, lose vs Pawn (promoType=null & R/N)
  const promoAtkBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 1], power: 1 }),
    new Rook({ side: Side.BLACK, position: [0, 0], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
    new Pawn({ side: Side.BLACK, position: [3, 0], power: 0 }),
    new Pawn({ side: Side.WHITE, position: [4, 1], power: 0 }),
  ]);
  checkMove(promoAtkBoard, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, PieceType.ROOK, 'pa win R');
  checkMove(promoAtkBoard, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT, 'pa win N');
  checkMove(promoAtkBoard, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'pa lose rook');
  checkMove(promoAtkBoard, { src: [1, 1], dst: [2, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, PieceType.ROOK, 'pa win king');
  checkMove(promoAtkBoard, { src: [1, 1], dst: [2, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'pa lose king');
  checkMove(promoAtkBoard, { src: [4, 1], dst: [3, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, PieceType.ROOK, 'pa lose pawn R');
  checkMove(promoAtkBoard, { src: [4, 1], dst: [3, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, 'pa lose pawn null');

  // Stale 2-fold filtering in loadFromBoard & 40-ply draw
  const base = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 6], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { halfMoveClock: DRAW_HALFMOVE_LIMIT - 1 });
  const preCap = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 6], power: 0 }),
    new Pawn({ side: Side.BLACK, position: [4, 2], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  const staleB = base.copy({
    positionHistory: {
      [computePositionKey(base.getRows(), base.enPassant, base.sideToMove)]: 1,
      [computePositionKey(preCap.getRows(), preCap.enPassant, preCap.sideToMove)]: 2,
    },
  });
  checkMove(staleB, { src: [0, 5], dst: [1, 5], type: MoveType.MOVE }, EngineOutcome.NONE, null, '40-ply draw + stale 2-fold');
});

addTest('MutableSearchBoard: randomized recursive make/unmake differential fuzz (>= 50 trees, >= 1500 plies)', () => {
  let seed = 0x51a7beef;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const mb = new MutableSearchBoard();
  let totalPlies = 0;

  const explore = (sb, depth, ctx) => {
    if (depth === 0 || sb.gameStatus !== GameStatus.IN_PROGRESS || sb.pendingPromotion) {
      return;
    }
    const actions = genActions(sb, sb.sideToMove);
    if (actions.length === 0) {
      return;
    }
    const branchCount = Math.min(actions.length, depth >= 3 ? 2 : 3);
    for (let i = 0; i < branchCount; i++) {
      const action = actions[Math.floor(rng() * actions.length)];
      const isStochastic = action.type === MoveType.ATTACK ||
        action.type === MoveType.EN_PASSANT_ATTACK ||
        action.type === MoveType.PROMOTION_ATTACK;
      const isPromo = action.type === MoveType.PROMOTION ||
        action.type === MoveType.PROMOTION_ATTACK;
      const outcome = isStochastic
        ? (rng() < 0.5 ? EngineOutcome.ALWAYS_WIN : EngineOutcome.ALWAYS_LOSE)
        : EngineOutcome.NONE;
      const promo = isPromo
        ? (action.type === MoveType.PROMOTION_ATTACK && outcome === EngineOutcome.ALWAYS_LOSE
          ? null
          : (rng() < 0.5 ? PieceType.ROOK : PieceType.KNIGHT))
        : null;

      const sbNext = sb.applyAction(action, outcome, promo);
      mb.makeMoveCoords(
        action.src[0], action.src[1], action.dst[0], action.dst[1],
        MOVE_TYPE_CODE[action.type], outcome, promo
      );
      totalPlies++;
      assertBoardStateParity(sbNext, mb, `${ctx} d${depth} ${action.type}`);
      explore(sbNext, depth - 1, `${ctx}>${i}`);
      mb.unmakeMove();
      assertBoardStateParity(sb, mb, `${ctx} d${depth} unmake ${action.type}`);
    }
  };

  for (let t = 0; t < 60; t++) {
    let root = new Board();
    // Play a few random opening plies so trees span opening, midgame, tactics, and repetition cycles.
    const warmupPlies = Math.floor(rng() * 14);
    for (let w = 0; w < warmupPlies && root.gameStatus === GameStatus.IN_PROGRESS; w++) {
      const acts = genActions(root, root.sideToMove);
      if (acts.length === 0) break;
      const a = acts[Math.floor(rng() * acts.length)];
      const out = (a.type === MoveType.ATTACK || a.type === MoveType.EN_PASSANT_ATTACK || a.type === MoveType.PROMOTION_ATTACK)
        ? (rng() < 0.5 ? EngineOutcome.ALWAYS_WIN : EngineOutcome.ALWAYS_LOSE)
        : EngineOutcome.NONE;
      let nxt = root.makeMove(a.src, a.dst, out);
      if (nxt.pendingPromotion) {
        nxt = nxt.setPromotion(rng() < 0.5 ? PieceType.ROOK : PieceType.KNIGHT);
      }
      root = nxt;
    }
    if (root.gameStatus !== GameStatus.IN_PROGRESS || root.pendingPromotion) {
      continue;
    }
    const sbRoot = fromBoard(root);
    assert.equals(mb.loadFromBoard(root), true);
    assertBoardStateParity(sbRoot, mb, `tree-${t} root`);
    explore(sbRoot, 4, `tree-${t}`);
    assert.equals(mb._ply, 0, `tree-${t} ply=0`);
    assert.equals(mb._histLen, 0, `tree-${t} histLen=0`);
  }

  utils.log(`[mutable-fuzz] verified ${totalPlies} recursive make/unmake plies`);
  assert.equals(totalPlies >= 1500, true, `expected >= 1500 plies, got ${totalPlies}`);
});

addTest('MutableSearchBoard._finishTurn: halfMoveClock bounds cycle scan and skips pre-reset entries', () => {
  const mb = new MutableSearchBoard();
  const baseBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ]);

  // 1a. Irreversible move (ply 1) sets halfMoveClock=0, hLen=1.
  // Inject a stale pre-reset matching hash at root history with count=2.
  // At ply 2 (reversible), hmc=0 === hLen-1 < hLen, so root history MUST be skipped.
  const bAfterPawn = baseBoard.makeMove([4, 6], [4, 5]);
  const bAfterRook = bAfterPawn.makeMove([2, 0], [1, 0]);
  const staleKey = computePositionKey(bAfterRook.getRows(), bAfterRook.enPassant, bAfterRook.sideToMove);
  const rootWithStale = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ], { positionHistory: { [staleKey]: 2 } });

  assert.equals(mb.loadFromBoard(rootWithStale), true);
  // Ply 1: irreversible pawn push -> hmc=0, hLen=1
  mb.makeMoveCoords(4, 6, 4, 5, MOVE_TYPE_CODE[MoveType.MOVE]);
  assert.equals(mb.halfMoveClock, 0);
  assert.equals(mb._histLen, 1);
  // Ply 2: reversible black king move to bAfterRook -> hmc=0 === hLen-1 < hLen (root skipped!)
  mb.makeQuietMove(2, 0, 1, 0);
  assert.equals(mb.halfMoveClock, 1);
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS, 'stale root history must not trigger draw when hmc === hLen - 1');
  assert.equals(mb._hasRepRisk, false, 'stale root history must not set _hasRepRisk when hmc === hLen - 1');
  assert.equals(mb._isSearchRep, false, 'stale root history must not set _isSearchRep when hmc === hLen - 1');
  mb.unmakeQuietMove();
  assert.equals(mb._histLen, 1);
  mb.unmakeMove();
  assert.equals(mb._histLen, 0);

  // 1b. Direct search-history scan bound: hLen=4, hmc=2 -> nextHalfMove=3 -> minIdx=1.
  // Inject a matching hash at index 0 (distance 4 > nextHalfMove=3, pre-reset).
  assert.equals(mb.loadFromBoard(baseBoard), true);
  mb.makeQuietMove(4, 6, 4, 5); // ply 1 (idx 0): W pawn push (irreversible -> hmc=0)
  mb.makeQuietMove(2, 0, 1, 0); // ply 2 (idx 1): B king (hmc=1)
  mb.makeQuietMove(0, 5, 1, 5); // ply 3 (idx 2): W rook (hmc=2)
  mb.makeQuietMove(1, 0, 2, 0); // ply 4 (idx 3): B king (hmc=3)
  // Remember repHash of ply 5 (W rook 1,5->0,5, which matches ply 1 at idx 0!).
  mb.makeQuietMove(1, 5, 0, 5);
  const targetH1 = mb._histH1[mb._histLen - 1];
  const targetH2 = mb._histH2[mb._histLen - 1];
  mb.unmakeQuietMove();
  // Now at ply 4 (hLen=4): overwrite idx 0 (pre-reset) with targetH1/targetH2 count=2,
  // and clamp halfMoveClock to 2 (so nextHalfMove=3, minIdx=4-3=1 -> idx 0 is OUT of bounds!).
  mb._histH1[0] = targetH1;
  mb._histH2[0] = targetH2;
  mb._histCount[0] = 2;
  mb.halfMoveClock = 2;
  mb.makeQuietMove(1, 5, 0, 5);
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS, 'pre-reset idx 0 must not be scanned when nextHalfMove=3, hLen=4');
  assert.equals(mb._hasRepRisk, false, 'pre-reset idx 0 must not set _hasRepRisk');
  assert.equals(mb._isSearchRep, false, 'pre-reset idx 0 must not set _isSearchRep');
  mb.unmakeQuietMove();

  // Control: with halfMoveClock=3 (nextHalfMove=4, minIdx=0), idx 0 IS within bounds and triggers DRAW.
  mb.halfMoveClock = 3;
  mb.makeQuietMove(1, 5, 0, 5);
  assert.equals(mb.gameStatus, GameStatus.DRAW, 'idx 0 must be scanned when nextHalfMove=4, hLen=4');
  assert.equals(mb._hasRepRisk, true, 'idx 0 match must set _hasRepRisk');
  assert.equals(mb._isSearchRep, true, 'idx 0 match must set _isSearchRep');
});

addTest('MutableSearchBoard._finishTurn: 2-fold and 3-fold cycles within halfMoveClock still detect draw and _hasRepRisk', () => {
  const mb = new MutableSearchBoard();
  const baseBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ]);

  // Cycle back to ply 1 (AFTER irreversible pawn push, so hmc < hLen the entire time!).
  assert.equals(mb.loadFromBoard(baseBoard), true);
  mb.makeQuietMove(4, 6, 4, 5); // ply 1 (idx 0): irreversible pawn push -> hmc=0, hLen=1
  assert.equals(mb._hasRepRisk, false);
  assert.equals(mb._isSearchRep, false);

  // First 4-ply cycle returning to ply 1 (hmc=3, hLen=4 -> hmc === hLen - 1!).
  mb.makeQuietMove(2, 0, 1, 0); // ply 2 (hmc=1)
  mb.makeQuietMove(0, 5, 1, 5); // ply 3 (hmc=2)
  mb.makeQuietMove(1, 0, 2, 0); // ply 4 (hmc=3)
  mb.makeQuietMove(1, 5, 0, 5); // ply 5 == ply 1 (hmc=4, hLen=5 -> count 2!)
  assert.equals(mb.halfMoveClock, 4);
  assert.equals(mb._histLen, 5);
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS, '2-fold is not yet draw');
  assert.equals(mb._hasRepRisk, true, '2-fold cycle within halfMoveClock sets _hasRepRisk');
  assert.equals(mb._isSearchRep, true, '2-fold cycle within halfMoveClock sets _isSearchRep');

  // Non-repeating move keeps _hasRepRisk, clears _isSearchRep.
  mb.makeQuietMove(2, 0, 3, 0); // ply 6 (hmc=5, new position!)
  assert.equals(mb._hasRepRisk, true);
  assert.equals(mb._isSearchRep, false);
  mb.unmakeQuietMove();

  // Complete second cycle returning to ply 1 (count 3 -> DRAW!).
  mb.makeQuietMove(2, 0, 1, 0); // ply 6 (hmc=5, repeats ply 2)
  mb.makeQuietMove(0, 5, 1, 5); // ply 7 (hmc=6, repeats ply 3)
  mb.makeQuietMove(1, 0, 2, 0); // ply 8 (hmc=7, repeats ply 4)
  mb.makeQuietMove(1, 5, 0, 5); // ply 9 == ply 1 (hmc=8, count 3!)
  assert.equals(mb.gameStatus, GameStatus.DRAW, '3-fold cycle within halfMoveClock triggers DRAW');
  assert.equals(mb._hasRepRisk, true);
  assert.equals(mb._isSearchRep, true);

  // Unmake all 9 plies and verify clean restoration.
  for (let i = 0; i < 9; i++) {
    mb.unmakeQuietMove();
  }
  assert.equals(mb._ply, 0);
  assert.equals(mb._histLen, 0);
  assert.equals(mb.halfMoveClock, 0);
  assert.equals(mb._hasRepRisk, false);
  assert.equals(mb._isSearchRep, false);
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS);
});

addTest('MutableSearchBoard._finishTurn: root-history boundary at halfMoveClock === hLen vs halfMoveClock === hLen - 1', () => {
  const mb = new MutableSearchBoard();
  const baseBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ]);
  const rootKey = computePositionKey(baseBoard.getRows(), baseBoard.enPassant, baseBoard.sideToMove);

  // Case A: hmc === hLen (3 === 3) on 4-ply cycle returning to root with count=1 -> count=2 (_hasRepRisk, _isSearchRep).
  const rootCount1 = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ], { positionHistory: { [rootKey]: 1 }, halfMoveClock: 0 });
  assert.equals(mb.loadFromBoard(rootCount1), true);
  mb.makeQuietMove(0, 5, 1, 5); // ply 1 (hmc=1, hLen=1)
  mb.makeQuietMove(2, 0, 1, 0); // ply 2 (hmc=2, hLen=2)
  mb.makeQuietMove(1, 5, 0, 5); // ply 3 (hmc=3, hLen=3 -> hmc === hLen!)
  mb.makeQuietMove(1, 0, 2, 0); // ply 4 == root
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(mb._hasRepRisk, true, 'hmc === hLen checks root history (count 1 -> 2)');
  assert.equals(mb._isSearchRep, true, 'hmc === hLen checks _rootRepH1/_rootRepH2');
  for (let i = 0; i < 4; i++) mb.unmakeQuietMove();

  // Case B: hmc === hLen (3 === 3) on 4-ply cycle returning to root with count=2 -> count=3 (DRAW).
  const rootCount2 = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ], { positionHistory: { [rootKey]: 2 }, halfMoveClock: 0 });
  assert.equals(mb.loadFromBoard(rootCount2), true);
  mb.makeQuietMove(0, 5, 1, 5);
  mb.makeQuietMove(2, 0, 1, 0);
  mb.makeQuietMove(1, 5, 0, 5);
  mb.makeQuietMove(1, 0, 2, 0); // ply 4 == root (hmc was 3 === hLen=3)
  assert.equals(mb.gameStatus, GameStatus.DRAW, 'hmc === hLen detects 3-fold draw from root history');
  assert.equals(mb._hasRepRisk, true);
  assert.equals(mb._isSearchRep, true);
  for (let i = 0; i < 4; i++) mb.unmakeQuietMove();

  // Case C: Exact boundary hmc === hLen - 1 (2 === 3 - 1) MUST skip root history and _rootRepH1/_rootRepH2.
  assert.equals(mb.loadFromBoard(rootCount2), true);
  mb.makeQuietMove(0, 5, 1, 5);
  mb.makeQuietMove(2, 0, 1, 0);
  mb.makeQuietMove(1, 5, 0, 5);
  // Artificially set halfMoveClock to hLen - 1 (= 2) and clear _hasRepRisk (since rootCount2 had 2-fold).
  mb.halfMoveClock = 2;
  mb._hasRepRisk = false;
  mb.makeQuietMove(1, 0, 2, 0); // ply 4 == root, but hmc=2 === hLen-1 < hLen
  assert.equals(mb.gameStatus, GameStatus.IN_PROGRESS, 'hmc === hLen - 1 must skip root history lookup');
  assert.equals(mb._hasRepRisk, false, 'hmc === hLen - 1 must not trigger _hasRepRisk from root history');
  assert.equals(mb._isSearchRep, false, 'hmc === hLen - 1 must not check _rootRepH1/_rootRepH2');
  for (let i = 0; i < 4; i++) mb.unmakeQuietMove();

  // Case D: Exact boundary hmc === hLen (1 === 1) with positionHistory containing ply-2 target at count=2.
  const bP1 = baseBoard.makeMove([0, 5], [1, 5]);
  const bP2 = bP1.makeMove([2, 0], [1, 0]);
  const p2Key = computePositionKey(bP2.getRows(), bP2.enPassant, bP2.sideToMove);
  const rootWithP2 = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [4, 6], power: 0, canCastle: false }),
  ], { positionHistory: { [p2Key]: 2 }, halfMoveClock: 0 });
  assert.equals(mb.loadFromBoard(rootWithP2), true);
  mb.makeQuietMove(0, 5, 1, 5); // ply 1 (hmc=1, hLen=1 -> hmc === hLen!)
  mb.makeQuietMove(2, 0, 1, 0); // ply 2 matches rootWithP2 history (count 2 -> 3 DRAW)
  assert.equals(mb.gameStatus, GameStatus.DRAW, 'hmc === hLen (1 === 1) checks root history');
  assert.equals(mb._hasRepRisk, true);
  assert.equals(mb._isSearchRep, false, 'root history hit that is not root position has _isSearchRep=false');
  mb.unmakeQuietMove();
  mb.unmakeQuietMove();

  // Case E: Non-IN_PROGRESS / pending promo returns without pushing to _hist, and unmake restores _histLen.
  assert.equals(mb.loadFromBoard(baseBoard), true);
  mb.gameStatus = GameStatus.DRAW;
  mb.makeQuietMove(0, 5, 1, 5);
  assert.equals(mb._histLen, 0, 'terminal status must not push to history');
  assert.equals(mb._isSearchRep, false);
  mb.unmakeQuietMove();
  assert.equals(mb._histLen, 0, 'unmake after terminal status keeps _histLen=0');
});

addTest('B71: MutableSearchBoard._stmBit stays strictly synchronized across loadFromBoard, all 7 move types, promoPending, and terminal status', () => {
  const mb = new MutableSearchBoard();
  assert.equals(mb.sideToMove, Side.WHITE, 'constructor sideToMove');
  assert.equals(mb._stmBit, 0, 'constructor _stmBit');

  const assertStm = (expectedSide, ctx) => {
    assert.equals(mb.sideToMove, expectedSide, `${ctx} sideToMove`);
    assert.equals(mb._stmBit, expectedSide === Side.BLACK ? 1 : 0, `${ctx} _stmBit`);
  };

  // loadFromBoard for WHITE and BLACK
  const startW = new Board();
  assert.equals(mb.loadFromBoard(startW), true);
  assertStm(Side.WHITE, 'loadFromBoard WHITE');
  const startB = startW.copy({ sideToMove: Side.BLACK });
  assert.equals(mb.loadFromBoard(startB), true);
  assertStm(Side.BLACK, 'loadFromBoard BLACK');

  const verifyMoveStm = (board, action, outcome, promo, expectFlip, ctx) => {
    const startSide = board.sideToMove;
    const endSide = expectFlip
      ? (startSide === Side.WHITE ? Side.BLACK : Side.WHITE)
      : startSide;
    assert.equals(mb.loadFromBoard(board), true, `${ctx} load`);
    assertStm(startSide, `${ctx} before`);
    mb.makeMoveCoords(
      action.src[0], action.src[1], action.dst[0], action.dst[1],
      MOVE_TYPE_CODE[action.type], outcome, promo
    );
    assertStm(endSide, `${ctx} after make`);
    mb.unmakeMove();
    assertStm(startSide, `${ctx} after unmake`);
  };

  // 1. MOVE (W & B)
  verifyMoveStm(startW, { src: [0, 6], dst: [0, 4], type: MoveType.MOVE }, EngineOutcome.NONE, null, true, 'MOVE W double');
  verifyMoveStm(startB, { src: [0, 1], dst: [0, 3], type: MoveType.MOVE }, EngineOutcome.NONE, null, true, 'MOVE B double');

  // 2. CASTLE (W & B)
  const castleW = createBoardWithPieces([
    new Rook({ side: Side.WHITE, position: [0, 7], power: 0, canCastle: true }),
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  const castleB = createBoardWithPieces([
    new Rook({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: true }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
  ], { sideToMove: Side.BLACK });
  verifyMoveStm(castleW, { src: [2, 7], dst: [0, 7], type: MoveType.CASTLE }, EngineOutcome.NONE, null, true, 'CASTLE W');
  verifyMoveStm(castleB, { src: [2, 0], dst: [4, 0], type: MoveType.CASTLE }, EngineOutcome.NONE, null, true, 'CASTLE B');

  // 3. SACRIFICE (normal & forbidden friendly king)
  const sacW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [2, 5], power: 1, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 5], power: 0 }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  verifyMoveStm(sacW, { src: [2, 5], dst: [0, 5], type: MoveType.SACRIFICE }, EngineOutcome.NONE, null, true, 'SACRIFICE valid');
  verifyMoveStm(sacW, { src: [2, 5], dst: [2, 7], type: MoveType.SACRIFICE }, EngineOutcome.NONE, null, false, 'SACRIFICE king forbidden');

  // 4. ATTACK (normal win/lose + terminal king capture win/lose)
  const atkW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 1, canCastle: false }),
    new Rook({ side: Side.BLACK, position: [0, 1], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  verifyMoveStm(atkW, { src: [0, 5], dst: [0, 1], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_WIN, null, true, 'ATTACK win');
  verifyMoveStm(atkW, { src: [0, 5], dst: [0, 1], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_LOSE, null, true, 'ATTACK lose');
  const atkKingW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [2, 5], power: 1, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ]);
  verifyMoveStm(atkKingW, { src: [2, 5], dst: [2, 0], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_WIN, null, false, 'ATTACK king capture terminal');
  const kingSuicideB = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [2, 1], power: 3, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.BLACK });
  verifyMoveStm(kingSuicideB, { src: [2, 0], dst: [2, 1], type: MoveType.ATTACK }, EngineOutcome.ALWAYS_LOSE, null, false, 'ATTACK king suicide terminal');

  // 5. EN_PASSANT_ATTACK (win & lose)
  const epPawn = new Pawn({ side: Side.BLACK, position: [1, 3], power: 0 });
  const epW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 3], power: 0 }),
    epPawn,
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { enPassant: epPawn, sideToMove: Side.WHITE });
  verifyMoveStm(epW, { src: [0, 3], dst: [1, 2], type: MoveType.EN_PASSANT_ATTACK }, EngineOutcome.ALWAYS_WIN, null, true, 'EP win');
  verifyMoveStm(epW, { src: [0, 3], dst: [1, 2], type: MoveType.EN_PASSANT_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, true, 'EP lose');

  // 6. PROMOTION (resolved flips, promoPending does NOT flip)
  const promoW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 1], power: 0 }),
    new King({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: false }),
  ]);
  verifyMoveStm(promoW, { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.ROOK, true, 'PROMOTION W resolved');
  verifyMoveStm(promoW, { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION }, EngineOutcome.NONE, null, false, 'PROMOTION W pending');
  const promoB = createBoardWithPieces([
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.BLACK, position: [0, 6], power: 0 }),
    new King({ side: Side.WHITE, position: [4, 7], power: 0, canCastle: false }),
  ], { sideToMove: Side.BLACK });
  verifyMoveStm(promoB, { src: [0, 6], dst: [0, 7], type: MoveType.PROMOTION }, EngineOutcome.NONE, PieceType.KNIGHT, true, 'PROMOTION B resolved');
  verifyMoveStm(promoB, { src: [0, 6], dst: [0, 7], type: MoveType.PROMOTION }, EngineOutcome.NONE, null, false, 'PROMOTION B pending');

  // 7. PROMOTION_ATTACK (resolved flips, promoPending does NOT flip, king capture does NOT flip)
  const paW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [1, 1], power: 1 }),
    new Rook({ side: Side.BLACK, position: [0, 0], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
    new Pawn({ side: Side.BLACK, position: [3, 0], power: 0 }),
    new Pawn({ side: Side.WHITE, position: [4, 1], power: 0 }),
  ]);
  verifyMoveStm(paW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, PieceType.ROOK, true, 'PA win resolved');
  verifyMoveStm(paW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, null, false, 'PA win pending');
  verifyMoveStm(paW, { src: [1, 1], dst: [0, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, true, 'PA lose vs rook');
  verifyMoveStm(paW, { src: [1, 1], dst: [2, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_WIN, PieceType.ROOK, false, 'PA win vs king terminal');
  verifyMoveStm(paW, { src: [4, 1], dst: [3, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, null, false, 'PA lose vs pawn pending');
  verifyMoveStm(paW, { src: [4, 1], dst: [3, 0], type: MoveType.PROMOTION_ATTACK }, EngineOutcome.ALWAYS_LOSE, PieceType.KNIGHT, true, 'PA lose vs pawn resolved');

  // Pre-existing terminal status board: move must NOT flip _stmBit or sideToMove
  const drawBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { gameStatus: GameStatus.DRAW, sideToMove: Side.BLACK });
  verifyMoveStm(drawBoard, { src: [2, 0], dst: [1, 0], type: MoveType.MOVE }, EngineOutcome.NONE, null, false, 'terminal DRAW board');

  // Promotion threat score flips when _stmBit changes (evaluateMutable reads _stmBit).
  const threatW = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Pawn({ side: Side.WHITE, position: [0, 1], power: 0 }),
    new King({ side: Side.BLACK, position: [4, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.WHITE });
  assert.equals(mb.loadFromBoard(threatW), true);
  assert.equals(evaluate(mb, Side.WHITE), evaluate(threatW, Side.WHITE), 'evalMut W-stm promo threat');
  assert.equals(mb.loadFromBoard(threatW.copy({ sideToMove: Side.BLACK })), true);
  assert.equals(evaluate(mb, Side.WHITE), evaluate(threatW.copy({ sideToMove: Side.BLACK }), Side.WHITE), 'evalMut B-stm promo threat');

  // Out-of-turn root call (e.g. PERF_POSITIONS where sideToMove=WHITE, BLACK moves first):
  // next side is opponent of movingSide (WHITE), and unmake restores WHITE (0).
  assert.equals(mb.loadFromBoard(startW), true);
  assertStm(Side.WHITE, 'out-of-turn root');
  mb.makeQuietMove(0, 1, 0, 3);
  assertStm(Side.WHITE, 'out-of-turn BLACK move -> next WHITE');
  mb.unmakeQuietMove();
  assertStm(Side.WHITE, 'out-of-turn BLACK unmake -> restored WHITE');
});

addTest('B71: MutableSearchBoard scalar (_h1, _h2) matches computeBoardHashParts bit-for-bit across all 7 move types, power boundaries, and random playouts', () => {
  const mb = new MutableSearchBoard();
  const out = new Uint32Array(2);
  const assertHashMatches = (label) => {
    computeBoardHashParts(mb, out);
    assert.equals(mb._h1, out[0], `${label} _h1`);
    assert.equals(mb._h2, out[1], `${label} _h2`);
  };

  // Out-of-range power boundaries (-40, -33, -32, 31, 32, 45) across MOVE, ATTACK, SACRIFICE, PROMOTION.
  for (const p of [-40, -33, -32, 31, 32, 45]) {
    const b = createBoardWithPieces([
      new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: true }),
      new Rook({ side: Side.WHITE, position: [0, 5], power: p, canCastle: true }),
      new Pawn({ side: Side.WHITE, position: [1, 5], power: p }),
      new Rook({ side: Side.BLACK, position: [0, 2], power: p, canCastle: true }),
      new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: true }),
    ]);
    assert.equals(mb.loadFromBoard(b), true);
    assertHashMatches(`power=${p} load`);

    // Quiet move
    mb.makeQuietMove(0, 5, 0, 4);
    assertHashMatches(`power=${p} quiet make`);
    mb.unmakeQuietMove();
    assertHashMatches(`power=${p} quiet unmake`);

    // Attack win & lose (defender with canCastle=true)
    mb.makeMoveCoords(0, 5, 0, 2, MOVE_TYPE_CODE[MoveType.ATTACK], EngineOutcome.ALWAYS_WIN);
    assertHashMatches(`power=${p} atk win make`);
    mb.unmakeMove();
    assertHashMatches(`power=${p} atk win unmake`);
    mb.makeMoveCoords(0, 5, 0, 2, MOVE_TYPE_CODE[MoveType.ATTACK], EngineOutcome.ALWAYS_LOSE);
    assertHashMatches(`power=${p} atk lose make`);
    mb.unmakeMove();
    assertHashMatches(`power=${p} atk lose unmake`);

    // Sacrifice
    mb.makeMoveCoords(0, 5, 1, 5, MOVE_TYPE_CODE[MoveType.SACRIFICE]);
    assertHashMatches(`power=${p} sac make`);
    mb.unmakeMove();
    assertHashMatches(`power=${p} sac unmake`);
  }

  // Out-of-bounds enPassant scratch cleared by move and restored by unmake.
  const oobEpBoard = createBoardWithPieces([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { enPassant: new Pawn({ side: Side.BLACK, position: [9, -2], power: 0 }) });
  assert.equals(mb.loadFromBoard(oobEpBoard), true);
  assertHashMatches('oob ep load');
  mb.makeQuietMove(0, 5, 1, 5);
  assertHashMatches('oob ep cleared');
  mb.unmakeQuietMove();
  assertHashMatches('oob ep restored');

  // Random playouts covering all 7 move types (both _fastMode=false and _fastMode=true).
  const rng = makeRng(0xB71C0DE1);
  let totalPlies = 0;
  for (const fastMode of [false, true]) {
    mb._fastMode = fastMode;
    for (let g = 0; g < 20; g++) {
      let cb = new Board();
      let sb = fromBoard(cb);
      assert.equals(mb.loadFromBoard(cb), true);
      if (!fastMode) assertHashMatches(`fast=${fastMode} g=${g} root`);
      assert.equals(mb._h1, sb._h1, `fast=${fastMode} g=${g} root sb._h1`);
      assert.equals(mb._h2, sb._h2, `fast=${fastMode} g=${g} root sb._h2`);
      assert.equals(mb._stmBit, sb.sideToMove === Side.BLACK ? 1 : 0);

      let depth = 0;
      const savedSbs = [sb];
      while (depth < 40 && sb.gameStatus === GameStatus.IN_PROGRESS && !sb.pendingPromotion) {
        const actions = genActions(sb, sb.sideToMove);
        if (actions.length === 0) break;
        const action = actions[Math.floor(rng() * actions.length)];
        const isStoch = action.type === MoveType.ATTACK ||
          action.type === MoveType.EN_PASSANT_ATTACK ||
          action.type === MoveType.PROMOTION_ATTACK;
        const isPromo = action.type === MoveType.PROMOTION ||
          action.type === MoveType.PROMOTION_ATTACK;
        const outcome = isStoch
          ? (rng() < 0.5 ? EngineOutcome.ALWAYS_WIN : EngineOutcome.ALWAYS_LOSE)
          : EngineOutcome.NONE;
        const promo = isPromo
          ? (rng() < 0.85 ? (rng() < 0.5 ? PieceType.ROOK : PieceType.KNIGHT) : null)
          : null;

        sb = sb.applyAction(action, outcome, promo);
        mb.makeMoveCoords(
          action.src[0], action.src[1], action.dst[0], action.dst[1],
          MOVE_TYPE_CODE[action.type], outcome, promo
        );
        depth++;
        totalPlies++;
        savedSbs.push(sb);
        if (!fastMode) {
          assertHashMatches(`fast=${fastMode} g=${g} ply=${depth} ${action.type}`);
        } else {
          computeBoardHashParts(sb, out);
          assert.equals(mb._h1, out[0], `fast=true g=${g} ply=${depth} ${action.type} _h1`);
          assert.equals(mb._h2, out[1], `fast=true g=${g} ply=${depth} ${action.type} _h2`);
        }
        assert.equals(mb._stmBit, sb.sideToMove === Side.BLACK ? 1 : 0, `fast=${fastMode} g=${g} ply=${depth} _stmBit`);
      }

      // Unmake full playout back to root and verify hash & _stmBit at every ply.
      for (let d = depth - 1; d >= 0; d--) {
        mb.unmakeMove();
        const prevSb = savedSbs[d];
        if (!fastMode) {
          assertHashMatches(`fast=${fastMode} g=${g} unmake ply=${d}`);
        } else {
          assert.equals(mb._h1, prevSb._h1, `fast=true g=${g} unmake ply=${d} _h1`);
          assert.equals(mb._h2, prevSb._h2, `fast=true g=${g} unmake ply=${d} _h2`);
        }
        assert.equals(mb._stmBit, prevSb.sideToMove === Side.BLACK ? 1 : 0, `fast=${fastMode} g=${g} unmake ply=${d} _stmBit`);
      }
    }
  }
  utils.log(`[B71-playouts] verified ${totalPlies} playout make+unmake plies`);
  assert.equals(totalPlies >= 800, true, `expected >= 800 plies, got ${totalPlies}`);
});

addTest('B109: makeQuietMoveSq/makeAttackMoveSq match makeQuietMove/makeAttackMove bit-for-bit across fastMode', () => {
  const mkPair = (board, fastMode) => {
    const a = new MutableSearchBoard();
    const b = new MutableSearchBoard();
    a._fastMode = fastMode;
    b._fastMode = fastMode;
    assert.equals(a.loadFromBoard(board), true);
    assert.equals(b.loadFromBoard(board), true);
    return [a, b];
  };
  const assertParity = (a, b, fastMode, label) => {
    assert.equals(a._h1, b._h1, `${label} _h1`);
    assert.equals(a._h2, b._h2, `${label} _h2`);
    assert.equals(a._stmBit, b._stmBit, `${label} _stmBit`);
    assert.equals(a.sideToMove, b.sideToMove, `${label} sideToMove`);
    assert.equals(a.gameStatus, b.gameStatus, `${label} gameStatus`);
    assert.equals(a.halfMoveClock, b.halfMoveClock, `${label} halfMoveClock`);
    assert.equals(a._hasRepRisk, b._hasRepRisk, `${label} _hasRepRisk`);
    assert.equals(a._isSearchRep, b._isSearchRep, `${label} _isSearchRep`);
    assert.equals(a._ply, b._ply, `${label} _ply`);
    assert.equals(a._histLen, b._histLen, `${label} _histLen`);
    assert.equals(a.enPassant !== null, b.enPassant !== null, `${label} ep nullity`);
    if (a.enPassant !== null) {
      assert.equals(a.enPassant.x, b.enPassant.x, `${label} ep.x`);
      assert.equals(a.enPassant.y, b.enPassant.y, `${label} ep.y`);
      assert.equals(a.enPassant.side, b.enPassant.side, `${label} ep.side`);
    }
    for (let sq = 0; sq < 40; sq++) {
      assert.equals(a._codes[sq], b._codes[sq], `${label} _codes[${sq}]`);
      assert.equals(a._powers[sq], b._powers[sq], `${label} _powers[${sq}]`);
      assert.equals(a._castles[sq], b._castles[sq], `${label} _castles[${sq}]`);
    }
    if (!fastMode) {
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 5; x++) {
          const pa = a._rows[y][x];
          const pb = b._rows[y][x];
          assert.equals(pa !== null, pb !== null, `${label} row[${y}][${x}] nullity`);
          if (pa !== null) {
            assert.equals(pa.type, pb.type, `${label} row[${y}][${x}].type`);
            assert.equals(pa.side, pb.side, `${label} row[${y}][${x}].side`);
            assert.equals(pa.power, pb.power, `${label} row[${y}][${x}].power`);
            assert.equals(pa.x, pb.x, `${label} row[${y}][${x}].x`);
            assert.equals(pa.y, pb.y, `${label} row[${y}][${x}].y`);
            assert.equals(pa.canCastle, pb.canCastle, `${label} row[${y}][${x}].canCastle`);
          }
        }
      }
    }
  };

  const sq = (x, y) => y * 5 + x;
  const baseBoard = new Board();
  for (const fastMode of [true, false]) {
    const [mbCoord, mbSq] = mkPair(baseBoard, fastMode);
    // Double pawn push (sets EP) + quiet non-pawn (clears EP)
    mbCoord.makeQuietMove(2, 6, 2, 4);
    mbSq.makeQuietMoveSq(sq(2, 6), sq(2, 4));
    assertParity(mbCoord, mbSq, fastMode, `fast=${fastMode} double-push`);

    mbCoord.makeQuietMove(1, 0, 1, 2);
    mbSq.makeQuietMoveSq(sq(1, 0), sq(1, 2));
    assertParity(mbCoord, mbSq, fastMode, `fast=${fastMode} black-move`);

    mbCoord.unmakeMove();
    mbSq.unmakeMove();
    assertParity(mbCoord, mbSq, fastMode, `fast=${fastMode} unmakeMove`);

    mbCoord.unmakeQuietMove();
    mbSq.unmakeQuietMove();
    assertParity(mbCoord, mbSq, fastMode, `fast=${fastMode} unmakeQuietMove`);

    // Attacks: attacker wins, attacker loses, King capture terminal
    const atkBoard = createBoardWithPieces([
      new King({ position: [2, 0], side: Side.BLACK, power: 0 }),
      new Rook({ position: [2, 6], side: Side.BLACK, power: 1 }),
      new King({ position: [2, 7], side: Side.WHITE, power: 1 }),
      new Rook({ position: [0, 7], side: Side.WHITE, power: 1 }),
      new Pawn({ position: [0, 0], side: Side.BLACK, power: 0 })
    ], { sideToMove: Side.WHITE });
    for (const [x1, y1, x2, y2, win, tag] of [
      [0, 7, 0, 0, true, 'rook-win'],
      [0, 7, 0, 0, false, 'rook-lose'],
      [2, 7, 2, 6, true, 'king-atk-win'],
      [2, 7, 2, 6, false, 'king-atk-lose']
    ]) {
      const [mc, ms] = mkPair(atkBoard, fastMode);
      mc.makeAttackMove(x1, y1, x2, y2, win);
      ms.makeAttackMoveSq(sq(x1, y1), sq(x2, y2), win);
      assertParity(mc, ms, fastMode, `fast=${fastMode} ${tag} make`);
      mc.unmakeAttackMove();
      ms.unmakeAttackMove();
      assertParity(mc, ms, fastMode, `fast=${fastMode} ${tag} unmake`);
    }
  }
});
