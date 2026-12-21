// jshint esversion: 6

import utils from '../../core/utils.mjs';
import {Board, computePieceWinOdds, computePositionKey, EngineOutcome} from '../../core/board.mjs';
import {King} from '../../core/king.mjs';
import {Rook} from '../../core/rook.mjs';
import {GameStatus, Side, MoveType, PieceType} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import {
  Engine,
  drawContemptScore,
  computeBoardBounds,
  isPackedMoveLegalMutable,
  isQuietPackedMove,
  isDeterministicMoveTypeCode,
  recordKillerMove,
  orderRootMovesByPrevScores,
  shouldRescueRootPartial,
  isRootTailPruneProtected,
  getPackedMovePriority,
  orderPackedMoves
} from '../../ai/engine.mjs';
import {
  TT_BOUND,
  MOVE_TYPE_CODE,
  NO_PACKED_MOVE
} from '../../ai/transpositionTable.mjs';
import {genActions, genPackedActionsMutable, evaluate, evaluateMutable} from '../../ai/eval.mjs';
import {computeBoardHash, SIDE_TO_MOVE_HI, SIDE_TO_MOVE_LO} from '../../ai/boardHash.mjs';
import {fromBoard, MutableSearchBoard} from '../../ai/searchBoard.mjs';
import {PERF_POSITIONS} from './arena/perfPositions.mjs';
import {
  blkPawn, blkKnight, blkRook, whtPawn, whtKnight, whtRook, whtKing, blkKing
} from '../../tests/power_test_utils.mjs';

const isLegalAction = (board, side, action) => {
  if (!action) return false;
  return genActions(board, side).some((a) =>
    a.type === action.type &&
    a.src[0] === action.src[0] && a.src[1] === action.src[1] &&
    a.dst[0] === action.dst[0] && a.dst[1] === action.dst[1]
  );
};

const bruteForceReference = (board, playingSide, maxDepth) => {
  const countPieces = (b) => {
    let n = 0;
    const rows = b.getRows();
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < rows[r].length; c++) {
        if (rows[r][c] !== null && rows[r][c] !== undefined) {
          n++;
        }
      }
    }
    return n;
  };
  const pc = countPieces(board);
  const depthLimit = pc <= 5
    ? Math.round(maxDepth * 1.3)
    : (pc <= 10
      ? Math.round(maxDepth * 1.2)
      : (pc <= 15 ? Math.round(maxDepth * 1.1) : maxDepth));

  const nextSide = (s) => (s === Side.WHITE ? Side.BLACK : Side.WHITE);

  const possibleBoards = (b, action) => {
    const { src, dst, type } = action;
    switch (type) {
    case MoveType.MOVE:
    case MoveType.CASTLE:
    case MoveType.SACRIFICE:
      return [{ boards: [b.makeMove(src, dst)], odds: 1.0 }];
    case MoveType.PROMOTION: {
      const p = b.makeMove(src, dst);
      return [{
        boards: [p.setPromotion(PieceType.ROOK), p.setPromotion(PieceType.KNIGHT)],
        odds: 1.0
      }];
    }
    case MoveType.ATTACK: {
      const odds = computePieceWinOdds(b.getPieceAt(...src), b.getPieceAt(...dst));
      return [
        { boards: [b.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)], odds },
        { boards: [b.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)], odds: 1 - odds }
      ];
    }
    case MoveType.EN_PASSANT_ATTACK: {
      const odds = computePieceWinOdds(
        b.getPieceAt(src[0], src[1]), b.getPieceAt(dst[0], src[1]));
      return [
        { boards: [b.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)], odds },
        { boards: [b.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)], odds: 1 - odds }
      ];
    }
    case MoveType.PROMOTION_ATTACK: {
      const odds = computePieceWinOdds(b.getPieceAt(...src), b.getPieceAt(...dst));
      const p = b.makeMove(src, dst, EngineOutcome.ALWAYS_WIN);
      return [
        { boards: [b.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)], odds: 1 - odds },
        {
          boards: [p.setPromotion(PieceType.ROOK), p.setPromotion(PieceType.KNIGHT)],
          odds
        }
      ];
    }
    default:
      throw new Error(`Unexpected move type: ${type}`);
    }
  };

  const evalBestBoard = (boards, curSide, depth) => {
    if (boards.length === 1) {
      return search(boards[0], curSide, depth).score;
    }
    const isMax = playingSide !== curSide;
    let best = search(boards[0], curSide, depth).score;
    for (let i = 1; i < boards.length; i++) {
      const cand = search(boards[i], curSide, depth).score;
      if ((isMax && cand > best) || (!isMax && cand < best)) {
        best = cand;
      }
    }
    return best;
  };

  const evalMb = new MutableSearchBoard();
  const evalLeaf = (b) => (b.gameStatus === GameStatus.IN_PROGRESS && evalMb.loadFromBoard(b)
    ? evaluateMutable(evalMb, playingSide)
    : evaluate(b, playingSide));

  const actionScores = new Map();
  const search = (b, curSide, depth) => {
    if (b.gameStatus !== GameStatus.IN_PROGRESS || depth > depthLimit) {
      return { score: evalLeaf(b), action: null };
    }
    const actions = genActions(b, curSide);
    if (actions.length === 0) {
      return { score: evalLeaf(b), action: null };
    }
    const isMax = curSide === playingSide;
    let bestScore = isMax ? -Infinity : Infinity;
    let bestAction = null;
    for (let i = 0; i < actions.length; i++) {
      const action = actions[i];
      const branches = possibleBoards(b, action);
      let score = 0;
      for (let j = 0; j < branches.length; j++) {
        if (branches[j].odds === 0) {
          continue;
        }
        score += evalBestBoard(branches[j].boards, nextSide(curSide), depth + 1) *
          branches[j].odds;
      }
      if (depth === 0) {
        actionScores.set(JSON.stringify(action), score);
      }
      if ((isMax && score > bestScore) || (!isMax && score < bestScore)) {
        bestScore = score;
        bestAction = action;
      }
    }
    return { score: bestScore, action: bestAction };
  };

  const root = search(board, playingSide, 0);
  return { score: root.score, action: root.action, actionScores };
};


addTest('Engine.computeMove: first move', () => {
  // given
  const board = new Board();
  const maxDepth = 3;
  const engine = new Engine({ maxDepth, playingSide: Side.WHITE });
  // when
  utils.disableLogging();
  const result = engine.computeMove(board);
  utils.enableLogging();
  // then
  assert.notNull(result);
  assert.notNull(result.score);
  assert.notNull(result.action);
});

addTest('Engine.computeMove: caches results.', () => {
  // given
  const board = new Board();
  const maxDepth = 1;
  const engine = new Engine({ maxDepth, playingSide: Side.WHITE });
  utils.disableLogging();
  const original = engine.computeMove(board);
  const prevCacheHits = engine.cacheHits;
  // when
  const result = engine.computeMove(board);
  utils.enableLogging();
  // then
  assert.equals(engine.cacheHits, prevCacheHits + 1);
  assert.deepEquals(result, original);
  assert.equals(engine.whiteCache.totalSize() > 0, true);
});

addTest('Engine.computeMove: caches results for BLACK.', () => {
  // given
  const board = new Board();
  const maxDepth = 1;
  const engine = new Engine({ maxDepth, playingSide: Side.BLACK });
  utils.disableLogging();
  const original = engine.computeMove(board);
  const prevCacheHits = engine.cacheHits;
  // when
  const result = engine.computeMove(board);
  utils.enableLogging();
  // then
  assert.equals(engine.cacheHits, prevCacheHits + 1);
  assert.deepEquals(result, original);
  assert.equals(engine.blackCache.totalSize() > 0, true);
});

addTest('Engine.computeMove: ignores cached entry with illegal action.', () => {
  // given
  const board = new Board();
  const engine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });
  const hash = computeBoardHash(board);
  // Poison TT with a BLACK piece move on WHITE's turn (simulates hash collision).
  engine.whiteCache.set(hash, {
    score: 999,
    action: { src: [0, 1], dst: [0, 2], type: MoveType.MOVE },
    depth: 0
  });
  // when
  utils.disableLogging();
  const result = engine.computeMove(board);
  utils.enableLogging();
  // then
  assert.equals(engine.cacheHits, 0);
  assert.notEquals(result.score, 999);
  assert.notNull(result.action);
  const srcPiece = board.getPieceAt(...result.action.src);
  assert.equals(srcPiece.side, Side.WHITE);

  // Poison TT with a WHITE piece move using the wrong MoveType at depth 0.
  engine.whiteCache.clear();
  engine.blackCache.clear();
  engine.whiteCache.set(hash, {
    score: 888,
    action: { src: [0, 6], dst: [0, 5], type: MoveType.ATTACK },
    depth: 0
  });
  utils.disableLogging();
  const result2 = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine.cacheHits, 0);
  assert.notEquals(result2.score, 888);
  assert.notNull(result2.action);
  const srcPiece2 = board.getPieceAt(...result2.action.src);
  assert.equals(srcPiece2.computeMoveType(board, ...result2.action.dst), result2.action.type);

  // Poison TT with action: null at depth 0 (must recompute instead of returning null action).
  engine.whiteCache.clear();
  engine.blackCache.clear();
  engine.whiteCache.set(hash, {
    score: 777,
    action: null,
    depth: 0
  });
  utils.disableLogging();
  const result3 = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine.cacheHits, 0);
  assert.notEquals(result3.score, 777);
  assert.notNull(result3.action);
});

addTest('Engine.computeMove: makes obvious moves.', () => {
  [
    {
      squares: [
        [ blkRook(0,0), null,         null ],
        [ null,         blkKing(1,1,-4), null ],
        [ whtPawn(0,2), whtKing(1,2), null ]
      ],
      action: { src: [0,2], dst: [1,1], type: MoveType.ATTACK }
    },
    {
      squares: [
        [ blkKing(0,0), null,         null ],
        [ null,         blkRook(1,1,-3), null ],
        [ whtPawn(0,2), null,         whtKing(2,2,-2) ]
      ],
      action: { src: [0,2], dst: [1,1], type: MoveType.ATTACK }
    },
    {
      squares: [
        [ blkKing(0,0), null,           null ],
        [ blkPawn(0,1), blkKnight(1,1), blkKnight(2,1) ],
        [ whtKing(0,2), whtPawn(1,2),   null ]
      ],
      action: { src: [1,2], dst: [2,1], type: MoveType.ATTACK }
    }
  ].forEach(({ squares, action: expected }, index) => {
    const board = new Board({ squares });
    let passCount = 0;
    for (let i = 0; i < 10; i++) {
      // given
      const engine = new Engine({ maxDepth: 3, playingSide: Side.WHITE });
      // when
      utils.disableLogging();
      const result = engine.computeMove(board);
      utils.enableLogging();
      // then
      try {
        assert.deepEquals(
          result.action,
          expected,
          `Test case #${index} failed on iteration ${i}`);
          passCount++;
      } catch (e) {
        console.warn('Engine is not behaving reliably.');
        console.warn(e.stack);
      }
    }

    assert.equals(passCount, 10, 'Engine should make obvious move reliably');
  });
});

addTest('Engine.computeMove: does not prune across stochastic chance nodes.', () => {
  // White is up a high-power rook and has safe king moves (raising alpha),
  // plus a 50/50 pawn attack whose lose outcome leaves White's king exposed
  // to immediate rook capture. Star1 expectiminimax must preserve exact EV
  // and must not prune the catastrophic lose branch.
  const squares = [
    [ blkKing(0, 0), null,             null,          null,          null ],
    [ null,          null,             null,          blkRook(3, 1), null ],
    [ null,          null,             whtPawn(2, 2), null,          null ],
    [ null,          whtRook(1, 3, 2), null,          whtKing(3, 3), null ]
  ];
  const board = new Board({ squares });

  for (let i = 0; i < 10; i++) {
    const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
    utils.disableLogging();
    const result = engine.computeMove(board);
    utils.enableLogging();
    assert.notNull(result.action);
    assert.equals(
      result.action.type !== MoveType.ATTACK,
      true,
      `Iteration ${i} chose risky attack ${JSON.stringify(result.action)} with score ${result.score}`);
  }
});

addTest('Engine.computeMove: respects TT remaining depth and bound flags.', () => {
  const board = new Board();
  const legalWhiteMove = { src: [0, 6], dst: [0, 5], type: MoveType.MOVE };

  // 1. A shallower cached result (remainingDepth: 1) must not short-circuit
  //    a deeper search (maxDepth: 3 -> remainingDepth: 3 at root).
  const deepEngine = new Engine({ maxDepth: 3, playingSide: Side.WHITE });
  deepEngine.whiteCache.set(computeBoardHash(board), {
    score: 999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'EXACT'
  });
  utils.disableLogging();
  const deepResult = deepEngine.computeMove(board);
  utils.enableLogging();
  assert.equals(deepResult.score !== 999, true,
    'Shallow TT entry must not short-circuit deeper search');
  assert.notNull(deepResult.action);
  assert.equals(deepResult.remainingDepth, 3);
  assert.equals(deepResult.bound, TT_BOUND.EXACT);
  assert.equals(deepResult.flag, 'EXACT');

  // 2. LOWER and UPPER bound entries must not be returned directly as exact
  //    root scores when alpha/beta window is (-Infinity, Infinity).
  const lowerEngine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });
  lowerEngine.whiteCache.set(computeBoardHash(board), {
    score: 999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'LOWER'
  });
  utils.disableLogging();
  const lowerResult = lowerEngine.computeMove(board);
  utils.enableLogging();
  assert.equals(lowerResult.score !== 999, true,
    'LOWER bound TT entry must not be returned as exact root score');
  assert.notNull(lowerResult.action);
  assert.equals(isLegalAction(board, Side.WHITE, lowerResult.action), true);

  const upperEngine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });
  upperEngine.whiteCache.set(computeBoardHash(board), {
    score: -999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'UPPER'
  });
  utils.disableLogging();
  const upperResult = upperEngine.computeMove(board);
  utils.enableLogging();
  assert.equals(upperResult.score !== -999, true,
    'UPPER bound TT entry must not be returned as exact root score');
  assert.notNull(upperResult.action);
  assert.equals(isLegalAction(board, Side.WHITE, upperResult.action), true);

  // 2b. Direct single-pass depth=1 calls (skipping nextGeneration/iterDepth=0)
  //     verify alphaWindow/betaWindow narrowing and immediate alpha >= beta TT cutoffs.
  const lowerNarrowEngine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  lowerNarrowEngine.whiteCache.set(computeBoardHash(board), {
    score: 999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'LOWER'
  });
  utils.disableLogging();
  const lowerNarrowRes = lowerNarrowEngine.computeMove(
    board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(lowerNarrowRes.score !== 999, true);
  assert.equals(lowerNarrowRes.bound, TT_BOUND.UPPER);
  assert.equals(lowerNarrowRes.flag, 'UPPER');

  const lowerCutEngine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  lowerCutEngine.whiteCache.set(computeBoardHash(board), {
    score: 999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'LOWER'
  });
  utils.disableLogging();
  const lowerCutRes = lowerCutEngine.computeMove(
    board, { alpha: -Infinity, beta: 500, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(lowerCutRes.score, 999);
  assert.equals(lowerCutRes.bound, TT_BOUND.LOWER);
  assert.equals(lowerCutRes.flag, 'LOWER');

  const upperNarrowEngine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  upperNarrowEngine.whiteCache.set(computeBoardHash(board), {
    score: -999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'UPPER'
  });
  utils.disableLogging();
  const upperNarrowRes = upperNarrowEngine.computeMove(
    board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(upperNarrowRes.score !== -999, true);
  assert.equals(upperNarrowRes.bound, TT_BOUND.LOWER);
  assert.equals(upperNarrowRes.flag, 'LOWER');

  const upperCutEngine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  upperCutEngine.whiteCache.set(computeBoardHash(board), {
    score: -999,
    action: legalWhiteMove,
    depth: 0,
    remainingDepth: 1,
    flag: 'UPPER'
  });
  utils.disableLogging();
  const upperCutRes = upperCutEngine.computeMove(
    board, { alpha: -500, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(upperCutRes.score, -999);
  assert.equals(upperCutRes.bound, TT_BOUND.UPPER);
  assert.equals(upperCutRes.flag, 'UPPER');

  // 3. Within the same search generation, a shallower search must not overwrite
  //    a deeper cached entry. (Advance generation once first because depth === 0
  //    calls nextGeneration().)
  const deeperPreservedEngine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });
  utils.disableLogging();
  deeperPreservedEngine.computeMove(new Board({
    squares: [
      [ blkKing(0, 0), null, null ],
      [ null,          null, null ],
      [ whtKing(0, 2), null, null ]
    ],
    sideToMove: Side.WHITE
  }));
  deeperPreservedEngine.whiteCache.set(computeBoardHash(board), {
    score: 42,
    action: null,
    depth: 0,
    remainingDepth: 3,
    flag: 'LOWER'
  });
  deeperPreservedEngine.computeMove(
    board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  const preserved = deeperPreservedEngine.whiteCache.get(computeBoardHash(board));
  assert.notNull(preserved);
  assert.equals(preserved.score, 42,
    'Shallower search must not overwrite deeper TT entry');
  assert.equals(preserved.remainingDepth, 3);
  assert.equals(preserved.bound, TT_BOUND.LOWER);
  assert.equals(preserved.flag, 'LOWER');

  // 4. Malformed ttMove (missing src/dst) is rejected by TT.store and cannot crash move ordering.
  const malformedTtMoveEngine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });
  const stored = malformedTtMoveEngine.whiteCache.set(computeBoardHash(board), {
    score: 0,
    action: {},
    depth: 0,
    remainingDepth: 0,
    flag: 'EXACT'
  });
  assert.equals(stored, false);
  utils.disableLogging();
  const malformedResult = malformedTtMoveEngine.computeMove(board);
  utils.enableLogging();
  assert.notNull(malformedResult.action);
});

addTest('Engine.computeMove: Star1 matches unpruned expectiminimax reference exactly.', () => {
  const cases = [
    {
      name: 'King attack (50/50 and favored)',
      playingSide: Side.WHITE,
      maxDepth: 2,
      board: new Board({
        squares: [
          [ null,          blkKing(1, 0, -1), blkRook(2, 0, 1), null ],
          [ blkPawn(0, 1), whtPawn(1, 1, 0),  null,             null ],
          [ null,          whtKing(1, 2, 0),  whtRook(2, 2, 0), null ],
          [ null,          null,              null,             null ]
        ],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'Rook & Knight attacks with unequal powers',
      playingSide: Side.WHITE,
      maxDepth: 1,
      board: new Board({
        squares: [
          [ blkKing(0, 0, 0),   blkRook(1, 0, 2),   null,               null ],
          [ blkKnight(0, 1, 0), blkPawn(1, 1, -1),  whtKnight(2, 1, 1), null ],
          [ null,               whtRook(1, 2, 0),   whtPawn(2, 2, 0),   null ],
          [ null,               null,               whtKing(2, 3, 0),   null ]
        ],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'Promotion and promotion attack onto Rook',
      playingSide: Side.WHITE,
      maxDepth: 1,
      board: new Board({
        squares: [
          [ blkKing(0, 0, 0), blkRook(1, 0, -1), null,             null ],
          [ whtPawn(0, 1, 1), null,              blkPawn(2, 1, 0), null ],
          [ null,             whtKing(1, 2, 0),  null,             null ],
          [ null,             null,              null,             null ]
        ],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'Promotion attack onto King (terminal-first)',
      playingSide: Side.WHITE,
      maxDepth: 2,
      board: new Board({
        squares: [
          [ null,             blkKing(1, 0, 1), null,              null ],
          [ whtPawn(0, 1, 0), null,             blkRook(2, 1, 0),  null ],
          [ null,             whtKing(1, 2, 0), null,              null ],
          [ null,             null,             null,              null ]
        ],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'Black side Rook vs Pawn attack at depth 2',
      playingSide: Side.BLACK,
      maxDepth: 2,
      board: new Board({
        squares: [
          [ blkKing(0, 0, 0), null,             blkRook(2, 0, 1), null ],
          [ blkPawn(0, 1, 0), blkKnight(1, 1, 0), null,           null ],
          [ null,             whtPawn(1, 2, 1), whtRook(2, 2, 0), null ],
          [ null,             whtKing(1, 3, 0), null,             null ]
        ],
        sideToMove: Side.BLACK
      })
    },
    {
      name: 'En passant attack',
      playingSide: Side.WHITE,
      maxDepth: 1,
      board: new Board({
        squares: [
          [ blkKing(0, 0, 0), null,             null,             null ],
          [ null,             null,             null,             null ],
          [ null,             blkPawn(1, 2, 0), whtPawn(2, 2, 1), null ],
          [ null,             null,             whtKing(2, 3, 0), null ]
        ],
        enPassant: [1, 1],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'Underdog promotion attack & en passant (loseOdds > 0.5)',
      playingSide: Side.WHITE,
      maxDepth: 1,
      board: new Board({
        squares: [
          [ blkKing(0, 0, 0), blkRook(1, 0, 2), null,             null ],
          [ whtPawn(0, 1, -2), null,            null,             null ],
          [ null,             blkPawn(1, 2, 2), whtPawn(2, 2, -1), null ],
          [ null,             null,             whtKing(2, 3, 0), null ]
        ],
        enPassant: [1, 1],
        sideToMove: Side.WHITE
      })
    },
    {
      name: 'High-odds King attack (triggers Star1 branch-2 prune)',
      playingSide: Side.WHITE,
      maxDepth: 2,
      board: new Board({
        squares: [
          [ blkKing(0, 0, -4), null,              blkRook(2, 0, 0), null ],
          [ whtRook(0, 1, 2),  whtPawn(1, 1, 2),  null,             null ],
          [ null,              whtKing(1, 2, 0),  null,             null ],
          [ null,              null,              null,             null ]
        ],
        sideToMove: Side.WHITE
      })
    }
  ];

  cases.forEach(({ name, board, playingSide, maxDepth }) => {
    utils.disableLogging();
    const ref = bruteForceReference(board, playingSide, maxDepth);
    const engine = new Engine({ maxDepth, playingSide });
    const result = engine.computeMove(board);
    utils.enableLogging();

    assert.notNull(result.action, `${name}: action must not be null`);
    assert.equals(
      Math.abs(result.score - ref.score) <= 1e-9,
      true,
      `${name}: Star1 score ${result.score} !== ref score ${ref.score}`);
    const baseAction = { src: result.action.src, dst: result.action.dst, type: result.action.type };
    const chosenRefScore = ref.actionScores.get(JSON.stringify(baseAction));
    assert.equals(
      chosenRefScore !== undefined && Math.abs(chosenRefScore - ref.score) <= 1e-9,
      true,
      `${name}: chosen action ${JSON.stringify(result.action)} has ref score ${chosenRefScore}, expected ${ref.score}`);
    assert.equals(result.bound, TT_BOUND.EXACT, `${name}: root bound must be EXACT`);
  });
});

addTest('Engine.computeMove: respects tight time limit with iterative deepening.', () => {
  const board = new Board();
  const engine = new Engine({
    maxDepth: 6,
    playingSide: Side.WHITE,
    timeLimitMillis: 50
  });
  utils.disableLogging();
  const startMs = performance.now();
  const result = engine.computeMove(board);
  const elapsedMs = performance.now() - startMs;
  const legal = isLegalAction(board, Side.WHITE, result && result.action);
  utils.enableLogging();

  assert.notNull(result);
  assert.notNull(result.action);
  assert.equals(legal, true);
  assert.equals(elapsedMs < 500, true, `Expected elapsedMs < 500, got ${elapsedMs}`);
  assert.equals(engine.lastDuration() >= 0, true);
});

addTest('Engine.computeMove: non-zero initial depth does not exit immediately.', () => {
  const board = new Board();
  const engine = new Engine({
    maxDepth: 2,
    playingSide: Side.WHITE,
    timeLimitMillis: 5000
  });
  utils.disableLogging();
  const result = engine.computeMove(
    board,
    { alpha: -1000, beta: 1000, curSide: Side.WHITE },
    1);
  const legal = isLegalAction(board, Side.WHITE, result && result.action);
  utils.enableLogging();

  assert.notNull(result);
  assert.notNull(result.action);
  assert.equals(result.depth, 1);
  assert.equals(legal, true);
});

addTest('Engine.computeMove: timeout does not poison cache.', () => {
  const board = new Board();
  const timedEngine = new Engine({
    maxDepth: 6,
    playingSide: Side.WHITE,
    timeLimitMillis: 15
  });
  utils.disableLogging();
  const timedResult = timedEngine.computeMove(board);
  utils.enableLogging();

  assert.notNull(timedResult);
  assert.notNull(timedResult.action);
  assert.equals(timedResult.remainingDepth < 6, true);

  const cachedRoot = timedEngine.whiteCache.get(computeBoardHash(board));
  assert.notNull(cachedRoot);
  assert.equals(cachedRoot.score, timedResult.score);
  assert.deepEquals(cachedRoot.action, timedResult.action);
  assert.equals(cachedRoot.remainingDepth, timedResult.remainingDepth);
  assert.equals(cachedRoot.remainingDepth < 6, true);

  const fullEngine = new Engine({
    maxDepth: 3,
    playingSide: Side.WHITE,
    timeLimitMillis: 30000
  });
  utils.disableLogging();
  const fullResult = fullEngine.computeMove(board);
  utils.enableLogging();

  assert.notNull(fullResult);
  assert.notNull(fullResult.action);
  assert.equals(fullResult.remainingDepth >= 3, true);
});

addTest('Engine.computeMove: enforces remainingDepth on TT cache hits.', () => {
  const board = new Board();
  const hash = computeBoardHash(board);
  const legalAction = genActions(board, Side.WHITE)[0];
  const engine = new Engine({ maxDepth: 1, playingSide: Side.WHITE });

  // Cached with remainingDepth 0: B97 skips root TT cutoffs in searchNode, and pre-loop requires remainingDepth 1.
  engine.whiteCache.set(hash, {
    score: 123,
    action: legalAction,
    remainingDepth: 0
  });
  utils.disableLogging();
  const missResult = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine.cacheHits, 0);
  assert.notEquals(missResult.score, 123);
  assert.equals(missResult.remainingDepth, 1);

  // Cached with remainingDepth 1: MUST satisfy a depthLimit 1 query.
  engine.whiteCache.clear();
  engine.whiteCache.set(hash, {
    score: 456,
    action: legalAction,
    remainingDepth: 1
  });
  utils.disableLogging();
  const hitResult = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine.cacheHits, 1);
  assert.equals(hitResult.score, 456);
  assert.deepEquals(hitResult.action, legalAction);
  assert.equals(hitResult.remainingDepth, 1);
});

addTest('B29 packed search path: matches across SearchBoard, raw Board, depth>0, promotions, en passant, and TT hits', () => {
  // 1. SearchBoard vs raw 4x4 Board with promotion & en passant.
  const epSquares = [
    [blkKing(0, 0, 0), blkRook(1, 0, 0), null, null],
    [whtPawn(0, 1, 0), null, null, null],
    [null, blkPawn(1, 2, 0), whtPawn(2, 2, 1), null],
    [null, null, whtKing(2, 3, 0), null]
  ];
  const rawBoard = new Board({ squares: epSquares, enPassant: [1, 1], sideToMove: Side.WHITE });
  const engRaw = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const rRaw = engRaw.computeMove(rawBoard);
  const rRawHit = engRaw.computeMove(rawBoard);
  utils.enableLogging();
  assert.equals(isLegalAction(rawBoard, Side.WHITE, rRaw.action), true);
  assert.deepEquals(rRawHit.action, rRaw.action);
  assert.equals(rRawHit.score, rRaw.score);
  assert.equals(engRaw.cacheHits, 1);

  // 2. Non-zero initial depth on SearchBoard with null-action TT hit stays valid.
  const startBoard = new Board();
  const sb = fromBoard(startBoard);
  const engSub = new Engine({ maxDepth: 2, playingSide: Side.BLACK });
  utils.disableLogging();
  const subRes = engSub.computeMove(
    sb, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  const subHit = engSub.computeMove(
    sb, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(isLegalAction(startBoard, Side.BLACK, subRes.action), true);
  assert.equals(subRes.depth, 1);
  assert.equals(subRes.remainingDepth, 1);
  assert.deepEquals(subHit.action, subRes.action);
  assert.equals(subHit.score, subRes.score);
  assert.equals(engSub.cacheHits, 1);

  // 3. Standard 8x5 board starting position: SearchBoard matches Board directly.
  const engA = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  const engB = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const resA = engA.computeMove(startBoard);
  const resB = engB.computeMove(sb);
  utils.enableLogging();
  assert.equals(Object.is(resA.score, resB.score), true);
  assert.deepEquals(resA.action, resB.action);
});

addTest('drawContemptScore scales with power-adjusted non-King material and clamps to [-4.0, 3.0]', () => {
  const mkBoard = (squares, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => squares.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));
  const approx = (actual, expected, msg) => {
    assert.equals(Math.abs(actual - expected) < 1e-9, true, `${msg}: got ${actual}, expected ${expected}`);
  };

  approx(drawContemptScore(mkBoard([whtKing(2, 7), blkKing(2, 0)]), Side.WHITE), -0.15, 'equal');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), whtRook(0, 5), blkKing(2, 0)]), Side.WHITE), -1.90, 'up rook');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), whtPawn(1, 6), blkKing(2, 0)]), Side.WHITE), -0.50, 'up pawn');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), whtRook(0, 5, 1), blkRook(0, 1, 0), blkKing(2, 0)]), Side.WHITE), -0.50, 'equal material, white rook +1');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), whtRook(0, 5, -1), blkRook(0, 1, 0), blkKing(2, 0)]), Side.WHITE), 0.20, 'equal material, white rook -1');
  approx(drawContemptScore(mkBoard([
    whtKing(2, 7), whtRook(0, 5), whtRook(1, 5), whtRook(2, 5), blkKing(2, 0),
  ]), Side.WHITE), -4.0, 'up huge clamped');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), blkKnight(2, 3), blkKing(2, 0)]), Side.WHITE), 0.725, 'down knight');
  approx(drawContemptScore(mkBoard([whtKing(2, 7), blkRook(0, 5), blkKing(2, 0)]), Side.WHITE), 1.60, 'down rook');
  approx(drawContemptScore(mkBoard([
    whtKing(2, 7), blkRook(0, 5), blkRook(1, 5), blkRook(2, 5), blkKing(2, 0),
  ]), Side.WHITE), 3.0, 'down huge clamped');

  // ai/eval.mjs terminal DRAW score and WIN_SCORE = 184 remain untouched.
  const drawBoard = mkBoard([whtKing(2, 7), blkKing(2, 0)], { gameStatus: GameStatus.DRAW });
  assert.equals(evaluate(drawBoard, Side.WHITE), 0);
  const winBoard = mkBoard([whtKing(2, 7)], { gameStatus: GameStatus.WHITE_WON });
  assert.equals(evaluate(winBoard, Side.WHITE), 184);
});

