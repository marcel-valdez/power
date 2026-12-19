// jshint esversion: 8

import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

let Board = null;
let engine = null;
let peakHeapUsedBytes = 0;
let peakRssBytes = 0;

function sendMessage(payload, afterSend = null) {
  if (typeof process.send !== 'function' || !process.connected) {
    if (afterSend) {
      afterSend();
    }
    return;
  }

  try {
    process.send(payload, (err) => {
      if (err && payload?.type !== 'error') {
        sendFatalError(payload?.requestId ?? null, err);
        return;
      }
      if (err && payload?.type === 'error') {
        try {
          process.stderr.write(`${payload.message || err?.stack || String(err)}\n`);
        } catch (_) {
          // Ignore stderr write failures during fatal exit.
        }
      }
      if (afterSend) {
        afterSend();
      }
    });
  } catch (err) {
    if (payload?.type !== 'error') {
      sendFatalError(payload?.requestId ?? null, err);
      return;
    }
    try {
      process.stderr.write(`${payload.message || err?.stack || String(err)}\n`);
    } catch (_) {
      // Ignore stderr write failures during fatal exit.
    }
    process.exit(1);
  }
}

function sendFatalError(requestId, err) {
  const message = err?.stack || String(err);
  sendMessage({ type: 'error', requestId: requestId ?? null, message }, () => {
    process.exit(1);
  });
}

function readCacheSize(targetEngine) {
  const hasWhite = targetEngine.whiteCache !== null && targetEngine.whiteCache !== undefined;
  const hasBlack = targetEngine.blackCache !== null && targetEngine.blackCache !== undefined;
  if (!hasWhite && !hasBlack) {
    return null;
  }
  return (targetEngine.whiteCache?.totalSize?.() ?? 0) +
    (targetEngine.blackCache?.totalSize?.() ?? 0);
}

async function handleInit(msg) {
  const { repoRoot, side, maxDepth, timeLimitMillis } = msg;
  const utilsUrl = pathToFileURL(path.join(repoRoot, 'core', 'utils.mjs')).href;
  const boardUrl = pathToFileURL(path.join(repoRoot, 'core', 'board.mjs')).href;
  const engineUrl = pathToFileURL(path.join(repoRoot, 'ai', 'engine.mjs')).href;

  const utilsMod = await import(utilsUrl);
  const utils = utilsMod.default || utilsMod;
  if (typeof utils.disableLogging === 'function') {
    utils.disableLogging();
  }

  const boardMod = await import(boardUrl);
  Board = boardMod.Board;

  const engineMod = await import(engineUrl);
  if (typeof engineMod.createEngine === 'function') {
    engine = await engineMod.createEngine({ side, maxDepth, timeLimitMillis });
  } else {
    engine = new engineMod.Engine({ maxDepth, playingSide: side, timeLimitMillis });
  }

  peakHeapUsedBytes = 0;
  peakRssBytes = 0;

  sendMessage({ type: 'ready' });
}

async function handleComputeMove(msg) {
  const { requestId, boardJson } = msg;
  if (!engine || !Board) {
    throw new Error('EngineHost is not initialized');
  }

  const board = Board.fromJson(boardJson);
  const wallStart = performance.now();
  const cpuStart = process.cpuUsage();

  const rawResult = engine.computeMove(board);
  const result = rawResult && typeof rawResult.then === 'function'
    ? await rawResult
    : rawResult;

  const wallMs = performance.now() - wallStart;
  const cpuDelta = process.cpuUsage(cpuStart);
  const mem = process.memoryUsage();

  const cpuUserMs = cpuDelta.user / 1000;
  const cpuSystemMs = cpuDelta.system / 1000;
  const cpuTotalMs = cpuUserMs + cpuSystemMs;

  peakHeapUsedBytes = Math.max(peakHeapUsedBytes, mem.heapUsed);
  peakRssBytes = Math.max(peakRssBytes, mem.rss);

  const cacheHits = typeof engine.cacheHits === 'number' ? engine.cacheHits : null;
  const cacheSize = readCacheSize(engine);

  sendMessage({
    type: 'move',
    requestId,
    action: result?.action ?? null,
    score: result?.score ?? null,
    depth: result?.depth ?? null,
    wallMs,
    cpuUserMs,
    cpuSystemMs,
    cpuTotalMs,
    heapUsedBytes: mem.heapUsed,
    rssBytes: mem.rss,
    peakHeapUsedBytes,
    peakRssBytes,
    cacheHits,
    cacheSize,
  });
}

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') {
    return;
  }

  if (msg.type === 'init') {
    handleInit(msg).catch((err) => sendFatalError(msg.requestId, err));
  } else if (msg.type === 'computeMove') {
    handleComputeMove(msg).catch((err) => sendFatalError(msg.requestId, err));
  } else if (msg.type === 'shutdown') {
    process.exit(0);
  }
});

process.on('disconnect', () => {
  process.exit(0);
});
