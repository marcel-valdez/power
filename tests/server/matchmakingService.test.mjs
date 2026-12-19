// jshint esversion: 8

import express from 'express';
import getPort from 'get-port';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import io_client from 'socket.io-client';
import { GameStatus, Side } from '../../core/power.common.mjs';
import utils from '../../core/utils.mjs';
import { MessageType } from '../../multiplayer/common.mjs';
import Matchmaker from '../../server/matchmaker.mjs';
import MatchmakingService from '../../server/matchmakingService.mjs';
import { addSetup, addTeardown, addTest, assert } from '../../tests/test_framework.mjs';
import sequence from '../sequential.mjs';

const { resolveTimeout, timeout, defer, isNullOrUndefined } = utils;

const context = {
  app: null,
  server: null,
  io_server: null,
  matchmaker: null,
  target: null
};

const sequential = sequence();

function addSequentialTest(title, testFn) {
  addTest(title, sequential(testFn));
}


addSetup(async () => {
  utils.debug('START: Server setup');
  context.app = express();
  context.server = http.Server(context.app);
  context.io_server = new SocketIOServer(
    context.server,
    {
      cookie: false,
      pingTimeout: 30000,
      pingInterval: 2000
    }
  );
  context.matchmaker = new Matchmaker();
  context.target = new MatchmakingService(context.matchmaker);
  context.target.attach(context.io_server);
  context.port = await getPort({
    port: 3000
  });
  await new Promise((resolve) => context.server.listen(context.port, resolve));
  utils.debug('END: Server setup');
});

addTeardown(async () => {
  utils.debug('START: Server teardown');
  await new Promise((resolve) => context.io_server.close(resolve));
  await new Promise((resolve) => context.server.close(resolve));
  utils.debug('DONE: Server Teardown');
});

function newIoClient() {
  return io_client(`http://localhost:${context.port}/multiplayer`, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    autoConnect: false,
    query: ''
  });
}

async function waitForConnect(client) {
  if (client.connected) {
    return;
  }
  const connected = defer();
  client.once('connect', () => connected.resolve(true));
  const res = await resolveTimeout(connected.promise, 1000);
  if (res instanceof Error) {
    throw res;
  }
}

async function withClients(clients, fn) {
  clients.filter(c => !isNullOrUndefined(c))
    .forEach(c => c.connect());
  try {
    await Promise.all(clients.filter(c => !isNullOrUndefined(c)).map(waitForConnect));
    await fn();
  } finally {
    utils.debug('[withClients] Disconnecting clients');
    clients.filter(c => !isNullOrUndefined(c))
      .forEach(c => (c.connected || c.active) && c.disconnect());
  }
}

async function pairClients(clientA, clientB) {
  const oppA = defer();
  const oppB = defer();
  clientA.once(MessageType.OPPONENT_FOUND, oppA.resolve);
  clientB.once(MessageType.OPPONENT_FOUND, oppB.resolve);
  clientA.emit(MessageType.FIND_MATCH);
  await timeout(15);
  clientB.emit(MessageType.FIND_MATCH);
  const matchA = await resolveTimeout(oppA.promise, 500);
  const matchB = await resolveTimeout(oppB.promise, 500);
  const white = matchA.playerSide === Side.WHITE ? { client: clientA, match: matchA } : { client: clientB, match: matchB };
  const black = matchA.playerSide === Side.BLACK ? { client: clientA, match: matchA } : { client: clientB, match: matchB };
  return { matchA, matchB, white, black };
}

addSequentialTest(
  'Test a player can connect to the service',
  async () => {
    const client = newIoClient();
    return withClients([client], async () => {
      assert.equals(client.connected, true);
    });
  }
);

addSequentialTest(
  'Test a player is removed from queue upon disconnect',
  async () => {
    const opponentFoundA = defer();
    const opponentFoundB = defer();
    const clientA = newIoClient();
    const clientB = newIoClient();

    return withClients([clientA, clientB], async () => {
      clientA.on(MessageType.OPPONENT_FOUND, opponentFoundA.resolve);
      clientB.on(MessageType.OPPONENT_FOUND, opponentFoundB.resolve);
      clientA.emit(MessageType.FIND_MATCH);
      await timeout(15);
      clientA.disconnect();
      await timeout(15);
      clientB.emit(MessageType.FIND_MATCH);

      const actualA = await resolveTimeout(opponentFoundA.promise, 30);
      assert.equals(actualA.name, 'TimeoutError');
      const actualB = await resolveTimeout(opponentFoundB.promise, 30);
      assert.equals(actualB.name, 'TimeoutError');
      await context.matchmaker.removePlayerFromQueue(clientB.id);
    });
  }
);