addTest('Engine avoids 3-fold draw when ahead even with warm TT and seeks draw when down a Rook', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));

  // Ahead by a Rook: warm the TT on the non-repeating position first, then mark its preferred move as 2-fold.
  const aheadBoard = mkBoard([whtKing(2, 7), whtRook(0, 5), blkKing(2, 0)], { sideToMove: Side.WHITE });
  const engAhead = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const warmRes = engAhead.computeMove(aheadBoard);
  const warmNext = aheadBoard.makeMove(warmRes.action.src, warmRes.action.dst);
  const aheadCurrentKey = computePositionKey(
    aheadBoard.getRows(), aheadBoard.enPassant, aheadBoard.sideToMove);
  const warmNextKey = computePositionKey(
    warmNext.getRows(), warmNext.enPassant, warmNext.sideToMove);
  const aheadTwofold = aheadBoard.copy({
    positionHistory: { [aheadCurrentKey]: 1, [warmNextKey]: 2 },
  });
  const avoidRes = engAhead.computeMove(aheadTwofold);
  utils.enableLogging();
  assert.equals(isLegalAction(aheadTwofold, Side.WHITE, avoidRes.action), true);
  assert.equals(
    avoidRes.action.src[0] === warmRes.action.src[0] &&
    avoidRes.action.src[1] === warmRes.action.src[1] &&
    avoidRes.action.dst[0] === warmRes.action.dst[0] &&
    avoidRes.action.dst[1] === warmRes.action.dst[1],
    false,
    'ahead engine must avoid the warmed TT move that now triggers 3-fold draw'
  );
  assert.equals(avoidRes.score > 0, true, `expected positive score avoiding draw, got ${avoidRes.score}`);

  // Behind by a Rook: White King has immediate 3-fold draw move (2,7)->(1,7).
  const behindBoard = mkBoard([whtKing(2, 7), blkKing(2, 0), blkRook(0, 5)], { sideToMove: Side.WHITE });
  const drawNext = behindBoard.makeMove([2, 7], [1, 7]);
  const behindCurrentKey = computePositionKey(
    behindBoard.getRows(), behindBoard.enPassant, behindBoard.sideToMove);
  const drawNextKey = computePositionKey(
    drawNext.getRows(), drawNext.enPassant, drawNext.sideToMove);
  const behindTwofold = behindBoard.copy({
    positionHistory: { [behindCurrentKey]: 1, [drawNextKey]: 2 },
  });
  const engBehind = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const saveRes = engBehind.computeMove(behindTwofold);
  utils.enableLogging();
  assert.deepEquals(saveRes.action.src, [2, 7]);
  assert.deepEquals(saveRes.action.dst, [1, 7]);
  assert.equals(Math.abs(saveRes.score - 1.60) < 1e-9, true, `expected +1.60 draw save score, got ${saveRes.score}`);
});

addTest('Engine scores 2-fold-in-search (_isSearchRep) nodes immediately with drawContemptScore', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));
  const baseBoard = mkBoard([
    new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: false }),
    new Rook({ side: Side.WHITE, position: [0, 5], power: 0, canCastle: false }),
    new King({ side: Side.BLACK, position: [2, 0], power: 0, canCastle: false }),
  ], { sideToMove: Side.WHITE });
  let cycleSb = fromBoard(baseBoard);
  cycleSb = cycleSb.applyAction({ src: [0, 5], dst: [1, 5], type: MoveType.MOVE });
  cycleSb = cycleSb.applyAction({ src: [2, 0], dst: [3, 0], type: MoveType.MOVE });
  cycleSb = cycleSb.applyAction({ src: [1, 5], dst: [0, 5], type: MoveType.MOVE });
  cycleSb = cycleSb.applyAction({ src: [3, 0], dst: [2, 0], type: MoveType.MOVE });
  assert.equals(cycleSb.gameStatus, GameStatus.IN_PROGRESS);
  assert.equals(cycleSb._isSearchRep, true);

  const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const res = engine.computeMove(cycleSb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(Math.abs(res.score - (-1.90)) < 1e-9, true, `expected -1.90 contempt score, got ${res.score}`);
  assert.equals(res.action, null);
});

addTest('Engine restores MutableSearchBoard cleanly after mid-search timeout', () => {
  const board = new Board();
  const smallBoard = new Board({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => {
        if (x === 2 && y === 7) return whtKing(2, 7);
        if (x === 0 && y === 5) return whtRook(0, 5);
        if (x === 2 && y === 0) return blkKing(2, 0);
        return null;
      })
    ),
  });
  const deepTimed = new Engine({ maxDepth: 6, playingSide: Side.WHITE, timeLimitMillis: 10 });
  utils.disableLogging();
  const timedRes = deepTimed.computeMove(board);
  assert.equals(isLegalAction(board, Side.WHITE, timedRes.action), true);

  // Follow-up computeMove on the same timed-out instance stays legal and uncorrupted.
  const followUpSmall = deepTimed.computeMove(smallBoard);
  assert.equals(isLegalAction(smallBoard, Side.WHITE, followUpSmall.action), true);

  // Exact match on a fresh follow-up board vs a brand-new Engine.
  const timed2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  timed2.computeMove(board);
  const afterPrev = timed2.computeMove(smallBoard);
  const fresh2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const expected2 = fresh2.computeMove(smallBoard);
  utils.enableLogging();
  assert.equals(afterPrev.score, expected2.score);
  assert.deepEquals(afterPrev.action, expected2.action);
});

addTest('B44: promotion choice polarity picks best piece for MAX/MIN and propagates action.promotion', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));

  // 1) MAX (WHITE) promotes at (0,1)->(0,0): ROOK (+5+...) strictly beats KNIGHT (+2.5+...).
  const wPromoSq = empty8x5();
  wPromoSq[0][4] = blkKing(4, 0, 0);
  wPromoSq[7][4] = whtKing(4, 7, 0);
  wPromoSq[1][0] = whtPawn(0, 1, 0);
  const wPromoBoard = new Board({ squares: wPromoSq, sideToMove: Side.WHITE });
  const wRookBoard = wPromoBoard.makeMove([0, 1], [0, 0]).setPromotion(PieceType.ROOK);
  const wKnightBoard = wPromoBoard.makeMove([0, 1], [0, 0]).setPromotion(PieceType.KNIGHT);
  const wRookScore = evaluate(wRookBoard, Side.WHITE);
  const wKnightScore = evaluate(wKnightBoard, Side.WHITE);
  assert.equals(wRookScore > wKnightScore + 2.0, true, `expected ROOK (${wRookScore}) > KNIGHT (${wKnightScore})`);

  const wEngine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const wRes = wEngine.computeMove(wPromoBoard);
  utils.enableLogging();
  assert.equals(wRes.action.type, MoveType.PROMOTION);
  assert.equals(wRes.action.promotion, PieceType.ROOK);
  assert.equals(wRes.score, wRookScore, `expected MAX promo score=${wRookScore}, got ${wRes.score}`);

  // 2) MIN (BLACK) promotes at (0,6)->(0,7): MIN must pick ROOK (lower WHITE score), not KNIGHT.
  const bPromoSq = empty8x5();
  bPromoSq[0][4] = blkKing(4, 0, 0);
  bPromoSq[7][4] = whtKing(4, 7, 0);
  bPromoSq[6][0] = blkPawn(0, 6, 0);
  const bPromoBoard = new Board({ squares: bPromoSq, sideToMove: Side.BLACK });
  const bRookScore = evaluate(bPromoBoard.makeMove([0, 6], [0, 7]).setPromotion(PieceType.ROOK), Side.WHITE);
  const bKnightScore = evaluate(bPromoBoard.makeMove([0, 6], [0, 7]).setPromotion(PieceType.KNIGHT), Side.WHITE);
  assert.equals(bRookScore < bKnightScore - 2.0, true, `expected ROOK (${bRookScore}) < KNIGHT (${bKnightScore})`);

  const mEngine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const mRes = mEngine.computeMove(bPromoBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 0);
  utils.enableLogging();
  assert.equals(mRes.action.type, MoveType.PROMOTION);
  assert.equals(mRes.action.promotion, PieceType.ROOK);
  assert.equals(mRes.score, bRookScore, `expected MIN promo score=${bRookScore}, got ${mRes.score}`);

  // 3) Non-mutable evalTwoChoices path (depth=1 with immutable Board) matches MAX/MIN polarity.
  const nonMutW = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const nonMutM = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const nmW = nonMutW.computeMove(wPromoBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  const nmM = nonMutM.computeMove(bPromoBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(nmW.action.promotion, PieceType.ROOK);
  assert.equals(nmW.score, wRookScore);
  assert.equals(nmM.action.promotion, PieceType.ROOK);
  assert.equals(nmM.score, bRookScore);

  // 4) Tactical KNIGHT promotion jumps over immobilized blkPawn(1,1,5) to snipe trapped blkKing(2,2,-4) -> propagates PieceType.KNIGHT.
  const kPromoSq = empty8x5();
  kPromoSq[1][0] = whtPawn(0, 1, 0);
  kPromoSq[1][1] = blkPawn(1, 1, 5); // stepping stone (0,0)->(2,2); blocked forward by blkPawn(1,2)
  kPromoSq[2][2] = blkKing(2, 2, -4);
  kPromoSq[2][1] = blkPawn(1, 2, 5);
  kPromoSq[1][2] = blkPawn(2, 1, 5);
  kPromoSq[1][3] = blkPawn(3, 1, 5);
  kPromoSq[2][3] = blkPawn(3, 2, 5);
  kPromoSq[3][1] = blkPawn(1, 3, 5);
  kPromoSq[3][2] = blkPawn(2, 3, 5);
  kPromoSq[3][3] = blkPawn(3, 3, 5);
  kPromoSq[7][4] = whtKing(4, 7, 0);
  const kPromoBoard = new Board({ squares: kPromoSq, sideToMove: Side.WHITE });
  const kEngine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const kRes = kEngine.computeMove(kPromoBoard);
  utils.enableLogging();
  assert.equals(kRes.action.type, MoveType.PROMOTION);
  assert.deepEquals(kRes.action.src, [0, 1]);
  assert.deepEquals(kRes.action.dst, [0, 0]);
  assert.equals(kRes.action.promotion, PieceType.KNIGHT, `expected KNIGHT tactic promo, got ${JSON.stringify(kRes)}`);

  // 5) Repeat computeMove on warm TT must not drop action.promotion (root TT hit bypass for promotions).
  utils.disableLogging();
  const kResRepeat = kEngine.computeMove(kPromoBoard);
  const kResNested = kEngine.computeMove(kPromoBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(kResRepeat.action.type, MoveType.PROMOTION);
  assert.equals(kResRepeat.action.promotion, PieceType.KNIGHT, `repeat TT hit dropped promotion: ${JSON.stringify(kResRepeat)}`);
  assert.equals(kResNested.action.type, MoveType.PROMOTION);
  assert.equals(kResNested.action.promotion, PieceType.KNIGHT, `nested TT hit dropped promotion: ${JSON.stringify(kResNested)}`);

  // 6) Root PROMOTION_ATTACK (winFirst=true and winFirst=false) propagates KNIGHT tactic promotion cleanly.
  const paSq = empty8x5();
  paSq[1][0] = whtPawn(0, 1, 0);
  paSq[0][1] = blkPawn(1, 0, -2); // weak target -> winFirst=true (75%+)
  paSq[1][2] = blkPawn(2, 1, 5); // stepping stone (1,0)->(3,2)
  paSq[2][3] = blkKing(3, 2, -4);
  paSq[1][3] = blkPawn(3, 1, 5);
  paSq[2][2] = blkPawn(2, 2, 5);
  paSq[2][4] = blkPawn(4, 2, 5);
  paSq[3][2] = blkPawn(2, 3, 5);
  paSq[3][3] = blkPawn(3, 3, 5);
  paSq[3][4] = blkPawn(4, 3, 5);
  paSq[1][4] = blkPawn(4, 1, 5);
  paSq[7][0] = whtKing(0, 7, 0);
  const paBoardWinFirst = new Board({ squares: paSq, sideToMove: Side.WHITE });
  const paEngine1 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const paRes1 = paEngine1.computeMove(paBoardWinFirst);
  utils.enableLogging();
  assert.equals(paRes1.action.type, MoveType.PROMOTION_ATTACK);
  assert.equals(paRes1.action.promotion, PieceType.KNIGHT, `winFirst PROMOTION_ATTACK promo: ${JSON.stringify(paRes1)}`);

  // Underdog target (power=1 vs 0 -> odds=0.25 -> winFirst=false) still propagates KNIGHT.
  paSq[0][1] = blkPawn(1, 0, 1);
  const paBoardLoseFirst = new Board({ squares: paSq, sideToMove: Side.WHITE });
  const paEngine2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const paRes2 = paEngine2.computeMove(paBoardLoseFirst);
  utils.enableLogging();
  assert.equals(paRes2.action.type, MoveType.PROMOTION_ATTACK);
  assert.equals(paRes2.action.promotion, PieceType.KNIGHT, `loseFirst PROMOTION_ATTACK promo: ${JSON.stringify(paRes2)}`);
});

addTest('B47: direct-mapped leaf evalCache hits repeated leaves, separates sideToMove, and preserves exact parity', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[2][2] = whtRook(2, 2, 0);
  sq[1][1] = whtPawn(1, 1, 0);
  sq[7][4] = whtKing(4, 7, 0);
  const wBoard = new Board({ squares: sq, sideToMove: Side.WHITE });
  const bBoard = new Board({ squares: sq, sideToMove: Side.BLACK });

  const eng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const rw = eng.computeMove(wBoard);
  const hitsW = eng.evalCacheHits;
  const rb = eng.computeMove(bBoard, { curSide: Side.BLACK });
  const hitsB = eng.evalCacheHits;
  utils.enableLogging();

  // Depth-2 search hits repeated leaf states via evalCache.
  assert.equals(hitsW > 0, true, `expected evalCacheHits > 0 for WHITE d2, got ${hitsW}`);
  assert.equals(hitsB >= 0, true);
  // Same piece placement with flipped sideToMove must NOT collide in evalCache.
  assert.notEquals(rw.score, rb.score, `WHITE and BLACK turn scores should differ: ${rw.score}`);

  // Exact parity on standard starting board at depth 2 and 3.
  const startBoard = new Board();
  const startEng = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const startRes = startEng.computeMove(startBoard);
  utils.enableLogging();
  assert.equals(startEng.evalCacheHits > 0, true, `expected evalCacheHits > 0 on starting board d3, got ${startEng.evalCacheHits}`);
  assert.notNull(startRes.action);
  // Re-evaluate directly with depth 0 on both WHITE and BLACK turn to confirm exact sideToMove isolation.
  const e0 = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const r0w = e0.computeMove(wBoard);
  const r0b = e0.computeMove(bBoard, { curSide: Side.BLACK });
  const r0w2 = e0.computeMove(wBoard);
  utils.enableLogging();
  assert.equals(r0w.score, r0w2.score);
  assert.notEquals(r0w.score, r0b.score);
});

addTest('B17 deterministic PVS null-window scout preserves exact scores, caller bounds, and timeout recovery', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));

  // 1. Exact parity vs bruteForceReference at depth 2 (White & Black, mixed det + stochastic).
  const d2Cases = [
    {
      name: 'd2 white tactical+castle+sac',
      board: mkBoard([
        whtRook(0, 7, 0), whtKing(2, 7, 0), whtRook(4, 7, 1),
        whtPawn(1, 5, 0), whtKnight(3, 5, 0),
        blkRook(0, 0, 0), blkKing(2, 0, 0), blkKnight(2, 3, 0),
        blkPawn(3, 2, 1),
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE,
      depth: 2,
    },
    {
      name: 'd2 black mixed+promo',
      board: mkBoard([
        whtKing(2, 7, 0), whtRook(0, 5, 0), whtKnight(3, 4, 0), whtPawn(1, 6, 0),
        blkKing(2, 0, 0), blkRook(4, 2, 0), blkKnight(1, 2, 1), blkPawn(3, 6, 0),
      ], { sideToMove: Side.BLACK }),
      side: Side.BLACK,
      depth: 2,
    },
  ];
  for (const { name, board, side, depth } of d2Cases) {
    const engine = new Engine({ maxDepth: depth, playingSide: side, timeLimitMillis: 30000 });
    const ref = bruteForceReference(board, side, depth);
    utils.disableLogging();
    const res = engine.computeMove(board);
    utils.enableLogging();
    assert.equals(
      Math.abs(res.score - ref.score) < 1e-9,
      true,
      `${name}: got ${res.score}, ref ${ref.score}`
    );
    assert.equals(isLegalAction(board, side, res.action), true, `${name} legal`);
  }

  // 2. Exact parity vs bruteForceReference at effective depthLimit 3
  //    (<= 5 pieces scales maxDepth=2 -> Math.round(2 * 1.3) = 3 plies in getDepthLimitForBoard).
  const d3Cases = [
    {
      name: 'd3 white compact pawn/attack',
      board: mkBoard([
        whtKing(2, 7, 0), whtPawn(1, 2, 0), whtPawn(3, 4, 0),
        blkKing(2, 0, 0), blkPawn(3, 3, 0),
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE,
    },
    {
      name: 'd3 black compact knight/pawn',
      board: mkBoard([
        whtKing(2, 7, 0), whtPawn(1, 6, 0),
        blkKing(2, 0, 0), blkKnight(2, 2, 0), blkPawn(3, 5, 0),
      ], { sideToMove: Side.BLACK }),
      side: Side.BLACK,
    },
  ];
  for (const { name, board, side } of d3Cases) {
    const engine = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 });
    const ref = bruteForceReference(board, side, 2);
    utils.disableLogging();
    const res = engine.computeMove(board);
    utils.enableLogging();
    assert.equals(
      Math.abs(res.score - ref.score) < 1e-9,
      true,
      `${name}: got ${res.score}, ref ${ref.score}`
    );
    assert.equals(isLegalAction(board, side, res.action), true, `${name} legal`);
  }

  // 3. Custom narrow and wide root windows are respected faithfully.
  const winBoard = d2Cases[0].board;
  const fullEng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const refFull = bruteForceReference(winBoard, Side.WHITE, 2);
  utils.disableLogging();
  const fullRes = fullEng.computeMove(winBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  const narrowLow = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(winBoard, { alpha: refFull.score + 5, beta: refFull.score + 10, curSide: Side.WHITE });
  const narrowHigh = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(winBoard, { alpha: refFull.score - 10, beta: refFull.score - 5, curSide: Side.WHITE });
  const wideRes = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(winBoard, { alpha: -500, beta: 500, curSide: Side.WHITE });
  utils.enableLogging();
  assert.equals(Math.abs(fullRes.score - refFull.score) < 1e-9, true, 'full window exact');
  assert.equals(Math.abs(wideRes.score - refFull.score) < 1e-9, true, 'wide window exact');
  assert.equals(narrowLow.bound, TT_BOUND.UPPER, 'narrow window above true score returns UPPER');
  assert.equals(narrowLow.score <= refFull.score + 5, true, 'narrowLow fail-soft <= alpha');
  assert.equals(narrowHigh.bound, TT_BOUND.LOWER, 'narrow window below true score returns LOWER');
  assert.equals(narrowHigh.score >= refFull.score - 5, true, 'narrowHigh fail-soft >= beta');

  // 4. Mid-search timeout recovery leaves engine exact for subsequent search.
  const startBoard = new Board();
  const followBoard = d3Cases[0].board;
  const timedEng = new Engine({ maxDepth: 6, playingSide: Side.WHITE, timeLimitMillis: 10 });
  const cleanEng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const timedRes = timedEng.computeMove(startBoard);
  assert.equals(isLegalAction(startBoard, Side.WHITE, timedRes.action), true, 'timed root legal');
  const followTimed = timedEng.computeMove(followBoard);
  const followClean = cleanEng.computeMove(followBoard);
  utils.enableLogging();
  assert.equals(isLegalAction(followBoard, Side.WHITE, followTimed.action), true, 'follow-up legal');
  assert.equals(followTimed.score >= -600 && followTimed.score <= 600, true, 'follow-up score finite');
  const timedRef = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  timedRef.computeMove(startBoard);
  const followExact = timedRef.computeMove(followBoard);
  utils.enableLogging();
  assert.equals(followExact.score, followClean.score, 'exact follow-up score after prior search');
  assert.deepEquals(followExact.action, followClean.action, 'exact follow-up action after prior search');
});

addTest('PR #145 regressions: non-mutable chance re-search, frontier PROMOTION_ATTACK, King short-circuits, and B52', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));

  // 1) Non-mutable SearchBoard chance-node with narrow window forcing bound1 !== EXACT (regression for effMax ReferenceError).
  const sbSq = empty8x5();
  sbSq[0][4] = blkKing(4, 0, 0);
  sbSq[1][0] = whtPawn(0, 1, 0);
  sbSq[0][1] = blkRook(1, 0, 0);
  sbSq[7][4] = whtKing(4, 7, 0);
  const sbBoard = new Board({ squares: sbSq, sideToMove: Side.WHITE });
  const sb = fromBoard(sbBoard);
  const sbEng = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const sbFull = sbEng.computeMove(sb, { curSide: Side.WHITE }, 1);
  const sbNarrow = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(sb, { curSide: Side.WHITE, alpha: sbFull.score - 20, beta: sbFull.score + 20 }, 1);
  utils.enableLogging();
  assert.equals(sbNarrow.score, sbFull.score, `non-mutable chance mismatch: ${sbNarrow.score} vs ${sbFull.score}`);

  // 2) Frontier PROMOTION_ATTACK (winFirst=true) with narrow window exercising bound1 !== EXACT re-search (effMin/effMax refresh).
  const mutFull = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 }).computeMove(sbBoard);
  const mutNarrow = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(sbBoard, { curSide: Side.WHITE, alpha: mutFull.score - 5, beta: mutFull.score + 5 });
  assert.equals(mutNarrow.score, mutFull.score, `frontier PROMOTION_ATTACK mismatch: ${mutNarrow.score} vs ${mutFull.score}`);

  // 3) B52: mutable PROMOTION_ATTACK vs defending PAWN promotes deterministically.
  const b52Sq = empty8x5();
  b52Sq[1][0] = whtPawn(0, 1, 0);
  b52Sq[0][1] = blkPawn(1, 0, 10);
  b52Sq[0][4] = blkKing(4, 0, 0);
  b52Sq[7][0] = whtKing(0, 7, 0);
  const b52Board = new Board({ squares: b52Sq, sideToMove: Side.WHITE });
  const loseRook = b52Board.makeMove([0, 1], [1, 0], EngineOutcome.ALWAYS_LOSE).setPromotion(PieceType.ROOK);
  const loseKnight = b52Board.makeMove([0, 1], [1, 0], EngineOutcome.ALWAYS_LOSE).setPromotion(PieceType.KNIGHT);
  const refB52 = Math.max(evaluate(loseRook, Side.WHITE), evaluate(loseKnight, Side.WHITE));
  utils.disableLogging();
  const b52Res = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 }).computeMove(b52Board);
  utils.enableLogging();
  assert.equals(b52Res.action.type, MoveType.PROMOTION_ATTACK);
  assert.equals(b52Res.score, refB52, `B52 score mismatch: ${b52Res.score} vs ${refB52}`);

  // 4) O(1) King-terminal short-circuit: ATTACK vs King, King attacking, King-vs-King, and PROMOTION_ATTACK vs King.
  const kvSq = empty8x5();
  kvSq[3][2] = blkKing(2, 3, 0);
  kvSq[4][2] = whtKing(2, 4, 0);
  const kvBoard = new Board({ squares: kvSq, sideToMove: Side.WHITE });
  utils.disableLogging();
  const kvRes = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 }).computeMove(kvBoard);
  utils.enableLogging();
  assert.equals(kvRes.score >= -184 && kvRes.score <= 184, true, `King-vs-King score out of bounds: ${kvRes.score}`);

  const pkSq = empty8x5();
  pkSq[1][0] = whtPawn(0, 1, 0);
  pkSq[0][1] = blkKing(1, 0, 0);
  pkSq[7][4] = whtKing(4, 7, 0);
  const pkBoard = new Board({ squares: pkSq, sideToMove: Side.WHITE });
  utils.disableLogging();
  const pkRes = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 }).computeMove(pkBoard);
  utils.enableLogging();
  assert.equals(pkRes.action.type, MoveType.PROMOTION_ATTACK);
  assert.equals(pkRes.action.promotion, PieceType.ROOK, `PROMOTION_ATTACK vs King expected ROOK, got ${JSON.stringify(pkRes.action)}`);

  // 5) Counter-move / EV ordering parity on starting board d3.
  const startBoard = new Board();
  utils.disableLogging();
  const d3 = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 30000 }).computeMove(startBoard);
  utils.enableLogging();
  assert.equals(isLegalAction(startBoard, Side.WHITE, d3.action), true);
  assert.equals(Number.isFinite(d3.score), true);
});

