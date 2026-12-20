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
  recordKillerMove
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

  // Cached with remainingDepth 0: iterDepth 0 may reuse it, but it must NOT satisfy depthLimit 1.
  engine.whiteCache.set(hash, {
    score: 123,
    action: legalAction,
    remainingDepth: 0
  });
  utils.disableLogging();
  const missResult = engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine.cacheHits, 1);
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

addTest('B70 evalCache AoS: 512 KiB interleaved layout, exact hit including score === 0, NaN sentinel', () => {
  const EVAL_CACHE_SIZE = 32768;
  const EVAL_CACHE_MASK = EVAL_CACHE_SIZE - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  // Verify single shared 512 KiB ArrayBuffer with Uint32 keys and Float64 values.
  assert.equals(engine._evalKeys instanceof Uint32Array, true);
  assert.equals(engine._evalVals instanceof Float64Array, true);
  assert.equals(engine._evalKeys.buffer === engine._evalVals.buffer, true);
  assert.equals(engine._evalKeys.buffer.byteLength, EVAL_CACHE_SIZE * 16);
  assert.equals(engine._evalKeys.buffer.byteLength, 524288);

  // Fresh cache must be initialized with NaN sentinels in Float64 view.
  assert.equals(Number.isNaN(engine._evalVals[1]), true);
  assert.equals(Number.isNaN(engine._evalVals[(EVAL_CACHE_SIZE - 1) * 2 + 1]), true);

  // Standard starting position is exactly symmetric -> evaluateMutable === 0.
  const startBoard = new Board();
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(startBoard), true);
  const expectedScore = evaluateMutable(mb, Side.WHITE);
  assert.equals(expectedScore, 0, 'Expected symmetric start position eval === 0');

  const eh1 = mb._h1 >>> 0;
  const eh2 = mb._h2 >>> 0;
  const eIdx = (eh1 ^ eh2) & EVAL_CACHE_MASK;
  const kOff = eIdx << 2;
  const vOff = (eIdx << 1) + 1;

  // Even if keys happen to equal (eh1, eh2) while value is NaN, must NOT hit.
  engine._evalKeys[kOff] = eh1;
  engine._evalKeys[kOff + 1] = eh2;
  engine._evalVals[vOff] = NaN;
  utils.disableLogging();
  const r1 = engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(r1.score, 0);
  assert.equals(engine.evalCacheHits, 0, 'NaN sentinel must prevent false hit even when keys match');
  assert.equals(engine._evalKeys[kOff], eh1);
  assert.equals(engine._evalKeys[kOff + 1], eh2);
  assert.equals(engine._evalVals[vOff], 0);
  assert.equals(Number.isNaN(engine._evalVals[vOff]), false);

  // Second probe with identical (board, WHITE) must hit and return exact 0 (not confused with NaN).
  utils.disableLogging();
  const r2 = engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(r2.score, 0);
  assert.equals(engine.evalCacheHits, 1, 'score === 0 must produce an exact evalCache hit');
});

addTest('B70 evalCache AoS: WHITE vs BLACK on same position hash to distinct keys and never cross-hit', () => {
  const EVAL_CACHE_SIZE = 32768;
  const EVAL_CACHE_MASK = EVAL_CACHE_SIZE - 1;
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

  const eIdxW = (eh1W ^ eh2W) & EVAL_CACHE_MASK;
  const eIdxB = (eh1B ^ eh2B) & EVAL_CACHE_MASK;
  const kOffW = eIdxW << 2;
  const vOffW = (eIdxW << 1) + 1;
  const kOffB = eIdxB << 2;
  const vOffB = (eIdxB << 1) + 1;

  // Populate WHITE slot, then poison its stored value to detect any cross-hit.
  utils.disableLogging();
  const rw1 = engine.computeMove(mbWhite, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine._evalKeys[kOffW], eh1W);
  assert.equals(engine._evalKeys[kOffW + 1], eh2W);
  assert.equals(engine._evalVals[vOffW], rw1.score);
  engine._evalVals[vOffW] = 123.45;

  // Probing BLACK must miss, NOT return WHITE's poisoned 123.45, and store under (eh1B, eh2B).
  const expectedBlack = evaluateMutable(mbBlack, Side.WHITE);
  utils.disableLogging();
  const rb1 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 0, 'BLACK must not cross-hit WHITE entry');
  assert.equals(rb1.score, expectedBlack);
  assert.notEquals(rb1.score, 123.45);
  assert.equals(engine._evalKeys[kOffB], eh1B);
  assert.equals(engine._evalKeys[kOffB + 1], eh2B);
  assert.equals(engine._evalVals[vOffB], expectedBlack);

  // Even if BLACK's index slot holds WHITE's exact key/value, BLACK must still miss (no cross-hit).
  engine._evalKeys[kOffB] = eh1W;
  engine._evalKeys[kOffB + 1] = eh2W;
  engine._evalVals[vOffB] = 123.45;
  utils.disableLogging();
  const rb2 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 0, 'BLACK must not cross-hit WHITE key even on slot collision');
  assert.equals(rb2.score, expectedBlack);

  // Re-probe BLACK (now cached) -> hit; re-probe WHITE -> hits poisoned 123.45.
  utils.disableLogging();
  const rb3 = engine.computeMove(mbBlack, { alpha: -Infinity, beta: Infinity, curSide: Side.BLACK }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1);
  assert.equals(rb3.score, expectedBlack);

  if (eIdxW !== eIdxB) {
    utils.disableLogging();
    const rw2 = engine.computeMove(mbWhite, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
    utils.enableLogging();
    assert.equals(engine.evalCacheHits, 2);
    assert.equals(rw2.score, 123.45);
  }
});

