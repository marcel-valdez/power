// jshint esversion: 8

import random from '../core/random.mjs';
import utils from '../core/utils.mjs';

const RNG = random();

async function debug(...args) {
  utils.debug('[EngineWorkerClient]', ...args);
}

async function log(...args) {
  utils.log('[EngineWorkerClient]', ...args);
}

async function warn(...args) {
  utils.warn('[EngineWorkerClient]', ...args);
}

async function error(...args) {
  utils.error('[EngineWorkerClient]', ...args);
}

export class EngineWorkerClient {
  constructor({
    onEngineMove = () => { },
    worker = null
  } = {}) {
    this.onEngineMove = onEngineMove;
    this.worker = worker === null ?
      new Worker('ai/engineWorker.mjs', { type: 'module' }) :
      worker;
    this.engineMoveId = 0;
  }

  _updateEngineMoveId() {
    debug('[_updateEngineMoveId]', this.engineMoveId);
    const prevMoveId = this.engineMoveId;
    let nextMoveId = Math.floor(RNG() * 10000000);
    if (nextMoveId === prevMoveId) {
      nextMoveId = (nextMoveId + 1) % 10000000;
    }
    this.engineMoveId = nextMoveId;
    return this.engineMoveId;
  }

  ignoreIncomingMove() {
    debug('[ignoreIncomingMove]', this.engineMoveId);
    this._updateEngineMoveId();
  }

  configure({ side, maxDepth, timeLimitMillis } = {}) {
    debug('[configure]', { side, maxDepth, timeLimitMillis });
    this.ignoreIncomingMove();
    this.worker.postMessage({
      type: 'configure',
      side,
      maxDepth,
      timeLimitMillis
    });
  }

  genMoveHandler(id, resolve, reject) {
    debug('[genMoveHandler]', id);
    const moveHandler = ({ data: action }) => {
      debug('[genMoveHandler] [moveHandler]', action);
      if (!action || id !== action.engineMoveId) {
        debug(
          '[genMoveHandler] [moveHandler]',
          `The move with id ${action && action.engineMoveId} was ignored by handler for id ${id}`
        );
        return;
      }

      if (action.engineMoveId !== this.engineMoveId) {
        const msg =
          `Ignored AI's move with id: ${action.engineMoveId}, ` +
          `because we expected id: ${this.engineMoveId}`;
        reject(msg);
      } else {
        resolve(action);
      }

      this.worker.removeEventListener('message', moveHandler);
    };

    return moveHandler;
  }

  makeMove(board, cpuSide) {
    debug('[makeMove]');
    return new Promise((resolve, reject) => {
      const moveId = this._updateEngineMoveId();
      this.worker.addEventListener(
        'message',
        this.genMoveHandler(moveId, resolve, reject));
      this.worker.postMessage({
        type: 'computeMove',
        board: board.toJson(),
        side: cpuSide,
        engineMoveId: moveId
      });
    })
      .then(this.onEngineMove)
      .catch(warn);
  }
}

let client;
export default function (...args) {
  if (client === undefined || client === null) {
    client = new EngineWorkerClient(...args);
  }

  return client;
}