addTest('B55 computeBoardBounds: mathematically sound and strictly tighter than +/-600', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const toMut = (b) => {
    const m = new MutableSearchBoard();
    m.loadFromBoard(b);
    return m;
  };
  const checkSoundRec = (board, playingSide, curSide, pliesLeft, lo, hi, label) => {
    if (board.gameStatus !== GameStatus.IN_PROGRESS || pliesLeft === 0) {
      const val = board.gameStatus === GameStatus.DRAW
        ? drawContemptScore(board, playingSide)
        : evaluate(board, playingSide);
      assert.equals(val >= lo - 1e-9 && val <= hi + 1e-9, true,
        `${label}: val=${val} outside [${lo}, ${hi}]`);
      return;
    }
    const actions = genActions(board, curSide);
    const opp = curSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    for (let i = 0; i < actions.length; i++) {
      const a = actions[i];
      if (a.type === MoveType.ATTACK || a.type === MoveType.EN_PASSANT_ATTACK) {
        const bw = board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_WIN);
        const bl = board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_LOSE);
        checkSoundRec(bw, playingSide, opp, pliesLeft - 1, lo, hi, `${label} W:${a.type}`);
        checkSoundRec(bl, playingSide, opp, pliesLeft - 1, lo, hi, `${label} L:${a.type}`);
      } else if (a.type === MoveType.PROMOTION) {
        const p = board.makeMove(a.src, a.dst);
        checkSoundRec(p.setPromotion(PieceType.ROOK), playingSide, opp, pliesLeft - 1, lo, hi, `${label} PR`);
        checkSoundRec(p.setPromotion(PieceType.KNIGHT), playingSide, opp, pliesLeft - 1, lo, hi, `${label} PK`);
      } else if (a.type === MoveType.PROMOTION_ATTACK) {
        const pw = board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_WIN);
        const bl = board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_LOSE);
        checkSoundRec(pw.setPromotion(PieceType.ROOK), playingSide, opp, pliesLeft - 1, lo, hi, `${label} PAR`);
        checkSoundRec(pw.setPromotion(PieceType.KNIGHT), playingSide, opp, pliesLeft - 1, lo, hi, `${label} PAK`);
        checkSoundRec(bl, playingSide, opp, pliesLeft - 1, lo, hi, `${label} PAL`);
      } else {
        const bn = board.makeMove(a.src, a.dst);
        checkSoundRec(bn, playingSide, opp, pliesLeft - 1, lo, hi, `${label} ${a.type}`);
      }
    }
  };

  // 1) Starting board bounds are strictly tighter than [-600, 600] and always Float64Array.
  const startBoard = new Board();
  const sBounds = computeBoardBounds(toMut(startBoard), Side.WHITE, Side.WHITE, 2);
  const [sLo, sHi] = sBounds;
  assert.equals(sBounds instanceof Float64Array, true, 'computeBoardBounds returns Float64Array');
  assert.equals(sLo >= -600 && sLo < sHi && sHi <= 600, true, `start bounds ordered: [${sLo}, ${sHi}]`);
  assert.equals(sLo > -600 && sHi < 600, true, `start bounds tighter than +/-600: [${sLo}, ${sHi}]`);

  // 2) Negative-power sacrifice chain (-1,-1 -> 0 -> +1 -> +2) obeys phi conservation!
  const negSac = mkBoard([
    whtKing(2, 7, -1), whtPawn(1, 7, -1), whtPawn(3, 7, -1), whtRook(2, 6, -1),
    blkKing(2, 0, -2), blkPawn(1, 1, -2), blkRook(4, 2, -3)
  ]);
  const [nsLo, nsHi] = computeBoardBounds(toMut(negSac), Side.WHITE, Side.WHITE, 2);
  checkSoundRec(negSac, Side.WHITE, Side.WHITE, 2, nsLo, nsHi, 'negSac d2');

  // 3) Huge power disparity (high Rook/Knight usefulAttackCount!)
  const hiPow = mkBoard([
    whtKing(2, 7, 5), whtRook(2, 5, 4), whtKnight(1, 4, 3), whtPawn(0, 1, 2),
    blkKing(4, 0, -4), blkRook(2, 1, -5), blkKnight(3, 2, -3), blkPawn(1, 6, -2)
  ]);
  const [hpLo, hpHi] = computeBoardBounds(toMut(hiPow), Side.WHITE, Side.WHITE, 1);
  assert.equals(hpHi > 184, true, `high power diff board must allow eval > 184, got ${hpHi}`);
  checkSoundRec(hiPow, Side.WHITE, Side.WHITE, 1, hpLo, hpHi, 'hiPow d1');

  // 4) Non-tactical endgame at maxPlies=1 excludes unreachable +/-184 terminals!
  const endCalm = mkBoard([
    whtKing(2, 7, 0), whtPawn(0, 5, 0),
    blkKing(2, 0, 0), blkPawn(4, 2, 0)
  ]);
  const [ecLo, ecHi] = computeBoardBounds(toMut(endCalm), Side.WHITE, Side.WHITE, 1);
  assert.equals(ecLo > -184 && ecHi < 184, true,
    `calm endgame maxPlies=1 should exclude +/-184: [${ecLo}, ${ecHi}]`);
  // Tightening check: Kings cannot receive sacrifices, so max King delta is 0 -> +46 (NOT +92).
  assert.equals(ecHi < 70, true, `no bogus +46 King sacrifice bump expected: hi=${ecHi}`);
  checkSoundRec(endCalm, Side.WHITE, Side.WHITE, 1, ecLo, ecHi, 'endCalm d1');

  // 5) Missing King falls back safely to [-600, 600]
  const noKing = mkBoard([whtRook(0, 0, 0), blkRook(4, 7, 0)]);
  const [nkLo, nkHi] = computeBoardBounds(toMut(noKing), Side.WHITE, Side.WHITE, 2);
  assert.equals(nkLo, -600);
  assert.equals(nkHi, 600);

  // 6) Regression (Bug 1): negative-power pawn promotion resets power to 0 (Phi 0.5 -> 1.0, NKMaxPow >= 0).
  for (const kp of [10, 8]) {
    const negPromo = mkBoard([
      whtKing(4, 7, kp), whtPawn(2, 1, -2),
      blkKing(0, 0, kp)
    ], { sideToMove: Side.WHITE });
    const [npLo, npHi] = computeBoardBounds(toMut(negPromo), Side.WHITE, Side.WHITE, 1);
    checkSoundRec(negPromo, Side.WHITE, Side.WHITE, 1, npLo, npHi, `negPromo kp=${kp} d1`);
  }

  // 7) Regression (Bug 2): positive-power pawn promotion drops minNK to 0, raising enemy usefulAttackCount!
  const posPromo = mkBoard([
    whtKing(4, 0, 10), whtRook(2, 5, 40), whtRook(1, 7, 40), whtRook(3, 7, 40),
    blkKing(0, 0, 10), blkPawn(2, 6, 40)
  ], { sideToMove: Side.BLACK });
  const [ppLo, ppHi] = computeBoardBounds(toMut(posPromo), Side.WHITE, Side.BLACK, 1);
  checkSoundRec(posPromo, Side.WHITE, Side.BLACK, 1, ppLo, ppHi, 'posPromo d1');

  // 8) Regression: isKnownCapture = true with promoSrcSq for negative & positive pawn powers.
  const knownNegPromo = mkBoard([
    whtKing(4, 7, 10), whtPawn(1, 1, -3), whtRook(3, 6, 2),
    blkKing(4, 0, 10), blkRook(2, 0, 0)
  ], { sideToMove: Side.WHITE });
  const [knLo, knHi] = computeBoardBounds(
    toMut(knownNegPromo), Side.WHITE, Side.WHITE, 3, new Float64Array(2), true, 1 * 5 + 1);
  const knAfterWin = knownNegPromo.makeMove([1, 1], [2, 0], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.ROOK);
  checkSoundRec(knAfterWin, Side.WHITE, Side.BLACK, 2, knLo, knHi, 'knownNegPromo sub2');

  const knownPosPromo = mkBoard([
    whtKing(4, 0, 10), whtRook(2, 5, 40), whtRook(1, 7, 40), whtRook(3, 7, 40),
    blkKing(0, 0, 10), blkPawn(2, 6, 40)
  ], { sideToMove: Side.BLACK });
  // [2,6] -> [3,7] is a PROMOTION_ATTACK against whtRook(3,7,40)
  const [kpLo, kpHi] = computeBoardBounds(
    toMut(knownPosPromo), Side.WHITE, Side.BLACK, 2, new Float64Array(2), true, 6 * 5 + 2);
  const kpAfterWin = knownPosPromo.makeMove([2, 6], [3, 7], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.ROOK);
  checkSoundRec(kpAfterWin, Side.WHITE, Side.WHITE, 1, kpLo, kpHi, 'knownPosPromo sub1');
});

addTest('B55 Star2 probing & dynamic bounds: exact parity vs bruteForceReference and accurate bounds', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };

  // Position with immediate recapture & King capture tactics (exercises Star2 fail-low/fail-high!)
  const tacticCases = [
    {
      name: 'recapture MIN polarity',
      board: mkBoard([
        whtKing(2, 7, 0), whtRook(2, 4, 0), whtPawn(1, 5, 0),
        blkKing(2, 0, 0), blkRook(2, 2, 0), blkRook(0, 2, 0), blkPawn(3, 3, 0)
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE
    },
    {
      name: 'King-capture reply after attack',
      board: mkBoard([
        whtKing(2, 6, 0), whtRook(1, 5, 0), whtPawn(3, 4, 0),
        blkKing(2, 2, 0), blkRook(2, 4, 0), blkKnight(3, 2, 0)
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE
    },
    {
      name: 'promotion attack onto enemy King (Star2 probe)',
      board: mkBoard([
        whtKing(4, 7, 0), whtPawn(1, 1, 0), whtRook(0, 4, 0),
        blkKing(2, 0, 0), blkRook(3, 0, 0), blkKnight(2, 2, 0)
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE
    },
    {
      name: 'promotion attack with recapture',
      board: mkBoard([
        whtKing(4, 7, 0), whtPawn(1, 1, 0), whtRook(0, 4, 0),
        blkKing(3, 0, 0), blkRook(2, 0, 0), blkKnight(2, 2, 0)
      ], { sideToMove: Side.WHITE }),
      side: Side.WHITE
    },
    {
      name: 'draw risk near 40 half-moves',
      board: mkBoard([
        whtKing(2, 7, 0), whtRook(0, 6, 0),
        blkKing(2, 0, 0), blkRook(4, 1, 0)
      ], { sideToMove: Side.WHITE, halfMoveClock: 38 }),
      side: Side.WHITE,
      usesDrawContempt: true
    }
  ];

  // Explicit MAX-polarity test: playingSide=WHITE while curSide=BLACK (so oppSide=WHITE is MAX).
  {
    const maxPolBoard = mkBoard([
      whtKing(2, 7, 0), whtRook(2, 4, 0), whtKnight(3, 4, 1),
      blkKing(2, 0, 0), blkRook(2, 2, 0), blkPawn(1, 3, 0)
    ], { sideToMove: Side.BLACK });
    utils.disableLogging();
    const res = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(maxPolBoard, { curSide: Side.BLACK, alpha: -Infinity, beta: Infinity });
    utils.enableLogging();
    assert.equals(isLegalAction(maxPolBoard, Side.BLACK, res.action), true, 'MAX polarity legal');
    assert.equals(Number.isFinite(res.score), true, 'MAX polarity finite');
    // Narrow window forcing MAX-side Star2 fail-high / fail-low.
    utils.disableLogging();
    const low = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(maxPolBoard, { curSide: Side.BLACK, alpha: res.score + 3, beta: res.score + 8 });
    const high = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(maxPolBoard, { curSide: Side.BLACK, alpha: res.score - 8, beta: res.score - 3 });
    utils.enableLogging();
    assert.equals(low.bound, TT_BOUND.UPPER, 'MAX polarity narrow low must be UPPER');
    assert.equals(low.score <= res.score + 3, true, 'MAX polarity narrow low fail-soft');
    assert.equals(high.bound, TT_BOUND.LOWER, 'MAX polarity narrow high must be LOWER');
    assert.equals(high.score >= res.score - 3, true, 'MAX polarity narrow high fail-soft');
  }

  for (const { name, board, side, usesDrawContempt } of tacticCases) {
    utils.disableLogging();
    const res = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 }).computeMove(board);
    utils.enableLogging();
    assert.equals(isLegalAction(board, side, res.action), true, `${name} legal`);
    if (usesDrawContempt) {
      assert.equals(res.score, drawContemptScore(board, side),
        `${name}: expected draw contempt ${drawContemptScore(board, side)}, got ${res.score}`);
      continue;
    }
    const ref = bruteForceReference(board, side, 2);
    assert.equals(
      Math.abs(res.score - ref.score) < 1e-9,
      true,
      `${name}: got ${res.score}, ref ${ref.score}`
    );

    // Narrow windows above & below true score must return UPPER / LOWER (never EXACT!)
    utils.disableLogging();
    const low = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 })
      .computeMove(board, { alpha: ref.score + 3, beta: ref.score + 8, curSide: side });
    const high = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 })
      .computeMove(board, { alpha: ref.score - 8, beta: ref.score - 3, curSide: side });
    utils.enableLogging();
    assert.equals(low.bound, TT_BOUND.UPPER, `${name} narrow low must be UPPER`);
    assert.equals(low.score <= ref.score + 3, true, `${name} narrow low fail-soft`);
    assert.equals(high.bound, TT_BOUND.LOWER, `${name} narrow high must be LOWER`);
    assert.equals(high.score >= ref.score - 3, true, `${name} narrow high fail-soft`);
  }
});

addTest('B60 isPackedMoveLegalMutable: matches genPackedActionsMutable across perf positions & edge cases', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true, 'loadFromBoard must succeed');
    return mb;
  };

  // Exhaustive legal/type-mismatch check over all 12 perf positions for both sides.
  const outMoves = new Int32Array(128);
  for (const pos of PERF_POSITIONS) {
    const board = Board.fromJson(pos.boardJson);
    const mb = toMut(board);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const n = genPackedActionsMutable(mb, side, outMoves);
      const legalSet = new Set();
      for (let i = 0; i < n; i++) {
        const m = outMoves[i];
        legalSet.add(m);
        assert.equals(
          isPackedMoveLegalMutable(mb, m, side),
          true,
          `${pos.id} ${side} legal move ${m} must be accepted`
        );
        // Changing move type code to any other value must be rejected.
        const tc = (m >>> 12) & 0xF;
        const altTc = (tc + 1) % 7;
        const wrongType = (altTc << 12) | (m & 0xFFF);
        assert.equals(
          isPackedMoveLegalMutable(mb, wrongType, side),
          false,
          `${pos.id} ${side} wrong typeCode must be rejected`
        );
      }
      // Wrong side & malformed words must be rejected.
      assert.equals(isPackedMoveLegalMutable(mb, NO_PACKED_MOVE, side), false);
      assert.equals(isPackedMoveLegalMutable(mb, 0x10000 | outMoves[0], side), false);
      assert.equals(isPackedMoveLegalMutable(mb, (7 << 12) | (0 << 6) | 1, side), false);
      assert.equals(isPackedMoveLegalMutable(mb, (0 << 12) | (40 << 6) | 1, side), false);
      assert.equals(isPackedMoveLegalMutable(mb, (0 << 12) | (0 << 6) | 40, side), false);
      assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 0, 0, 0, 0), side), false);
      const opp = side === Side.WHITE ? Side.BLACK : Side.WHITE;
      if (n > 0) {
        assert.equals(isPackedMoveLegalMutable(mb, outMoves[0], opp), false);
      }
      assert.equals(legalSet.size, n, `${pos.id} ${side} unique generated moves`);
    }
  }

  // Dedicated edge cases: castling, en passant, pawn 2-step, promo/sac/attack, knight jump, rook block, king.
  {
    const castleBoard = mkBoard([
      new King({ side: Side.WHITE, position: [2, 7], power: 0, canCastle: true }),
      new Rook({ side: Side.WHITE, position: [0, 7], power: 0, canCastle: true }),
      new Rook({ side: Side.WHITE, position: [4, 7], power: 0, canCastle: true }),
      whtPawn(3, 7, 0), // blocks kingside castle
      blkKing(2, 0, 0)
    ]);
    const mb = toMut(castleBoard);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 4, 7), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 2, 7, 0, 7), Side.WHITE), false);
    // King cannot move onto friendly piece.
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 3, 7), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.SACRIFICE, 2, 7, 3, 7), Side.WHITE), false);
  }
  {
    const epTarget = blkPawn(2, 3, 0);
    const epBoard = mkBoard([
      whtKing(2, 7, 0), blkKing(2, 0, 0),
      whtPawn(1, 3, 0), epTarget
    ], { enPassant: epTarget });
    const mb = toMut(epBoard);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.EN_PASSANT_ATTACK, 1, 3, 2, 2), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.ATTACK, 1, 3, 2, 2), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.EN_PASSANT_ATTACK, 1, 3, 0, 2), Side.WHITE), false);
    const noEpMb = toMut(mkBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(1, 3, 0), blkPawn(2, 3, 0)]));
    assert.equals(isPackedMoveLegalMutable(noEpMb, pack(MOVE_TYPE_CODE.EN_PASSANT_ATTACK, 1, 3, 2, 2), Side.WHITE), false);
  }
  {
    const promoBoard = mkBoard([
      whtKing(4, 7, 0), blkKing(4, 0, 0),
      whtPawn(1, 1, 0),
      whtRook(0, 0, 0),   // friendly piece on promo rank -> PROMOTION (sacrifice-promo)
      blkKnight(2, 0, 0), // enemy piece on promo rank -> PROMOTION_ATTACK
      whtPawn(3, 4, 0),
      blkPawn(3, 3, 0)    // blocks 2-step push at (3,3)
    ]);
    const mb = toMut(promoBoard);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 1, 0), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 1, 1, 1, 0), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 0, 0), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.SACRIFICE, 1, 1, 0, 0), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.PROMOTION_ATTACK, 1, 1, 2, 0), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.ATTACK, 1, 1, 2, 0), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 3, 4, 3, 2), Side.WHITE), false);
  }
  {
    const pieceBoard = mkBoard([
      whtKing(4, 7, 0), blkKing(4, 0, 0),
      whtKnight(2, 4, 0), whtPawn(2, 3, 0), // occupied mid north for knight jump
      whtRook(0, 5, 0), blkPawn(0, 3, 0)    // blocks rook past (0,3)
    ]);
    const mb = toMut(pieceBoard);
    // Knight jump over occupied mid (2,3) allowed; over empty mid (3,4) rejected.
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 2, 4, 2, 2), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 2, 4, 4, 4), Side.WHITE), false);
    // Knight 1-step onto occupied friendly piece rejected.
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.SACRIFICE, 2, 4, 2, 3), Side.WHITE), false);
    // Rook cannot pass through (0,3).
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.ATTACK, 0, 5, 0, 3), Side.WHITE), true);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 0, 5, 0, 2), Side.WHITE), false);
    assert.equals(isPackedMoveLegalMutable(mb, pack(MOVE_TYPE_CODE.MOVE, 0, 5, 0, 1), Side.WHITE), false);
  }
});

addTest('B60 staged ttMove-first: illegal TT hint falls back cleanly & exact parity with B37 sizing', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };

  // Board with a clear tactic where staged ttMove-first hits both cutoffs and non-cutoffs.
  const board = mkBoard([
    whtKing(2, 7, 0), whtRook(1, 5, 0), whtPawn(3, 4, 0),
    blkKing(2, 0, 0), blkRook(2, 2, 0), blkPawn(1, 3, 0)
  ]);

  const ref = bruteForceReference(board, Side.WHITE, 2);
  const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  // Seed a bogus illegal shallow hint on a child board so depth check fails and ONLY
  // the ttMove-first hint path can see it; isPackedMoveLegalMutable must reject it cleanly.
  const child = board.makeMove([3, 4], [3, 3]);
  const childHash = computeBoardHash(child);
  engine.blackCache.set(childHash, {
    score: 99,
    action: { src: [2, 2], dst: [0, 0], type: MoveType.CASTLE }, // completely illegal!
    remainingDepth: 0,
    bound: TT_BOUND.LOWER
  });

  utils.disableLogging();
  const res = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(isLegalAction(board, Side.WHITE, res.action), true, 'must return legal move');
  assert.equals(Math.abs(res.score - ref.score) < 1e-9, true, `got ${res.score}, ref ${ref.score}`);

  // Re-running on same board warms evalCache & TT cleanly with exact parity.
  utils.disableLogging();
  const res2 = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(Math.abs(res2.score - ref.score) < 1e-9, true, `second run got ${res2.score}, ref ${ref.score}`);
  assert.equals(engine.cacheHits > 0, true, 'expected TT hit on repeated search');
});

addTest('B60 staged ttMove-first: exact d2 parity vs bruteForceReference across representative PERF_POSITIONS', () => {
  const sampleIds = [
    'pos-03-midgame-en-passant',
    'pos-05-midgame-rook-open-file-castle',
    'pos-07-tactical-black-king-threat',
    'pos-09-promotion-race',
    'pos-12-endgame-5-pieces'
  ];
  for (const id of sampleIds) {
    const pos = PERF_POSITIONS.find((p) => p.id === id);
    const board = Board.fromJson(pos.boardJson);
    const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    utils.disableLogging();
    const res = engine.computeMove(board);
    utils.enableLogging();
    assert.equals(isLegalAction(board, Side.WHITE, res.action), true, `${id} legal`);
    const ref = bruteForceReference(board, Side.WHITE, 2);
    assert.equals(
      Math.abs(res.score - ref.score) < 1e-9,
      true,
      `${id}: got ${res.score}, ref ${ref.score}`
    );
  }
});

addTest('B63 killer slots: quiet-only recording, 2-slot shift, dedup, depth bounds, and reset per search', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const mMove1 = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5);
  const mCastle = pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7);
  const mSac = pack(MOVE_TYPE_CODE.SACRIFICE, 1, 5, 1, 4);
  const mAtk = pack(MOVE_TYPE_CODE.ATTACK, 1, 5, 1, 4);
  const mEp = pack(MOVE_TYPE_CODE.EN_PASSANT_ATTACK, 1, 3, 2, 2);
  const mPromo = pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 1, 0);
  const mPromoAtk = pack(MOVE_TYPE_CODE.PROMOTION_ATTACK, 1, 1, 2, 0);

  // Quiet move type classification
  assert.equals(isQuietPackedMove(mMove1), true, 'MOVE is quiet');
  assert.equals(isQuietPackedMove(mCastle), true, 'CASTLE is quiet');
  assert.equals(isQuietPackedMove(mSac), true, 'SACRIFICE is quiet');
  assert.equals(isQuietPackedMove(mAtk), false, 'ATTACK is not quiet');
  assert.equals(isQuietPackedMove(mEp), false, 'EN_PASSANT_ATTACK is not quiet');
  assert.equals(isQuietPackedMove(mPromo), false, 'PROMOTION is not quiet');
  assert.equals(isQuietPackedMove(mPromoAtk), false, 'PROMOTION_ATTACK is not quiet');
  assert.equals(isQuietPackedMove(NO_PACKED_MOVE), false, 'NO_PACKED_MOVE is not quiet');

  const k1 = new Int32Array(64).fill(NO_PACKED_MOVE);
  const k2 = new Int32Array(64).fill(NO_PACKED_MOVE);

  // Depth bounds: depth <= 0 and depth >= 64 must be ignored
  recordKillerMove(k1, k2, 0, mMove1);
  assert.equals(k1[0], NO_PACKED_MOVE, 'depth 0 ignored');
  recordKillerMove(k1, k2, -1, mMove1);
  recordKillerMove(k1, k2, 64, mMove1);

  // Tacticals must be ignored
  for (const tac of [mAtk, mEp, mPromo, mPromoAtk]) {
    recordKillerMove(k1, k2, 2, tac);
  }
  assert.equals(k1[2], NO_PACKED_MOVE, 'tacticals must not populate k1');
  assert.equals(k2[2], NO_PACKED_MOVE, 'tacticals must not populate k2');

  // Quiet recording & 2-slot shifting
  recordKillerMove(k1, k2, 2, mMove1);
  assert.equals(k1[2], mMove1, 'first quiet -> k1');
  assert.equals(k2[2], NO_PACKED_MOVE, 'k2 remains empty');

  // Recording duplicate of k1 must NOT wipe k2
  recordKillerMove(k1, k2, 2, mCastle);
  assert.equals(k1[2], mCastle, 'second quiet -> k1');
  assert.equals(k2[2], mMove1, 'previous k1 shifted -> k2');
  recordKillerMove(k1, k2, 2, mCastle);
  assert.equals(k1[2], mCastle, 'duplicate k1 keeps k1');
  assert.equals(k2[2], mMove1, 'duplicate k1 preserves k2');

  // Distinct k2 cutoff promotes k2 to k1 and demotes k1 to k2
  recordKillerMove(k1, k2, 2, mMove1);
  assert.equals(k1[2], mMove1, 'k2 promoted to k1');
  assert.equals(k2[2], mCastle, 'old k1 demoted to k2');

  // Third distinct quiet move (SACRIFICE) shifts out oldest
  recordKillerMove(k1, k2, 2, mSac);
  assert.equals(k1[2], mSac, 'SACRIFICE -> k1');
  assert.equals(k2[2], mMove1, 'previous k1 -> k2');

  // Root computeMove resets killer tables before searching (sentinel check with depth 0)
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  engine._killer1[3] = mMove1;
  engine._killer2[3] = mCastle;
  const board = Board.fromJson(PERF_POSITIONS[0].boardJson);
  utils.disableLogging();
  engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine._killer1[3], NO_PACKED_MOVE, 'root computeMove resets _killer1');
  assert.equals(engine._killer2[3], NO_PACKED_MOVE, 'root computeMove resets _killer2');
});

addTest('B63 staged killers: cutoff skips movegen, rejects illegal killers, deduplicates, and updates bestMove', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  // White plays depth=1 root (isRoot=true); Black replies at depth=2 (!isRoot, depth>0).
  const board = mkBoard([
    whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(2, 6, 0), whtPawn(4, 6, 0),
    blkKing(2, 0, 0), blkRook(4, 1, 0), blkPawn(1, 2, 0)
  ]);
  const mb = toMut(board);
  const blackQuiet1 = pack(MOVE_TYPE_CODE.MOVE, 4, 1, 4, 2);
  const blackQuiet2 = pack(MOVE_TYPE_CODE.MOVE, 1, 2, 1, 3);
  const illegalKiller = pack(MOVE_TYPE_CODE.CASTLE, 4, 1, 2, 1);
  const childAfterW = board.makeMove([0, 6], [0, 5]);
  const childMb = toMut(childAfterW);
  assert.equals(isPackedMoveLegalMutable(childMb, blackQuiet1, Side.BLACK), true);
  assert.equals(isPackedMoveLegalMutable(childMb, blackQuiet2, Side.BLACK), true);
  assert.equals(isPackedMoveLegalMutable(childMb, illegalKiller, Side.BLACK), false);

  // 1. Staged killer cutoff at depth=2 (!isRoot) skips movegen (engine.killerCutoffs > 0)
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e._killer1[2] = blackQuiet1;
    e._killer2[2] = blackQuiet2;
    e.killerCutoffs = 0;
    utils.disableLogging();
    // High alpha forces immediate MIN alpha cutoff at depth=2 once a legal quiet killer is searched.
    const res = e.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.killerCutoffs > 0, true, `expected staged killer cutoff > 0, got ${e.killerCutoffs}`);
    assert.equals(res.bound, TT_BOUND.UPPER);
  }

  // 2. Illegal killer in _killer1[2] is rejected safely; valid _killer2[2] still cuts off
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e._killer1[2] = illegalKiller;
    e._killer2[2] = blackQuiet1;
    e.killerCutoffs = 0;
    utils.disableLogging();
    const res = e.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.killerCutoffs > 0, true, 'valid _killer2 must cut off after rejecting illegal _killer1');
    assert.equals(res.bound, TT_BOUND.UPPER);
  }

  // 3. Deduplication against preferred (ttMove) and each other: exact parity with bruteForceReference
  {
    const ref = bruteForceReference(board, Side.WHITE, 1);
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e.blackCache.set(computeBoardHash(childAfterW), {
      score: 500, // loose UPPER bound: does not cut off, only seeds preferred move
      action: { src: [4, 1], dst: [4, 2], type: MoveType.MOVE },
      remainingDepth: 0,
      bound: TT_BOUND.UPPER
    });
    e._killer1[2] = blackQuiet1; // duplicate of preferred
    e._killer2[2] = blackQuiet1; // duplicate of k1
    utils.disableLogging();
    const res = e.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(Math.abs(res.score - ref.score) < 1e-9, true, `dedup score got ${res.score}, ref ${ref.score}`);
    assert.equals(isLegalAction(board, Side.WHITE, res.action), true, 'dedup action legal');
  }

  // 4. Non-cutoff bestMove update at depth=2 when killer improves beta without cutting off
  {
    const ref2 = bruteForceReference(board, Side.WHITE, 1);
    const e2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e2._killer1[2] = blackQuiet1;
    e2._killer2[2] = blackQuiet2;
    e2.killerCutoffs = 0;
    utils.disableLogging();
    const res2 = e2.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(Math.abs(res2.score - ref2.score) < 1e-9, true, `non-cutoff got ${res2.score}, ref ${ref2.score}`);
    assert.equals(isLegalAction(board, Side.WHITE, res2.action), true);
    const ttChild = e2.blackCache.get(computeBoardHash(childAfterW));
    assert.equals(ttChild !== null && isLegalAction(childAfterW, Side.BLACK, ttChild.action), true, 'child TT action valid');
  }

  // 5. MAX-side staged killer cutoff at depth=2 (playingSide=BLACK, White moves at depth=1 -> Black MAX at depth=2)
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.BLACK, timeLimitMillis: 30000 });
    e._killer1[2] = blackQuiet1;
    e.killerCutoffs = 0;
    utils.disableLogging();
    // For MAX Black at depth=2, very low beta (-400) forces immediate beta cutoff.
    const res = e.computeMove(mb, { alpha: -500, beta: -400, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.killerCutoffs > 0, true, `MAX-side expected killer cutoff > 0, got ${e.killerCutoffs}`);
    assert.equals(res.bound, TT_BOUND.LOWER);
  }
});

