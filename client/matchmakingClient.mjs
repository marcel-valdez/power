// jshint esversion: 8

import io from 'socket.io-client';
import { GameStatus } from '../core/power.common.mjs';
import { checkNotNullOrUndefined } from '../core/preconditions.mjs';
import utils from '../core/utils.mjs';
import { ClientState, MessageType } from '../multiplayer/common.mjs';

const { isNullOrUndefined } = utils;

async function warn(...args) {
  utils.warn('[MatchmakingClient]', ...args);
}

async function error(...args) {
  utils.error('[MatchmakingClient]', ...args);
}

async function log(...args) {
  utils.log('[MatchmakingClient]', ...args);
}

export const IO_CONFIG = Object.freeze({
  reconnection: false,
  autoConnect: false,
  forceNew: true
});


export default class MatchmakingClient {
  constructor({
    onConnected = () => {},
    onDisconnected = () => {},
    onConnectError = () => {},
    onOpponentFound = () => {},
    onBoardUpdate = () => {},
    onOpponentLeft = () => {},
    serverUrl = "/multiplayer",
    state = ClientState.DISCONNECTED
  } = {}) {
    checkNotNullOrUndefined(serverUrl);
    checkNotNullOrUndefined(state);

    this.state = state;
    this.serverUrl = serverUrl;
    this.socket = null;
    this.match = null;
    this.onConnected = onConnected;
    this.onDisconnected = onDisconnected;
    this.onConnectError = onConnectError;
    this.onOpponentFound = onOpponentFound;
    this.onBoardUpdate = onBoardUpdate;
    this.onOpponentLeft = onOpponentLeft;
  }


  connect() {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }

    this.match = null;
    this.socket = io(this.serverUrl, Object.assign({}, IO_CONFIG));
    this._configConnection(this.socket);
    this._configOpponentFound(this.socket);
    this._configBoardUpdate(this.socket);
    this._configOpponentLeft(this.socket);
    log('[connect] socket.connect()');
    this.socket.connect();
  }


  _configConnection(socket) {
    checkNotNullOrUndefined(socket);
    socket.on('connect', () => {
      log('[_configConnection] connected');
      this.state = ClientState.CONNECTED;
      try {
        this.onConnected(socket.id);
      } catch (e) {
        log('Error while calling onConnected handler', e.stack);
      }
    });

    socket.on('connect_error', (err) => {
      const message = err && err.message ? err.message : 'Connection failed.';
      warn('[_configConnection] connect_error:', message);
      this.state = ClientState.DISCONNECTED;
      this.match = null;
      try {
        this.onConnectError(message);
      } catch (e) {
        warn('Error while calling onConnectError handler\n', e.stack);
      }
    });

    socket.on('disconnect', () => {
      log('[_configConnection] disconnected');
      this.state = ClientState.DISCONNECTED;
      this.match = null;
      try {
        this.onDisconnected();
      } catch (e) {
        warn('Error while calling onDisconnected handler\n', e.stack);
      }
    });
  }


  disconnect() {
    if (!this.socket) {
      this.match = null;
      this.state = ClientState.DISCONNECTED;
      return;
    }

    const socket = this.socket;
    this.match = null;
    this.state = ClientState.DISCONNECTED;
    if (socket.connected || socket.active) {
      log('[disconnect] socket.disconnect()');
      socket.disconnect();
    }
  }


  findMatch() {
    if (!this.socket) {
      warn('[findMatch] Cannot find match without an active socket.');
      return;
    }

    log('[findMatch] Finding match.');
    this.socket.emit(MessageType.FIND_MATCH);
    this.state = ClientState.FINDING_MATCH;
  }


  _configOpponentFound(socket) {
    checkNotNullOrUndefined(socket);
    socket.on(MessageType.OPPONENT_FOUND, (match) => {
      const { matchId, opponentId, playerSide } = match;
      log(`[_configOpponentFound] matchId: ${matchId}`,
        `  opponentId: ${opponentId}`,
        `  playerSide: ${playerSide}`);
      this.match = match;
      this.state = ClientState.MATCH_STARTED;
      try {
        this.onOpponentFound({ playerSide });
      } catch (e) {
        warn('Error while calling onOpponentFound handler\n', e.stack);
      }
    });
  }


  sendAction(action = { src: null, dst: null, promotion: null, resign: false }) {
    if (isNullOrUndefined(action)) {
      error('[sendAction] Action was null, cannot send.');
      checkNotNullOrUndefined(action);
      return;
    }

    if (!this.socket) {
      warn('[sendAction] Cannot send action without an active socket.');
      return;
    }

    const payload = Object.assign({}, this.match, action);
    this.socket.emit(MessageType.PLAYER_ACTION, payload);
  }


  _configBoardUpdate(socket) {
    checkNotNullOrUndefined(socket);
    socket.on(MessageType.BOARD_UPDATE, (data) => {
      log('[_configBoardUpdate] Received board update');
      if (data && data.board &&
          data.board.gameStatus &&
          data.board.gameStatus !== GameStatus.IN_PROGRESS) {
        this.state = ClientState.MATCH_ENDED;
        this.match = null;
      }
      try {
        this.onBoardUpdate(data);
      } catch (e) {
        warn('Error while calling onBoardUpdate handler\n', e.stack);
      }
    });
  }

  _configOpponentLeft(socket) {
    checkNotNullOrUndefined(socket);
    socket.on(MessageType.OPPONENT_LEFT, (data) => {
      log('[_configOpponentLeft] Opponent left match');
      this.state = ClientState.MATCH_ENDED;
      this.match = null;
      try {
        this.onOpponentLeft(data);
      } catch (e) {
        warn('Error while calling onOpponentLeft handler\n', e.stack);
      }
    });
  }
}
