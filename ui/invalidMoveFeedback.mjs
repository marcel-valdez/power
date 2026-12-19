// jshint esversion: 6

import { PieceType, Side } from '../core/power.common.mjs';

function formatSide(side) {
  if (side === Side.WHITE) {
    return 'White';
  }
  if (side === Side.BLACK) {
    return 'Black';
  }
  return String(side);
}

function isValidPosition(board, pos) {
  if (!board || !Array.isArray(pos) || pos.length < 2) {
    return false;
  }
  const [x, y] = pos;
  if (typeof board.isWithinBoundaries === 'function') {
    return board.isWithinBoundaries(x, y);
  }
  return true;
}

function getPawnInvalidReason(board, pawn, x1, y1, x2, y2) {
  const deltaX = Math.abs(x2 - x1);
  const deltaY = Math.abs(y2 - y1);

  if ((pawn.side === Side.WHITE && y2 > y1) ||
      (pawn.side === Side.BLACK && y2 < y1)) {
    return 'Pawns cannot move backwards.';
  }

  if (deltaX > 0 && deltaY === 0) {
    return 'Pawns cannot move sideways.';
  }

  if ((deltaX === 1 && deltaY === 2) || (deltaX === 2 && deltaY === 1)) {
    return 'Pawns cannot move in an L-pattern.';
  }

  if (deltaY > 2) {
    return 'Pawns cannot move more than 2 squares.';
  }

  if (deltaX > 1) {
    return 'Pawns cannot move more than 1 square horizontally.';
  }

  if (deltaX === 1 && deltaY === 1) {
    if (!board.containsPieceAt(x2, y2)) {
      const enPassant = board.enPassant;
      const boardHasEnPassant = enPassant && pawn.isFoe(enPassant);
      if (boardHasEnPassant) {
        const enPassantAligns = enPassant.x === x2 &&
          ((pawn.side === Side.WHITE && y2 === enPassant.y - 1) ||
           (pawn.side === Side.BLACK && y2 === enPassant.y + 1));
        if (enPassantAligns) {
          return null;
        }
      }
      return 'Pawns can only move diagonally to attack, sacrifice, or capture en passant.';
    }

    const targetPiece = board.getPieceAt(x2, y2);
    if (pawn.isAlly(targetPiece) && targetPiece.type === PieceType.KING) {
      return 'The King cannot be sacrificed.';
    }
    return null;
  }

  if (deltaY === 2) {
    const midY = pawn.side === Side.WHITE ? y2 + 1 : y2 - 1;
    if (board.containsPieceAt(x2, midY)) {
      return 'Pawns cannot skip over pieces.';
    }
  }

  if (board.containsPieceAt(x2, y2)) {
    const targetPiece = board.getPieceAt(x2, y2);
    if (pawn.isAlly(targetPiece)) {
      return 'Pawns cannot sacrifice straight ahead; sacrifice diagonally.';
    }
    return 'Pawns cannot attack straight ahead; attack diagonally.';
  }

  return null;
}

function getKnightInvalidReason(board, knight, x1, y1, x2, y2) {
  const deltaX = Math.abs(x2 - x1);
  const deltaY = Math.abs(y2 - y1);

  if (deltaX > 2 || deltaY > 2) {
    return 'Knights cannot move more than 2 squares away.';
  }

  if ((deltaX === 1 && deltaY === 2) || (deltaY === 1 && deltaX === 2)) {
    return 'Knights cannot move in an L-pattern.';
  }

  if (deltaX <= 1 && deltaY <= 1) {
    if (board.containsPieceAt(x2, y2)) {
      return 'Knights can only attack or sacrifice over another piece.';
    }
    return null;
  }

  const midX = x1 + (x2 - x1) / 2;
  const midY = y1 + (y2 - y1) / 2;
  if (!board.containsPieceAt(midX, midY)) {
    return 'Knights cannot leap 2 squares without a piece in between.';
  }

  if (board.containsPieceAt(x2, y2)) {
    const targetPiece = board.getPieceAt(x2, y2);
    if (knight.isAlly(targetPiece) && targetPiece.type === PieceType.KING) {
      return 'The King cannot be sacrificed.';
    }
  }

  return null;
}

