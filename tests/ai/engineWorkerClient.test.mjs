// jshint esversion: 8

import { Board } from '../../core/board.mjs';
import { MoveType, Side } from '../../core/power.common.mjs';
import { addTest, assert } from '../../tests/test_framework.mjs';
import { EngineWorkerClient } from '../../ai/engineWorkerClient.mjs';
import {
  createEngineWorkerHandler,
  DEFAULT_ENGINE_CONFIG
} from '../../ai/engineWorker.mjs';
import { CpuSide, resolveSidesForCpuSide } from '../../ui/sideSelector.mjs';


function createFakeWorker() {
  const listeners = new Map();
  const postedMessages = [];

  return {
    postedMessages,
    addEventListener(type, fn) {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) {
        listeners.get(type).delete(fn);
      }
    },
    listenerCount(type) {
      return listeners.has(type) ? listeners.get(type).size : 0;
    },
    postMessage(message) {
      postedMessages.push(message);
    },
    emitMessage(data) {
      const set = listeners.get('message');
      if (!set) {
        return;
      }
      Array.from(set).forEach((fn) => fn({ data }));
    }
  };
}


addTest('EngineWorkerClient.configure: posts configure message and invalidates in-flight move', async () => {
  const worker = createFakeWorker();
  const received = [];
  const client = new EngineWorkerClient({
    onEngineMove: (move) => received.push(move),
    worker
  });

  const board = new Board();
  const movePromise = client.makeMove(board, Side.BLACK);
  const firstMoveId = worker.postedMessages[0].engineMoveId;

  client.configure({ side: Side.WHITE });

  assert.equals(worker.postedMessages.length, 2);
  assert.deepEquals(worker.postedMessages[1], {
    type: 'configure',
    side: Side.WHITE,
    maxDepth: undefined,
    timeLimitMillis: undefined
  });
  assert.notEquals(client.engineMoveId, firstMoveId);

  worker.emitMessage({
    src: [0, 1],
    dst: [0, 2],
    type: MoveType.MOVE,
    engineMoveId: firstMoveId
  });
  await movePromise;

  assert.equals(received.length, 0);
  assert.equals(worker.listenerCount('message'), 0);
});

addTest('EngineWorkerClient.makeMove: sends computeMove with side and resolves matching engineMoveId', async () => {
  const worker = createFakeWorker();
  const received = [];
  const client = new EngineWorkerClient({
    onEngineMove: (move) => received.push(move),
    worker
  });

  const board = new Board();
  const movePromise = client.makeMove(board, Side.WHITE);
  const posted = worker.postedMessages[0];

  assert.equals(posted.type, 'computeMove');
  assert.equals(posted.side, Side.WHITE);
  assert.equals(posted.engineMoveId, client.engineMoveId);
  assert.deepEquals(posted.board, board.toJson());

  // Unrelated message should be ignored and keep the listener attached.
  worker.emitMessage({
    src: [1, 1],
    dst: [1, 2],
    type: MoveType.MOVE,
    engineMoveId: posted.engineMoveId + 1
  });
  assert.equals(worker.listenerCount('message'), 1);
  assert.equals(received.length, 0);

  const expectedAction = {
    src: [0, 6],
    dst: [0, 5],
    type: MoveType.MOVE,
    engineMoveId: posted.engineMoveId
  };
  worker.emitMessage(expectedAction);
  await movePromise;

  assert.deepEquals(received, [expectedAction]);
  assert.equals(worker.listenerCount('message'), 0);
});

addTest('EngineWorkerClient.ignoreIncomingMove: rejects stale move cleanly and removes listener', async () => {
  const worker = createFakeWorker();
  const client = new EngineWorkerClient({ worker });

  let rejectedMsg = null;
  let resolvedValue = null;
  const staleId = client._updateEngineMoveId();
  const handler = client.genMoveHandler(
    staleId,
    (value) => { resolvedValue = value; },
    (reason) => { rejectedMsg = reason; }
  );
  worker.addEventListener('message', handler);

  client.ignoreIncomingMove();

  worker.emitMessage({
    src: [0, 1],
    dst: [0, 2],
    type: MoveType.MOVE,
    engineMoveId: staleId
  });

  assert.isNull(resolvedValue);
  assert.notNull(rejectedMsg);
  assert.equals(rejectedMsg.includes(`${client.engineMoveId}`), true);
  assert.equals(rejectedMsg.includes(`${staleId}`), true);
  assert.equals(worker.listenerCount('message'), 0);
});