addTest('B63 staged killers: exact d2 parity vs bruteForceReference across representative PERF_POSITIONS', () => {
  const sampleIds = [
    'pos-03-midgame-en-passant',
    'pos-05-midgame-rook-open-file-castle',
    'pos-07-tactical-black-king-threat',
    'pos-09-promotion-race',
    'pos-12-endgame-5-pieces'
  ];
  for (const id of sampleIds) {
    const pos = PERF_POSITIONS.find((p) => p.id === id);
    const board = Board.fromJson(pos.boardJson);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const engine = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 });
      utils.disableLogging();
      const res = engine.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: side });
      utils.enableLogging();
      assert.equals(isLegalAction(board, side, res.action), true, `${id} ${side} legal`);
      const ref = bruteForceReference(board, side, 2);
      assert.equals(
        Math.abs(res.score - ref.score) < 1e-9,
        true,
        `${id} ${side}: got ${res.score}, ref ${ref.score}`
      );
    }
  }
});
addTest('B70 evalCache AoS: 512 KiB 16384x2-way layout, exact hit including score === 0, NaN sentinel', () => {
  const EVAL_CACHE_BUCKETS = 16384;
  const EVAL_CACHE_BUCKET_MASK = EVAL_CACHE_BUCKETS - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  // Verify single shared 512 KiB ArrayBuffer with Uint32 keys and Float64 values.
  assert.equals(engine._evalKeys instanceof Uint32Array, true);
  assert.equals(engine._evalVals instanceof Float64Array, true);
  assert.equals(engine._evalKeys.buffer === engine._evalVals.buffer, true);
  assert.equals(engine._evalKeys.buffer.byteLength, EVAL_CACHE_BUCKETS * 32);
  assert.equals(engine._evalKeys.buffer.byteLength, 524288);

  // Fresh cache must be initialized with NaN sentinels in Float64 view (both ways).
  assert.equals(Number.isNaN(engine._evalVals[1]), true);
  assert.equals(Number.isNaN(engine._evalVals[3]), true);
  assert.equals(Number.isNaN(engine._evalVals[(EVAL_CACHE_BUCKETS - 1) * 4 + 1]), true);
  assert.equals(Number.isNaN(engine._evalVals[(EVAL_CACHE_BUCKETS - 1) * 4 + 3]), true);

  // Standard starting position is exactly symmetric -> evaluateMutable === 0.
  const startBoard = new Board();
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(startBoard), true);
  const expectedScore = evaluateMutable(mb, Side.WHITE);
  assert.equals(expectedScore, 0, 'Expected symmetric start position eval === 0');

  const eh1 = mb._h1 >>> 0;
  const eh2 = mb._h2 >>> 0;
  const bIdx = (eh1 ^ eh2) & EVAL_CACHE_BUCKET_MASK;
  const k0 = bIdx << 3;
  const v0 = (bIdx << 2) + 1;

  // Even if keys happen to equal (eh1, eh2) while value is NaN, must NOT hit.
  engine._evalKeys[k0] = eh1;
  engine._evalKeys[k0 + 1] = eh2;
  engine._evalVals[v0] = NaN;
  utils.disableLogging();
  const r1 = engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(r1.score, 0);
  assert.equals(engine.evalCacheHits, 0, 'NaN sentinel must prevent false hit even when keys match');
  assert.equals(engine._evalKeys[k0], eh1);
  assert.equals(engine._evalKeys[k0 + 1], eh2);
  assert.equals(engine._evalVals[v0], 0);
  assert.equals(Number.isNaN(engine._evalVals[v0]), false);

  // Second probe with identical (board, WHITE) must hit and return exact 0 (not confused with NaN).
  utils.disableLogging();
  const r2 = engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(r2.score, 0);
  assert.equals(engine.evalCacheHits, 1, 'score === 0 must produce an exact evalCache hit');
});

addTest('B70 evalCache AoS: WHITE vs BLACK on same position hash to distinct keys and never cross-hit', () => {
  const EVAL_CACHE_BUCKETS = 16384;
  const EVAL_CACHE_BUCKET_MASK = EVAL_CACHE_BUCKETS - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[2][2] = whtRook(2, 2, 0);
  sq[1][1] = whtPawn(1, 1, 0);
  sq[7][4] = whtKing(4, 7, 0);
  const baseBoard = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mbWhite = new MutableSearchBoard();
  assert.equals(mbWhite.loadFromBoard(baseBoard), true);
  assert.equals(mbWhite._stmBit, 0);

  const blackBoard = new Board({ squares: sq, sideToMove: Side.BLACK });
  const mbBlack = new MutableSearchBoard();
  assert.equals(mbBlack.loadFromBoard(blackBoard), true);
  assert.equals(mbBlack._stmBit, 1);

  // Underlying board-only Zobrist hashes match for WHITE and BLACK.
  assert.equals(mbWhite._h1 >>> 0, mbBlack._h1 >>> 0);
  assert.equals(mbWhite._h2 >>> 0, mbBlack._h2 >>> 0);

  const eh1W = mbWhite._h1 >>> 0;
  const eh2W = mbWhite._h2 >>> 0;
  const eh1B = (mbBlack._h1 ^ SIDE_TO_MOVE_HI[1]) >>> 0;
  const eh2B = (mbBlack._h2 ^ SIDE_TO_MOVE_LO[1]) >>> 0;
  assert.equals(eh1W !== eh1B || eh2W !== eh2B, true, 'WHITE and BLACK evalCache keys must differ');

  const bIdxW = (eh1W ^ eh2W) & EVAL_CACHE_BUCKET_MASK;
  const bIdxB = (eh1B ^ eh2B) & EVAL_CACHE_BUCKET_MASK;
  const k0W = bIdxW << 3;
  const v0W = (bIdxW << 2) + 1;
  const k0B = bIdxB << 3;
  const v0B = (bIdxB << 2) + 1;

  // Populate WHITE slot (way-0), then poison its stored value to detect any cross-hit.
  utils.disableLogging();
  const rw1 = engine.computeMove(mbWhite, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine._evalKeys[k0W], eh1W);
  assert.equals(engine._evalKeys[k0W + 1], eh2W);
  assert.equals(engine._evalVals[v0W], rw1.score);
  engine._evalVals[v0W] = 123.45;

  // Probing BLACK must miss, NOT return WHITE's poisoned 123.45, and store under (eh1B, eh2B) in way-0.
  const expectedBlack = evaluateMutable(mbBlack, Side.WHITE);
  utils.disableLogging();
  const rb1 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 0, 'BLACK must not cross-hit WHITE entry');
  assert.equals(rb1.score, expectedBlack);
  assert.notEquals(rb1.score, 123.45);
  assert.equals(engine._evalKeys[k0B], eh1B);
  assert.equals(engine._evalKeys[k0B + 1], eh2B);
  assert.equals(engine._evalVals[v0B], expectedBlack);

  // Even if BLACK's bucket way-0 holds WHITE's exact key/value, BLACK must still miss (no cross-hit).
  engine._evalKeys[k0B] = eh1W;
  engine._evalKeys[k0B + 1] = eh2W;
  engine._evalVals[v0B] = 123.45;
  engine._evalVals[v0B + 2] = NaN;
  utils.disableLogging();
  const rb2 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 0, 'BLACK must not cross-hit WHITE key even on bucket collision');
  assert.equals(rb2.score, expectedBlack);

  // Re-probe BLACK (now cached in way-0) -> hit; re-probe WHITE -> hits poisoned 123.45.
  utils.disableLogging();
  const rb3 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1);
  assert.equals(rb3.score, expectedBlack);

  if (bIdxW !== bIdxB) {
    utils.disableLogging();
    const rw2 = engine.computeMove(mbWhite, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(engine.evalCacheHits, 2);
    assert.equals(rw2.score, 123.45);
  }
});

addTest('B70 resetCache: fills Float64Array view with NaN sentinel and clears hits', () => {
  const EVAL_CACHE_BUCKETS = 16384;
  const EVAL_CACHE_BUCKET_MASK = EVAL_CACHE_BUCKETS - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const board = new Board();
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(board), true);

  const eh1 = mb._h1 >>> 0;
  const eh2 = mb._h2 >>> 0;
  const bIdx = (eh1 ^ eh2) & EVAL_CACHE_BUCKET_MASK;
  const v0 = (bIdx << 2) + 1;

  utils.disableLogging();
  engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1);
  assert.equals(Number.isNaN(engine._evalVals[v0]), false);
  engine.cacheHits = 5;
  engine.killerCutoffs = 3;

  engine._resetCache();

  assert.equals(engine.cacheHits, 0);
  assert.equals(engine.evalCacheHits, 0);
  assert.equals(engine.killerCutoffs, 0);
  for (let i = 0; i < EVAL_CACHE_BUCKETS; i++) {
    const base = i << 2;
    if (!Number.isNaN(engine._evalVals[base + 1]) || !Number.isNaN(engine._evalVals[base + 3])) {
      assert.equals(true, false, `bucket ${i} Float64 sentinel was not NaN after resetCache`);
    }
  }

  // Also ensure zeroed key (0, 0) cannot produce a false hit after resetCache.
  engine._evalKeys[0] = 0;
  engine._evalKeys[1] = 0;
  assert.equals(Number.isNaN(engine._evalVals[1]), true);

  // Re-probing original board must miss after resetCache.
  utils.disableLogging();
  const afterReset = engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(afterReset.score, 0);
  assert.equals(engine.evalCacheHits, 0, 'evalCache must miss immediately after resetCache');
});

addTest('B70 isDet bitmask: ((0x53 >>> tc) & 1) !== 0 matches deterministic move type codes', () => {
  assert.equals(MOVE_TYPE_CODE.MOVE, 0);
  assert.equals(MOVE_TYPE_CODE.CASTLE, 1);
  assert.equals(MOVE_TYPE_CODE.ATTACK, 2);
  assert.equals(MOVE_TYPE_CODE.EN_PASSANT_ATTACK, 3);
  assert.equals(MOVE_TYPE_CODE.PROMOTION, 4);
  assert.equals(MOVE_TYPE_CODE.PROMOTION_ATTACK, 5);
  assert.equals(MOVE_TYPE_CODE.SACRIFICE, 6);

  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.MOVE), true);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.CASTLE), true);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.PROMOTION), true);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.SACRIFICE), true);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.ATTACK), false);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.EN_PASSANT_ATTACK), false);
  assert.equals(isDeterministicMoveTypeCode(MOVE_TYPE_CODE.PROMOTION_ATTACK), false);

  for (let tc = 0; tc < 16; tc++) {
    const expected = tc === MOVE_TYPE_CODE.MOVE ||
      tc === MOVE_TYPE_CODE.CASTLE ||
      tc === MOVE_TYPE_CODE.PROMOTION ||
      tc === MOVE_TYPE_CODE.SACRIFICE;
    const mask = ((0x53 >>> tc) & 1) !== 0;
    assert.equals(mask, expected, `bitmask mismatch for tc=${tc}`);
    assert.equals(isDeterministicMoveTypeCode(tc), expected, `helper mismatch for tc=${tc}`);
  }
});

addTest('B73 follow-up table: _followUpMoves Int32Array(2560) reset at root computeMove and resetCache', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const mMove = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5);
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  assert.equals(engine._followUpMoves instanceof Int32Array, true, '_followUpMoves is Int32Array');
  assert.equals(engine._followUpMoves.length, 2560, '_followUpMoves length is 2560');
  assert.equals(engine._moveStack instanceof Int32Array, true, '_moveStack is Int32Array');
  assert.equals(engine._moveStack.length, 64, '_moveStack length is 64');
  assert.equals(typeof engine.resetCache, 'function', 'resetCache exposed');

  // 1. Root computeMove resets _followUpMoves, _moveStack, and followUpCutoffs
  engine._followUpMoves[123] = mMove;
  engine._followUpMoves[2559] = mMove;
  engine._moveStack[0] = 42;
  engine._moveStack[5] = 77;
  engine.followUpCutoffs = 9;
  const board = Board.fromJson(PERF_POSITIONS[0].boardJson);
  utils.disableLogging();
  engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine._followUpMoves[123], 0, 'root computeMove resets _followUpMoves[123]');
  assert.equals(engine._followUpMoves[2559], 0, 'root computeMove resets _followUpMoves[2559]');
  assert.equals(engine._moveStack[0], -1, 'root computeMove resets _moveStack[0]');
  assert.equals(engine._moveStack[5], -1, 'root computeMove resets _moveStack[5]');
  assert.equals(engine.followUpCutoffs, 0, 'root computeMove resets followUpCutoffs');

  // 2. resetCache resets _followUpMoves, _moveStack, and followUpCutoffs
  engine._followUpMoves[456] = mMove;
  engine._moveStack[2] = 88;
  engine.followUpCutoffs = 7;
  engine.resetCache();
  assert.equals(engine._followUpMoves[456], 0, 'resetCache resets _followUpMoves');
  assert.equals(engine._moveStack[2], -1, 'resetCache resets _moveStack');
  assert.equals(engine.followUpCutoffs, 0, 'resetCache resets followUpCutoffs');
});

addTest('B73 staged follow-up: records quiet cutoff, skips movegen, rejects illegal, deduplicates against preferred/cm/k1/k2/moves', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const moveKey = (x1, y1, x2, y2) => ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  // White plays depth=1 root (isRoot=true); Black replies at depth=2 (!isRoot, depth>=2).
  // Grandparent White move key lives in _moveStack[0].
  const board = mkBoard([
    whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(2, 6, 0), whtPawn(4, 6, 0),
    blkKing(2, 0, 0), blkRook(4, 1, 0), blkPawn(1, 2, 0)
  ]);
  const mb = toMut(board);
  const prevOwnKey = moveKey(2, 7, 1, 7); // hypothetical depth-0 Black move key
  const blackQuiet1 = pack(MOVE_TYPE_CODE.MOVE, 4, 1, 4, 2);
  const blackQuiet2 = pack(MOVE_TYPE_CODE.MOVE, 1, 2, 1, 3);
  const illegalFu = pack(MOVE_TYPE_CODE.CASTLE, 4, 1, 2, 1);
  const childAfterW = board.makeMove([0, 6], [0, 5]);
  const childMb = toMut(childAfterW);
  assert.equals(isPackedMoveLegalMutable(childMb, blackQuiet1, Side.BLACK), true);
  assert.equals(isPackedMoveLegalMutable(childMb, blackQuiet2, Side.BLACK), true);
  assert.equals(isPackedMoveLegalMutable(childMb, illegalFu, Side.BLACK), false);

  // 1. Staged follow-up cutoff at depth=2 skips movegen (MIN side, playingSide=WHITE)
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e._moveStack[0] = prevOwnKey;
    e._followUpMoves[prevOwnKey] = blackQuiet1;
    e.followUpCutoffs = 0;
    utils.disableLogging();
    // High alpha forces immediate MIN alpha cutoff at depth=2 once staged followUp is searched.
    const res = e.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.followUpCutoffs > 0, true, `expected staged followUp cutoff > 0, got ${e.followUpCutoffs}`);
    assert.equals(res.bound, TT_BOUND.UPPER);
  }

  // 2. MAX-side staged follow-up cutoff at depth=2 (playingSide=BLACK)
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.BLACK, timeLimitMillis: 30000 });
    e._moveStack[0] = prevOwnKey;
    e._followUpMoves[prevOwnKey] = blackQuiet1;
    e.followUpCutoffs = 0;
    utils.disableLogging();
    const res = e.computeMove(mb, { alpha: -500, beta: -400, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.followUpCutoffs > 0, true, `MAX-side expected followUp cutoff > 0, got ${e.followUpCutoffs}`);
    assert.equals(res.bound, TT_BOUND.LOWER);
  }

  // 3. Illegal follow-up is rejected safely; valid k1 cuts off first and replaces it in _followUpMoves
  {
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e._moveStack[0] = prevOwnKey;
    e._followUpMoves[prevOwnKey] = illegalFu;
    e._killer1[2] = blackQuiet1;
    e.followUpCutoffs = 0;
    e.killerCutoffs = 0;
    utils.disableLogging();
    const res = e.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(e.killerCutoffs > 0, true, 'valid k1 must cut off after rejecting illegal followUp');
    assert.equals(e._followUpMoves[prevOwnKey] !== illegalFu, true, 'k1 cutoff replaces illegal followUp');
    assert.equals(e._followUpMoves[prevOwnKey], blackQuiet1, 'k1 cutoff records valid blackQuiet1 into _followUpMoves');
    assert.equals(res.bound, TT_BOUND.UPPER);
  }

  // 4. Recording a quiet cutoff into _followUpMoves[prevOwnMoveKey] (and NOT recording a capture cutoff)
  {
    // Use a +4 Black rook so its capture of White's pawn on the 4th file is positive-EV
    // (after B79 demotes 50/50 neg-EV Rook-vs-Pawn captures below quiet moves).
    const capBoard = mkBoard([
      whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(2, 6, 0), whtPawn(4, 6, 0),
      blkKing(2, 0, 0), blkRook(4, 1, 4), blkPawn(1, 2, 0)
    ]);
    const capMb = toMut(capBoard);
    const eCap = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    eCap._moveStack[0] = prevOwnKey;
    eCap._followUpMoves[prevOwnKey] = 0;
    utils.disableLogging();
    eCap.computeMove(capMb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(eCap._followUpMoves[prevOwnKey], 0, 'capture cutoff must not pollute _followUpMoves');

    // Move whtPawn off the 4th file so Black's highest-priority cutoff at depth=2 is a quiet MOVE.
    const quietBoard = mkBoard([
      whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(2, 6, 0), whtPawn(3, 6, 0),
      blkKing(2, 0, 0), blkRook(4, 1, 0), blkPawn(1, 2, 0)
    ]);
    const quietMb = toMut(quietBoard);
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e._moveStack[0] = prevOwnKey;
    e._followUpMoves[prevOwnKey] = 0;
    utils.disableLogging();
    e.computeMove(quietMb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    const recorded = e._followUpMoves[prevOwnKey];
    assert.equals(recorded !== 0, true, `expected quiet cutoff recorded into _followUpMoves[${prevOwnKey}], got ${recorded}`);
    assert.equals((recorded >>> 12) & 0xF, MOVE_TYPE_CODE.MOVE, 'recorded follow-up must be MOVE');
  }

  // 5. Deduplication against preferred (ttMove), k1, k2, and moves[] (and exact parity)
  {
    const ref = bruteForceReference(board, Side.WHITE, 1);
    const e = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    e.blackCache.set(computeBoardHash(childAfterW), {
      score: 500, // loose UPPER bound: does not cut off, seeds preferred move
      action: { src: [4, 1], dst: [4, 2], type: MoveType.MOVE },
      remainingDepth: 0,
      bound: TT_BOUND.UPPER
    });
    e._moveStack[0] = prevOwnKey;
    e._followUpMoves[prevOwnKey] = blackQuiet1; // duplicate of preferred
    e._killer1[2] = blackQuiet1; // duplicate of preferred & followUp
    e._killer2[2] = blackQuiet2;
    utils.disableLogging();
    const res = e.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(Math.abs(res.score - ref.score) < 1e-9, true, `dedup score got ${res.score}, ref ${ref.score}`);
    assert.equals(isLegalAction(board, Side.WHITE, res.action), true, 'dedup action legal');
  }

  // 6. Real root search populates _followUpMoves via _moveStack without throwing
  {
    const pBoard = Board.fromJson(PERF_POSITIONS[0].boardJson);
    const e = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    utils.disableLogging();
    const res = e.computeMove(pBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
    utils.enableLogging();
    let nonZero = 0;
    for (let i = 0; i < 2560; i++) {
      if (e._followUpMoves[i] !== 0) nonZero++;
    }
    assert.equals(nonZero > 0, true, `expected root d3 search to populate _followUpMoves, got ${nonZero}`);
    assert.equals(e.followUpCutoffs > 0, true, `expected root d3 search to hit followUpCutoffs > 0, got ${e.followUpCutoffs}`);
    assert.equals(isLegalAction(pBoard, Side.WHITE, res.action), true);
  }
});

addTest('B73 staged follow-up: exact d2 parity vs bruteForceReference across representative PERF_POSITIONS', () => {
  const sampleIds = [
    'pos-03-midgame-en-passant',
    'pos-05-midgame-rook-open-file-castle',
    'pos-07-tactical-black-king-threat',
    'pos-09-promotion-race',
    'pos-12-endgame-5-pieces'
  ];
  for (const id of sampleIds) {
    const pos = PERF_POSITIONS.find((p) => p.id === id);
    const board = Board.fromJson(pos.boardJson);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const engine = new Engine({ maxDepth: 2, playingSide: side, timeLimitMillis: 30000 });
      utils.disableLogging();
      const res = engine.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: side });
      utils.enableLogging();
      assert.equals(isLegalAction(board, side, res.action), true, `${id} ${side} legal`);
      const ref = bruteForceReference(board, side, 2);
      assert.equals(
        Math.abs(res.score - ref.score) < 1e-9,
        true,
        `${id} ${side}: got ${res.score}, ref ${ref.score}`
      );
    }
  }
});

addTest('B56 orderRootMovesByPrevScores: orders by descending prevScores, keeps pvPacked first, preserves tie-breaks', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const mPv = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5);
  const mA = pack(MOVE_TYPE_CODE.MOVE, 1, 6, 1, 5);
  const mB = pack(MOVE_TYPE_CODE.MOVE, 2, 6, 2, 5);
  const mC = pack(MOVE_TYPE_CODE.MOVE, 3, 6, 3, 5);
  const mD = pack(MOVE_TYPE_CODE.MOVE, 4, 6, 4, 5);
  const mUnscored1 = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 4);
  const mUnscored2 = pack(MOVE_TYPE_CODE.MOVE, 1, 6, 1, 4);

  // Input order mimics orderPackedMoves output: mPv first with prio 10000, rest with distinct prios.
  const moves = new Int32Array([
    (10000 << 16) | mPv,
    (520 << 16) | mA,
    (515 << 16) | mB,
    (510 << 16) | mUnscored1,
    (508 << 16) | mC,
    (505 << 16) | mUnscored2,
    (502 << 16) | mD
  ]);
  const prevMoves = new Int32Array([mPv, mA, mB, mC, mD]);
  // Give mC > (mB == mD) > mA, and mD higher than mPv to verify pvPacked stays at index 0.
  const prevScores = new Float64Array([1.0, -2.5, 0.5, 3.0, 0.5]);
  const outKeys = new Float64Array(128);

  orderRootMovesByPrevScores(moves, 7, mPv, prevMoves, prevScores, 5, outKeys);

  assert.equals(moves[0] & 0xFFFF, mPv, 'pvPacked must remain strictly first at index 0');
  assert.equals(moves[1] & 0xFFFF, mC, 'highest non-PV score (3.0) comes second');
  assert.equals(moves[2] & 0xFFFF, mB, 'tie-break (0.5): mB before mD preserves original order');
  assert.equals(moves[3] & 0xFFFF, mD, 'tie-break (0.5): mD follows mB');
  assert.equals(moves[4] & 0xFFFF, mA, 'lowest scored move (-2.5) follows higher scored moves');
  assert.equals(moves[5] & 0xFFFF, mUnscored1, 'unscored moves sink after scored moves preserving order');
  assert.equals(moves[6] & 0xFFFF, mUnscored2, 'second unscored move stays last');

  assert.equals(outKeys[0], 1.0);
  assert.equals(outKeys[1], 3.0);
  assert.equals(outKeys[2], 0.5);
  assert.equals(outKeys[3], 0.5);
  assert.equals(outKeys[4], -2.5);
  assert.equals(Number.isNaN(outKeys[5]), true);
  assert.equals(Number.isNaN(outKeys[6]), true);

  // Without matching pvPacked at index 0, index 0 participates in score sorting.
  const movesNoPv = new Int32Array([
    (520 << 16) | mA,
    (515 << 16) | mB,
    (508 << 16) | mC
  ]);
  orderRootMovesByPrevScores(movesNoPv, 3, NO_PACKED_MOVE, prevMoves, prevScores, 5, outKeys);
  assert.equals(movesNoPv[0] & 0xFFFF, mC);
  assert.equals(movesNoPv[1] & 0xFFFF, mB);
  assert.equals(movesNoPv[2] & 0xFFFF, mA);
});

addTest('B56 rootPrevMoves/rootPrevScores: pre-allocated, populated on iterDepth >= 1, reset on computeMove and resetCache', () => {
  const board = Board.fromJson(PERF_POSITIONS[0].boardJson);
  const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  assert.equals(engine._rootPrevMoves instanceof Int32Array, true);
  assert.equals(engine._rootPrevMoves.length, 128);
  assert.equals(engine._rootPrevScores instanceof Float64Array, true);
  assert.equals(engine._rootPrevScores.length, 128);
  assert.equals(engine.rootPrevCount, 0);

  utils.disableLogging();
  const res = engine.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  assert.notNull(res.action);
  const legalCount = genActions(board, Side.WHITE).length;
  assert.equals(engine.rootPrevCount, legalCount, 'all root moves recorded on completed iterDepth >= 1');
  for (let i = 0; i < engine.rootPrevCount; i++) {
    assert.equals(Number.isFinite(engine._rootPrevScores[i]), true);
  }

  engine.resetCache();
  assert.equals(engine.rootPrevCount, 0, 'resetCache clears rootPrevCount');

  // maxDepth === 0 does not record iterDepth >= 1 scores, and resets stale count.
  const e0 = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  e0.rootPrevCount = 5;
  utils.disableLogging();
  e0.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  assert.equals(e0.rootPrevCount, 0, 'root computeMove resets stale rootPrevCount');
});

addTest('B40 shouldRescueRootPartial: adopts on move0 drop >= 1.5 or sibling beating move0; rejects if move0 unfinished', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const pv = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5);
  const alt = pack(MOVE_TYPE_CODE.MOVE, 1, 6, 1, 5);

  // Move 0 unfinished -> NEVER adopt
  assert.equals(shouldRescueRootPartial(true, true, false, NaN, 2.0, alt, pv, 5.0), false);
  // Not timed out or rescue inactive -> NEVER adopt
  assert.equals(shouldRescueRootPartial(false, true, true, 0.0, 2.0, alt, pv, 5.0), false);
  assert.equals(shouldRescueRootPartial(true, false, true, 0.0, 2.0, alt, pv, 5.0), false);
  // No partial best -> NEVER adopt
  assert.equals(shouldRescueRootPartial(true, true, true, 0.0, 2.0, NO_PACKED_MOVE, pv, -Infinity), false);
  // Move 0 finished, dropped by >= 1.5, no sibling beat it -> adopt (updated score)
  assert.equals(shouldRescueRootPartial(true, true, true, 0.5, 2.0, pv, pv, 0.5), true);
  // Move 0 finished, dropped by 1.49, no sibling beat it -> do NOT adopt
  assert.equals(shouldRescueRootPartial(true, true, true, 0.51, 2.0, pv, pv, 0.51), false);
  // Move 0 finished, dropped by only 0.1, but sibling strictly beat move 0 -> adopt sibling
  assert.equals(shouldRescueRootPartial(true, true, true, 1.9, 2.0, alt, pv, 1.95), true);
  // Move 0 finished, equal sibling -> do NOT adopt
  assert.equals(shouldRescueRootPartial(true, true, true, 1.9, 2.0, alt, pv, 1.9), false);
});

