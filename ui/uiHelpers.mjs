// jshint esversion: 6

import { GameStatus, PieceType, Side } from '../core/power.common.mjs';


const SOLID_PIECE_GLYPHS = Object.freeze({
  [PieceType.PAWN]: '♟\uFE0E',
  [PieceType.KNIGHT]: '♞\uFE0E',
  [PieceType.ROOK]: '♜\uFE0E',
  [PieceType.KING]: '♚\uFE0E'
});

/**
 * Returns the human-readable label for a Side value.
 */
export function formatSideLabel(side) {
  if (side === Side.WHITE) {
    return 'White';
  }
  if (side === Side.BLACK) {
    return 'Black';
  }
  return '';
}

/**
 * Returns a monochrome solid chess glyph for board/promotion rendering so both
 * White and Black pieces stay sharp and legible across light and dark squares.
 */
export function getSolidPieceGlyph(pieceType) {
  if (Object.prototype.hasOwnProperty.call(SOLID_PIECE_GLYPHS, pieceType)) {
    return SOLID_PIECE_GLYPHS[pieceType];
  }
  throw new Error(`Piece type ${pieceType} unknown.`);
}

/**
 * Formats a piece power modifier as badge metadata, or null when power is 0.
 */
export function formatPowerBadge(power = 0) {
  if (!Number.isFinite(power) || power === 0) {
    return null;
  }
  if (power < 0) {
    return { text: `${power}`, variant: 'weak' };
  }
  return { text: `+${power}`, variant: 'strong' };
}

/**
 * Formats a battle win probability (0..1) into a compact percentage string,
 * rounding to at most one decimal place and stripping trailing ".0".
 * Returns null for non-positive or non-finite values.
 */
export function formatWinOddsPercent(oddsForPiece = 0.0) {
  if (!Number.isFinite(oddsForPiece) || oddsForPiece <= 0) {
    return null;
  }
  const rounded = Math.round(oddsForPiece * 1000) / 10;
  return `${rounded}%`;
}

/**
 * Classifies battle win probability for subtle visual emphasis.
 */
export function getOddsTone(oddsForPiece = 0.0) {
  if (oddsForPiece >= 0.6) {
    return 'favorable';
  }
  if (oddsForPiece >= 0.4) {
    return 'even';
  }
  return 'risky';
}

/**
 * Computes the display model for the active turn & game status bar.
 */
export function getStatusBarModel({
  gameStatus = GameStatus.IN_PROGRESS,
  currentSide = Side.WHITE,
  playerSide = Side.WHITE,
  opponentSide = Side.BLACK,
  pendingPromotion = false,
  isBattleAnimating = false,
  isOnline = false,
  onlineStatus = null,
  pendingOnlineMove = false,
  onlineMessage = null
} = {}) {
  const isTwoPlayer = !isOnline && opponentSide === null;
  const sideMeta = isOnline
    ? `Online · You: ${formatSideLabel(playerSide)}`
    : (isTwoPlayer
      ? '2 players'
      : `You: ${formatSideLabel(playerSide)}`);

  if (gameStatus === GameStatus.WHITE_WON) {
    return {
      label: 'White won',
      side: Side.WHITE,
      tone: 'win',
      meta: 'Game over',
      isThinking: false
    };
  }

  if (gameStatus === GameStatus.BLACK_WON) {
    return {
      label: 'Black won',
      side: Side.BLACK,
      tone: 'win',
      meta: 'Game over',
      isThinking: false
    };
  }

  if (gameStatus === GameStatus.DRAW) {
    return {
      label: 'Draw',
      side: null,
      tone: 'draw',
      meta: 'Game over',
      isThinking: false
    };
  }

  if (isOnline) {
    if (onlineStatus === 'CONNECTING' || onlineStatus === 'SEARCHING') {
      return {
        label: onlineMessage || 'Searching for opponent…',
        side: null,
        tone: 'neutral',
        meta: 'Online PvP',
        isThinking: false
      };
    }

    if (onlineStatus === 'OPPONENT_LEFT' ||
        onlineStatus === 'DISCONNECTED' ||
        onlineStatus === 'ERROR') {
      return {
        label: onlineMessage || 'Disconnected',
        side: null,
        tone: 'draw',
        meta: 'Online PvP',
        isThinking: false
      };
    }

    if (pendingPromotion) {
      return {
        label: `${formatSideLabel(playerSide)} — choose promotion`,
        side: playerSide,
        tone: 'promote',
        meta: sideMeta,
        isThinking: false
      };
    }

    const turnLabel = pendingOnlineMove
      ? 'Sending move…'
      : (currentSide === playerSide ? 'Your turn' : "Opponent's turn");
    return {
      label: turnLabel,
      side: currentSide,
      tone: 'neutral',
      meta: sideMeta,
      isThinking: false
    };
  }

  if (pendingPromotion) {
    const promotingSide = currentSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    return {
      label: `${formatSideLabel(promotingSide)} — choose promotion`,
      side: promotingSide,
      tone: 'promote',
      meta: sideMeta,
      isThinking: false
    };
  }

  const isThinking = !isTwoPlayer &&
    currentSide === opponentSide &&
    !isBattleAnimating;
  if (isThinking) {
    return {
      label: 'Computer is thinking…',
      side: currentSide,
      tone: 'thinking',
      meta: sideMeta,
      isThinking: true
    };
  }

  const turnLabel = !isTwoPlayer && currentSide === playerSide
    ? 'Your turn'
    : `${formatSideLabel(currentSide)} to move`;

  return {
    label: turnLabel,
    side: currentSide,
    tone: 'neutral',
    meta: sideMeta,
    isThinking: false
  };
}
