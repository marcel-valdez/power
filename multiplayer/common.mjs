// jshint esversion: 6


/**
* This is the num to communicate between the Matchmaking client
* and service.
*/
export const MessageType = Object.freeze({
  FIND_MATCH: 'match.find',
  OPPONENT_FOUND: 'match.opponent_found',
  PLAYER_ACTION: 'match.player.action',
  OPPONENT_ACTION: 'match.opponent.action',
  BOARD_UPDATE: 'match.board_update',
  OPPONENT_LEFT: 'match.opponent_left'
});


/**
 * These are the enums used to communicate between the web page
 * and the client worker.
 */
export const ClientAction = Object.freeze({
  CONNECT: "client.connect",
  FIND_MATCH: "client.find_match",
  SEND_MOVE: "client.send_move",
  RESIGN: "client.resign",
  DISCONNECT: "client.disconnect",
});

/**
 * These are the enums used to communicate between the web page
 * and the client worker.
 */
export const ClientEvent = Object.freeze({
  CONNECTED: 'client.connected',
  DISCONNECTED: 'client.disconnected',
  CONNECT_ERROR: 'client.connect_error',
  MATCH_STARTED: 'client.found_match',
  BOARD_UPDATED: 'client.board_update',
  OPPONENT_LEFT: 'client.opponent_left'
});

/**
 * Possible states for the matchmaking client.
 */
export const ClientState = Object.freeze({
  DISCONNECTED: "DISCONNECTED",
  CONNECTED: "CONNECTED",
  FINDING_MATCH: "FINDING_MATCH",
  MATCH_STARTED: "MATCH_STARTED",
  MATCH_ENDED: "MATCH_ENDED"
});

/**
 * Possible UI states for Online PvP mode.
 */
export const OnlineStatus = Object.freeze({
  IDLE: 'IDLE',
  CONNECTING: 'CONNECTING',
  SEARCHING: 'SEARCHING',
  PLAYING: 'PLAYING',
  OPPONENT_LEFT: 'OPPONENT_LEFT',
  DISCONNECTED: 'DISCONNECTED',
  ERROR: 'ERROR'
});
