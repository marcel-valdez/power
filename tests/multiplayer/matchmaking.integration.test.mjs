// jshint esversion: 8

import express from 'express';
import getPort from 'get-port';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import MatchmakingClient from '../../client/matchmakingClient.mjs';
import { Board } from '../../core/board.mjs';
import { King } from '../../core/king.mjs';
import { Pawn } from '../../core/pawn.mjs';
import { GameStatus, PieceType, Side } from '../../core/power.common.mjs';
import utils from '../../core/utils.mjs';
import Matchmaker from '../../server/matchmaker.mjs';
import MatchmakingService from '../../server/matchmakingService.mjs';
import { addSetup, addTeardown, addTest, assert } from '../../tests/test_framework.mjs';
import sequence from '../sequential.mjs';

const { resolveTimeout, defer, timeout } = utils;

const context = {
  app: null,
  server: null,
  io_server: null,
  matchmaker: null,
  service: null
};

const sequential = sequence();

function addSequentialTest(title, testFn) {
  addTest(title, sequential(testFn));
}

function makeEmptyBoard(pieces = []) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board({ squares });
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
  context.service = new MatchmakingService(context.matchmaker);
  context.service.attach(context.io_server);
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


function createClient(args = {}) {
  return new MatchmakingClient(
    Object.assign(
      {},
      args,
      {
        serverUrl: `http://localhost:${context.port}/multiplayer`
      }));
}


function makeEvents(size) {
  const events = [];
  for (let i = 0; i < size; i++) {
    const event = defer();
    events[i] = {
      handler: event.resolve,
      promise: event.promise
    };
  }

  return events;
}


addSequentialTest('Test a client can connect to the server', async () => {
  const connected = defer();
  const client = createClient({ onConnected: connected.resolve });
  try {
    client.connect();
    const socketId = await resolveTimeout(connected.promise, 500);
    assert.notNull(socketId);
    assert.equals(client.socket.connected, true);
  } finally {
    client.disconnect();
  }
});


addSequentialTest('Test two clients can find a match', async () => {
  const conn = makeEvents(2);
  const opp = makeEvents(2);
  const client_1 = createClient({
    onConnected: conn[0].handler,
    onOpponentFound: opp[0].handler
  });
  const client_2 = createClient({
    onConnected: conn[1].handler,
    onOpponentFound: opp[1].handler
  });
  try {
    client_1.connect();
    client_2.connect();
    await resolveTimeout(Promise.all([conn[0].promise, conn[1].promise]), 500);
    client_1.findMatch();
    await timeout(15);
    client_2.findMatch();
    const [opp1, opp2] = await resolveTimeout(Promise.all([opp[0].promise, opp[1].promise]), 500);
    assert.notNull(opp1.playerSide);
    assert.notNull(opp2.playerSide);
    assert.notEquals(opp1.playerSide, opp2.playerSide);
  } finally {
    client_1.disconnect();
    client_2.disconnect();
  }
});


