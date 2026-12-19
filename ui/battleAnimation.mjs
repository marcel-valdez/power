// jshint esversion: 6

import { MoveType, Winner } from '../core/power.common.mjs';

const BattlePhase = Object.freeze({
  VIBRATING: 'VIBRATING',
  FADING: 'FADING'
});

const BATTLE_VIBRATE_MS = 400;
const BATTLE_FADE_MS = 350;

const BATTLE_MOVE_TYPES = new Set([
  MoveType.ATTACK,
  MoveType.PROMOTION_ATTACK,
  MoveType.EN_PASSANT_ATTACK
]);

function isSamePos(pos, x, y) {
  return Array.isArray(pos) && pos[0] === x && pos[1] === y;
}

/**
 * Detects whether a move from src to dst between prevBoard and nextBoard is a
 * battle and returns animation metadata, or null if not a battle.
 */
function detectBattle(prevBoard, nextBoard, src, dst) {
  if (!prevBoard || !nextBoard || prevBoard === nextBoard || !src || !dst) {
    return null;
  }

  const [x1, y1] = src;
  const [x2, y2] = dst;
  if (!prevBoard.isWithinBoundaries(x1, y1) ||
      !prevBoard.isWithinBoundaries(x2, y2)) {
    return null;
  }

  const attacker = prevBoard.getPieceAt(x1, y1);
  if (!attacker) {
    return null;
  }

  const moveType = attacker.computeMoveType(prevBoard, x2, y2);
  if (!BATTLE_MOVE_TYPES.has(moveType)) {
    return null;
  }

  let defenderPos;
  let winner;
  if (moveType === MoveType.EN_PASSANT_ATTACK) {
    defenderPos = [x2, y1];
    winner = nextBoard.getPieceAt(x2, y2) !== null
      ? Winner.ATTACKER
      : Winner.DEFENDER;
  } else {
    defenderPos = [x2, y2];
    const survivingPiece = nextBoard.getPieceAt(x2, y2);
    winner = survivingPiece !== null && survivingPiece.side === attacker.side
      ? Winner.ATTACKER
      : Winner.DEFENDER;
  }

  return {
    moveType,
    attackerPos: [x1, y1],
    defenderPos,
    winner
  };
}

/**
 * Returns the battle animation CSS class for the piece at (x, y) in the
 * current battleAnimation state, or '' when no class applies.
 */
function getBattleCellClass(battleAnimation, x, y) {
  if (!battleAnimation) {
    return '';
  }

  const { attackerPos, defenderPos, winner, phase } = battleAnimation;
  const isAttacker = isSamePos(attackerPos, x, y);
  const isDefender = isSamePos(defenderPos, x, y);

  if (phase === BattlePhase.VIBRATING) {
    return isAttacker || isDefender ? 'battle-vibrate' : '';
  }

  if (phase === BattlePhase.FADING) {
    if (winner === Winner.DEFENDER) {
      return isAttacker ? 'battle-fade-out' : '';
    }
    if (winner === Winner.ATTACKER) {
      return isDefender ? 'battle-fade-out' : '';
    }
  }

  return '';
}

export {
  BATTLE_FADE_MS,
  BATTLE_VIBRATE_MS,
  BattlePhase,
  detectBattle,
  getBattleCellClass
};
