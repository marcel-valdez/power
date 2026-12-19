// jshint esversion: 8

import { Board } from '../core/board.mjs';
import Mutex from '../server/mutex.mjs';
import utils from '../core/utils.mjs';
import { checkNotNullOrUndefined } from '../core/preconditions.mjs';
import { GameStatus, PieceType, Side } from '../core/power.common.mjs';

const { isNullOrUndefined } = utils;

function isValidPos(board, pos) {
  return Array.isArray(pos) &&
    pos.length === 2 &&
    Number.isInteger(pos[0]) &&
    Number.isInteger(pos[1]) &&
    board.isWithinBoundaries(pos[0], pos[1]);
}

function isValidPromotion(promotion) {
  return promotion === PieceType.ROOK || promotion === PieceType.KNIGHT;
}

// TODO: This is doing two distinct things, matching two users
// and performing user actions on their respective match.
// We should at the very least delegate match-playing to
// another class.
export default class Matchmaker {
  constructor({ playerQueue, matches } = {}) {
    this.playersMutex = new Mutex();
    this.matchesMutex = new Mutex();
    this.matches = matches || {};
    this.playerMatches = {};
    this.playerQueue = playerQueue || [];

    Object.values(this.matches).forEach((match) => {
      if (match && match.id) {
        if (match.white) {
          this.playerMatches[match.white] = match.id;
        }
        if (match.black) {
          this.playerMatches[match.black] = match.id;
        }
      }
    });
  }


  async findOpponent({ id, opponentFound }) {
    checkNotNullOrUndefined(id);
    checkNotNullOrUndefined(opponentFound);

    if (this.getMatchByPlayerId(id)) {
      return false;
    }

    const opponent = await this._dequeuePlayer();
    if (isNullOrUndefined(opponent) || opponent.id === id) {
      this._enqueuePlayer({ id, opponentFound });
      // TODO: Start a promise that will wait 4 hours
      // and then remove the player from the queue
      return false;
    } else {
      const match = this._createMatch(id, opponent.id);
      opponentFound({
        matchId: match.id,
        opponentId: opponent.id,
        playerSide: match.white === id ? Side.WHITE : Side.BLACK
      });
      opponent.opponentFound({
        matchId: match.id,
        opponentId: id,
        playerSide: match.white === opponent.id ? Side.WHITE : Side.BLACK
      });

      return true;
    }
  }


  async _dequeuePlayer() {
    let player = null;
    if (this.playerQueue.length > 0) {
      this.playersMutex.lock();
      try {
        if (this.playerQueue.length > 0) {
          player = this.playerQueue.shift();
        }
      } finally {
        this.playersMutex.unlock();
      }
    }

    return player;
  }


  async removePlayerFromQueue(id) {
    this.playersMutex.lock();
    try {
      const newPlayerQueue = this.playerQueue.filter(p => p.id !== id);
      const oldPlayerQueue = this.playerQueue;
      this.playerQueue = newPlayerQueue;

      return newPlayerQueue.length !== oldPlayerQueue.length;
    } finally {
      this.playersMutex.unlock();
    }
  }


  async _enqueuePlayer(player) {
    checkNotNullOrUndefined(player);
    if (this.playerQueue.find(p => p.id === player.id) !== undefined) {
      return false;
    }

    this.playersMutex.lock();
    try {
      if (this.playerQueue.find(p => p.id === player.id) !== undefined) {
        return false;
      }

      this.playerQueue.push(player);
    } finally {
      this.playersMutex.unlock();
    }


    return true;
  }


  getMatch(matchId) {
    checkNotNullOrUndefined(matchId);
    return this.matches[matchId];
  }

  getMatchByPlayerId(playerId) {
    if (isNullOrUndefined(playerId)) {
      return null;
    }

    const matchId = this.playerMatches[playerId];
    if (isNullOrUndefined(matchId)) {
      return null;
    }

    return this.matches[matchId] || null;
  }