addTest('B70 resetCache: fills Float64Array view with NaN sentinel and clears hits', () => {
  const EVAL_CACHE_SIZE = 32768;
  const EVAL_CACHE_MASK = EVAL_CACHE_SIZE - 1;
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });
  const board = new Board();
  const mb = new MutableSearchBoard();
  assert.equals(mb.loadFromBoard(board), true);

  const eh1 = mb._h1 >>> 0;
  const eh2 = mb._h2 >>> 0;
  const eIdx = (eh1 ^ eh2) & EVAL_CACHE_MASK;
  const vOff = (eIdx << 1) + 1;

  utils.disableLogging();
  engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  engine.computeMove(mb, { alpha: -Infinity, beta: Infinity, curSide: Side.WHITE }, 1);
  utils.enableLogging();
  assert.equals(engine.evalCacheHits, 1);
  assert.equals(Number.isNaN(engine._evalVals[vOff]), false);
  engine.cacheHits = 5;
  engine.killerCutoffs = 3;

  engine._resetCache();

  assert.equals(engine.cacheHits, 0);
  assert.equals(engine.evalCacheHits, 0);
  assert.equals(engine.killerCutoffs, 0);
  for (let i = 0; i < EVAL_CACHE_SIZE; i++) {
    if (!Number.isNaN(engine._evalVals[(i << 1) + 1])) {
      assert.equals(true, false, `slot ${i} Float64 sentinel was not NaN after resetCache`);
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

addTest('B73 follow-up table: _followUpMoves Int32Array(1600) reset at root computeMove and resetCache', () => {
  const pack = (typeCode, x1, y1, x2, y2) =>
    (typeCode << 12) | ((y1 * 5 + x1) << 6) | (y2 * 5 + x2);
  const mMove = pack(MOVE_TYPE_CODE.MOVE, 0, 6, 0, 5);
  const engine = new Engine({ maxDepth: 0, playingSide: Side.WHITE, timeLimitMillis: 30000 });

  assert.equals(engine._followUpMoves instanceof Int32Array, true, '_followUpMoves is Int32Array');
  assert.equals(engine._followUpMoves.length, 1600, '_followUpMoves length is 1600');
  assert.equals(engine._moveStack instanceof Int32Array, true, '_moveStack is Int32Array');
  assert.equals(engine._moveStack.length, 64, '_moveStack length is 64');
  assert.equals(typeof engine.resetCache, 'function', 'resetCache exposed');

  // 1. Root computeMove resets _followUpMoves, _moveStack, and followUpCutoffs
  engine._followUpMoves[123] = mMove;
  engine._followUpMoves[1599] = mMove;
  engine._moveStack[0] = 42;
  engine._moveStack[5] = 77;
  engine.followUpCutoffs = 9;
  const board = Board.fromJson(PERF_POSITIONS[0].boardJson);
  utils.disableLogging();
  engine.computeMove(board);
  utils.enableLogging();
  assert.equals(engine._followUpMoves[123], 0, 'root computeMove resets _followUpMoves[123]');
  assert.equals(engine._followUpMoves[1599], 0, 'root computeMove resets _followUpMoves[1599]');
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
  const moveKey = (x1, y1, x2, y2) => (y1 * 5 + x1) * 40 + (y2 * 5 + x2);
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
    const eCap = new Engine({ maxDepth: 2, playingSide: Side.WHITE, timeLimitMillis: 30000 });
    eCap._moveStack[0] = prevOwnKey;
    eCap._followUpMoves[prevOwnKey] = 0;
    utils.disableLogging();
    eCap.computeMove(mb, { alpha: 400, beta: 500, curSide: Side.WHITE }, 1);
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
    for (let i = 0; i < 1600; i++) {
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
