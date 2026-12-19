// jshint esversion: 6

import utils from '../core/utils.mjs';
import {Engine} from '../ai/engine.mjs';
import {Board} from '../core/board.mjs';
import {Side} from '../core/power.common.mjs';


export const DEFAULT_ENGINE_CONFIG = Object.freeze({
  maxDepth: 3,
  playingSide: Side.BLACK,
  timeLimitMillis: 30000
});

const logResults = (result, engine) => {
  utils.info('Result:', JSON.stringify(result));
  if (!engine || typeof engine.lastDuration !== 'function') {
    return;
  }
  utils.info('Time:', engine.lastDuration() / 1000, 's');
  utils.info('Cache hits:', engine.cacheHits);
  utils.info('White cache size:', engine.whiteCache.totalSize());
  utils.info('Black cache size:', engine.blackCache.totalSize());
};

/**
 * Creates a testable message handler for the AI engine worker.
 * Supported message types:
 * - { type: 'configure', side, maxDepth, timeLimitMillis }
 * - { type: 'computeMove', board, side, engineMoveId } (also when type is omitted)
 */
export function createEngineWorkerHandler({
  postMessageFn = (msg) => postMessage(msg),
  createEngine = (config) => new Engine(config),
  scheduleFn = (fn) => setTimeout(fn, 1),
  initialConfig = DEFAULT_ENGINE_CONFIG,
  manageLogging = true
} = {}) {
  let config = Object.assign({}, DEFAULT_ENGINE_CONFIG, initialConfig);
  let engine = createEngine(config);

  const withLogging = (fn) => {
    if (!manageLogging) {
      return;
    }
    utils.enableLogging();
    fn();
    utils.disableLogging();
  };

  const configure = ({ side, maxDepth, timeLimitMillis } = {}) => {
    const nextConfig = Object.assign({}, config);
    if (side !== undefined) {
      nextConfig.playingSide = side;
    }
    if (maxDepth !== undefined) {
      nextConfig.maxDepth = maxDepth;
    }
    if (timeLimitMillis !== undefined) {
      nextConfig.timeLimitMillis = timeLimitMillis;
    }
    config = nextConfig;
    engine = createEngine(config);
    return Object.assign({}, config);
  };

  const handleMessage = (message = {}) => {
    if (message.type === 'configure') {
      return Promise.resolve(configure(message));
    }

    if (message.type !== undefined && message.type !== 'computeMove') {
      withLogging(() => utils.warn('Unknown engine worker message type:', message.type));
      return Promise.resolve(null);
    }

    const { board, side, engineMoveId } = message;
    if (side !== undefined && side !== null && side !== config.playingSide) {
      configure({ side });
    }

    return new Promise((resolve) => {
      withLogging(() => utils.info('Computing my next move...'));
      scheduleFn(() => resolve(engine.computeMove(Board.fromJson(board))));
    }).then((result) => {
      if (!result || result.action === null || result.action === undefined) {
        withLogging(() => utils.warn('Engine returned no action for move id:', engineMoveId));
        return null;
      }

      const response = Object.assign({}, result.action, { engineMoveId });
      postMessageFn(response);
      withLogging(() => logResults(result, engine));
      return response;
    });
  };

  return {
    handleMessage,
    getConfig: () => Object.assign({}, config)
  };
}

if (typeof WorkerGlobalScope !== 'undefined' &&
  typeof self !== 'undefined' &&
  self instanceof WorkerGlobalScope) {
  const { handleMessage } = createEngineWorkerHandler({
    postMessageFn: (msg) => self.postMessage(msg)
  });
  self.onmessage = ({ data: message }) => handleMessage(message);
}
