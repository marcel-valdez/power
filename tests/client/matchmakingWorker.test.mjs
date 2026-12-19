// jshint esversion: 8

import { addTest, assert } from '../test_framework.mjs';
import { ClientAction, ClientEvent } from '../../multiplayer/common.mjs';
import { Side } from '../../core/power.common.mjs';
import {
  MATCHMAKING_WORKER_PATH,
  MatchmakingWorkerClient
} from '../../client/matchmakingWorkerClient.mjs';
import { createMatchmakingWorkerHandler } from '../../client/matchmakingWorker.mjs';


function createPairedWorker() {
  const listeners = new Set();
  const calls = [];
  const postedToMain = [];
  const postedToWorker = [];

  let callbacksRef = null;
  const workerHandler = createMatchmakingWorkerHandler({
    postMessageFn: (msg) => {
      postedToMain.push(msg);
      Array.from(listeners).forEach((fn) => fn({ data: msg }));
    },
    createClient: (callbacks) => {
      callbacksRef = callbacks;
      return {
        connect: () => {
          calls.push(['connect']);
          callbacks.onConnected('sock-1');
        },
        disconnect: () => {
          calls.push(['disconnect']);
          callbacks.onDisconnected();
        },
        findMatch: () => {
          calls.push(['findMatch']);
        },
        sendAction: (action) => {
          calls.push(['sendAction', action]);
        }
      };
    }
  });

  const worker = {
    addEventListener(type, fn) {
      if (type === 'message') {
        listeners.add(fn);
      }
    },
    postMessage(...args) {
      assert.equals(args.length, 1, 'worker.postMessage must be called with 1 payload arg');
      postedToWorker.push(args[0]);
      workerHandler.handleMessage(args[0]);
    }
  };

  return {
    worker,
    calls,
    postedToMain,
    postedToWorker,
    getCallbacks: () => callbacksRef
  };
}

addTest('ClientEvent.DISCONNECTED is distinct from ClientEvent.CONNECTED', () => {
  assert.notEquals(ClientEvent.CONNECTED, ClientEvent.DISCONNECTED);
  assert.equals(ClientEvent.CONNECTED, 'client.connected');
  assert.equals(ClientEvent.DISCONNECTED, 'client.disconnected');
  assert.equals(MATCHMAKING_WORKER_PATH, 'client/matchmakingWorker.mjs');
});

addTest('MatchmakingWorkerClient does not require Worker until connect/findMatch/sendMove', () => {
  const client = new MatchmakingWorkerClient();
  assert.isNull(client.worker);
  // Safe no-op calls when worker hasn't been created
  client.disconnect();
  client.resign();
  assert.isNull(client.worker);
});

addTest('MatchmakingWorkerClient and matchmakingWorker round-trip all actions and events', () => {
  const paired = createPairedWorker();
  const events = [];
  const client = new MatchmakingWorkerClient({
    worker: paired.worker,
    onConnected: (id) => events.push(['connected', id]),
    onDisconnected: () => events.push(['disconnected']),
    onConnectError: (msg) => events.push(['connectError', msg]),
    onMatchStarted: (match) => events.push(['matchStarted', match]),
    onBoardUpdate: (update) => events.push(['boardUpdate', update]),
    onOpponentLeft: (info) => events.push(['opponentLeft', info])
  });

  client.connect();
  client.findMatch();
  client.sendMove({ src: [0, 6], dst: [0, 5] });
  client.resign();

  const callbacks = paired.getCallbacks();
  callbacks.onOpponentFound({ playerSide: Side.BLACK });
  callbacks.onBoardUpdate({ board: { sideToMove: Side.WHITE }, src: [0, 6], dst: [0, 5] });
  callbacks.onOpponentLeft({ matchId: 'm1', side: Side.WHITE });
  callbacks.onConnectError('boom');

  client.disconnect();

  assert.deepEquals(paired.calls, [
    ['connect'],
    ['findMatch'],
    ['sendAction', { src: [0, 6], dst: [0, 5] }],
    ['sendAction', { resign: true }],
    ['disconnect']
  ]);

  assert.deepEquals(paired.postedToWorker, [
    { type: ClientAction.CONNECT },
    { type: ClientAction.FIND_MATCH },
    { type: ClientAction.SEND_MOVE, data: { src: [0, 6], dst: [0, 5] } },
    { type: ClientAction.RESIGN },
    { type: ClientAction.DISCONNECT }
  ]);

  assert.deepEquals(events, [
    ['connected', 'sock-1'],
    ['matchStarted', { playerSide: Side.BLACK }],
    ['boardUpdate', { board: { sideToMove: Side.WHITE }, src: [0, 6], dst: [0, 5] }],
    ['opponentLeft', { matchId: 'm1', side: Side.WHITE }],
    ['connectError', 'boom'],
    ['disconnected']
  ]);
});