  removeMatch(matchId) {
    if (isNullOrUndefined(matchId)) {
      return null;
    }

    this.matchesMutex.lock();
    try {
      const match = this.matches[matchId] || null;
      if (match) {
        delete this.matches[matchId];
        if (this.playerMatches[match.white] === matchId) {
          delete this.playerMatches[match.white];
        }
        if (this.playerMatches[match.black] === matchId) {
          delete this.playerMatches[match.black];
        }
      }
      return match;
    } finally {
      this.matchesMutex.unlock();
    }
  }

  leaveMatch(playerId) {
    const match = this.getMatchByPlayerId(playerId);
    if (!match) {
      return null;
    }

    this.removeMatch(match.id);
    const leavingSide = match.white === playerId ? Side.WHITE : Side.BLACK;
    const opponentId = match.white === playerId ? match.black : match.white;
    return { match, leavingSide, opponentId };
  }

  _createMatch(player1, player2) {
    const match = this._genMatch(player1, player2);
    this._updateMatch(match);
    return match;
  }

  _genMatch(player1, player2) {
    const id = this._genMatchId(player1, player2);
    const { player1Side } = this._genPlayerSides();
    return {
      id,
      board: new Board(),
      white: player1Side === Side.WHITE ? player1 : player2,
      black: player1Side === Side.WHITE ? player2 : player1
    };
  }


  performUserAction(
    matchId,
    { playerId = null, src = null, dst = null, promotion = null, resign = false } = {}) {

    if (isNullOrUndefined(matchId) || isNullOrUndefined(playerId)) {
      return null;
    }

    const origMatch = this.getMatch(matchId);
    if (!origMatch) {
      return null;
    }

    if (origMatch.white !== playerId && origMatch.black !== playerId) {
      return null;
    }

    if (origMatch.board.gameStatus !== GameStatus.IN_PROGRESS) {
      return null;
    }

    const playerSide = origMatch.white === playerId ? Side.WHITE : Side.BLACK;

    if (resign === true) {
      const winner = playerSide === Side.WHITE
        ? GameStatus.BLACK_WON
        : GameStatus.WHITE_WON;
      const newBoard = origMatch.board.copy({
        gameStatus: winner,
        promotion: null
      });
      const newMatch = Object.assign({}, origMatch, {
        board: newBoard,
        resignedSide: playerSide
      });
      this.removeMatch(matchId);
      return newMatch;
    }

    if (origMatch.board.sideToMove !== playerSide) {
      return null;
    }

    if (!isValidPos(origMatch.board, src) || !isValidPos(origMatch.board, dst)) {
      return null;
    }

    if (src[0] === dst[0] && src[1] === dst[1]) {
      return null;
    }

    const srcPiece = origMatch.board.getPieceAt(src[0], src[1]);
    if (!srcPiece || srcPiece.side !== playerSide) {
      return null;
    }

    let newBoard = origMatch.board.makeMove(src, dst);
    if (newBoard === origMatch.board) {
      return null;
    }

    if (newBoard.pendingPromotion) {
      if (!isValidPromotion(promotion)) {
        return null;
      }
      newBoard = newBoard.setPromotion(promotion);
    }

    const newMatch = Object.assign({}, origMatch, { board: newBoard });
    if (newBoard.gameStatus !== GameStatus.IN_PROGRESS) {
      this.removeMatch(matchId);
    } else {
      this._updateMatch(newMatch);
    }
    return newMatch;
  }


  _updateMatch(match) {
    checkNotNullOrUndefined(match);
    checkNotNullOrUndefined(match.id);
    checkNotNullOrUndefined(match.board);
    checkNotNullOrUndefined(match.white);
    checkNotNullOrUndefined(match.black);

    this.matchesMutex.lock();
    try {
      this.matches[match.id] = match;
      this.playerMatches[match.white] = match.id;
      this.playerMatches[match.black] = match.id;
    } finally {
      this.matchesMutex.unlock();
    }
  }


  _genMatchId(player1, player2) {
    return player1 + '' + player2;
  }


  _genPlayerSides() {
    const player1IsWhite = Math.random() >= 0.5;
    return {
      player1Side: player1IsWhite ? Side.WHITE : Side.BLACK,
      player2Side: player1IsWhite ? Side.BLACK : Side.WHITE
    };
  }
}