addTest('B40 root fail-low rescue: gated to timeLimitMillis <= 5000 and preserves promotion', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[1][4] = whtPawn(4, 1, 0); // promotion move available at (4,1)->(4,0)
  sq[6][0] = whtPawn(0, 6, 0);
  sq[6][1] = whtPawn(1, 6, 0);
  sq[6][2] = whtPawn(2, 6, 0);
  sq[7][2] = whtKing(2, 7, 0);
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });

  // Verify fixed-depth / > 5000ms engine never triggers rescue or tail pruning counters.
  const fixedEng = new Engine({ maxDepth: 4, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const fixedRes = fixedEng.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  assert.equals(fixedEng.rootRescueCount, 0);
  assert.equals(fixedEng.rootTailPrunedCount, 0);
  assert.equals(isLegalAction(board, Side.WHITE, fixedRes.action), true);

  // Verify time-capped engine (<= 5000ms) with a real timeout returns a legal move and valid promotion if promo.
  const cappedEng = new Engine({ maxDepth: 6, playingSide: Side.WHITE, timeLimitMillis: 25 });
  utils.disableLogging();
  const cappedRes = cappedEng.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  assert.notNull(cappedRes.action);
  assert.equals(isLegalAction(board, Side.WHITE, cappedRes.action), true);
  if (cappedRes.action.type === MoveType.PROMOTION ||
      cappedRes.action.type === MoveType.PROMOTION_ATTACK) {
    assert.equals(
      cappedRes.action.promotion === PieceType.ROOK ||
      cappedRes.action.promotion === PieceType.KNIGHT,
      true,
      `rescued/returned promo move must have valid promotion, got ${cappedRes.action.promotion}`
    );
  }
});

addTest('B56 isRootTailPruneProtected: never prunes promotions or attacks targeting KING', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const codes = new Int8Array(40);
  const kingSq = 0 * 5 + 2;
  const pawnSq = 2 * 5 + 2;
  codes[kingSq] = 8 | 4; // black KING
  codes[pawnSq] = 8 | 1; // black PAWN

  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.PROMOTION, 0, 1, 0, 0), codes), true);
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.PROMOTION_ATTACK, 1, 1, 2, 0), codes), true);
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.ATTACK, 2, 3, 2, 0), codes), true, 'attack on king');
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.ATTACK, 2, 3, 2, 2), codes), false, 'attack on pawn');
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5), codes), false, 'quiet move');
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7), codes), false, 'castle');
  assert.equals(isRootTailPruneProtected(pack(MOVE_TYPE_CODE.SACRIFICE, 0, 6, 1, 6), codes), false, 'sacrifice');
});

addTest('B56 late-budget root-tail pruning: inactive when timeLimitMillis > 5000, active when <= 5000 & iterDepth >= 4 & elapsed >= 0.65 * limit', () => {
  const board = Board.fromJson(PERF_POSITIONS[6].boardJson); // tactical position with wide root score spread
  const origNow = performance.now;

  // 1. With timeLimitMillis > 5000, even if clock jumps past 65% of limit, tail pruning MUST stay inactive.
  let calls = 0;
  try {
    performance.now = () => {
      calls++;
      // Return startMs=0, then 25000 (83% of 30000ms) during search so it would prune if ungated.
      return calls === 1 ? 0 : 25000;
    };
    const engLong = new Engine({ maxDepth: 4, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    utils.disableLogging();
    const resLong = engLong.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
    utils.enableLogging();
    assert.equals(engLong.rootTailPrunedCount, 0, 'tail pruning must be inactive when timeLimitMillis > 5000');
    assert.equals(isLegalAction(board, Side.WHITE, resLong.action), true);
  } finally {
    performance.now = origNow;
  }

  // 2. With timeLimitMillis === 5000 and clock reading 70% of limit during iterDepth === 4,
  //    wait until iterDepth >= 4 starts (using a realistic board where d0..d3 complete quickly),
  //    then verify tail pruning activates or stays safe with a non-null legal move.
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[1][2] = blkRook(2, 1, 0);
  sq[2][2] = whtRook(2, 2, 0);
  sq[6][0] = whtPawn(0, 6, 0);
  sq[6][4] = whtPawn(4, 6, 0);
  sq[7][2] = whtKing(2, 7, 0);
  sq[7][0] = whtRook(0, 7, 0);
  sq[1][0] = blkPawn(0, 1, 0);
  sq[1][4] = blkPawn(4, 1, 0);
  sq[0][0] = blkRook(0, 0, 0);
  sq[4][1] = whtKnight(1, 4, 0);
  sq[4][3] = blkKnight(3, 4, 0);
  const spreadBoard = new Board({ squares: sq, sideToMove: Side.WHITE });

  let fakeTime = 0;
  try {
    performance.now = () => fakeTime;
    const engRef = new Engine({ maxDepth: 4, playingSide: Side.WHITE, timeLimitMillis: 5000 });
    utils.disableLogging();
    const refRes = engRef.computeMove(spreadBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
    utils.enableLogging();
    // Under fakeTime === 0 (< 65%), tail pruning must NOT fire even at timeLimitMillis === 5000.
    assert.equals(engRef.rootTailPrunedCount, 0, 'tail pruning must be inactive when elapsed < 0.65 * timeLimitMillis');
    assert.equals(isLegalAction(spreadBoard, Side.WHITE, refRes.action), true);

    // Count how many moves in spreadBoard trail the best score by > 6.0 at d3 so test guarantees pruning opportunity.
    const engD3 = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    utils.disableLogging();
    const d3Res = engD3.computeMove(spreadBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
    utils.enableLogging();
    let farTail = 0;
    for (let i = 0; i < engD3.rootPrevCount; i++) {
      if (d3Res.score - engD3._rootPrevScores[i] > 6.0) farTail++;
    }
    assert.equals(farTail > 0, true, `expected tactical spreadBoard to have tail moves > 6.0 behind best, got ${farTail}`);

    // Now set elapsed = 3500ms (70% of 5000ms) right from the start; iterDepth 0..4 all run since 3500 < 5000.
    // Wait: iterDepth 0 ignores deadline; iterDepth >= 1 sees 3500 < 5000 so does NOT time out.
    // On iterDepth === 4, elapsed (3500) >= 3250 (0.65 * 5000), so farTail moves with i >= 4 get pruned!
    fakeTime = 0;
    let firstCall = true;
    performance.now = () => {
      if (firstCall) {
        firstCall = false;
        return 0;
      }
      return 3500;
    };
    const engPrune = new Engine({ maxDepth: 4, playingSide: Side.WHITE, timeLimitMillis: 5000 });
    utils.disableLogging();
    const pruneRes = engPrune.computeMove(spreadBoard, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
    utils.enableLogging();
    assert.equals(engPrune.rootTailPrunedCount > 0, true, `expected rootTailPrunedCount > 0 at 70% budget, got ${engPrune.rootTailPrunedCount}`);
    assert.equals(isLegalAction(spreadBoard, Side.WHITE, pruneRes.action), true);
    assert.notEquals(pruneRes.flag, 'EXACT', 'tail-pruned root result must not be flagged EXACT');
    assert.equals(pruneRes.bound, TT_BOUND.LOWER, 'tail-pruned root result must be clamped to LOWER');
    const cachedAfterPrune = engPrune.whiteCache.get(computeBoardHash(spreadBoard));
    if (cachedAfterPrune !== null) {
      assert.equals(
        cachedAfterPrune.remainingDepth < pruneRes.remainingDepth,
        true,
        `tail-pruned iterDepth=${pruneRes.remainingDepth} must not be stored in TT (got remainingDepth=${cachedAfterPrune.remainingDepth}, flag=${cachedAfterPrune.flag})`
      );
    }
  } finally {
    performance.now = origNow;
  }
});

addTest('B76 drawContemptScore includes King power delta without clipping (mutable & immutable)', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));
  const toMut = (b) => {
    const m = new MutableSearchBoard();
    m.loadFromBoard(b);
    return m;
  };
  const approx = (actual, expected, msg) => {
    assert.equals(Math.abs(actual - expected) < 1e-9, true, `${msg}: got ${actual}, expected ${expected}`);
  };
  const checkBoth = (b, side, expected, label) => {
    approx(drawContemptScore(b, side), expected, `${label} (immutable)`);
    approx(drawContemptScore(toMut(b), side), expected, `${label} (mutable)`);
  };

  // Issue #180 exact scenario: White up Rook+Knight with King(-1) vs Black King(0).
  const wonNegKing = mkBoard([
    whtKing(2, 7, -1), whtRook(0, 5, 0), whtKnight(4, 5, 0),
    blkKing(2, 0, 0),
  ], { sideToMove: Side.WHITE });
  // kingDiff = 230.0 - 276.0 = -46.0; nonKing = -0.15 - 0.35 * 7.5 = -2.775 -> -48.775
  checkBoth(wonNegKing, Side.WHITE, -48.775, 'wonNegKing WHITE');
  assert.equals(
    evaluate(wonNegKing, Side.WHITE) > drawContemptScore(wonNegKing, Side.WHITE),
    true,
    `winning side with -1 King must score keep-playing (${evaluate(wonNegKing, Side.WHITE)}) above draw (${drawContemptScore(wonNegKing, Side.WHITE)})`
  );

  // Non-King clamp must NOT clip kingDiff.
  const hugeUpNegKing = mkBoard([
    whtKing(2, 7, -1), whtRook(0, 5, 0), whtRook(1, 5, 0), whtRook(2, 5, 0),
    blkKing(2, 0, 0),
  ]);
  checkBoth(hugeUpNegKing, Side.WHITE, -50.0, 'huge up with King(-1) vs King(0)');
  checkBoth(hugeUpNegKing, Side.BLACK, 49.0, 'huge down with King(0) vs King(-1)');

  // Equal non-zero King powers contribute zero delta.
  checkBoth(mkBoard([whtKing(2, 7, -1), blkKing(2, 0, -1)]), Side.WHITE, -0.15, 'both King(-1)');
  checkBoth(mkBoard([whtKing(2, 7, 2), blkKing(2, 0, 2)]), Side.WHITE, -0.15, 'both King(+2)');

  // Additional King power disparities: King(0) vs King(+1), King(-2) vs King(0).
  checkBoth(mkBoard([whtKing(2, 7, 0), blkKing(2, 0, 1)]), Side.WHITE, -46.15, 'King(0) vs King(+1)');
  checkBoth(mkBoard([whtKing(2, 7, -2), blkKing(2, 0, 0)]), Side.WHITE, -69.15, 'King(-2) vs King(0)');

  // Symmetric perspective check: swapped colors & mirrored rows give identical contempt & eval.
  const swapColors = (b) => {
    const sq = Array.from({ length: 8 }, () => Array(5).fill(null));
    const rows = b.getRows();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 5; x++) {
        const p = rows[y][x];
        if (!p) continue;
        const isWht = p.side === Side.WHITE;
        const ny = 7 - y;
        if (p.type === PieceType.KING) sq[ny][x] = isWht ? blkKing(x, ny, p.power) : whtKing(x, ny, p.power);
        else if (p.type === PieceType.ROOK) sq[ny][x] = isWht ? blkRook(x, ny, p.power) : whtRook(x, ny, p.power);
        else if (p.type === PieceType.KNIGHT) sq[ny][x] = isWht ? blkKnight(x, ny, p.power) : whtKnight(x, ny, p.power);
        else if (p.type === PieceType.PAWN) sq[ny][x] = isWht ? blkPawn(x, ny, p.power) : whtPawn(x, ny, p.power);
      }
    }
    return new Board({
      squares: sq,
      sideToMove: b.sideToMove === Side.WHITE ? Side.BLACK : Side.WHITE,
    });
  };
  const swapped = swapColors(wonNegKing);
  approx(
    drawContemptScore(wonNegKing, Side.WHITE),
    drawContemptScore(swapped, Side.BLACK),
    'color-swapped drawContemptScore symmetry'
  );
  approx(
    evaluate(wonNegKing, Side.WHITE),
    evaluate(swapped, Side.BLACK),
    'color-swapped evaluate symmetry'
  );
  // Same unswapped board: kingDiff cancels exactly between WHITE and BLACK perspectives,
  // leaving only the symmetric-material nonKing sum (-0.15 + -0.15 = -0.30).
  const equalMatUnequalKing = mkBoard([
    whtKing(2, 7, -1), whtRook(0, 5, 0),
    blkKing(2, 0, 1), blkRook(4, 2, 0),
  ]);
  approx(
    drawContemptScore(equalMatUnequalKing, Side.WHITE) + drawContemptScore(equalMatUnequalKing, Side.BLACK),
    -0.30,
    'kingDiff cancels strictly between WHITE and BLACK'
  );
});

addTest('B76 winning side up Rook+Knight with -1 King avoids 3-fold draw', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));
  const aheadNegKing = mkBoard([
    whtKing(2, 7, -1), whtRook(0, 5, 0), whtKnight(4, 5, 0),
    blkKing(2, 0, 0),
  ], { sideToMove: Side.WHITE });
  const eng = new Engine({ maxDepth: 2, playingSide: Side.WHITE });
  utils.disableLogging();
  const warmRes = eng.computeMove(aheadNegKing);
  const warmNext = aheadNegKing.makeMove(warmRes.action.src, warmRes.action.dst);
  const curKey = computePositionKey(
    aheadNegKing.getRows(), aheadNegKing.enPassant, aheadNegKing.sideToMove);
  const warmNextKey = computePositionKey(
    warmNext.getRows(), warmNext.enPassant, warmNext.sideToMove);
  const aheadTwofold = aheadNegKing.copy({
    positionHistory: { [curKey]: 1, [warmNextKey]: 2 },
  });
  const avoidRes = eng.computeMove(aheadTwofold);
  utils.enableLogging();
  assert.equals(isLegalAction(aheadTwofold, Side.WHITE, avoidRes.action), true);
  assert.equals(
    avoidRes.action.src[0] === warmRes.action.src[0] &&
    avoidRes.action.src[1] === warmRes.action.src[1] &&
    avoidRes.action.dst[0] === warmRes.action.dst[0] &&
    avoidRes.action.dst[1] === warmRes.action.dst[1],
    false,
    'side up Rook+Knight with -1 King must avoid warmed move that now draws by 3-fold repetition'
  );
  const drawVal = drawContemptScore(aheadNegKing, Side.WHITE);
  assert.equals(
    avoidRes.score > drawVal,
    true,
    `expected score ${avoidRes.score} > drawContemptScore ${drawVal}`
  );
});

addTest('B76 computeBoardBounds soundly encloses drawContemptScore with unequal King powers', () => {
  const mkBoard = (pieces, extra = {}) => new Board(Object.assign({
    squares: Array.from({ length: 8 }, (_, y) =>
      Array.from({ length: 5 }, (_, x) => pieces.find((p) => p.x === x && p.y === y) || null)
    ),
  }, extra));
  const toMut = (b) => {
    const m = new MutableSearchBoard();
    m.loadFromBoard(b);
    return m;
  };
  const checkDrawBounds = (board, playingSide, nextCurSide, plies, label) => {
    const [lo, hi] = computeBoardBounds(toMut(board), playingSide, nextCurSide, plies);
    const curDraw = drawContemptScore(board, playingSide);
    assert.equals(
      curDraw >= lo - 1e-9 && curDraw <= hi + 1e-9,
      true,
      `${label}: current drawContemptScore=${curDraw} outside [${lo}, ${hi}]`
    );
    const checkChildDraws = (b, curSide, pliesLeft) => {
      if (pliesLeft === 0 || b.gameStatus !== GameStatus.IN_PROGRESS) return;
      const opp = curSide === Side.WHITE ? Side.BLACK : Side.WHITE;
      for (const a of genActions(b, curSide)) {
        if (a.type === MoveType.ATTACK || a.type === MoveType.EN_PASSANT_ATTACK) {
          for (const outcome of [EngineOutcome.ALWAYS_WIN, EngineOutcome.ALWAYS_LOSE]) {
            const nb = b.makeMove(a.src, a.dst, outcome);
            if (nb.gameStatus !== GameStatus.IN_PROGRESS && nb.gameStatus !== GameStatus.DRAW) continue;
            const dv = drawContemptScore(nb, playingSide);
            assert.equals(dv >= lo - 1e-9 && dv <= hi + 1e-9, true,
              `${label} child(${a.type}) draw=${dv} outside [${lo}, ${hi}]`);
            checkChildDraws(nb, opp, pliesLeft - 1);
          }
        } else if (a.type === MoveType.PROMOTION) {
          const p = b.makeMove(a.src, a.dst);
          for (const pt of [PieceType.ROOK, PieceType.KNIGHT]) {
            const nb = p.setPromotion(pt);
            if (nb.gameStatus !== GameStatus.IN_PROGRESS && nb.gameStatus !== GameStatus.DRAW) continue;
            const dv = drawContemptScore(nb, playingSide);
            assert.equals(dv >= lo - 1e-9 && dv <= hi + 1e-9, true,
              `${label} child(PROMO ${pt}) draw=${dv} outside [${lo}, ${hi}]`);
            checkChildDraws(nb, opp, pliesLeft - 1);
          }
        } else {
          const nb = b.makeMove(a.src, a.dst);
          if (nb.gameStatus !== GameStatus.IN_PROGRESS && nb.gameStatus !== GameStatus.DRAW) continue;
          const dv = drawContemptScore(nb, playingSide);
          assert.equals(dv >= lo - 1e-9 && dv <= hi + 1e-9, true,
            `${label} child(${a.type}) draw=${dv} outside [${lo}, ${hi}]`);
          checkChildDraws(nb, opp, pliesLeft - 1);
        }
      }
    };
    checkChildDraws(board, nextCurSide, plies);
    return [lo, hi];
  };

  // Critical worst-case draw bounds when opponent has zero non-King material (eNKMaxSum = 0)
  // but King power can drop by 1 in 1 ply -> drawLo = 230 - 276 - 4.0 = -50.0.
  const hugeW = mkBoard([
    whtKing(2, 7, 0), whtRook(0, 5, 0), whtRook(1, 5, 0), whtRook(2, 5, 0),
    blkKing(2, 0, 0),
  ]);
  const [hwLo] = checkDrawBounds(hugeW, Side.WHITE, Side.BLACK, 1, 'hugeW W/B d1');
  assert.equals(hwLo <= -50.0 + 1e-9, true, `expected lo <= -50.0, got ${hwLo}`);

  const hugeB = mkBoard([
    whtKing(2, 7, 0),
    blkKing(2, 0, 0), blkRook(0, 2, 0), blkRook(1, 2, 0), blkRook(2, 2, 0),
  ]);
  const [, hbHi] = checkDrawBounds(hugeB, Side.WHITE, Side.WHITE, 1, 'hugeB W/W d1');
  assert.equals(hbHi >= 49.0 - 1e-9, true, `expected hi >= 49.0, got ${hbHi}`);

  // Unequal King power matrices across both perspectives & depths 1 and 2.
  const unequalCases = [
    ['K(-1) vs K(0)', mkBoard([whtKing(2, 7, -1), whtRook(0, 5, 0), whtKnight(4, 5, 0), blkKing(2, 0, 0)])],
    ['K(0) vs K(-1)', mkBoard([whtKing(2, 7, 0), blkKing(2, 0, -1), blkRook(0, 2, 0), blkKnight(4, 2, 0)])],
    ['K(-2) vs K(+1)', mkBoard([whtKing(2, 7, -2), blkKing(2, 0, 1), blkRook(0, 2, 0)])],
    ['K(+2) vs K(-2)', mkBoard([whtKing(2, 7, 2), whtPawn(1, 6, 0), blkKing(2, 0, -2)])],
  ];
  for (const [name, b] of unequalCases) {
    for (const pSide of [Side.WHITE, Side.BLACK]) {
      for (const nSide of [Side.WHITE, Side.BLACK]) {
        checkDrawBounds(b, pSide, nSide, 1, `${name} ${pSide}/${nSide} d1`);
      }
    }
    checkDrawBounds(b, Side.WHITE, Side.WHITE, 2, `${name} W/W d2`);
    checkDrawBounds(b, Side.BLACK, Side.BLACK, 2, `${name} B/B d2`);
  }
});

addTest('B79 capture ordering: demotes 50/50 neg-EV non-King captures and King vs non-King (<0.75) below CASTLE/cmMove/quiet; never demotes King-target captures', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  // Board with:
  // - 0-whtKing at (2,7) able to:
  //   - ATTACK 0-blkPawn at (2,6)  [50/50, ev = -4.5]
  //   - CASTLE with whtRook at (0,7) -> (0,7)
  //   - quiet MOVE to (3,7)
  // - 0-whtRook at (0,7) able to ATTACK 0-blkPawn at (0,5) [50/50, ev = -2.0]
  // - 0-whtKnight at (3,5) able to ATTACK 0-blkPawn at (3,3) [50/50, ev = -1.0] (with mid blocker)
  // - 0-whtPawn at (4,4) able to ATTACK 0-blkPawn at (3,3) [50/50, ev = 0.0 -> NOT demoted]
  // - -1-whtPawn at (1,1) able to ATTACK 0-blkKing at (2,0) [dt === 4, winOdds = 0.25 -> NOT demoted]
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[1][1] = whtPawn(1, 1, -1);
  sq[3][3] = blkPawn(3, 3, 0);
  sq[4][3] = blkPawn(3, 4, 0);
  sq[4][4] = whtPawn(4, 4, 0);
  sq[5][0] = blkPawn(0, 5, 0);
  sq[5][3] = whtKnight(3, 5, 0);
  sq[6][2] = blkPawn(2, 6, 0);
  sq[7][0] = whtRook(0, 7, 0);
  sq[7][2] = whtKing(2, 7, 0);
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mb = toMut(board);

  const kingVsPawn = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 2, 6);
  const rookVsPawn = pack(MOVE_TYPE_CODE.ATTACK, 0, 7, 0, 5);
  const knightVsPawn = pack(MOVE_TYPE_CODE.ATTACK, 3, 5, 3, 3);
  const pawnVsPawn = pack(MOVE_TYPE_CODE.ATTACK, 4, 4, 3, 3);
  const pawnVsKing = pack(MOVE_TYPE_CODE.ATTACK, 1, 1, 2, 0);
  const castle = pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7);
  const quiet = pack(MOVE_TYPE_CODE.MOVE, 2, 7, 3, 7);

  // Verify priorities on MutableSearchBoard
  const pKingVsPawn = getPackedMovePriority(mb, kingVsPawn, Side.WHITE, NO_PACKED_MOVE);
  const pRookVsPawn = getPackedMovePriority(mb, rookVsPawn, Side.WHITE, NO_PACKED_MOVE);
  const pKnightVsPawn = getPackedMovePriority(mb, knightVsPawn, Side.WHITE, NO_PACKED_MOVE);
  const pPawnVsPawn = getPackedMovePriority(mb, pawnVsPawn, Side.WHITE, NO_PACKED_MOVE);
  const pPawnVsKing = getPackedMovePriority(mb, pawnVsKing, Side.WHITE, NO_PACKED_MOVE);
  const pCastle = getPackedMovePriority(mb, castle, Side.WHITE, NO_PACKED_MOVE);
  const pQuiet = getPackedMovePriority(mb, quiet, Side.WHITE, NO_PACKED_MOVE);

  assert.equals(pKingVsPawn >= 0 && pKingVsPawn < 200, true, `0-King vs 0-Pawn should be demoted < 200, got ${pKingVsPawn}`);
  assert.equals(pRookVsPawn >= 0 && pRookVsPawn < 200, true, `0-Rook vs 0-Pawn should be demoted < 200, got ${pRookVsPawn}`);
  assert.equals(pKnightVsPawn >= 0 && pKnightVsPawn < 200, true, `0-Knight vs 0-Pawn should be demoted < 200, got ${pKnightVsPawn}`);
  assert.equals(pKingVsPawn < pQuiet, true, `0-King vs 0-Pawn (${pKingVsPawn}) must sort below quiet (${pQuiet})`);
  assert.equals(pKingVsPawn < pCastle, true, `0-King vs 0-Pawn (${pKingVsPawn}) must sort below CASTLE (${pCastle})`);
  assert.equals(pPawnVsPawn >= 2000, true, `0-Pawn vs 0-Pawn (ev=0) stays >= 2000, got ${pPawnVsPawn}`);
  assert.equals(pPawnVsKing >= 6000, true, `-1-Pawn vs 0-King (dt===4) must NOT be demoted, got ${pPawnVsKing}`);

  // Verify orderPackedMoves fast path orders them in the exact expected sequence
  const moves = new Int32Array([kingVsPawn, rookVsPawn, knightVsPawn, quiet, castle, pawnVsPawn, pawnVsKing]);
  orderPackedMoves(mb, moves, 7, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(moves[0] & 0xFFFF, pawnVsKing, 'dt===4 King capture must be first');
  assert.equals(moves[1] & 0xFFFF, pawnVsPawn, 'even-EV Pawn vs Pawn capture second');
  assert.equals(moves[2] & 0xFFFF, castle, 'CASTLE third');
  assert.equals(moves[3] & 0xFFFF, quiet, 'quiet MOVE fourth, ahead of 50/50 neg-EV captures');
  assert.equals(moves[6] & 0xFFFF, kingVsPawn, '0-King vs 0-Pawn worst capture last');

  // Verify non-mutable Board fallback matches demotion semantics
  const pKingVsPawnRaw = getPackedMovePriority(board, kingVsPawn, Side.WHITE, NO_PACKED_MOVE);
  const pPawnVsKingRaw = getPackedMovePriority(board, pawnVsKing, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(pKingVsPawnRaw >= 0 && pKingVsPawnRaw < 200, true, `raw Board 0-King vs 0-Pawn demoted, got ${pKingVsPawnRaw}`);
  assert.equals(pPawnVsKingRaw >= 6000, true, `raw Board dt===4 King capture not demoted, got ${pPawnVsKingRaw}`);

  // Verify +1 King vs 0 Pawn (winOdds = 0.75, ev = -5.5 with B117 risk=25) is demoted,
  // and +1 King vs 0 Rook (winOdds = 0.75, ev = -2.5 with B117 risk=25) is also demoted (< 200).
  const sq2 = empty8x5();
  sq2[0][2] = blkKing(2, 0, 0);
  sq2[6][2] = blkPawn(2, 6, 0);
  sq2[7][1] = blkRook(1, 7, 0);
  sq2[7][2] = whtKing(2, 7, 1);
  const mb2 = toMut(new Board({ squares: sq2, sideToMove: Side.WHITE }));
  const pK1VsP = getPackedMovePriority(mb2, pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 2, 6), Side.WHITE, NO_PACKED_MOVE);
  const pK1VsR = getPackedMovePriority(mb2, pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 1, 7), Side.WHITE, NO_PACKED_MOVE);
  assert.equals(pK1VsP >= 0 && pK1VsP < 200, true, `+1-King vs Pawn (ev=-5.5) demoted, got ${pK1VsP}`);
  assert.equals(pK1VsR >= 0 && pK1VsR < 200, true, `+1-King vs Rook (winOdds=0.75, ev=-2.5) demoted, got ${pK1VsR}`);
});

