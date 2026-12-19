// jshint esversion: 8

import { checkNotNullOrUndefined } from '../core/preconditions.mjs';
import { GameStatus } from '../core/power.common.mjs';
import utils from '../core/utils.mjs';
import { MessageType } from '../multiplayer/common.mjs';

async function debug(...args) {
  await utils.debug('[MatchmakingService]', ...args);
}

export default class MatchmakingService {
  constructor(matchmaker) {
    checkNotNullOrUndefined(matchmaker);
    this.matchmaker = matchmaker;
  }

  attach(io) {
    const multiplayer = io.of('/multiplayer');
    multiplayer.on('connection', (socket) => {
      debug('connection:', socket.id);
      socket.on(MessageType.FIND_MATCH, () => {
        if (this.matchmaker.getMatchByPlayerId(socket.id)) {
          debug(`player ${socket.id} is already in an active match.`);
          return;
        }
        debug(`player ${socket.id} is looking for a match.`);
        this.matchmaker.findOpponent({
          id: socket.id,
          opponentFound: (match) => {
            debug(`[opponentFound] socket[${socket.id}].join(${match.matchId})`);
            socket.join(match.matchId);
            socket.emit(MessageType.OPPONENT_FOUND, match);
          }
        });
      });

      socket.on(MessageType.PLAYER_ACTION, (data) => {
        if (!data || typeof data !== 'object') {
          debug(`Ignored malformed player action from ${socket.id}`);
          return;
        }

        const {
          matchId,
          opponentId,
          src = null,
          dst = null,
          promotion = null,
          resign = false
        } = data;

        debug(
          `socket.id: ${socket.id}`,
          `\n  opponentId: ${opponentId}`,
          `\n  matchId: ${matchId}`,
          `\n  src: ${src} dst: ${dst} promotion: ${promotion} resign: ${resign}`);

        const updatedMatch = this.matchmaker.performUserAction(matchId, {
          playerId: socket.id,
          src,
          dst,
          promotion,
          resign
        });

        if (!updatedMatch) {
          debug(`Rejected invalid or unauthorized action from ${socket.id} on match ${matchId}`);
          return;
        }

        const { board, id, resignedSide } = updatedMatch;
        const payload = resign === true
          ? {
            board: board.toJson(),
            src: null,
            dst: null,
            resign: true,
            resignedSide
          }
          : {
            board: board.toJson(),
            src,
            dst,
            promotion: promotion || null
          };

        debug(`multiplayer.to(${id}).emit MessageType.BOARD_UPDATE`);
        multiplayer.to(id).emit(MessageType.BOARD_UPDATE, payload);

        if (board.gameStatus !== GameStatus.IN_PROGRESS) {
          multiplayer.in(id).socketsLeave(id);
        }
      });

      socket.on('disconnect', () => {
        debug('[disconnect]', socket.id);
        // When a player disconnects, regardless of reason, remove the player from the queue.
        this.matchmaker.removePlayerFromQueue(socket.id);
        const abandoned = this.matchmaker.leaveMatch(socket.id);
        if (abandoned) {
          const { match, leavingSide, opponentId } = abandoned;
          debug(`player ${socket.id} left match ${match.id}; notifying ${opponentId}`);
          multiplayer.to(opponentId).emit(MessageType.OPPONENT_LEFT, {
            matchId: match.id,
            side: leavingSide
          });
          multiplayer.in(match.id).socketsLeave(match.id);
        }
      });
    });
  }
}