addSequentialTest(
  'Test two players can be matched together',
  async () => {
    const clientA = newIoClient();
    const clientB = newIoClient();

    return withClients([clientA, clientB], async () => {
      const { matchA, matchB } = await pairClients(clientA, clientB);
      assert.notNull(matchA.matchId);
      assert.notNull(matchA.opponentId);
      assert.notNull(matchA.playerSide);
      assert.notNull(matchB.matchId);
      assert.notNull(matchB.opponentId);
      assert.notNull(matchB.playerSide);
      assert.notEquals(matchA.playerSide, matchB.playerSide);
    });
  });


addSequentialTest(
  'Test two players can play together and out-of-turn moves are rejected',
  async () => {
    const clientA = newIoClient();
    const clientB = newIoClient();
    const outsider = newIoClient();

    return withClients([clientA, clientB, outsider], async () => {
      const { white, black } = await pairClients(clientA, clientB);
      const whiteUpdate = defer();
      const blackUpdate = defer();
      white.client.on(MessageType.BOARD_UPDATE, whiteUpdate.resolve);
      black.client.on(MessageType.BOARD_UPDATE, blackUpdate.resolve);

      // Out-of-turn move by Black and outsider move should both be ignored
      black.client.emit(MessageType.PLAYER_ACTION, {
        matchId: black.match.matchId,
        opponentId: black.match.opponentId,
        src: [0, 1],
        dst: [0, 2],
        promotion: null,
        resign: false
      });
      outsider.emit(MessageType.PLAYER_ACTION, {
        matchId: white.match.matchId,
        src: [0, 6],
        dst: [0, 5]
      });
      outsider.emit(MessageType.PLAYER_ACTION, null);
      const ignored = await resolveTimeout(whiteUpdate.promise, 30);
      assert.equals(ignored.name, 'TimeoutError');

      // Valid move by White succeeds and updates both players
      white.client.emit(MessageType.PLAYER_ACTION, {
        matchId: white.match.matchId,
        opponentId: white.match.opponentId,
        src: [0, 6],
        dst: [0, 5],
        promotion: null,
        resign: false
      });

      const receiverBoard = await resolveTimeout(blackUpdate.promise, 200);
      assert.notNull(receiverBoard.board);
      assert.equals(receiverBoard.board.sideToMove, Side.BLACK);
      assert.deepEquals(receiverBoard.src, [0, 6]);
      assert.deepEquals(receiverBoard.dst, [0, 5]);
      const senderBoard = await resolveTimeout(whiteUpdate.promise, 200);
      assert.notNull(senderBoard.board);
      assert.equals(senderBoard.board.sideToMove, Side.BLACK);
    });
  });

addSequentialTest(
  'Test resign emits BOARD_UPDATE to match room and cleans up match',
  async () => {
    const clientA = newIoClient();
    const clientB = newIoClient();

    return withClients([clientA, clientB], async () => {
      const { white, black } = await pairClients(clientA, clientB);
      const matchId = white.match.matchId;
      const whiteUpdate = defer();
      const blackUpdate = defer();
      white.client.once(MessageType.BOARD_UPDATE, whiteUpdate.resolve);
      black.client.once(MessageType.BOARD_UPDATE, blackUpdate.resolve);

      white.client.emit(MessageType.PLAYER_ACTION, {
        matchId,
        opponentId: white.match.opponentId,
        resign: true
      });

      const whiteRes = await resolveTimeout(whiteUpdate.promise, 200);
      const blackRes = await resolveTimeout(blackUpdate.promise, 200);
      assert.equals(whiteRes.board.gameStatus, GameStatus.BLACK_WON);
      assert.equals(blackRes.board.gameStatus, GameStatus.BLACK_WON);
      assert.equals(whiteRes.resign, true);
      assert.equals(blackRes.resignedSide, Side.WHITE);
      assert.isNull(context.matchmaker.getMatch(matchId));
    });
  });

addSequentialTest(
  'Test mid-match disconnect emits OPPONENT_LEFT and cleans up match',
  async () => {
    const clientA = newIoClient();
    const clientB = newIoClient();

    return withClients([clientA, clientB], async () => {
      const { white, black } = await pairClients(clientA, clientB);
      const matchId = white.match.matchId;
      const opponentLeft = defer();
      black.client.once(MessageType.OPPONENT_LEFT, opponentLeft.resolve);

      white.client.disconnect();

      const leftPayload = await resolveTimeout(opponentLeft.promise, 300);
      assert.equals(leftPayload.matchId, matchId);
      assert.equals(leftPayload.side, Side.WHITE);
      assert.isNull(context.matchmaker.getMatch(matchId));
    });
  });