function getRookInvalidReason(board, rook, x1, y1, x2, y2) {
  const deltaX = Math.abs(x2 - x1);
  const deltaY = Math.abs(y2 - y1);

  if (deltaX > 0 && deltaY > 0) {
    return 'Rooks can only move in a straight line (horizontally or vertically).';
  }

  if (deltaX > 1) {
    const start = Math.min(x1, x2);
    const end = Math.max(x1, x2);
    for (let i = start + 1; i < end; i++) {
      if (board.containsPieceAt(i, y2)) {
        return 'Rooks cannot skip over pieces.';
      }
    }
  }

  if (deltaY > 1) {
    const start = Math.min(y1, y2);
    const end = Math.max(y1, y2);
    for (let i = start + 1; i < end; i++) {
      if (board.containsPieceAt(x2, i)) {
        return 'Rooks cannot skip over pieces.';
      }
    }
  }

  if (board.containsPieceAt(x2, y2)) {
    const targetPiece = board.getPieceAt(x2, y2);
    if (rook.isAlly(targetPiece) && targetPiece.type === PieceType.KING) {
      return 'The King cannot be sacrificed.';
    }
  }

  return null;
}

function getKingInvalidReason(board, king, x1, y1, x2, y2) {
  const deltaX = Math.abs(x2 - x1);
  const deltaY = Math.abs(y2 - y1);

  if (king.canCastle && deltaY === 0 && deltaX > 1) {
    const midX = Math.min(x1, x2) + 1;
    const maybeRook = board.getPieceAt(x2, y2);
    if (maybeRook &&
        maybeRook.type === PieceType.ROOK &&
        king.isAlly(maybeRook) &&
        maybeRook.canCastle) {
      if (board.containsPieceAt(midX, y2)) {
        return 'Kings cannot castle through another piece.';
      }
      return null;
    }
  }

  if (deltaX > 1 || deltaY > 1) {
    return 'Kings can only move 1 square in any direction (unless castling).';
  }

  if (board.containsPieceAt(x2, y2)) {
    const targetPiece = board.getPieceAt(x2, y2);
    if (king.isAlly(targetPiece)) {
      return 'The King cannot sacrifice allies.';
    }
  }

  return null;
}

/**
 * Returns a human-readable reason why moving from `src` to `dst` on `board`
 * is invalid, or `null` if the move is valid.
 */
export function getInvalidMoveReason(board, src, dst) {
  if (!isValidPosition(board, src) || !isValidPosition(board, dst)) {
    return 'Invalid move.';
  }

  const [x1, y1] = src;
  const [x2, y2] = dst;
  if (x1 === x2 && y1 === y2) {
    return 'Invalid move.';
  }

  if (!board.containsPieceAt(x1, y1)) {
    return 'Invalid move.';
  }

  const srcPiece = board.getPieceAt(x1, y1);
  if (!srcPiece) {
    return 'Invalid move.';
  }

  switch (srcPiece.type) {
  case PieceType.PAWN:
    return getPawnInvalidReason(board, srcPiece, x1, y1, x2, y2);
  case PieceType.KNIGHT:
    return getKnightInvalidReason(board, srcPiece, x1, y1, x2, y2);
  case PieceType.ROOK:
    return getRookInvalidReason(board, srcPiece, x1, y1, x2, y2);
  case PieceType.KING:
    return getKingInvalidReason(board, srcPiece, x1, y1, x2, y2);
  default:
    return 'Invalid move.';
  }
}

/**
 * Returns a human-readable reason why selecting `pos` on `currentSide`'s turn
 * is invalid (e.g. clicking an opponent's piece), or `null` otherwise.
 */
export function getInvalidSelectionReason(board, pos, currentSide) {
  if (!isValidPosition(board, pos)) {
    return null;
  }

  const [x, y] = pos;
  if (!board.containsPieceAt(x, y)) {
    return null;
  }

  const piece = board.getPieceAt(x, y);
  if (!piece || piece.side === currentSide) {
    return null;
  }

  const sideName = formatSide(currentSide);
  return `It's ${sideName}'s turn — select a ${sideName} piece.`;
}