addTest('createEngineWorkerHandler: configure preserves omitted fields and reconstructs Engine', async () => {
  const createdConfigs = [];
  const posted = [];
  const handler = createEngineWorkerHandler({
    postMessageFn: (msg) => posted.push(msg),
    createEngine: (config) => {
      createdConfigs.push(Object.assign({}, config));
      return {
        computeMove: () => ({ action: null, score: 0, depth: 0 })
      };
    },
    scheduleFn: (fn) => fn(),
    manageLogging: false
  });

  assert.deepEquals(createdConfigs, [DEFAULT_ENGINE_CONFIG]);

  await handler.handleMessage({ type: 'configure', side: Side.WHITE });
  assert.deepEquals(handler.getConfig(), {
    maxDepth: 3,
    playingSide: Side.WHITE,
    timeLimitMillis: 30000
  });
  assert.deepEquals(createdConfigs[1], {
    maxDepth: 3,
    playingSide: Side.WHITE,
    timeLimitMillis: 30000
  });

  await handler.handleMessage({ type: 'configure', maxDepth: 5 });
  assert.deepEquals(handler.getConfig(), {
    maxDepth: 5,
    playingSide: Side.WHITE,
    timeLimitMillis: 30000
  });
  assert.deepEquals(createdConfigs[2], {
    maxDepth: 5,
    playingSide: Side.WHITE,
    timeLimitMillis: 30000
  });

  await handler.handleMessage({ type: 'configure', timeLimitMillis: 12000 });
  assert.deepEquals(handler.getConfig(), {
    maxDepth: 5,
    playingSide: Side.WHITE,
    timeLimitMillis: 12000
  });
  assert.equals(createdConfigs.length, 4);
  assert.equals(posted.length, 0);
});

addTest('createEngineWorkerHandler: computeMove switches side, clones action, supports omitted type, guards null action', async () => {
  const createdConfigs = [];
  const posted = [];
  const cachedAction = { src: [0, 1], dst: [0, 2], type: MoveType.MOVE };
  let nextResult = { action: cachedAction, score: 1, depth: 0 };

  const handler = createEngineWorkerHandler({
    postMessageFn: (msg) => posted.push(msg),
    createEngine: (config) => {
      createdConfigs.push(Object.assign({}, config));
      return {
        computeMove: () => nextResult
      };
    },
    scheduleFn: (fn) => fn(),
    manageLogging: false
  });

  const boardJson = new Board().toJson();

  await handler.handleMessage({
    type: 'computeMove',
    board: boardJson,
    side: Side.WHITE,
    engineMoveId: 101
  });

  assert.equals(createdConfigs.length, 2);
  assert.equals(createdConfigs[1].playingSide, Side.WHITE);
  assert.deepEquals(posted[0], {
    src: [0, 1],
    dst: [0, 2],
    type: MoveType.MOVE,
    engineMoveId: 101
  });
  assert.equals(Object.prototype.hasOwnProperty.call(cachedAction, 'engineMoveId'), false);

  // Backward-compatible call with omitted type and matching side.
  await handler.handleMessage({
    board: boardJson,
    side: Side.WHITE,
    engineMoveId: 102
  });
  assert.equals(createdConfigs.length, 2);
  assert.deepEquals(posted[1], {
    src: [0, 1],
    dst: [0, 2],
    type: MoveType.MOVE,
    engineMoveId: 102
  });

  // Null action must not throw or post a malformed message.
  nextResult = { action: null, score: 0, depth: 0 };
  const result = await handler.handleMessage({
    type: 'computeMove',
    board: boardJson,
    side: Side.WHITE,
    engineMoveId: 103
  });
  assert.isNull(result);
  assert.equals(posted.length, 2);
});

addTest('createEngineWorkerHandler: configure({ maxDepth, timeLimitMillis }) preserves playingSide and subsequent configure({ side }) preserves difficulty', async () => {
  const createdConfigs = [];
  const handler = createEngineWorkerHandler({
    postMessageFn: () => {},
    createEngine: (config) => {
      createdConfigs.push(Object.assign({}, config));
      return {
        computeMove: () => ({ action: null, score: 0, depth: 0 })
      };
    },
    scheduleFn: (fn) => fn(),
    manageLogging: false
  });

  await handler.handleMessage({
    type: 'configure',
    maxDepth: 1,
    timeLimitMillis: 5000
  });
  assert.deepEquals(handler.getConfig(), {
    maxDepth: 1,
    playingSide: Side.BLACK,
    timeLimitMillis: 5000
  });
  assert.deepEquals(createdConfigs[1], {
    maxDepth: 1,
    playingSide: Side.BLACK,
    timeLimitMillis: 5000
  });

  await handler.handleMessage({
    type: 'configure',
    side: Side.WHITE
  });
  assert.deepEquals(handler.getConfig(), {
    maxDepth: 1,
    playingSide: Side.WHITE,
    timeLimitMillis: 5000
  });
  assert.deepEquals(createdConfigs[2], {
    maxDepth: 1,
    playingSide: Side.WHITE,
    timeLimitMillis: 5000
  });
});

addTest('resolveSidesForCpuSide: maps BLACK, WHITE, and NONE cleanly and rejects invalid input', () => {
  assert.deepEquals(resolveSidesForCpuSide(CpuSide.BLACK), {
    cpuSide: Side.BLACK,
    opponentSide: Side.BLACK,
    playerSide: Side.WHITE
  });
  assert.deepEquals(resolveSidesForCpuSide(CpuSide.WHITE), {
    cpuSide: Side.WHITE,
    opponentSide: Side.WHITE,
    playerSide: Side.BLACK
  });
  assert.deepEquals(resolveSidesForCpuSide(CpuSide.NONE), {
    cpuSide: 'NONE',
    opponentSide: null,
    playerSide: Side.WHITE
  });
  assert.throws(() => resolveSidesForCpuSide('INVALID'));
});
