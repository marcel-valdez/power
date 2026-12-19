// jshint esversion: 6

import utils from '../../core/utils.mjs';
import {Board} from '../../core/board.mjs';
import {Side, MoveType} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import {Engine} from '../../ai/engine.mjs';
import {computeBoardHash} from '../../ai/boardHash.mjs';
import {
  blkPawn, blkKnight, blkRook, whtPawn, whtKing, blkKing
} from '../../tests/power_test_utils.mjs';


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
