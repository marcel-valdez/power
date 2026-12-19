// jshint esversion: 8

import express from 'express';
import getPort from 'get-port';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import MatchmakingClient, { IO_CONFIG } from '../../client/matchmakingClient.mjs';
import { GameStatus, Side } from '../../core/power.common.mjs';
import utils from '../../core/utils.mjs';
import { ClientState, MessageType } from '../../multiplayer/common.mjs';
import { addSetup, addTeardown, addTest, assert } from '../../tests/test_framework.mjs';
import sequence from '../sequential.mjs';
import FakeMatchmakingService from './fakeMatchmakingService.mjs';

const { resolveTimeout, defer, timeout } = utils;


const context = {
  app: null,
  server: null,
  io_server: null,
  target: null,
  port: null,
  fake_server: null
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
  context.port = await getPort({
    port: 3000
  });
  context.fake_server = new FakeMatchmakingService(context.io_server);
  await new Promise((resolve) => context.server.listen(context.port, resolve));
  utils.debug('END: Server setup');
});


addTeardown(async () => {
  utils.debug('START: Server teardown');
  await new Promise((resolve) => context.io_server.close(resolve));
  await new Promise((resolve) => context.server.close(resolve));
  utils.debug('DONE: Server Teardown');
});

addTest('IO_CONFIG uses Socket.IO v4 reconnection: false', () => {
  assert.equals(IO_CONFIG.reconnection, false);
  assert.equals(Object.prototype.hasOwnProperty.call(IO_CONFIG, 'autoReconnect'), false);
  assert.equals(IO_CONFIG.autoConnect, false);
  assert.equals(IO_CONFIG.forceNew, true);
});

addTest('Test disconnect is safe before connect', () => {
  const target = new MatchmakingClient({ serverUrl: 'http://localhost:0' });
  target.disconnect();
  assert.equals(target.state, ClientState.DISCONNECTED);
  assert.isNull(target.socket);
});


addSequentialTest('Test client can connect', async () => {
  const connected = defer();
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  assert.equals(target.state, ClientState.DISCONNECTED);
  try {
    target.connect();
    const socketId = await resolveTimeout(connected.promise, 500);
    const gotConnected = await context.fake_server.isConnected(socketId);
    assert.equals(gotConnected, true);
    assert.equals(target.state, ClientState.CONNECTED);
  } finally {
    target.disconnect();
  }
});

addSequentialTest('Test client can disconnect', async () => {
  const connected = defer();
  const disconnected = defer();
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    onDisconnected: () => disconnected.resolve(true),
    serverUrl: `http://localhost:${context.port}`
  });
  target.connect();
  const socketId = await resolveTimeout(connected.promise, 500);
  const isConnected = await context.fake_server.isConnected(socketId);
  assert.equals(isConnected, true);
  assert.equals(target.state, ClientState.CONNECTED);

  target.disconnect();
  const gotDisconnected = await context.fake_server.isDisconnected(socketId);
  assert.equals(gotDisconnected, true);
  assert.equals(await resolveTimeout(disconnected.promise, 500), true);
  assert.equals(target.state, ClientState.DISCONNECTED);
});


addSequentialTest('Test client can findMatch', async () => {
  const connected = defer();
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  target.connect();
  const socketId = await resolveTimeout(connected.promise, 500);
  await context.fake_server.isConnected(socketId);

  try {
    target.findMatch();
    const sentFindMatch = await context.fake_server.didFindMatch(socketId);
    assert.equals(sentFindMatch, true);
    assert.equals(target.state, ClientState.FINDING_MATCH);
  } finally {
    target.disconnect();
  }
});


addSequentialTest('Test client can issue move', async () => {
  const connected = defer();
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  target.connect();
  try {
    const socketId = await resolveTimeout(connected.promise, 500);
    await context.fake_server.isConnected(socketId);
    const action = { src: [0, 0], dst: [0, 1] };
    target.sendAction(action);
    const actualAction = await context.fake_server.getPlayerAction(socketId);
    assert.deepEquals(actualAction, action);
  } finally {
    target.disconnect();
  }
});


addSequentialTest('Test client can send answer: match started', async () => {
  const connected = defer();
  const event = defer();
  const inputMatch = { matchId: 123, opponentId: 456, playerSide: Side.WHITE };
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    onOpponentFound: event.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  target.connect();
  try {
    const socketId = await resolveTimeout(connected.promise, 500);
    const socket = await context.fake_server.getSocket(socketId);
    socket.emit(MessageType.OPPONENT_FOUND, inputMatch);
    const eventValue = await resolveTimeout(event.promise, 500);
    assert.deepEquals(eventValue, { playerSide: Side.WHITE });
  } finally {
    target.disconnect();
  }
});


addSequentialTest('Test client can send answer: board update and clears match on end', async () => {
  const connected = defer();
  const event = defer();
  const update = { board: { gameStatus: GameStatus.WHITE_WON } };
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    onBoardUpdate: event.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  target.match = { matchId: 'm1', opponentId: 'o1', playerSide: Side.WHITE };
  target.connect();
  try {
    const socketId = await resolveTimeout(connected.promise, 500);
    const socket = await context.fake_server.getSocket(socketId);
    socket.emit(MessageType.BOARD_UPDATE, update);
    const eventValue = await resolveTimeout(event.promise, 500);
    assert.deepEquals(eventValue, update);
    assert.equals(target.state, ClientState.MATCH_ENDED);
    assert.isNull(target.match);
  } finally {
    target.disconnect();
  }
});

addSequentialTest('Test client handles opponent left event', async () => {
  const connected = defer();
  const left = defer();
  const target = new MatchmakingClient({
    onConnected: connected.resolve,
    onOpponentLeft: left.resolve,
    serverUrl: `http://localhost:${context.port}`
  });
  target.match = { matchId: 'm1', opponentId: 'o1', playerSide: Side.WHITE };
  target.connect();
  try {
    const socketId = await resolveTimeout(connected.promise, 500);
    const socket = await context.fake_server.getSocket(socketId);
    socket.emit(MessageType.OPPONENT_LEFT, { matchId: 'm1', side: Side.BLACK });
    const leftValue = await resolveTimeout(left.promise, 500);
    assert.deepEquals(leftValue, { matchId: 'm1', side: Side.BLACK });
    assert.equals(target.state, ClientState.MATCH_ENDED);
    assert.isNull(target.match);
  } finally {
    target.disconnect();
  }
});
