// jshint esversion: 8

/**
 * Web worker to interface with the matchmaking server without affecting
 * web page performance.
 */

import { checkNotNullOrUndefined } from '../core/preconditions.mjs';
import utils from '../core/utils.mjs';
import { ClientAction, ClientEvent } from '../multiplayer/common.mjs';
import MatchmakingClient from './matchmakingClient.mjs';


async function debug(...args) {
  utils.debug('[matchmakingWorker]', ...args);
}

async function error(...args) {
  utils.error('[matchmakingWorker]', ...args);
}

/**
 * Creates a testable message handler for the matchmaking web worker.
 * Messages use the single-payload shape: { type, data }.
 */
export function createMatchmakingWorkerHandler({
  postMessageFn = (msg) => postMessage(msg),
  createClient = (callbacks) => new MatchmakingClient(callbacks)
} = {}) {
  const client = createClient({
    onConnected: (socketId) => {
      debug('[onConnected]', socketId);
      postMessageFn({ type: ClientEvent.CONNECTED, data: socketId });
    },
    onDisconnected: () => {
      debug('[onDisconnected]');
      postMessageFn({ type: ClientEvent.DISCONNECTED });
    },
    onConnectError: (message) => {
      debug('[onConnectError]', message);
      postMessageFn({ type: ClientEvent.CONNECT_ERROR, data: message });
    },
    onOpponentFound: (match) => {
      debug('[onOpponentFound]');
      postMessageFn({ type: ClientEvent.MATCH_STARTED, data: match });
    },
    onBoardUpdate: (update) => {
      debug('[onBoardUpdate]');
      postMessageFn({ type: ClientEvent.BOARD_UPDATED, data: update });
    },
    onOpponentLeft: (info) => {
      debug('[onOpponentLeft]');
      postMessageFn({ type: ClientEvent.OPPONENT_LEFT, data: info });
    }
  });

  const handleMessage = (message) => {
    checkNotNullOrUndefined(message);
    const { type, data } = message;
    checkNotNullOrUndefined(type);
    debug('[onmessage]', type);
    switch (type) {
      case ClientAction.CONNECT:
        client.connect();
        break;
      case ClientAction.DISCONNECT:
        client.disconnect();
        break;
      case ClientAction.FIND_MATCH:
        client.findMatch();
        break;
      case ClientAction.SEND_MOVE:
        checkNotNullOrUndefined(data);
        client.sendAction(data);
        break;
      case ClientAction.RESIGN:
        client.sendAction({ resign: true });
        break;
      default:
        error('Unsupported message type', type);
        break;
    }
  };

  return { client, handleMessage };
}

if (typeof WorkerGlobalScope !== 'undefined' &&
  typeof self !== 'undefined' &&
  self instanceof WorkerGlobalScope) {
  const { handleMessage } = createMatchmakingWorkerHandler({
    postMessageFn: (msg) => self.postMessage(msg)
  });
  self.onmessage = ({ data: message }) => handleMessage(message);
}