addSequentialTest('Test two clients can play turns, validate order, promote, resign, and handle disconnect', async () => {
  const conn = makeEvents(2);
  const opp = makeEvents(2);
  const updates = [[], []];
  const waitForUpdate = [null, null];
  const leftEvents = makeEvents(2);

  const makeHandler = (idx) => (data) => {
    updates[idx].push(data);
    if (waitForUpdate[idx]) {
      const fn = waitForUpdate[idx];
      waitForUpdate[idx] = null;
      fn(data);
    }
  };
  const nextUpdate = (idx) => {
    const d = defer();
    waitForUpdate[idx] = d.resolve;
    return resolveTimeout(d.promise, 500);
  };

  const client_1 = createClient({
    onConnected: conn[0].handler,
    onOpponentFound: opp[0].handler,
    onBoardUpdate: makeHandler(0),
    onOpponentLeft: leftEvents[0].handler
  });
  const client_2 = createClient({
    onConnected: conn[1].handler,
    onOpponentFound: opp[1].handler,
    onBoardUpdate: makeHandler(1),
    onOpponentLeft: leftEvents[1].handler
  });
  client_1.connect();
  client_2.connect();
  try {
    await resolveTimeout(Promise.all([conn[0].promise, conn[1].promise]), 500);
    client_1.findMatch();
    await timeout(15);
    client_2.findMatch();
    const [opp1, opp2] = await resolveTimeout(Promise.all([opp[0].promise, opp[1].promise]), 500);

    const whiteIdx = opp1.playerSide === Side.WHITE ? 0 : 1;
    const blackIdx = opp1.playerSide === Side.BLACK ? 0 : 1;
    const clients = [client_1, client_2];

    // Turn 1: Black tries out-of-turn move (ignored)
    const ignoredPromise = nextUpdate(whiteIdx);
    clients[blackIdx].sendAction({ src: [0, 1], dst: [0, 2] });
    const ignored = await resolveTimeout(ignoredPromise, 50);
    assert.equals(ignored.name, 'TimeoutError');

    // Turn 1: White moves pawn [0,6] -> [0,5]
    const p1w = nextUpdate(whiteIdx);
    const p1b = nextUpdate(blackIdx);
    clients[whiteIdx].sendAction({ src: [0, 6], dst: [0, 5] });
    const [u1w, u1b] = await Promise.all([p1w, p1b]);
    assert.deepEquals(u1w.src, [0, 6]);
    assert.deepEquals(u1w.dst, [0, 5]);
    assert.deepEquals(u1b.src, [0, 6]);
    assert.deepEquals(u1b.dst, [0, 5]);
    assert.equals(u1w.board.sideToMove, Side.BLACK);
    assert.equals(u1b.board.sideToMove, Side.BLACK);

    // Promotion test: set match board to pawn ready to promote on Black's turn
    const matchId = clients[blackIdx].match.matchId;
    const stored = context.matchmaker.getMatch(matchId);
    const promoBoard = makeEmptyBoard([
      new Pawn({ position: [0, 6], side: Side.BLACK }),
      new King({ position: [2, 0], side: Side.BLACK }),
      new King({ position: [2, 7], side: Side.WHITE })
    ]).copy({ sideToMove: Side.BLACK });
    context.matchmaker._updateMatch(Object.assign({}, stored, { board: promoBoard }));

    const p2w = nextUpdate(whiteIdx);
    const p2b = nextUpdate(blackIdx);
    clients[blackIdx].sendAction({ src: [0, 6], dst: [0, 7], promotion: PieceType.KNIGHT });
    const [u2w, u2b] = await Promise.all([p2w, p2b]);
    assert.equals(u2w.board.squares[7][0].type, PieceType.KNIGHT);
    assert.equals(u2b.board.squares[7][0].type, PieceType.KNIGHT);
    assert.equals(u2w.board.sideToMove, Side.WHITE);

    // Resign test: Black resigns -> White wins, match cleaned up
    const p3w = nextUpdate(whiteIdx);
    const p3b = nextUpdate(blackIdx);
    clients[blackIdx].sendAction({ resign: true });
    const [u3w, u3b] = await Promise.all([p3w, p3b]);
    assert.equals(u3w.board.gameStatus, GameStatus.WHITE_WON);
    assert.equals(u3b.board.gameStatus, GameStatus.WHITE_WON);
    assert.equals(u3w.resign, true);
    assert.isNull(context.matchmaker.getMatch(matchId));

    // Re-queue and test mid-match disconnect
    const opp2a = defer();
    const opp2b = defer();
    client_1.onOpponentFound = opp2a.resolve;
    client_2.onOpponentFound = opp2b.resolve;
    client_1.findMatch();
    await timeout(15);
    client_2.findMatch();
    await resolveTimeout(Promise.all([opp2a.promise, opp2b.promise]), 500);

    client_1.disconnect();
    const leftPayload = await resolveTimeout(leftEvents[1].promise, 500);
    assert.notNull(leftPayload.matchId);
    assert.equals(leftPayload.side === Side.WHITE || leftPayload.side === Side.BLACK, true);
    assert.isNull(context.matchmaker.getMatch(leftPayload.matchId));
  } finally {
    client_1.disconnect();
    client_2.disconnect();
  }
});