addTest('B79 quiet history: aged 2x40x40 Int16Array updated on quiet beta cutoffs, boosts ordering safely below CASTLE, ages without overflow, resets cleanly', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[1][4] = blkRook(4, 1, 0);
  sq[2][1] = blkPawn(1, 2, 0);
  sq[6][0] = whtRook(0, 6, 0);
  sq[6][2] = whtPawn(2, 6, 0);
  sq[6][3] = whtPawn(3, 6, 0);
  sq[7][2] = whtKing(2, 7, 0);
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mb = toMut(board);

  const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  assert.equals(engine._quietHistory instanceof Int16Array, true, '_quietHistory must be Int16Array');
  assert.equals(engine._quietHistory.length, 2 * 40 * 64, '_quietHistory must be length 5120');

  // Force a quiet cutoff by staging a valid quiet MOVE at depth=2 (MIN side, playingSide=WHITE).
  const quietMoveA = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5); // white quiet (src=30, dst=25)
  const quietMoveB = pack(MOVE_TYPE_CODE.MOVE, 3, 6, 3, 5); // white quiet (src=33, dst=28)
  const castleLike = pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7);
  const idxA = 0 + ((30 << 6) | 25);
  const idxB = 0 + ((33 << 6) | 28);
  assert.equals(engine._quietHistory[idxA], 0);

  // Give quietMoveA a positive history score and verify orderPackedMoves and getPackedMovePriority boost it
  // while keeping it strictly below CASTLE (1000).
  engine._quietHistory[idxA] = 50;
  engine._quietHistory[idxB] = 0;
  const pA = getPackedMovePriority(mb, quietMoveA, Side.WHITE, NO_PACKED_MOVE, engine._quietHistory);
  const pB = getPackedMovePriority(mb, quietMoveB, Side.WHITE, NO_PACKED_MOVE, engine._quietHistory);
  assert.equals(pA > pB, true, `history-boosted quiet move (${pA}) must outrank zero-history move (${pB})`);
  assert.equals(pA < 1000, true, `history-boosted quiet move (${pA}) must stay below CASTLE (1000)`);

  const moves = new Int32Array([quietMoveB, castleLike, quietMoveA]);
  orderPackedMoves(mb, moves, 3, Side.WHITE, NO_PACKED_MOVE, engine._quietHistory);
  assert.equals(moves[0] & 0xFFFF, castleLike, 'CASTLE remains above history-boosted quiet move');
  assert.equals(moves[1] & 0xFFFF, quietMoveA, 'history-boosted quiet move sorts ahead of non-history quiet move');
  assert.equals(moves[2] & 0xFFFF, quietMoveB, 'non-history quiet move sorts last');

  // Verify real search populates _quietHistory on quiet cutoffs (Black side index >= 2560)
  engine.resetCache();
  assert.equals(engine._quietHistory[idxA], 0, 'resetCache must clear _quietHistory');
  utils.disableLogging();
  engine.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  let nonZeroAfterSearch = 0;
  let maxVal = 0;
  let minVal = 0;
  for (let i = 0; i < 5120; i++) {
    const v = engine._quietHistory[i];
    if (v !== 0) nonZeroAfterSearch++;
    if (v > maxVal) maxVal = v;
    if (v < minVal) minVal = v;
  }
  assert.equals(nonZeroAfterSearch > 0, true, `expected search to record quiet history cutoffs, got ${nonZeroAfterSearch}`);
  assert.equals(minVal >= 0, true, `quiet history must be non-negative, got min=${minVal}`);
  assert.equals(maxVal < 450, true, `quiet history must stay safely capped, got max=${maxVal}`);

  // Verify aging (>>= 1) between computeMove calls and non-overflow under extreme values
  engine.resetCache();
  engine._quietHistory[idxA] = 400;
  utils.disableLogging();
  engine.computeMove(board, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE });
  utils.enableLogging();
  assert.equals(engine._quietHistory[idxA] <= 240, true, `expected _quietHistory[${idxA}] aged from 400 to ~200 (<=240), got ${engine._quietHistory[idxA]}`);
  assert.equals(engine._quietHistory[idxA] >= 180, true, `expected _quietHistory[${idxA}] aged from 400 to ~200 (>=180), got ${engine._quietHistory[idxA]}`);
});

