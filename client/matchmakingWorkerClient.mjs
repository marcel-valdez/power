// jshint esversion: 8

import utils from '../core/utils.mjs';
import { ClientAction, ClientEvent } from '../multiplayer/common.mjs';


export const MATCHMAKING_WORKER_PATH = 'client/matchmakingWorker.mjs';

async function debug(...args) {
  await utils.debug('[MatchmakingWorkerClient]', ...args);
}

async function error(...args) {
  await utils.error('[MatchmakingWorkerClient]', ...args);
}


/**
 * Adapter between the matchmaking web worker and the main app UI.
 */
export class MatchmakingWorkerClient {
  constructor({
    onConnected = () => { },
    onDisconnected = () => { },
    onConnectError = () => { },
    onMatchStarted = () => { },
    onBoardUpdate = () => { },
    onOpponentLeft = () => { },
    worker = null
  } = {}) {
    this.worker = worker;
    this.onConnected = onConnected;
    this.onDisconnected = onDisconnected;
    this.onConnectError = onConnectError;
    this.onMatchStarted = onMatchStarted;
    this.onBoardUpdate = onBoardUpdate;
    this.onOpponentLeft = onOpponentLeft;
    if (this.worker) {
      this.config(this.worker);
    }
  }

  _ensureWorker() {
    if (!this.worker) {
      if (typeof Worker === 'undefined') {
        throw new Error('Web Workers are not supported in this environment.');
      }
      this.worker = new Worker(MATCHMAKING_WORKER_PATH, { type: 'module' });
      this.config(this.worker);
    }
    return this.worker;
  }

  connect() {
    debug('[connect]');
    this._ensureWorker().postMessage({ type: ClientAction.CONNECT });
  }

  disconnect() {
    debug('[disconnect]');
    if (!this.worker) {
      return;
    }
    this.worker.postMessage({ type: ClientAction.DISCONNECT });
  }

  findMatch() {
    debug('[findMatch]');
    this._ensureWorker().postMessage({ type: ClientAction.FIND_MATCH });
  }

  resign() {
    debug('[resign]');
    if (!this.worker) {
      return;
    }
    this.worker.postMessage({ type: ClientAction.RESIGN });
  }

  sendMove(action) {
    debug('[sendMove]', action);
    this._ensureWorker().postMessage({ type: ClientAction.SEND_MOVE, data: action });
  }

  handleMessage(message) {
    if (!message || typeof message !== 'object') {
      error('Malformed message:', message);
      throw new Error('Malformed worker message: ' + message);
    }
    const { type, data } = message;
    debug('[handleMessage]', type);
    switch (type) {
      case ClientEvent.CONNECTED:
        this.onConnected(data);
        break;
      case ClientEvent.DISCONNECTED:
        this.onDisconnected();
        break;
      case ClientEvent.CONNECT_ERROR:
        this.onConnectError(data);
        break;
      case ClientEvent.MATCH_STARTED:
        this.onMatchStarted(data);
        break;
      case ClientEvent.BOARD_UPDATED:
        this.onBoardUpdate(data);
        break;
      case ClientEvent.OPPONENT_LEFT:
        this.onOpponentLeft(data);
        break;
      default:
        error('Unknown type:', type);
        throw Error('Unknown message type: ' + type);
    }
  }

  config(worker) {
    worker.addEventListener(
      'message',
      ({ data }) => this.handleMessage(data)
    );
  }
}

let client;


export default function (...args) {
  if (client === null || client === undefined) {
    client = new MatchmakingWorkerClient(...args);
  }

  return client;
}
