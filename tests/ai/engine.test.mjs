// jshint esversion: 6

import utils from '../../core/utils.mjs';
import {Board} from '../../core/board.mjs';
import {Side, MoveType} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import {Engine} from '../../ai/engine.mjs';
import {genActions} from '../../ai/eval.mjs';
import {computeBoardHash} from '../../ai/boardHash.mjs';
import {
  blkPawn, blkKnight, blkRook, whtPawn, whtKing, blkKing
} from '../../tests/power_test_utils.mjs';

const isLegalAction = (board, side, action) => {
  if (!action) return false;
  return genActions(board, side).some((a) =>
    a.type === action.type &&
    a.src[0] === action.src[0] && a.src[1] === action.src[1] &&
    a.dst[0] === action.dst[0] && a.dst[1] === action.dst[1]
  );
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

    assert.equals(passCount > 5, true, 'Engine behaving too erratically');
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