addTest('B79 CASTLE tracking: records CASTLE in _moveStack, _counterMoves, and _followUpMoves without errors or OOB', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const moveKey = (x1, y1, x2, y2) => ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  // Both White and Black have legal CASTLE moves on non-opposing flanks so castling
  // never exposes either King to an immediate Rook capture.
  const sq = empty8x5();
  sq[0][2] = blkKing(2, 0, 0);
  sq[0][4] = blkRook(4, 0, 0);
  sq[1][3] = blkPawn(3, 1, 0);
  sq[6][1] = whtPawn(1, 6, 0);
  sq[7][0] = whtRook(0, 7, 0);
  sq[7][2] = whtKing(2, 7, 0);
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mb = toMut(board);

  const whiteCastle = pack(MOVE_TYPE_CODE.CASTLE, 2, 7, 0, 7);
  const blackCastle = pack(MOVE_TYPE_CODE.CASTLE, 2, 0, 4, 0);
  assert.equals(isPackedMoveLegalMutable(mb, whiteCastle, Side.WHITE), true, 'white CASTLE must be legal');
  assert.equals(isPackedMoveLegalMutable(mb, blackCastle, Side.BLACK), true, 'black CASTLE must be legal');

  const prevOwnKey = moveKey(1, 6, 1, 5);
  const engine = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  engine._moveStack[0] = prevOwnKey;
  engine._followUpMoves[prevOwnKey] = 0;

  // At depth=1 root White plays (making whiteCastle first at priority 1000);
  // at depth=2 Black replies with high alpha forcing immediate MIN cutoff;
  // blackCastle has priority 1000 (highest quiet move) so it cuts off first and MUST be recorded
  // into _counterMoves[whiteCastleKey] and _followUpMoves[prevOwnKey]!
  utils.disableLogging();
  const res = engine.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(res.bound, TT_BOUND.UPPER);

  const whiteCastleKey = moveKey(2, 7, 0, 7);
  const blackCastleKey = moveKey(2, 0, 4, 0);
  assert.equals(engine._counterMoves[whiteCastleKey], blackCastle, 'CASTLE cutoff must be recorded in _counterMoves[whiteCastleKey]');
  assert.equals(engine._followUpMoves[prevOwnKey], blackCastle, 'CASTLE cutoff must be recorded in _followUpMoves[prevOwnKey]');
  assert.equals(blackCastleKey >= 0 && blackCastleKey < 2560, true, 'CASTLE key stays in 0..2559');

  // Verify _moveStack[1] records whiteCastleKey directly on an immediate depth-1 beta cutoff.
  const eStack = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  eStack.computeMove(mb, { alpha: -500, beta: -400, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(eStack._moveStack[1], whiteCastleKey, 'depth-1 CASTLE must be recorded in _moveStack[1]');
});

addTest('B78 computeBoardBounds: exact plies=2 isKnownCapture King-terminal exclusion & frontier excludeTerminals', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const toMut = (b) => {
    const m = new MutableSearchBoard();
    m.loadFromBoard(b);
    return m;
  };
  const sqOf = (x, y) => y * 5 + x;
  const checkOutcomeRec = (board, playingSide, oppSide, pliesLeft, lo, hi, label) => {
    if (board.gameStatus !== GameStatus.IN_PROGRESS || pliesLeft === 0) {
      const val = board.gameStatus === GameStatus.DRAW
        ? drawContemptScore(board, playingSide)
        : evaluate(board, playingSide);
      assert.equals(val >= lo - 1e-9 && val <= hi + 1e-9, true,
        `${label}: val=${val} outside [${lo}, ${hi}]`);
      return;
    }
    const actions = genActions(board, oppSide);
    const nextOpp = oppSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    for (const a of actions) {
      if (a.type === MoveType.ATTACK || a.type === MoveType.EN_PASSANT_ATTACK) {
        checkOutcomeRec(board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_WIN), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} W:${a.type}`);
        checkOutcomeRec(board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_LOSE), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} L:${a.type}`);
      } else if (a.type === MoveType.PROMOTION) {
        const p = board.makeMove(a.src, a.dst);
        checkOutcomeRec(p.setPromotion(PieceType.ROOK), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} PR`);
        checkOutcomeRec(p.setPromotion(PieceType.KNIGHT), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} PK`);
      } else if (a.type === MoveType.PROMOTION_ATTACK) {
        const pw = board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_WIN);
        checkOutcomeRec(pw.setPromotion(PieceType.ROOK), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} PAR`);
        checkOutcomeRec(pw.setPromotion(PieceType.KNIGHT), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} PAK`);
        checkOutcomeRec(board.makeMove(a.src, a.dst, EngineOutcome.ALWAYS_LOSE), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} PAL`);
      } else {
        checkOutcomeRec(board.makeMove(a.src, a.dst), playingSide, nextOpp, pliesLeft - 1, lo, hi, `${label} ${a.type}`);
      }
    }
  };
  const checkCapture2Ply = (board, playingSide, moverSide, src, dst, isPromo, expectTightLo, expectTightHi, label) => {
    const oppSide = moverSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    const promoSrcSq = isPromo ? sqOf(...src) : -1;
    const [lo, hi] = computeBoardBounds(
      toMut(board), playingSide, moverSide, 2, new Float64Array(2),
      true, promoSrcSq, sqOf(...src), sqOf(...dst));
    if (expectTightLo) {
      assert.equals(lo > -184, true, `${label}: expected lo > -184, got [${lo}, ${hi}]`);
    } else {
      assert.equals(lo <= -184, true, `${label}: expected lo <= -184, got [${lo}, ${hi}]`);
    }
    if (expectTightHi) {
      assert.equals(hi < 184, true, `${label}: expected hi < 184, got [${lo}, ${hi}]`);
    } else {
      assert.equals(hi >= 184, true, `${label}: expected hi >= 184, got [${lo}, ${hi}]`);
    }
    if (isPromo) {
      const pw = board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN);
      checkOutcomeRec(pw.setPromotion(PieceType.ROOK), playingSide, oppSide, 1, lo, hi, `${label} WR`);
      checkOutcomeRec(pw.setPromotion(PieceType.KNIGHT), playingSide, oppSide, 1, lo, hi, `${label} WK`);
      checkOutcomeRec(board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE), playingSide, oppSide, 1, lo, hi, `${label} L`);
    } else {
      checkOutcomeRec(board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN), playingSide, oppSide, 1, lo, hi, `${label} W`);
      checkOutcomeRec(board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE), playingSide, oppSide, 1, lo, hi, `${label} L`);
    }
  };

  // 1) Calm non-King ATTACK: excludes both -184 and +184 (both polarities!).
  const calmAtk = mkBoard([
    whtKing(4, 7, 0), whtRook(0, 5, 0),
    blkKing(4, 0, 0), blkPawn(0, 2, 0)
  ]);
  checkCapture2Ply(calmAtk, Side.WHITE, Side.WHITE, [0, 5], [0, 2], false, true, true, 'calmAtk WHITE');
  checkCapture2Ply(calmAtk, Side.BLACK, Side.WHITE, [0, 5], [0, 2], false, true, true, 'calmAtk BLACK-perspective');

  // 2) Discovered Rook ray onto attacker's King when srcSq clears!
  const discRook = mkBoard([
    whtKing(2, 7, 0), whtRook(2, 5, 0),
    blkKing(4, 0, 0), blkRook(2, 1, 0), blkPawn(0, 5, 0)
  ]);
  checkCapture2Ply(discRook, Side.WHITE, Side.WHITE, [2, 5], [0, 5], false, false, true, 'discRook');
  checkCapture2Ply(discRook, Side.BLACK, Side.WHITE, [2, 5], [0, 5], false, true, false, 'discRook BLACK-perspective');

  // 3) Defender Knight jumps over an existing blocker onto attacker's King (on LOSE).
  const defKnight = mkBoard([
    whtKing(2, 6, 0), whtRook(0, 4, 0),
    blkKing(4, 0, 0), blkKnight(2, 4, 0), blkPawn(2, 5, 0)
  ]);
  checkCapture2Ply(defKnight, Side.WHITE, Side.WHITE, [0, 4], [2, 4], false, false, true, 'defKnight');

  // 4) Defender Pawn attacks attacker's King (on LOSE).
  const defPawn = mkBoard([
    whtKing(2, 6, 0), whtRook(0, 5, 0),
    blkKing(4, 0, 0), blkPawn(1, 5, 0)
  ]);
  checkCapture2Ply(defPawn, Side.WHITE, Side.WHITE, [0, 5], [1, 5], false, false, true, 'defPawn');

  // 5) dstSq adjacent to oppKing: on WIN, oppKing can attack dstSq and lose (+184 reachable!).
  const adjDst = mkBoard([
    whtKing(4, 7, 0), whtRook(0, 1, 0),
    blkKing(2, 0, 0), blkRook(1, 1, 0)
  ]);
  checkCapture2Ply(adjDst, Side.WHITE, Side.WHITE, [0, 1], [1, 1], false, true, false, 'adjDst');
  checkCapture2Ply(adjDst, Side.BLACK, Side.WHITE, [0, 1], [1, 1], false, false, true, 'adjDst BLACK-perspective');

  // 6) at === 4 (King attacks non-King): -184 reachable on ply-1 LOSE.
  const kingAtk = mkBoard([
    whtKing(2, 5, 0), whtPawn(0, 6, 0),
    blkKing(4, 0, 0), blkPawn(2, 4, 0)
  ]);
  checkCapture2Ply(kingAtk, Side.WHITE, Side.WHITE, [2, 5], [2, 4], false, false, true, 'kingAtk');

  // 7) dt === 4 (non-King attacks King): falls back safely to [-184, +184].
  const targetKing = mkBoard([
    whtKing(4, 7, 0), whtRook(2, 5, 0),
    blkKing(2, 0, 0)
  ]);
  checkCapture2Ply(targetKing, Side.WHITE, Side.WHITE, [2, 5], [2, 0], false, false, false, 'targetKing');

  // 8) EN_PASSANT_ATTACK: calm EP excludes +/-184.
  const epPawn8 = blkPawn(2, 3, 0);
  const calmEP = mkBoard([
    whtKing(4, 7, 0), whtPawn(1, 3, 0),
    blkKing(4, 0, 0), epPawn8
  ], { enPassant: epPawn8 });
  checkCapture2Ply(calmEP, Side.WHITE, Side.WHITE, [1, 3], [2, 2], false, true, true, 'calmEP');

  // 9) EN_PASSANT_ATTACK: discovered Rook ray through epCapSq (on WIN, pawn lands on [2,2] off rank 3).
  const epPawn9 = blkPawn(2, 3, 0);
  const epDiscCap = mkBoard([
    whtKing(0, 3, 0), whtPawn(1, 3, 0),
    blkKing(4, 0, 0), epPawn9, blkRook(4, 3, 0)
  ], { enPassant: epPawn9 });
  checkCapture2Ply(epDiscCap, Side.WHITE, Side.WHITE, [1, 3], [2, 2], false, false, true, 'epDiscCap');

  // 10) EN_PASSANT_ATTACK: newly created Knight jump over dstSq [2,2] (on WIN: [1,1]->[2,2]->[3,3]).
  const epPawn10 = blkPawn(2, 3, 0);
  const epNewKnight = mkBoard([
    whtKing(3, 3, 0), whtPawn(1, 3, 0),
    blkKing(4, 0, 0), epPawn10, blkKnight(1, 1, 0)
  ], { enPassant: epPawn10 });
  checkCapture2Ply(epNewKnight, Side.WHITE, Side.WHITE, [1, 3], [2, 2], false, false, true, 'epNewKnight');

  // 11) EN_PASSANT_ATTACK: existing Knight jump over epCapSq [2,3] (on LOSE: [3,2]->[2,3]->[1,4]).
  const epPawn11 = blkPawn(2, 3, 0);
  const epLoseKnight = mkBoard([
    whtKing(1, 4, 0), whtPawn(1, 3, 0),
    blkKing(4, 0, 0), epPawn11, blkKnight(3, 2, 0)
  ], { enPassant: epPawn11 });
  checkCapture2Ply(epLoseKnight, Side.WHITE, Side.WHITE, [1, 3], [2, 2], false, false, true, 'epLoseKnight');

  // 12) EN_PASSANT_ATTACK: dstSq adjacent to oppKing (+184 reachable on WIN).
  const epPawn12 = blkPawn(2, 3, 0);
  const epAdjOppKing = mkBoard([
    whtKing(4, 7, 0), whtPawn(1, 3, 0),
    blkKing(2, 1, 0), epPawn12
  ], { enPassant: epPawn12 });
  checkCapture2Ply(epAdjOppKing, Side.WHITE, Side.WHITE, [1, 3], [2, 2], false, true, false, 'epAdjOppKing');

  // 13) PROMOTION_ATTACK: calm excludes +/-184; discovered Rook ray keeps -184; adj oppKing keeps +184.
  const promoCalm = mkBoard([
    whtKing(4, 7, 0), whtPawn(0, 1, 0),
    blkKing(4, 0, 0), blkRook(1, 0, 0)
  ]);
  checkCapture2Ply(promoCalm, Side.WHITE, Side.WHITE, [0, 1], [1, 0], true, true, true, 'promoCalm');

  const promoDisc = mkBoard([
    whtKing(1, 7, 0), whtPawn(1, 1, 0),
    blkKing(4, 0, 0), blkRook(1, 0, 0), blkKnight(2, 0, 0)
  ]);
  checkCapture2Ply(promoDisc, Side.WHITE, Side.WHITE, [1, 1], [2, 0], true, false, true, 'promoDisc');

  const promoAdj = mkBoard([
    whtKing(4, 7, 0), whtPawn(1, 1, 0),
    blkKing(3, 0, 0), blkRook(2, 0, 0)
  ]);
  checkCapture2Ply(promoAdj, Side.WHITE, Side.WHITE, [1, 1], [2, 0], true, true, false, 'promoAdj');

  // 14) Frontier excludeTerminals=true on plies=1, isKnownCapture=true excludes +/-184 while preserving draw contempt.
  const dt4Rook = mkBoard([
    whtKing(4, 7, 0), whtRook(2, 5, 0),
    blkKing(2, 0, 0), blkPawn(0, 3, 0)
  ]);
  const [ntLo, ntHi] = computeBoardBounds(
    toMut(dt4Rook), Side.WHITE, Side.WHITE, 1, new Float64Array(2), true, -1, -1, -1, true);
  assert.equals(ntLo > -184 && ntHi < 184, true, `excludeTerminals must exclude +/-184: [${ntLo}, ${ntHi}]`);
  assert.equals(ntLo <= -4.0 && ntHi >= 3.0, true, `excludeTerminals must cover draw contempt [-4,3]: [${ntLo}, ${ntHi}]`);
  const dt4Lose = dt4Rook.makeMove([2, 5], [2, 0], EngineOutcome.ALWAYS_LOSE);
  const dt4LoseVal = evaluate(dt4Lose, Side.WHITE);
  assert.equals(dt4LoseVal >= ntLo - 1e-9 && dt4LoseVal <= ntHi + 1e-9, true,
    `dt4LoseVal=${dt4LoseVal} outside [${ntLo}, ${ntHi}]`);
  // Default excludeTerminals=false preserves +/-184 for plies=1 && isKnownCapture.
  const [defLo, defHi] = computeBoardBounds(
    toMut(dt4Rook), Side.WHITE, Side.WHITE, 1, new Float64Array(2), true, -1);
  assert.equals(defLo <= -184 && defHi >= 184, true, `default must preserve +/-184: [${defLo}, ${defHi}]`);
});

addTest('B78 frontier fixedV1 = +/-184 chance nodes: exact parity and accurate narrow-window bounds', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const cases = [
    {
      name: 'dt=4 Rook attacks King (d1)',
      depth: 1,
      board: mkBoard([
        whtKing(4, 7, 0), whtRook(2, 5, 0), whtPawn(0, 5, 0),
        blkKing(2, 0, 0), blkPawn(4, 2, 0)
      ])
    },
    {
      name: 'at=4 King attacks stronger Rook (odds < 0.5, winFirst=false, d1)',
      depth: 1,
      board: mkBoard([
        whtKing(2, 4, -2), whtPawn(0, 6, 0),
        blkKing(4, 0, 0), blkRook(2, 3, 4)
      ])
    },
    {
      name: 'dt=4 PROMOTION_ATTACK onto King (d1)',
      depth: 1,
      board: mkBoard([
        whtKing(4, 7, 0), whtPawn(1, 1, 0), whtRook(0, 6, 0),
        blkKing(2, 0, 0), blkPawn(4, 2, 0)
      ])
    },
    {
      name: 'dt=4 Rook attacks King (d2)',
      depth: 2,
      board: mkBoard([
        whtKing(4, 7, 0), whtRook(2, 5, 0), whtPawn(0, 5, 0),
        blkKing(2, 0, 0), blkRook(4, 2, 0)
      ])
    }
  ];
  for (const { name, depth, board } of cases) {
    const ref = bruteForceReference(board, Side.WHITE, depth);
    utils.disableLogging();
    const res = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: -Infinity, beta: Infinity });
    const low = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: ref.score + 5, beta: ref.score + 15 });
    const high = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: ref.score - 15, beta: ref.score - 5 });
    utils.enableLogging();
    assert.equals(Math.abs(res.score - ref.score) < 1e-9, true, `${name}: got ${res.score}, ref ${ref.score}`);
    assert.equals(low.bound, TT_BOUND.UPPER, `${name}: narrow low must be UPPER`);
    assert.equals(low.score <= ref.score + 5, true, `${name}: narrow low fail-soft`);
    assert.equals(high.bound, TT_BOUND.LOWER, `${name}: narrow high must be LOWER`);
    assert.equals(high.score >= ref.score - 5, true, `${name}: narrow high fail-soft`);
  }

  // Near-draw-clock dt=4: outcome2 draws (halfMoveClock=39 -> 40 on attack lose? No, attack resets clock! Test 3-fold rep!).
  const drawBoard = mkBoard([
    whtKing(4, 7, 0), whtRook(2, 5, 0),
    blkKing(2, 0, 0), blkPawn(4, 2, 0)
  ], { sideToMove: Side.WHITE, halfMoveClock: 39 });
  utils.disableLogging();
  const drawRes = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(drawBoard, { curSide: Side.WHITE, alpha: -Infinity, beta: Infinity });
  utils.enableLogging();
  assert.equals(Number.isFinite(drawRes.score), true, 'near-draw dt=4 finite');
  assert.equals(drawRes.score <= 184 && drawRes.score >= -184, true, 'near-draw dt=4 bounded');
});

addTest('B89 exact draw-halfmove TT gate: uses DRAW_HALFMOVE_LIMIT with remaining plies', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const pieces = [
    whtKing(2, 7, 0), whtRook(0, 6, 0),
    blkKing(2, 0, 0), blkRook(4, 1, 0)
  ];

  // 4 pieces -> depthLimit = round(3 * 1.3) = 4, rem = 5.
  // hmc = 34: 34 + 5 = 39 < 40 -> NOT draw risk, pre-loop TT EXACT hit MUST fire!
  const b34 = mkBoard(pieces, { halfMoveClock: 34 });
  const h34 = computeBoardHash(b34);
  const act34 = genActions(b34, Side.WHITE)[0];
  const eng34 = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 5 });
  eng34.whiteCache.set(h34, { score: 77, action: act34, remainingDepth: 4, bound: TT_BOUND.EXACT });
  utils.disableLogging();
  const r34 = eng34.computeMove(b34);
  utils.enableLogging();
  assert.equals(eng34.cacheHits, 1, 'hmc=34 d4 (34+5=39<40) should reuse TT');
  assert.equals(r34.score, 77, 'hmc=34 d4 should return cached EXACT score');

  // 4 pieces -> maxDepth=5 => depthLimit = round(5 * 1.3) = 7, rem = 8.
  // hmc = 33: 33 + 8 = 41 >= 40 -> IS draw risk (old threshold 34 missed this!), pre-loop MUST skip TT!
  // (Shallower iterDepths 0..5 validly hit TT since 33 + 6 = 39 < 40.)
  const b33 = mkBoard(pieces, { halfMoveClock: 33 });
  const h33 = computeBoardHash(b33);
  const act33 = genActions(b33, Side.WHITE)[0];
  const eng33 = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 5 });
  eng33.whiteCache.set(h33, { score: 99, action: act33, remainingDepth: 7, bound: TT_BOUND.EXACT });
  utils.disableLogging();
  const r33 = eng33.computeMove(b33);
  utils.enableLogging();
  assert.notEquals(r33.score, 99, 'hmc=33 d7 must NOT return poisoned TT score');

  // hmc = 39, maxDepth = 0 (39 + 1 = 40 >= 40): EVERY node is draw risk -> zero TT hits anywhere.
  const b39 = mkBoard(pieces, { halfMoveClock: 39 });
  const h39 = computeBoardHash(b39);
  const act39 = genActions(b39, Side.WHITE)[0];
  const eng39 = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eng39.whiteCache.set(h39, { score: 99, action: act39, remainingDepth: 0, bound: TT_BOUND.EXACT });
  utils.disableLogging();
  const r39 = eng39.computeMove(b39);
  utils.enableLogging();
  assert.equals(eng39.cacheHits, 0, 'hmc=39 d0 (39+1=40>=40) must NOT reuse TT');
  assert.notEquals(r39.score, 99, 'hmc=39 d0 must NOT return poisoned TT score');
});

addTest('B91+B96 promotion and promotion-attack ordering: fast path, object path, orderPackedMoves', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const pack = (tc, sx, sy, dx, dy) => (tc << 12) | ((sy * 5 + sx) << 6) | (dy * 5 + dx);

  const board = mkBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    // White pawn on (1,1) can:
    // - PROMOTION onto empty (1,0) -> 4500
    // - PROMOTION_ATTACK onto strong black Pawn (0,0, pow 5) -> 5600 (always wins!)
    // - PROMOTION_ATTACK onto strong black Rook (2,0, pow 2, winOdds=0.125) -> 3925
    whtPawn(1, 1, 0),
    blkPawn(0, 0, 5),
    blkRook(2, 0, 2),
    // White pawn on (3,1) can:
    // - PROMOTION onto ally Knight (2,0)? No, use separate files on (0..3) below:
  ]);
  const bPromo = mkBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0),
    whtPawn(0, 0, 0),
    whtKnight(2, 0, 0),
    whtRook(3, 0, 2),
    whtPawn(2, 1, 0)
  ]);

  const mb = new MutableSearchBoard();
  mb.loadFromBoard(board);
  const mbPromo = new MutableSearchBoard();
  mbPromo.loadFromBoard(bPromo);

  const paPawn = pack(MOVE_TYPE_CODE.PROMOTION_ATTACK, 1, 1, 0, 0);
  const paRookLose = pack(MOVE_TYPE_CODE.PROMOTION_ATTACK, 1, 1, 2, 0);
  const pEmpty = pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 1, 0);
  const pAllyPawn = pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 0, 0);
  const pAllyKnight = pack(MOVE_TYPE_CODE.PROMOTION, 1, 1, 2, 0);
  const pAllyRook = pack(MOVE_TYPE_CODE.PROMOTION, 2, 1, 3, 0);

  for (const [label, b] of [['object', board], ['mutable', mb]]) {
    assert.equals(getPackedMovePriority(b, paPawn, Side.WHITE, NO_PACKED_MOVE), 5600, `${label} PA vs Pawn`);
    assert.equals(getPackedMovePriority(b, paRookLose, Side.WHITE, NO_PACKED_MOVE), 3925, `${label} PA vs strong Rook`);
    assert.equals(getPackedMovePriority(b, pEmpty, Side.WHITE, NO_PACKED_MOVE), 4500, `${label} P empty`);
  }
  for (const [label, b] of [['object', bPromo], ['mutable', mbPromo]]) {
    assert.equals(getPackedMovePriority(b, pAllyPawn, Side.WHITE, NO_PACKED_MOVE), 4300, `${label} P ally Pawn`);
    assert.equals(getPackedMovePriority(b, pAllyKnight, Side.WHITE, NO_PACKED_MOVE), 3800, `${label} P ally Knight`);
    assert.equals(getPackedMovePriority(b, pAllyRook, Side.WHITE, NO_PACKED_MOVE), 150, `${label} P ally Rook`);
  }

  // Verify orderPackedMoves mutable fast path matches.
  const listA = new Int32Array([paRookLose, pEmpty, paPawn]);
  orderPackedMoves(mb, listA, 3, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(listA[0] & 0xFFFF, paPawn, 'orderPackedMoves: PA vs Pawn first');
  assert.equals(listA[1] & 0xFFFF, pEmpty, 'orderPackedMoves: empty P second');
  assert.equals(listA[2] & 0xFFFF, paRookLose, 'orderPackedMoves: losing PA vs Rook third');
  assert.equals(listA[0] >>> 16, 5600);
  assert.equals(listA[1] >>> 16, 4500);
  assert.equals(listA[2] >>> 16, 3925);

  const listB = new Int32Array([pAllyRook, pAllyKnight, pAllyPawn]);
  orderPackedMoves(mbPromo, listB, 3, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(listB[0] & 0xFFFF, pAllyPawn, 'orderPackedMoves: ally Pawn first');
  assert.equals(listB[1] & 0xFFFF, pAllyKnight, 'orderPackedMoves: ally Knight second');
  assert.equals(listB[2] & 0xFFFF, pAllyRook, 'orderPackedMoves: ally Rook last');
  assert.equals(listB[0] >>> 16, 4300);
  assert.equals(listB[1] >>> 16, 3800);
  assert.equals(listB[2] >>> 16, 150);

  // Equal-power Rook PA (winOdds=0.5) stays >= 5000 (5525).
  const bEqRook = mkBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(2, 0, 0)
  ]);
  const mbEq = new MutableSearchBoard();
  mbEq.loadFromBoard(bEqRook);
  assert.equals(getPackedMovePriority(bEqRook, paRookLose, Side.WHITE, NO_PACKED_MOVE), 5525);
  assert.equals(getPackedMovePriority(mbEq, paRookLose, Side.WHITE, NO_PACKED_MOVE), 5525);
});

addTest('B97 root searchNode skips TT cutoffs/bound-narrowing while keeping pre-loop EXACT', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const board = mkBoard([
    whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(1, 5, 0),
    blkKing(2, 0, 0), blkRook(4, 1, 0)
  ]);
  const hash = computeBoardHash(board);
  const legalAction = genActions(board, Side.WHITE)[0];

  // Clean reference at maxDepth=2 (5 pieces -> depthLimit = round(2*1.3)=3).
  const refEng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const ref = refEng.computeMove(board);
  utils.enableLogging();

  // Seed stale EXACT at remainingDepth=2 (< depthLimit 3): must NOT skip populating _rootPrevMoves at iterDepth=2.
  const exactEng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  exactEng.whiteCache.set(hash, {
    score: 50,
    action: legalAction,
    remainingDepth: 2,
    bound: TT_BOUND.EXACT
  });
  utils.disableLogging();
  const exactRes = exactEng.computeMove(board);
  utils.enableLogging();
  assert.equals(exactEng.rootPrevCount > 1, true, 'root stale EXACT at iterDepth<depthLimit must still populate rootPrevCount');
  assert.equals(Math.abs(exactRes.score - ref.score) < 1e-9, true, 'root stale EXACT must not corrupt final score');

  // Seed stale UPPER at remainingDepth=3 (= depthLimit): pre-loop only accepts EXACT, and searchNode must NOT narrow root beta!
  const upperEng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  upperEng.whiteCache.set(hash, {
    score: -50,
    action: legalAction,
    remainingDepth: 3,
    bound: TT_BOUND.UPPER
  });
  utils.disableLogging();
  const upperRes = upperEng.computeMove(board);
  utils.enableLogging();
  assert.equals(upperEng.rootPrevCount > 1, true, 'root stale UPPER must not truncate root move loop');
  assert.equals(Math.abs(upperRes.score - ref.score) < 1e-9, true, 'root stale UPPER must not corrupt final score');
  // Seed stale EXACT at remainingDepth=1 with 11 pieces (depthLimit=round(2*1.1)=2) and verify rootPrevCount uses iterDepth=1.
  const exact6Eng = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  exact6Eng.whiteCache.set(hash, {
    score: 999,
    action: legalAction,
    remainingDepth: 2,
    bound: TT_BOUND.EXACT
  });
  utils.disableLogging();
  const exact6Res = exact6Eng.computeMove(board);
  utils.enableLogging();
  assert.equals(exact6Res.score !== 999, true, 'stale EXACT < depthLimit must not return poison score');
  // With timeLimitMillis=0 on a 1-ply depthLimit=1 (6 pieces: round(1*1.2)=1) test:
  const board6 = mkBoard([
    whtKing(2, 7, 0), whtRook(0, 6, 0), whtPawn(1, 5, 0),
    blkKing(2, 0, 0), blkRook(4, 1, 0), blkPawn(3, 2, 0)
  ]);
  const hash6 = computeBoardHash(board6);
  const act6 = genActions(board6, Side.WHITE)[0];
  // 2. depth=0 root call (maxDepth=0): stale UPPER (-50) / LOWER (999) must NOT narrow root window or corrupt bound!
  const ref6d0 = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(board6);
  const staleLowerEng = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  staleLowerEng.whiteCache.set(hash6, {
    score: 999,
    action: act6,
    remainingDepth: 0,
    bound: TT_BOUND.LOWER
  });
  utils.disableLogging();
  const staleLowerRes = staleLowerEng.computeMove(board6);
  utils.enableLogging();
  assert.equals(staleLowerRes.bound, TT_BOUND.EXACT, 'stale root LOWER must not narrow root alpha or return UPPER');
  assert.equals(Math.abs(staleLowerRes.score - ref6d0.score) < 1e-9, true, 'stale root LOWER must match clean score');
  const staleUpperEng = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  staleUpperEng.whiteCache.set(hash6, {
    score: -50,
    action: act6,
    remainingDepth: 0,
    bound: TT_BOUND.UPPER
  });
  utils.disableLogging();
  const staleUpperRes = staleUpperEng.computeMove(board6);
  utils.enableLogging();
  assert.equals(staleUpperRes.bound, TT_BOUND.EXACT, 'stale root UPPER must not narrow root beta or truncate after move 0');
  assert.equals(Math.abs(staleUpperRes.score - ref6d0.score) < 1e-9, true, 'stale root UPPER must match clean score');
});

addTest('B95+B99+B100 exact parity: Knight promo PVS scout, 50/50 King attacks, interior PA, Star2 TT probe', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const cases = [
    {
      name: 'B95 promotion with Knight/Rook tradeoff (d2)',
      depth: 2,
      board: mkBoard([
        whtKing(4, 7, 0), whtPawn(1, 1, 0), whtRook(0, 6, 0),
        blkKing(3, 0, 0), blkKnight(2, 2, 0), blkRook(0, 0, 0)
      ])
    },
    {
      name: 'B99 50/50 King attacks Rook (d1)',
      depth: 1,
      board: mkBoard([
        whtKing(2, 4, 0), whtPawn(0, 6, 0),
        blkKing(4, 0, 0), blkRook(2, 3, 0)
      ])
    },
    {
      name: 'B99 50/50 King attacks Knight (d2)',
      depth: 2,
      board: mkBoard([
        whtKing(2, 4, 0), whtPawn(0, 6, 0),
        blkKing(4, 0, 0), blkKnight(2, 3, 0)
      ])
    },
    {
      name: 'B99 interior PROMOTION_ATTACK winFirst (d2)',
      depth: 2,
      board: mkBoard([
        whtKing(4, 7, 0), whtPawn(1, 1, 2),
        blkKing(4, 0, 0), blkRook(0, 0, 0), blkRook(2, 3, 0)
      ])
    },
    {
      name: 'B100 Star2 King-probe chance node (d2)',
      depth: 2,
      board: mkBoard([
        whtKing(2, 7, 0), whtRook(2, 3, 1), whtPawn(0, 5, 0),
        blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 7, 0)
      ])
    }
  ];
  for (const { name, depth, board } of cases) {
    const ref = bruteForceReference(board, Side.WHITE, depth);
    utils.disableLogging();
    const res = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: -Infinity, beta: Infinity });
    const low = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: ref.score + 2, beta: ref.score + 10 });
    const high = new Engine({ maxDepth: depth, playingSide: Side.WHITE, timeLimitMillis: 30000 })
      .computeMove(board, { curSide: Side.WHITE, alpha: ref.score - 10, beta: ref.score - 2 });
    utils.enableLogging();
    assert.equals(Math.abs(res.score - ref.score) < 1e-9, true, `${name}: got ${res.score}, ref ${ref.score}`);
    assert.equals(low.bound, TT_BOUND.UPPER, `${name}: narrow low must be UPPER`);
    assert.equals(high.bound, TT_BOUND.LOWER, `${name}: narrow high must be LOWER`);
  }
});

addTest('B101 non-mutable Board/SearchBoard PROMOTION_ATTACK vs Pawn mirrors B52 always-win', () => {
  // 4x4 raw Board (non-mutable fallback) & 8x5 SearchBoard at depth=1 (bypasses loadFromBoard).
  const squares = [
    [blkPawn(0, 0, 5), null, null, blkKing(3, 0, 0)],
    [null, whtPawn(1, 1, -2), null, null],
    [null, null, null, null],
    [null, null, null, whtKing(3, 3, 0)]
  ];
  const rawBoard = new Board({ squares, sideToMove: Side.WHITE });
  const winRook = rawBoard.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.ROOK);
  const winKnight = rawBoard.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.KNIGHT);
  const expectedPromoScore = Math.max(evaluate(winRook, Side.WHITE), evaluate(winKnight, Side.WHITE));

  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq8 = empty8x5();
  for (const p of [blkPawn(0, 0, 5), blkKing(4, 0, 0), whtPawn(1, 1, -2), whtKing(4, 7, 0)]) {
    sq8[p.y][p.x] = p;
  }
  const b8x5 = new Board({ squares: sq8, sideToMove: Side.WHITE });
  const sb = fromBoard(b8x5);
  const winRook8 = b8x5.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.ROOK);
  const winKnight8 = b8x5.makeMove([1, 1], [0, 0], EngineOutcome.ALWAYS_WIN).setPromotion(PieceType.KNIGHT);
  const expectedPromoScore8 = Math.max(evaluate(winRook8, Side.WHITE), evaluate(winKnight8, Side.WHITE));

  utils.disableLogging();
  const rRaw = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(rawBoard);
  const rSB = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 })
    .computeMove(sb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(rRaw.action.type, MoveType.PROMOTION_ATTACK, 'raw Board should pick PROMOTION_ATTACK onto Pawn');
  assert.equals(Math.abs(rRaw.score - expectedPromoScore) < 1e-9, true,
    `raw Board PA vs Pawn got ${rRaw.score}, expected ${expectedPromoScore}`);
  assert.equals(rSB.action.type, MoveType.PROMOTION_ATTACK, 'SearchBoard should pick PROMOTION_ATTACK onto Pawn');
  assert.equals(Math.abs(rSB.score - expectedPromoScore8) < 1e-9, true,
    `SearchBoard PA vs Pawn got ${rSB.score}, expected ${expectedPromoScore8}`);
});

addTest('B106 LMP: prunes zero-history trailing quiets at zero-window rem<=1, skips PV/history/TT-poisoning', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };

  utils.disableLogging();
  // Starting board: d0 has only root PV node (no LMP); d2 has zero-window rem<=1 scouts (LMP fires).
  const startBoard = new Board();
  const startD0 = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  startD0.computeMove(startBoard);
  assert.equals(startD0.lmpPrunedCount, 0, 'd0 PV root must never trigger LMP');

  const startD2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  startD2.computeMove(startBoard);
  assert.equals(startD2.lmpPrunedCount > 0, true, 'd2 zero-window rem<=1 scouts should trigger LMP');
  startD2.resetCache();
  assert.equals(startD2.lmpPrunedCount, 0, 'resetCache must reset lmpPrunedCount');

  // History gate at rem=0: zero history prunes, positive history (after >>=1 aging) preserves all moves.
  const b = mkBoard([
    whtKing(4, 7, 0), whtPawn(0, 6, 0), whtRook(2, 5, 0),
    blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 1, 0), blkPawn(1, 3, 0)
  ]);
  const eZero = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eZero.computeMove(b);
  assert.equals(eZero.lmpPrunedCount > 0, true, 'zero-history trailing quiets at rem=0 should be LMP-pruned');

  const eHist = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eHist._quietHistory.fill(20);
  eHist.computeMove(b);
  assert.equals(eHist.lmpPrunedCount, 0, 'non-zero quietHistory moves must never be LMP-pruned');

  // Single legal root move => child at depth=1 rem=0 is a full-window PV node (never LMP-pruned).
  const bPv = mkBoard([
    whtKing(4, 7, 0), whtPawn(3, 7, 0), whtPawn(3, 6, 0),
    blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 1, 0), blkPawn(1, 3, 0)
  ]);
  const ePv = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  ePv.computeMove(bPv);
  assert.equals(ePv.lmpPrunedCount, 0, 'full-window PV child must never trigger LMP');

  // TT safety at d2: LMP-pruned fail-low nodes must not store TT entries (avoid poisoning deeper searches).
  const eLmpD2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const eNoLmpD2 = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eNoLmpD2._quietHistory.fill(20);
  eLmpD2.computeMove(b);
  eNoLmpD2.computeMove(b);
  utils.enableLogging();
  assert.equals(eLmpD2.lmpPrunedCount > 0, true, 'd2 should trigger LMP');
  assert.equals(eNoLmpD2.lmpPrunedCount, 0, 'd2 with full history should not trigger LMP');
  let suppressedW = 0;
  for (const wa of genActions(b, Side.WHITE)) {
    if (wa.type !== MoveType.MOVE) continue;
    const b1 = b.makeMove(wa.src, wa.dst);
    for (const ba of genActions(b1, Side.BLACK)) {
      if (ba.type !== MoveType.MOVE) continue;
      const hw = computeBoardHash(b1.makeMove(ba.src, ba.dst));
      if (eNoLmpD2.whiteCache.get(hw) && !eLmpD2.whiteCache.get(hw)) {
        suppressedW++;
      }
    }
  }
  assert.equals(suppressedW > 0, true, 'LMP-pruned nodes must suppress TT store');
});

addTest('B106 LMP: preserves promo-rank Pawn pushes, King-adjacent moves, captures, and King-in-check nodes', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, opts = {}) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board(Object.assign({ squares: sq, sideToMove: Side.WHITE }, opts));
  };
  const histIdx = (side, sx, sy, dx, dy) =>
    (side === Side.BLACK ? 2560 : 0) + (((sy * 5 + sx) << 6) | (dy * 5 + dx));

  utils.disableLogging();
  // 1. Promo-threat Pawn push (Black dstY = 5 >= 5) preserved; non-promo push (dstY = 4) pruned.
  const bPromo = mkBoard([
    whtKing(4, 7, 0), whtPawn(0, 6, 0), whtRook(2, 5, 0),
    blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 1, 0), blkPawn(1, 4, 0)
  ]);
  const ePromo = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  ePromo._quietHistory.fill(20);
  ePromo._quietHistory[histIdx(Side.BLACK, 1, 4, 1, 5)] = 0;
  ePromo.computeMove(bPromo);
  assert.equals(ePromo.lmpPrunedCount, 0, 'Black promo-threat pawn push (dstY>=5) must not be LMP-pruned');

  const bNonPromo = mkBoard([
    whtKing(4, 7, 0), whtPawn(0, 6, 0), whtRook(2, 5, 0),
    blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 1, 0), blkPawn(1, 3, 0)
  ]);
  const eNonPromo = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eNonPromo._quietHistory.fill(20);
  eNonPromo._quietHistory[histIdx(Side.BLACK, 1, 3, 1, 4)] = 0;
  eNonPromo.computeMove(bNonPromo);
  assert.equals(eNonPromo.lmpPrunedCount > 0, true, 'non-promo quiet pawn push (dstY=4) should be LMP-pruned');

  // 2. Enemy-King-adjacent quiet (blkRook (4,1)->(4,6) adj to whtKing (4,7)) preserved; non-adjacent pruned.
  const eKingAdj = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eKingAdj._quietHistory.fill(20);
  eKingAdj._quietHistory[histIdx(Side.BLACK, 4, 1, 4, 6)] = 0;
  eKingAdj.computeMove(bNonPromo);
  assert.equals(eKingAdj.lmpPrunedCount, 0, 'move landing adjacent to enemy King must not be LMP-pruned');

  const eNonAdj = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eNonAdj._quietHistory.fill(20);
  eNonAdj._quietHistory[histIdx(Side.BLACK, 4, 1, 4, 5)] = 0;
  eNonAdj.computeMove(bNonPromo);
  assert.equals(eNonAdj.lmpPrunedCount > 0, true, 'non-adjacent Rook quiet move should be LMP-pruned');

  // 3. Captures preserved even with zero quietHistory.
  const eCap = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eCap._quietHistory.fill(20);
  eCap._quietHistory[histIdx(Side.BLACK, 2, 1, 2, 5)] = 0;
  eCap._quietHistory[histIdx(Side.BLACK, 4, 1, 4, 7)] = 0;
  eCap.computeMove(bNonPromo);
  assert.equals(eCap.lmpPrunedCount, 0, 'captures must never be LMP-pruned');

  // 4. Own King under 1-ply attack (whtRook (0,6) attacks blkKing (0,0)) disables LMP.
  const bCheck = mkBoard([
    whtKing(3, 7, 0), whtRook(0, 6, 0),
    blkKing(0, 0, 0), blkRook(2, 1, 0), blkRook(4, 1, 0), blkPawn(1, 3, 0)
  ]);
  const eCheck = new Engine({ maxDepth: 1, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  eCheck.computeMove(bCheck);
  utils.enableLogging();
  assert.equals(eCheck.lmpPrunedCount, 0, 'LMP must not prune when own King is under 1-ply attack');
});

addTest('B105 King-safe deep ProbCut cuts rem>=4 zero-window nodes and skips attacked King / PV / near-mate', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  const pieces = [
    blkKing(0, 0, 0), blkRook(2, 0, 0),
    whtKing(4, 7, 0),
    whtRook(0, 5, 0), whtRook(1, 5, 0), whtRook(2, 5, 0), whtRook(3, 5, 0)
  ];
  for (const p of pieces) {
    sq[p.y][p.x] = p;
  }
  // 7 pieces -> getDepthLimitForBoard(maxDepth=5) === Math.round(5 * 1.2) === 6.
  // Calling computeMove(..., depth=1) makes depth=2 !isRoot with remainingDepth === 4.
  const board = new Board({ squares: sq, sideToMove: Side.BLACK });
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(board), true);
  const wKingMove = { src: [4, 7], dst: [3, 7], type: MoveType.MOVE };

  const seedOtherChildren = (parent, side, skipKey, cache, score, bound) => {
    for (const a of genActions(parent, side)) {
      const k = `${a.src[0]},${a.src[1]}->${a.dst[0]},${a.dst[1]}`;
      if (k === skipKey) continue;
      const outs = (a.type === MoveType.ATTACK ||
                    a.type === MoveType.EN_PASSANT_ATTACK ||
                    a.type === MoveType.PROMOTION_ATTACK)
        ? [EngineOutcome.ALWAYS_WIN, EngineOutcome.ALWAYS_LOSE]
        : [undefined];
      for (const out of outs) {
        const ch = out === undefined ? parent.makeMove(a.src, a.dst) : parent.makeMove(a.src, a.dst, out);
        if (ch.gameStatus === GameStatus.IN_PROGRESS) {
          cache.set(computeBoardHash(ch), {
            score,
            action: wKingMove,
            remainingDepth: 4,
            bound
          });
        }
      }
    }
  };

  const eps = 1e-6;
  const safeChild = board.makeMove([2, 0], [3, 0]);
  const checkChild = board.makeMove([2, 0], [4, 0]);

  utils.disableLogging();
  // 1. Safe King, MAX side, zero-window, rem=4: ProbCut cuts and returns beta (no rem=4 TT store).
  const eMax = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  seedOtherChildren(board, Side.BLACK, '2,0->3,0', eMax.whiteCache, 30, TT_BOUND.LOWER);
  const rMax = eMax.computeMove(mb, { alpha: 0, beta: eps, curSide: Side.BLACK }, 1);

  // 2. Safe King, MIN side, zero-window, rem=4: ProbCut cuts and returns alpha.
  const eMin = new Engine({ maxDepth: 5, playingSide: Side.BLACK, timeLimitMillis: 30000 });
  seedOtherChildren(board, Side.BLACK, '2,0->3,0', eMin.whiteCache, -30, TT_BOUND.UPPER);
  const rMin = eMin.computeMove(mb, { alpha: 0, beta: eps, curSide: Side.BLACK }, 1);

  // 3. Own King under 1-ply attack (blkRook 4,0 -> whtKing 4,7): ProbCut must NOT fire.
  const eCheck = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  seedOtherChildren(board, Side.BLACK, '2,0->4,0', eCheck.whiteCache, 30, TT_BOUND.LOWER);
  const rCheck = eCheck.computeMove(mb, { alpha: 0, beta: eps, curSide: Side.BLACK }, 1);

  // 4. PV node (beta - alpha > PVS_EPS): ProbCut must NOT fire on the PV node itself.
  const ePv = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const rPv = ePv.computeMove(safeChild, { alpha: -5, beta: 5, curSide: Side.WHITE }, 2);
  // Seeded siblings stay unpruned when checked at root PV window.
  const ePv2 = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  seedOtherChildren(board, Side.BLACK, '2,0->3,0', ePv2.whiteCache, 30, TT_BOUND.LOWER);
  const rPv2 = ePv2.computeMove(mb, { alpha: -5, beta: 5, curSide: Side.BLACK }, 1);

  // 5. Near-mate window (|alpha| >= 100): ProbCut must NOT fire.
  const eMate = new Engine({ maxDepth: 5, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  seedOtherChildren(board, Side.BLACK, '2,0->3,0', eMate.whiteCache, 150, TT_BOUND.LOWER);
  eMate.computeMove(mb, { alpha: 100, beta: 100 + eps, curSide: Side.BLACK }, 1);
  utils.enableLogging();

  assert.equals(eMax.probCutoffs, 1, `MAX safe King expected 1 ProbCut cutoff, got ${eMax.probCutoffs}`);
  assert.equals(rMax.score, eps, `MAX ProbCut should return beta=${eps}, got ${rMax.score}`);
  const safeTt = eMax.whiteCache.get(computeBoardHash(safeChild));
  assert.equals(safeTt === null || safeTt.remainingDepth < 4, true,
    `ProbCut must not store a rem>=4 TT entry for cut node, got ${JSON.stringify(safeTt)}`);

  assert.equals(eMin.probCutoffs, 1, `MIN safe King expected 1 ProbCut cutoff, got ${eMin.probCutoffs}`);
  assert.equals(rMin.score, 0, `MIN ProbCut should return alpha=0, got ${rMin.score}`);

  assert.equals(eCheck.probCutoffs, 0, `attacked King must not ProbCut, got ${eCheck.probCutoffs}`);
  assert.equals(rCheck.score > 10, true, `attacked King child must be searched fully (>10), got ${rCheck.score}`);
  assert.equals(checkChild.getPieceAt(4, 0).side, Side.BLACK);

  assert.equals(ePv.probCutoffs, 0, `PV node must not ProbCut, got ${ePv.probCutoffs}`);
  assert.equals(rPv.score > 10 && rPv2.score >= 5, true, `PV child must be searched fully (>10 / >=beta), got ${rPv.score} / ${rPv2.score}`);

  assert.equals(eMate.probCutoffs, 0, `|alpha|>=100 must not ProbCut, got ${eMate.probCutoffs}`);
});

addTest('B111 PVS zero-window tolerance: avoids redundant scouting when (beta - alpha) exceeds PVS_EPS by float64 ulp', () => {
  const eps = 1e-6;
  const alpha = 3.0;
  const beta = alpha + eps;
  // Sanity precondition: IEEE 754 float64 makes (3.0 + 1e-6) - 3.0 > 1e-6.
  assert.equals((beta - alpha) > eps, true, 'precondition: (3.0 + PVS_EPS) - 3.0 must exceed PVS_EPS in float64');

  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const mkBoard = (pieces, sideToMove) => {
    const sq = empty8x5();
    for (const p of pieces) {
      sq[p.y][p.x] = p;
    }
    return new Board({ squares: sq, sideToMove });
  };
  const packQuiet = (sx, sy, dx, dy) =>
    (MOVE_TYPE_CODE.MOVE << 12) | ((sy * 5 + sx) << 6) | (dy * 5 + dx);
  const histIdx = (side, sx, sy, dx, dy) =>
    (side === Side.BLACK ? 2560 : 0) + (((sy * 5 + sx) << 6) | (dy * 5 + dx));
  const sameMove = (a, b) =>
    a.type === b.type &&
    a.src[0] === b.src[0] && a.src[1] === b.src[1] &&
    a.dst[0] === b.dst[0] && a.dst[1] === b.dst[1];

  // 6 pieces -> getDepthLimitForBoard(maxDepth=3) === Math.round(3 * 1.2) === 4.
  // Calling computeMove(..., depth=2) makes parent P non-root at remainingDepth=2,
  // children at remainingDepth=1 (LMP eligible), and grandchildren at remainingDepth=0 (TT hits).
  const parentBoard = mkBoard([
    whtKing(4, 7, 0), whtPawn(0, 1, 0), whtRook(4, 5, 0),
    blkKing(3, 0, 0), blkRook(0, 3, 0), blkRook(2, 4, 0)
  ], Side.WHITE);
  const mbParent = new MutableSearchBoard();
  assert.equals(mbParent.loadFromBoard(parentBoard), true);

  const seedSiblingCutoffs = (engine, parent, skipKeySet, score = 2.0) => {
    for (const a of genActions(parent, Side.WHITE)) {
      const k = `${a.type}:${a.src[0]},${a.src[1]}->${a.dst[0]},${a.dst[1]}`;
      if (skipKeySet.has(k)) continue;
      if (a.type === MoveType.PROMOTION) {
        const p = parent.makeMove(a.src, a.dst);
        for (const promo of [PieceType.ROOK, PieceType.KNIGHT]) {
          const ch = p.setPromotion(promo);
          engine.blackCache.set(computeBoardHash(ch), {
            score,
            action: { src: [3, 0], dst: [2, 0], type: MoveType.MOVE },
            remainingDepth: 1,
            bound: TT_BOUND.UPPER
          });
        }
        continue;
      }
      const outs = (a.type === MoveType.ATTACK ||
                    a.type === MoveType.EN_PASSANT_ATTACK ||
                    a.type === MoveType.PROMOTION_ATTACK)
        ? [EngineOutcome.ALWAYS_WIN, EngineOutcome.ALWAYS_LOSE]
        : [undefined];
      for (const out of outs) {
        const ch = out === undefined ? parent.makeMove(a.src, a.dst) : parent.makeMove(a.src, a.dst, out);
        if (ch.gameStatus === GameStatus.IN_PROGRESS) {
          engine.blackCache.set(computeBoardHash(ch), {
            score,
            action: { src: [3, 0], dst: [2, 0], type: MoveType.MOVE },
            remainingDepth: 1,
            bound: TT_BOUND.UPPER
          });
        }
      }
    }
  };

  const firstMove = { src: [4, 7], dst: [3, 7], type: MoveType.MOVE };
  const secondMove = { src: [4, 5], dst: [4, 4], type: MoveType.MOVE };
  const promoMove = { src: [0, 1], dst: [0, 0], type: MoveType.PROMOTION };
  const gcBest = { src: [3, 0], dst: [4, 0], type: MoveType.MOVE };
  const secondKey = `${secondMove.type}:4,5->4,4`;
  const promoKey = `${promoMove.type}:0,1->0,0`;

  const secondChild = parentBoard.makeMove(secondMove.src, secondMove.dst);
  const promoRookChild = parentBoard.makeMove(promoMove.src, promoMove.dst).setPromotion(PieceType.ROOK);
  const promoKnightChild = parentBoard.makeMove(promoMove.src, promoMove.dst).setPromotion(PieceType.KNIGHT);

  const runCase = (mode, lo) => {
    const hi = lo + eps;
    const mid = lo + eps * 0.5;
    const eng = new Engine({ maxDepth: 3, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    const seedChild = (childBoard) => {
      let seededBest = false;
      for (const a of genActions(childBoard, Side.BLACK)) {
        const outs = (a.type === MoveType.ATTACK ||
                      a.type === MoveType.EN_PASSANT_ATTACK ||
                      a.type === MoveType.PROMOTION_ATTACK)
          ? [EngineOutcome.ALWAYS_WIN, EngineOutcome.ALWAYS_LOSE]
          : [undefined];
        for (const out of outs) {
          const gc = out === undefined ? childBoard.makeMove(a.src, a.dst) : childBoard.makeMove(a.src, a.dst, out);
          if (gc.gameStatus !== GameStatus.IN_PROGRESS) continue;
          const isBest = sameMove(a, gcBest) && out === undefined;
          if (isBest) seededBest = true;
          eng.whiteCache.set(computeBoardHash(gc), {
            score: isBest ? mid : 10.0,
            action: { src: [4, 7], dst: [3, 7], type: MoveType.MOVE },
            remainingDepth: 0,
            bound: TT_BOUND.EXACT
          });
        }
      }
      assert.equals(seededBest, true, 'must seed bestMove grandchild');
      eng._quietHistory[histIdx(Side.BLACK, gcBest.src[0], gcBest.src[1], gcBest.dst[0], gcBest.dst[1])] = 200;
    };

    if (mode === 'staged') {
      eng.whiteCache.set(computeBoardHash(parentBoard), {
        score: lo - 1.0, action: firstMove, remainingDepth: 0, bound: TT_BOUND.LOWER
      });
      eng._killer1[2] = packQuiet(4, 5, 4, 4);
      seedSiblingCutoffs(eng, parentBoard, new Set([secondKey]), lo - 1.0);
      seedChild(secondChild);
      eng.computeMove(mbParent, { alpha: lo, beta: hi, curSide: Side.WHITE }, 2);
    } else if (mode === 'main') {
      eng.whiteCache.set(computeBoardHash(parentBoard), {
        score: lo - 1.0, action: firstMove, remainingDepth: 0, bound: TT_BOUND.LOWER
      });
      seedSiblingCutoffs(eng, parentBoard, new Set([secondKey]), lo - 1.0);
      seedChild(secondChild);
      eng.computeMove(mbParent, { alpha: lo, beta: hi, curSide: Side.WHITE }, 2);
    } else {
      eng.whiteCache.set(computeBoardHash(parentBoard), {
        score: lo - 1.0, action: promoMove, remainingDepth: 0, bound: TT_BOUND.LOWER
      });
      seedSiblingCutoffs(eng, parentBoard, new Set([promoKey]), lo - 1.0);
      eng.blackCache.set(computeBoardHash(promoRookChild), {
        score: lo,
        action: { src: [3, 0], dst: [2, 0], type: MoveType.MOVE },
        remainingDepth: 1,
        bound: TT_BOUND.EXACT
      });
      seedChild(promoKnightChild);
      eng.computeMove(mbParent, { alpha: lo - 3.0, beta: hi, curSide: Side.WHITE }, 2);
    }
    return { lmp: eng.lmpPrunedCount, hits: eng.cacheHits };
  };

  // Sanity precondition: alpha = 0.0 gives exact (beta - alpha) === PVS_EPS (single pass even without tolerance).
  assert.equals(((0.0 + eps) - 0.0) <= eps, true, 'precondition: (0.0 + PVS_EPS) - 0.0 <= PVS_EPS');
  utils.disableLogging();
  const stagedExact = runCase('staged', 0.0);
  const stagedUlp = runCase('staged', alpha);
  const mainExact = runCase('main', 0.0);
  const mainUlp = runCase('main', alpha);
  const promoExact = runCase('promo', 0.0);
  const promoUlp = runCase('promo', alpha);
  utils.enableLogging();

  assert.equals(stagedExact.lmp > 0, true, 'staged exact baseline must trigger LMP');
  assert.equals(mainExact.lmp > 0, true, 'main exact baseline must trigger LMP');
  assert.equals(promoExact.lmp > 0, true, 'promo exact baseline must trigger LMP');

  assert.equals(stagedUlp.lmp, stagedExact.lmp,
    `staged loop must not redundantly scout at [3.0, 3.0+eps] (lmp=${stagedUlp.lmp}, exact=${stagedExact.lmp})`);
  assert.equals(mainUlp.lmp, mainExact.lmp,
    `main loop must not redundantly scout at [3.0, 3.0+eps] (lmp=${mainUlp.lmp}, exact=${mainExact.lmp})`);
  assert.equals(promoUlp.lmp, promoExact.lmp,
    `evalMutableBranch promo must not redundantly scout at [3.0, 3.0+eps] (lmp=${promoUlp.lmp}, exact=${promoExact.lmp})`);
  assert.equals(stagedUlp.hits, stagedExact.hits,
    `staged loop cacheHits mismatch (ulp=${stagedUlp.hits}, exact=${stagedExact.hits})`);
  assert.equals(mainUlp.hits, mainExact.hits,
    `main loop cacheHits mismatch (ulp=${mainUlp.hits}, exact=${mainExact.hits})`);
  assert.equals(promoUlp.hits, promoExact.hits,
    `evalMutableBranch promo cacheHits mismatch (ulp=${promoUlp.hits}, exact=${promoExact.hits})`);
});

addTest('B114 evalCache 2-way: conflict survival, MRU swap on way-1 hit, and MRU eviction', () => {
  const EVAL_CACHE_BUCKETS = 16384;
  const EVAL_CACHE_BUCKET_MASK = EVAL_CACHE_BUCKETS - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  // Find two distinct real MutableSearchBoards whose evalCache keys collide in the same bucket.
  const seenBuckets = new Map();
  let mbA = null;
  let mbB = null;
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  for (let k = 0; k < 50000 && mbB === null; k++) {
    const sq = empty8x5();
    sq[0][2] = blkKing(2, 0, 0);
    sq[7][2] = whtKing(2, 7, 0);
    const rx = k % 5;
    const ry = 1 + ((k / 5) | 0) % 6;
    const px = ((k / 30) | 0) % 5;
    const py = 1 + ((k / 150) | 0) % 6;
    const rp = ((k / 900) | 0) % 10 - 4;
    if (rx === px && ry === py) continue;
    sq[ry][rx] = whtRook(rx, ry, rp);
    sq[py][px] = blkPawn(px, py, 0);
    const b = new Board({ squares: sq, sideToMove: Side.WHITE });
    const mb = new MutableSearchBoard();
    if (!mb.loadFromBoard(b)) continue;
    const h1 = mb._h1 >>> 0;
    const h2 = mb._h2 >>> 0;
    const bIdx = (h1 ^ h2) & EVAL_CACHE_BUCKET_MASK;
    if (seenBuckets.has(bIdx)) {
      mbA = seenBuckets.get(bIdx);
      mbB = mb;
      break;
    }
    seenBuckets.set(bIdx, mb);
  }
  assert.equals(mbA !== null && mbB !== null, true, 'expected to find two colliding positions');

  const h1A = mbA._h1 >>> 0;
  const h2A = mbA._h2 >>> 0;
  const h1B = mbB._h1 >>> 0;
  const h2B = mbB._h2 >>> 0;
  const bIdx = (h1A ^ h2A) & EVAL_CACHE_BUCKET_MASK;
  assert.equals((h1B ^ h2B) & EVAL_CACHE_BUCKET_MASK, bIdx);
  assert.equals(h1A !== h1B || h2A !== h2B, true);

  const k0 = bIdx << 3;
  const v0 = (bIdx << 2) + 1;
  const k1 = k0 + 4;
  const v1 = v0 + 2;
  const scoreA = evaluateMutable(mbA, Side.WHITE);
  const scoreB = evaluateMutable(mbB, Side.WHITE);

  // 1. Insert A (miss -> way-0), then B (miss -> way-0, pushing A to way-1).
  utils.disableLogging();
  const rA1 = engine.computeMove(mbA, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  assert.equals(engine.evalCacheHits, 0);
  const rB1 = engine.computeMove(mbB, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  assert.equals(engine.evalCacheHits, 0);
  utils.enableLogging();
  assert.equals(rA1.score, scoreA);
  assert.equals(rB1.score, scoreB);
  assert.equals(engine._evalKeys[k0], h1B);
  assert.equals(engine._evalKeys[k0 + 1], h2B);
  assert.equals(engine._evalVals[v0], scoreB);
  assert.equals(engine._evalKeys[k1], h1A);
  assert.equals(engine._evalKeys[k1 + 1], h2A);
  assert.equals(engine._evalVals[v1], scoreA);

  // 2. Re-probe A (way-1 hit!) -> both conflict entries survive, and A swaps into way-0 (MRU).
  utils.disableLogging();
  const rA2 = engine.computeMove(mbA, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  assert.equals(engine.evalCacheHits, 1);
  assert.equals(rA2.score, scoreA);
  assert.equals(engine._evalKeys[k0], h1A);
  assert.equals(engine._evalKeys[k0 + 1], h2A);
  assert.equals(engine._evalVals[v0], scoreA);
  assert.equals(engine._evalKeys[k1], h1B);
  assert.equals(engine._evalKeys[k1 + 1], h2B);
  assert.equals(engine._evalVals[v1], scoreB);

  // 3. Re-probe B (way-1 hit!) -> B swaps back into way-0, A moves to way-1.
  const rB2 = engine.computeMove(mbB, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 2);
  assert.equals(rB2.score, scoreB);
  assert.equals(engine._evalKeys[k0], h1B);
  assert.equals(engine._evalKeys[k0 + 1], h2B);
  assert.equals(engine._evalKeys[k1], h1A);
  assert.equals(engine._evalKeys[k1 + 1], h2A);

  // 4. MRU eviction: place synthetic M (MRU) in way-0 and L (LRU) in way-1; probe A (miss).
  //    New entry A goes into way-0, M survives in way-1, and L is evicted.
  const mH1 = (h1A ^ 0x11110000) >>> 0;
  const mH2 = (h2A ^ 0x11110000) >>> 0;
  const lH1 = (h1A ^ 0x22220000) >>> 0;
  const lH2 = (h2A ^ 0x22220000) >>> 0;
  engine._evalKeys[k0] = mH1;
  engine._evalKeys[k0 + 1] = mH2;
  engine._evalVals[v0] = 42.5;
  engine._evalKeys[k1] = lH1;
  engine._evalKeys[k1 + 1] = lH2;
  engine._evalVals[v1] = 17.25;
  utils.disableLogging();
  const rA3 = engine.computeMove(mbA, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 2);
  assert.equals(rA3.score, scoreA);
  assert.equals(engine._evalKeys[k0], h1A);
  assert.equals(engine._evalKeys[k0 + 1], h2A);
  assert.equals(engine._evalVals[v0], scoreA);
  assert.equals(engine._evalKeys[k1], mH1, 'MRU entry must survive in way-1 on miss');
  assert.equals(engine._evalKeys[k1 + 1], mH2, 'MRU entry must survive in way-1 on miss');
  assert.equals(engine._evalVals[v1], 42.5, 'MRU score must survive in way-1 on miss');
});

addTest('B114 evalCache enPassant stripping: EP and non-EP positions share cache entry with identical score', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));

  // Case 1: WHITE pawn double-stepped to (1, 4), BLACK to move with EP available.
  const sq1 = empty8x5();
  sq1[0][2] = blkKing(2, 0, 0);
  sq1[4][2] = blkPawn(2, 4, 0);
  sq1[6][1] = whtPawn(1, 6, 0);
  sq1[7][4] = whtKing(4, 7, 0);
  const beforeW = new Board({ squares: sq1, sideToMove: Side.WHITE });
  const afterW = beforeW.makeMove([1, 6], [1, 4]);
  assert.equals(afterW.enPassant !== null, true, 'expected white double-step to set enPassant');
  const noEpW = new Board({ squares: afterW.getRows(), sideToMove: Side.BLACK, enPassant: null });

  const mbEpW = new MutableSearchBoard();
  const mbNoEpW = new MutableSearchBoard();
  assert.equals(mbEpW.loadFromBoard(afterW), true);
  assert.equals(mbNoEpW.loadFromBoard(noEpW), true);
  assert.equals(mbEpW.enPassant !== null, true);
  assert.equals(mbNoEpW.enPassant === null, true);
  assert.equals(mbEpW._h1 !== mbNoEpW._h1 || mbEpW._h2 !== mbNoEpW._h2, true,
    'raw board hashes must differ when enPassant differs');
  const expected1 = evaluateMutable(mbNoEpW, Side.WHITE);
  assert.equals(evaluateMutable(mbEpW, Side.WHITE), expected1);

  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  utils.disableLogging();
  const rNoEp = engine.computeMove(mbNoEpW, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  assert.equals(engine.evalCacheHits, 0);
  assert.equals(rNoEp.score, expected1);

  const rEpHit = engine.computeMove(mbEpW, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1, 'EP position must hit non-EP evalCache entry');
  assert.equals(rEpHit.score, expected1);

  // Reverse direction: populate with EP position, hit from non-EP position.
  engine._resetCache();
  utils.disableLogging();
  const rEpPop = engine.computeMove(mbEpW, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  assert.equals(engine.evalCacheHits, 0);
  assert.equals(rEpPop.score, expected1);
  const rNoEpHit = engine.computeMove(mbNoEpW, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1, 'non-EP position must hit EP evalCache entry');
  assert.equals(rNoEpHit.score, expected1);

  // Case 2: BLACK pawn double-stepped to (3, 3), WHITE to move with EP available (epSide === 1).
  const sq2 = empty8x5();
  sq2[0][2] = blkKing(2, 0, 0);
  sq2[1][3] = blkPawn(3, 1, 0);
  sq2[3][2] = whtPawn(2, 3, 0);
  sq2[7][4] = whtKing(4, 7, 0);
  const beforeB = new Board({ squares: sq2, sideToMove: Side.BLACK });
  const afterB = beforeB.makeMove([3, 1], [3, 3]);
  assert.equals(afterB.enPassant !== null, true, 'expected black double-step to set enPassant');
  const noEpB = new Board({ squares: afterB.getRows(), sideToMove: Side.WHITE, enPassant: null });

  const mbEpB = new MutableSearchBoard();
  const mbNoEpB = new MutableSearchBoard();
  assert.equals(mbEpB.loadFromBoard(afterB), true);
  assert.equals(mbNoEpB.loadFromBoard(noEpB), true);
  const expected2 = evaluateMutable(mbNoEpB, Side.WHITE);
  assert.equals(evaluateMutable(mbEpB, Side.WHITE), expected2);

  engine._resetCache();
  utils.disableLogging();
  const rbNoEp = engine.computeMove(mbNoEpB, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  assert.equals(engine.evalCacheHits, 0);
  assert.equals(rbNoEp.score, expected2);
  const rbEpHit = engine.computeMove(mbEpB, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1, 'BLACK EP position must hit non-EP evalCache entry');
  assert.equals(rbEpHit.score, expected2);
});

addTest('B118 chance-node IEEE-754 1-ULP rounding forces proven cutoff and clamps expectation', () => {
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const sq = empty8x5();
  const pieces = [
    blkKing(0, 0, 0), blkRook(2, 3, 0),
    whtKing(4, 7, 0), whtRook(2, 4, 0)
  ];
  for (const p of pieces) {
    sq[p.y][p.x] = p;
  }
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(board), true);

  const p1 = computePieceWinOdds(board.getPieceAt(2, 4), board.getPieceAt(2, 3));
  const p2 = 1 - p1;
  assert.equals(p1, 0.5, 'equal-power Rook vs Rook should have p1=0.5');

  // Real IEEE-754 float64 triples where round-tripping through a2/b2 crosses alpha/beta by 1 ULP.
  const alphaU = -0.2;
  const v1U = 0.3;
  const a2 = (alphaU - p1 * v1U) / p2;
  assert.equals(p1 * v1U + p2 * a2 > alphaU, true,
    `precondition: p1*v1+p2*a2 (${p1 * v1U + p2 * a2}) must exceed alpha (${alphaU})`);

  const betaL = -0.1;
  const v1L = 0.1;
  const b2 = (betaL - p1 * v1L) / p2;
  assert.equals(p1 * v1L + p2 * b2 < betaL, true,
    `precondition: p1*v1+p2*b2 (${p1 * v1L + p2 * b2}) must be below beta (${betaL})`);

  const bWin = board.makeMove([2, 4], [2, 3], EngineOutcome.ALWAYS_WIN);
  const bLose = board.makeMove([2, 4], [2, 3], EngineOutcome.ALWAYS_LOSE);
  const bKingReply = { src: [0, 0], dst: [1, 0], type: MoveType.MOVE };

  const seedOtherMoves = (cache, score, bound, remDepth) => {
    for (const a of genActions(board, Side.WHITE)) {
      if (a.src[0] === 2 && a.src[1] === 4 && a.dst[0] === 2 && a.dst[1] === 3) continue;
      const ch = board.makeMove(a.src, a.dst);
      if (ch.gameStatus === GameStatus.IN_PROGRESS) {
        cache.set(computeBoardHash(ch), { score, action: bKingReply, remainingDepth: remDepth, bound });
      }
    }
  };

  // 4 pieces -> getDepthLimitForBoard(maxDepth=4) === Math.round(4 * 1.3) === 5.
  // rootDepth=2 -> rem=3 on children (interior evalMutableChance + evalChanceTwoBranches).
  // rootDepth=4 -> nextDepth===depthLimit (evalBranch2Exact1Ply path).
  const cases = [
    { label: 'immutable evalChanceTwoBranches', target: board, maxDepth: 4, rootDepth: 2 },
    { label: 'mutable evalMutableChance', target: mb, maxDepth: 4, rootDepth: 2 },
    { label: 'mutable evalBranch2Exact1Ply', target: mb, maxDepth: 4, rootDepth: 4 }
  ];

  utils.disableLogging();
  try {
    for (const c of cases) {
      const rem = Math.round(c.maxDepth * 1.3) - c.rootDepth - 1;

      // 1. Proven UPPER fail-low on branch 2: v2 === a2 with UPPER must NOT re-search and must clamp <= alpha.
      const eU = new Engine({ maxDepth: c.maxDepth, playingSide: Side.WHITE, timeLimitMillis: 30000 });
      seedOtherMoves(eU.blackCache, -50, TT_BOUND.UPPER, rem);
      eU.blackCache.set(computeBoardHash(bWin), { score: v1U, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.EXACT });
      eU.blackCache.set(computeBoardHash(bLose), { score: a2, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.UPPER });
      const rU = eU.computeMove(c.target, { alpha: alphaU, beta: 1, curSide: Side.WHITE }, c.rootDepth);

      // 2. Proven LOWER fail-high on branch 2: v2 === b2 with LOWER must NOT re-search and must clamp >= beta.
      const eL = new Engine({ maxDepth: c.maxDepth, playingSide: Side.WHITE, timeLimitMillis: 30000 });
      seedOtherMoves(eL.blackCache, -50, TT_BOUND.UPPER, rem);
      eL.blackCache.set(computeBoardHash(bWin), { score: v1L, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.EXACT });
      eL.blackCache.set(computeBoardHash(bLose), { score: b2, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.LOWER });
      const rL = eL.computeMove(c.target, { alpha: -1, beta: betaL, curSide: Side.WHITE }, c.rootDepth);

      // 3. Real out-of-window UPPER score (v2 > a2) must STILL re-search branch 2.
      const eReal = new Engine({ maxDepth: c.maxDepth, playingSide: Side.WHITE, timeLimitMillis: 30000 });
      seedOtherMoves(eReal.blackCache, -50, TT_BOUND.UPPER, rem);
      eReal.blackCache.set(computeBoardHash(bWin), { score: v1U, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.EXACT });
      eReal.blackCache.set(computeBoardHash(bLose), { score: a2 + 0.1, action: bKingReply, remainingDepth: rem, bound: TT_BOUND.UPPER });
      const rReal = eReal.computeMove(c.target, { alpha: alphaU, beta: 1, curSide: Side.WHITE }, c.rootDepth);

      assert.equals(rU.score <= alphaU, true, `${c.label} UPPER expected score <= ${alphaU}, got ${rU.score}`);
      assert.equals(rU.score, alphaU, `${c.label} UPPER expected clamped score ${alphaU} (no re-search), got ${rU.score}`);
      assert.equals(rL.score >= betaL, true, `${c.label} LOWER expected score >= ${betaL}, got ${rL.score}`);
      assert.equals(rL.score, betaL, `${c.label} LOWER expected clamped score ${betaL} (no re-search), got ${rL.score}`);
      assert.equals(rReal.score < -1, true, `${c.label} real out-of-window UPPER should re-search bLose (<< -1), got ${rReal.score}`);
    }
  } finally {
    utils.enableLogging();
  }
});

addTest('B117 King risk penalty=25 and King quiet -35 offset: mutable/object/orderPackedMoves parity and < 1000 bound', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const empty8x5 = () => Array.from({ length: 8 }, () => Array(5).fill(null));
  const toMut = (board) => {
    const mb = new MutableSearchBoard();
    mb._fastMode = true;
    assert.equals(mb.loadFromBoard(board), true);
    return mb;
  };

  // +1 King vs 0 Rook (winOdds=0.75 -> ev = 0.75*5 - 0.25*25 = -2.5 -> prio 150)
  // +1 King vs 0 Knight (winOdds=0.75 -> ev = 0.75*3 - 0.25*25 = -4.0 -> prio 120)
  // +1 King vs 0 Pawn (winOdds=0.75 -> ev = 0.75*1 - 0.25*25 = -5.5 -> prio 90)
  // +1 King vs 0 King (dt===4 -> untouched >= 6000)
  const sq = empty8x5();
  sq[6][2] = blkPawn(2, 6, 0);
  sq[7][1] = blkRook(1, 7, 0);
  sq[7][3] = blkKnight(3, 7, 0);
  sq[6][3] = blkKing(3, 6, 0);
  sq[7][2] = whtKing(2, 7, 1);
  sq[6][1] = whtPawn(1, 6, 0);
  const board = new Board({ squares: sq, sideToMove: Side.WHITE });
  const mb = toMut(board);

  const kVsR = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 1, 7);
  const kVsN = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 3, 7);
  const kVsP = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 2, 6);
  const kVsK = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 3, 6);

  for (const [label, b] of [['mutable', mb], ['object', board]]) {
    assert.equals(getPackedMovePriority(b, kVsR, Side.WHITE, NO_PACKED_MOVE), 150, `${label} +1K vs 0R`);
    assert.equals(getPackedMovePriority(b, kVsN, Side.WHITE, NO_PACKED_MOVE), 120, `${label} +1K vs 0N`);
    assert.equals(getPackedMovePriority(b, kVsP, Side.WHITE, NO_PACKED_MOVE), 90, `${label} +1K vs 0P`);
    assert.equals(getPackedMovePriority(b, kVsK, Side.WHITE, NO_PACKED_MOVE) >= 6000, true, `${label} dt===4 K vs K untouched`);
  }

  const orderAtk = new Int32Array([kVsP, kVsN, kVsR, kVsK]);
  orderPackedMoves(mb, orderAtk, 4, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(orderAtk[0] & 0xFFFF, kVsK, 'K vs K first');
  assert.equals(orderAtk[1] & 0xFFFF, kVsR, 'K vs R second (150)');
  assert.equals(orderAtk[2] & 0xFFFF, kVsN, 'K vs N third (120)');
  assert.equals(orderAtk[3] & 0xFFFF, kVsP, 'K vs P last (90)');

  // 0 King vs 0 Pawn clamps cleanly to 0 (no negative sign bit)
  const sq0 = empty8x5();
  sq0[0][2] = blkKing(2, 0, 0);
  sq0[6][2] = blkPawn(2, 6, 0);
  sq0[7][2] = whtKing(2, 7, 0);
  const b0 = new Board({ squares: sq0, sideToMove: Side.WHITE });
  const mb0 = toMut(b0);
  const k0VsP = pack(MOVE_TYPE_CODE.ATTACK, 2, 7, 2, 6);
  assert.equals(getPackedMovePriority(mb0, k0VsP, Side.WHITE, NO_PACKED_MOVE), 0, 'mutable 0K vs 0P clamped to 0');
  assert.equals(getPackedMovePriority(b0, k0VsP, Side.WHITE, NO_PACKED_MOVE), 0, 'object 0K vs 0P clamped to 0');

  // Quiet King MOVE gets -35 offset relative to non-King quiet MOVE at same destination rank/file
  const sqQ = empty8x5();
  sqQ[0][4] = blkKing(4, 0, 0);
  sqQ[7][2] = whtKing(2, 7, 0);
  sqQ[7][0] = whtRook(0, 7, 0);
  const bQ = new Board({ squares: sqQ, sideToMove: Side.WHITE });
  const mbQ = toMut(bQ);
  const kingQuiet = pack(MOVE_TYPE_CODE.MOVE, 2, 7, 2, 6); // dst=(2,6): base = 500 + 4 + 2 = 506, -35 = 471
  const rookQuiet = pack(MOVE_TYPE_CODE.MOVE, 0, 7, 0, 6); // dst=(0,6): base = 500 + 4 + 0 = 504
  const rookTopRank = pack(MOVE_TYPE_CODE.MOVE, 0, 7, 2, 0); // dst=(2,0): base = 500 + 28 + 2 = 530

  for (const [label, b] of [['mutable', mbQ], ['object', bQ]]) {
    assert.equals(getPackedMovePriority(b, kingQuiet, Side.WHITE, NO_PACKED_MOVE), 471, `${label} king quiet -35`);
    assert.equals(getPackedMovePriority(b, rookQuiet, Side.WHITE, NO_PACKED_MOVE), 504, `${label} rook quiet unchanged`);
  }
  const orderQ = new Int32Array([kingQuiet, rookQuiet]);
  orderPackedMoves(mbQ, orderQ, 2, Side.WHITE, NO_PACKED_MOVE);
  assert.equals(orderQ[0] & 0xFFFF, rookQuiet, 'non-history rook quiet sorts ahead of king quiet');
  assert.equals(orderQ[1] & 0xFFFF, kingQuiet, 'non-history king quiet demoted behind rook quiet');

  // Saturated quiet history still stays strictly < 1000 (CASTLE)
  const satHist = new Int16Array(5120);
  satHist.fill(1000);
  assert.equals(getPackedMovePriority(mbQ, kingQuiet, Side.WHITE, NO_PACKED_MOVE, satHist), 871, 'king quiet w/ sat hist = 471 + 400');
  assert.equals(getPackedMovePriority(mbQ, rookTopRank, Side.WHITE, NO_PACKED_MOVE, satHist) < 1000, true, 'max quiet prio < 1000');
});

addTest('B12 computeBoardBounds covers endgame King centralization and progressive passed-pawn bonus', () => {
  const mk = (pcs) => {
    const sq = Array.from({ length: 8 }, () => Array(5).fill(null));
    for (const p of pcs) sq[p.y][p.x] = p;
    const mb = new MutableSearchBoard();
    mb.loadFromBoard(new Board({ squares: sq, sideToMove: Side.WHITE }));
    return mb;
  };
  const cases = [
    ['K(2,3,0) vs K(0,0,0)', mk([whtKing(2, 3, 0), blkKing(0, 0, 0)])],
    ['K(0,7,0)+P(2,1,-1) vs K(0,0,0)', mk([whtKing(0, 7, 0), whtPawn(2, 1, -1), blkKing(0, 0, 0)])],
    ['K(2,3,0)+P(2,2,-1) vs K(0,0,0)', mk([whtKing(2, 3, 0), whtPawn(2, 2, -1), blkKing(0, 0, 0)])],
    ['K(2,3,0)+P(2,1,-1) vs K(0,0,0)', mk([whtKing(2, 3, 0), whtPawn(2, 1, -1), blkKing(0, 0, 0)])],
    ['K(0,7,0) vs K(2,4,0)+P(2,6,-1)', mk([whtKing(0, 7, 0), blkKing(2, 4, 0), blkPawn(2, 6, -1)])]
  ];
  for (const [label, mb] of cases) {
    const ev = evaluateMutable(mb, Side.WHITE);
    const out = computeBoardBounds(mb, Side.WHITE, Side.WHITE, 0);
    assert.equals(ev >= out[0] && ev <= out[1], true,
      `${label}: eval=${ev} outside bounds=[${out[0]}, ${out[1]}]`);
    const out1 = computeBoardBounds(mb, Side.WHITE, Side.WHITE, 1);
    assert.equals(ev >= out1[0] && ev <= out1[1], true,
      `${label} (ply=1): eval=${ev} outside bounds=[${out1[0]}, ${out1[1]}]`);
  }
});
