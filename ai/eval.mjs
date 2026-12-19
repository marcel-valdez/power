// jshint esversion: 6

import utils from '../core/utils.mjs';
import {
  GameStatus,
  MoveType,
  PieceType,
  Side
} from '../core/power.common.mjs';
import {
  computeWinOdds
} from '../core/board.mjs';
import {
  checkNotNullOrUndefined
} from '../core/preconditions.mjs';


export class BoardEvaluationError extends Error {
  constructor(message) {
    super(message);
  }
}

let PIECE_SCORES = {};

const KNIGHT_DIRS = [
  [0, 1], [0, -1], [1, -1], [1, 0], [1, 1], [-1, -1], [-1, 0], [-1, 1]
];

const _whiteMaxPawnY = new Int8Array(5);
const _blackMinPawnY = new Int8Array(5);

const initialize = () => {
  PIECE_SCORES[PieceType.PAWN] = 1.0;
  PIECE_SCORES[PieceType.KNIGHT] = 2.5;
  PIECE_SCORES[PieceType.ROOK] = 5.0;
  PIECE_SCORES[PieceType.KING] = ((1*8) + (2.5*2) + (5.0*2)) * 8;
};

const isStd8x5Board = (rows) => (
  rows.length === 8 &&
  Array.isArray(rows[0]) && rows[0].length === 5 &&
  Array.isArray(rows[1]) && rows[1].length === 5 &&
  Array.isArray(rows[2]) && rows[2].length === 5 &&
  Array.isArray(rows[3]) && rows[3].length === 5 &&
  Array.isArray(rows[4]) && rows[4].length === 5 &&
  Array.isArray(rows[5]) && rows[5].length === 5 &&
  Array.isArray(rows[6]) && rows[6].length === 5 &&
  Array.isArray(rows[7]) && rows[7].length === 5
);

const roundToMillis = (number) => {
  return Math.trunc(number * 1000) / 1000;
};

const getRookMultiplierForXY = (rook) => {
  checkNotNullOrUndefined(rook);
  const {x,y} = rook;
  let horizontalMultiplier = 0;
  let verticalMultiplier = 0;

  if (x === 2) {
    horizontalMultiplier += 0.25;
  } else if (x === 1 || x === 3) {
    horizontalMultiplier += 0.1;
  }

  if (rook.side === Side.WHITE) {
    if (y === 0) {
      verticalMultiplier += 0.25;
    } else if (y === 1) {
      verticalMultiplier += 0.5;
    }
  } else {
    if (y === 7) {
      verticalMultiplier += 0.25;
    } else if (y === 6) {
      verticalMultiplier += 0.5;
    }
  }

  return horizontalMultiplier + verticalMultiplier;
};

const getRookMovementMultiplier = (board, rook) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(rook);

  const rows = board.getRows();
  if (!Array.isArray(rows[0])) {
    return 0;
  }

  const {x, y, side, power} = rook;
  const numRows = rows.length;
  let actionsCount = 0;
  let usefulAttackCount = 0;

  for (let d = 0; d < 4; d++) {
    let dx = 0;
    let dy = 0;
    if (d === 0) {
      dy = side === Side.WHITE ? -1 : 1;
    } else if (d === 1) {
      dy = side === Side.WHITE ? 1 : -1;
    } else if (d === 2) {
      dx = 1;
    } else {
      dx = -1;
    }

    let nx = x + dx;
    let ny = y + dy;
    while (ny >= 0 && ny < numRows && nx >= 0 && nx < rows[ny].length) {
      const target = rows[ny][nx];
      if (target === null || target === undefined) {
        actionsCount += 1;
      } else {
        if (target.side !== side) {
          actionsCount += 1;
          if (target.type === PieceType.KING) {
            usefulAttackCount += 4;
          } else if (target.type === PieceType.ROOK &&
                     target.power < power) {
            usefulAttackCount += (power - target.power) * 2;
          } else if (target.type === PieceType.KNIGHT &&
                     target.power < power) {
            usefulAttackCount += power - target.power;
          }
        } else if (target.type !== PieceType.KING) {
          actionsCount += 1;
        }
        break;
      }
      nx += dx;
      ny += dy;
    }
  }

  return ((actionsCount + usefulAttackCount) / 20.0) / 2.0;
};

const getRookPositionMultiplier = (board, rook) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(rook);

  const xyMultiplier = getRookMultiplierForXY(rook);
  const movementMultiplier = getRookMovementMultiplier(board, rook);

  return movementMultiplier + xyMultiplier;
};

const getKnightMovementMultiplier = (board, knight) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(knight);

  const rows = board.getRows();
  if (!Array.isArray(rows[0])) {
    return 0;
  }

  const {x, y, side, power} = knight;
  const numRows = rows.length;
  let moveCount = 0;
  let usefulAttackCount = 0;

  for (let d = 0; d < 8; d++) {
    const dir = KNIGHT_DIRS[d];
    const dx = dir[0];
    const dy = dir[1];
    const mx = x + dx;
    const my = y + dy;
    if (my < 0 || my >= numRows) {
      continue;
    }
    const midRow = rows[my];
    if (!Array.isArray(midRow) || mx < 0 || mx >= midRow.length) {
      continue;
    }
    const mid = midRow[mx];
    if (mid === null || mid === undefined) {
      moveCount++;
      continue;
    }

    const jx = mx + dx;
    const jy = my + dy;
    if (jy < 0 || jy >= numRows) {
      continue;
    }
    const jumpRow = rows[jy];
    if (!Array.isArray(jumpRow) || jx < 0 || jx >= jumpRow.length) {
      continue;
    }
    const target = jumpRow[jx];
    if (target === null || target === undefined) {
      moveCount++;
    } else if (target.side !== side) {
      moveCount++;
      if (target.type === PieceType.ROOK) {
        usefulAttackCount += 2 + (Math.max(0, power - target.power) * 3);
      } else if (target.type === PieceType.KING) {
        usefulAttackCount += 4;
      } else if (target.type === PieceType.KNIGHT && target.power < power) {
        usefulAttackCount += (power - target.power) * 2;
      } else if (target.type === PieceType.PAWN && target.power < power) {
        usefulAttackCount += power - target.power;
      }
    } else if (target.type !== PieceType.KING) {
      moveCount++;
    }
  }

  return ((moveCount + usefulAttackCount) / 20.0) / 2.0;
};

const getKnightXYMultiplier = (board, knight) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(knight);

  const {x,y} = knight;
  let horizontalMultiplier = 0;
  let verticalMultiplier = 0;

  if (x === 2) {
    horizontalMultiplier += 0.25;
  } else if (x === 1 || x === 3) {
    horizontalMultiplier += 0.1;
  }

  if (knight.side === Side.WHITE) {
    if (y === 0) {
      verticalMultiplier += 0.1;
    } else if (y === 1 || y === 3) {
      verticalMultiplier += 0.33;
    } else if (y === 2) {
      verticalMultiplier += 0.5;
    }
  } else {
    if (y === 7) {
      verticalMultiplier += 0.1;
    } else if (y === 6 || y === 4) {
      verticalMultiplier += 0.33;
    } else if (y === 5) {
      verticalMultiplier += 0.5;
    }
  }

  return horizontalMultiplier + verticalMultiplier;
};

const getKnightPositionMultiplier = (board, knight) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(knight);

  const xyMultiplier = getKnightXYMultiplier(board, knight);
  const moveMultiplier = getKnightMovementMultiplier(board, knight);
  return xyMultiplier + moveMultiplier;
};

const PASSED_PAWN_BONUS = 0.5;
const PROMO_THREAT_IMM_BONUS = 4.0;
const PROMO_THREAT_OFF_BONUS = 1.5;
const PROMO_NEG_POWER_BONUS = 0.5;
const PROMO_HIGH_POWER_STEP = 0.5;
const BLOCKED_PAWN_PENALTY = -0.3;

/**
 * Returns true when `pawn` has no enemy pawns ahead of it on its own file or
 * either adjacent file, meaning no enemy pawn can stop it from promoting.
 */
export const isPassedPawn = (board, pawn) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(pawn);

  const rows = board.getRows();
  // Guard synthetic 1D or single-row boards where multi-rank ahead checks
  // do not apply.
  if (!Array.isArray(rows[0]) || rows.length <= 1) {
    return false;
  }

  const {x, y, side} = pawn;
  const enemySide = side === Side.WHITE ? Side.BLACK : Side.WHITE;

  if ((side === Side.WHITE && y <= 0) ||
      (side === Side.BLACK && y >= rows.length - 1)) {
    return false;
  }

  const startRow = side === Side.WHITE ? 0 : Math.max(0, y + 1);
  const endRow = side === Side.WHITE ?
    Math.min(rows.length - 1, y - 1) :
    rows.length - 1;

  for (let row = startRow; row <= endRow; row++) {
    const rowSquares = rows[row];
    if (!Array.isArray(rowSquares)) {
      continue;
    }
    const minCol = Math.max(0, x - 1);
    const maxCol = Math.min(rowSquares.length - 1, x + 1);
    for (let col = minCol; col <= maxCol; col++) {
      const piece = rowSquares[col];
      if (piece && piece.side === enemySide && piece.type === PieceType.PAWN) {
        return false;
      }
    }
  }

  return true;
};

const isPassedPawnFast = (x, y, side) => {
  if (side === Side.WHITE) {
    if (y <= 0) {
      return false;
    }
    return _blackMinPawnY[x] >= y &&
      (x === 0 || _blackMinPawnY[x - 1] >= y) &&
      (x === 4 || _blackMinPawnY[x + 1] >= y);
  }
  if (y >= 7) {
    return false;
  }
  return _whiteMaxPawnY[x] <= y &&
    (x === 0 || _whiteMaxPawnY[x - 1] <= y) &&
    (x === 4 || _whiteMaxPawnY[x + 1] <= y);
};

const getPawnMovementMultiplier = (board, pawn, useFastPassed = false) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(pawn);

  const passed = useFastPassed
    ? isPassedPawnFast(pawn.x, pawn.y, pawn.side)
    : isPassedPawn(board, pawn);
  return passed ? PASSED_PAWN_BONUS : 0;
};

const getPawnTacticalBonus = (rows, pawn, sideToMove) => {
  const {x, y, side, power} = pawn;
  const isWhite = side === Side.WHITE;
  const promoY = isWhite ? 0 : 7;
  if (y === promoY) {
    return 0;
  }

  const dirY = isWhite ? -1 : 1;
  const oneStepY = isWhite ? 1 : 6;
  const twoStepY = isWhite ? 2 : 5;
  const frontY = y + dirY;
  const frontRow = rows[frontY];
  const frontPiece = frontRow[x];
  const isOwnTurn = side === sideToMove;
  const basePromo = isOwnTurn ? PROMO_THREAT_IMM_BONUS : PROMO_THREAT_OFF_BONUS;

  let canPromoQuiet = false;
  let bestPromoAttackOdds = 0;

  if (y === oneStepY) {
    if (frontPiece === null || frontPiece === undefined) {
      canPromoQuiet = true;
    } else {
      for (let dx = -1; dx <= 1; dx += 2) {
        const nx = x + dx;
        if (nx < 0 || nx >= 5) {
          continue;
        }
        const target = frontRow[nx];
        if (target !== null && target !== undefined && target.side !== side) {
          let odds;
          if (target.type === PieceType.PAWN) {
            odds = 1.0;
          } else if (target.type === PieceType.KING) {
            odds = computeWinOdds(0, target.power);
          } else {
            odds = computeWinOdds(power, target.power);
          }
          if (odds > bestPromoAttackOdds) {
            bestPromoAttackOdds = odds;
          }
        }
      }
    }
  } else if (y === twoStepY) {
    if ((frontPiece === null || frontPiece === undefined) &&
        (rows[promoY][x] === null || rows[promoY][x] === undefined)) {
      canPromoQuiet = true;
    }
  }

  let bonus = 0;
  if (canPromoQuiet) {
    if (power < 0) {
      bonus = basePromo + PROMO_NEG_POWER_BONUS;
    } else if (power >= 2) {
      const discount = Math.min(power - 1, 3) * PROMO_HIGH_POWER_STEP;
      bonus = Math.max(0.5, basePromo - discount);
    } else {
      bonus = basePromo;
    }
  } else if (bestPromoAttackOdds > 0) {
    bonus = basePromo * bestPromoAttackOdds;
    if (power < 0) {
      bonus += PROMO_NEG_POWER_BONUS * bestPromoAttackOdds;
    }
  }

  if (frontPiece !== null && frontPiece !== undefined) {
    const left = x > 0 ? frontRow[x - 1] : null;
    const right = x < 4 ? frontRow[x + 1] : null;
    const hasDiagEnemy =
      (left !== null && left !== undefined && left.side !== side) ||
      (right !== null && right !== undefined && right.side !== side);
    if (!hasDiagEnemy) {
      bonus += BLOCKED_PAWN_PENALTY;
    }
  }

  return bonus;
};

const getPawnPositionMultiplier = (board, pawn, useFastPassed = false, rows = null, sideToMove = null) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(pawn);

  const {x,y} = pawn;
  let horizontalMultiplier = 0;
  let verticalMultiplier = 0;

  if (x === 2) {
    horizontalMultiplier += 0.25;
  } else if (x === 1 || x === 3) {
    horizontalMultiplier += 0.1;
  }

  if (pawn.side === Side.WHITE) {
    if (y === 5) {
      verticalMultiplier += 0.1;
    } else if (y === 4) {
      verticalMultiplier += 0.2;
    } else if (y === 3) {
      verticalMultiplier += 0.25;
    } else if (y === 2) {
      verticalMultiplier += 0.33;
    } else if (y === 1) {
      verticalMultiplier += 0.5;
    }
  } else {
    if (y === 2) {
      verticalMultiplier += 0.1;
    } else if (y === 3) {
      verticalMultiplier += 0.2;
    } else if (y === 4) {
      verticalMultiplier += 0.25;
    } else if (y === 5) {
      verticalMultiplier += 0.33;
    } else if (y === 6) {
      verticalMultiplier += 0.5;
    }
  }

  let total = horizontalMultiplier + verticalMultiplier +
    getPawnMovementMultiplier(board, pawn, useFastPassed);
  if (rows !== null) {
    total += getPawnTacticalBonus(rows, pawn, sideToMove);
  }
  return total;
};

const getMultiplierForPiece = (board, piece, useFastPassed = false, rows = null, sideToMove = null) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(piece);

  let positionMultiplier = 0;
  switch(piece.type) {
  case PieceType.KNIGHT:
    positionMultiplier = getKnightPositionMultiplier(board, piece);
    break;
  case PieceType.ROOK:
    positionMultiplier = getRookPositionMultiplier(board, piece);
    break;
  case PieceType.PAWN:
    positionMultiplier = getPawnPositionMultiplier(board, piece, useFastPassed, rows, sideToMove);
    break;
  }
  return roundToMillis(1 + computeWinOdds(piece.power, 0) + positionMultiplier);
};

const getValueForPiece = (board, side, piece, useFastPassed = false, rows = null, sideToMove = null) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(side);
  checkNotNullOrUndefined(piece);

  if (utils.isNullOrUndefined(piece)) {
    return 0;
  }

  const pieceValue = PIECE_SCORES[piece.type];
  const pieceScore = pieceValue * getMultiplierForPiece(board, piece, useFastPassed, rows, sideToMove);
  if (piece.side === side) {
    return pieceScore;
  } else {
    return -pieceScore;
  }
};

const gameEndedValue = (gameStatus, side) => {
  checkNotNullOrUndefined(gameStatus);
  checkNotNullOrUndefined(side);

  const winScore = PIECE_SCORES[PieceType.KING];
  if (gameStatus === GameStatus.WHITE_WON) {
    return side === Side.WHITE ? winScore : -winScore;
  } else if (gameStatus === GameStatus.BLACK_WON) {
    return side === Side.BLACK ? winScore : -winScore;
  } else if (gameStatus === GameStatus.DRAW) {
    return 0;
  } else {
    throw new BoardEvaluationError(
      `Invalid terminal game status: ${gameStatus}`);
  }
};

const appendActionsForPiece = (board, piece, actions) => {
  const rows = board.getRows();
  if (!Array.isArray(rows[0])) {
    return;
  }

  const {x, y, side, type} = piece;
  const isWhite = side === Side.WHITE;
  const numRows = rows.length;

  if (type === PieceType.ROOK) {
    for (let d = 0; d < 4; d++) {
      let dx = 0;
      let dy = 0;
      if (d === 0) {
        dy = isWhite ? -1 : 1;
      } else if (d === 1) {
        dy = isWhite ? 1 : -1;
      } else if (d === 2) {
        dx = 1;
      } else {
        dx = -1;
      }

      let nx = x + dx;
      let ny = y + dy;
      while (ny >= 0 && ny < numRows && nx >= 0 && nx < rows[ny].length) {
        const target = rows[ny][nx];
        if (target === null || target === undefined) {
          actions.push({ src: [x, y], dst: [nx, ny], type: MoveType.MOVE });
        } else {
          if (target.side !== side) {
            actions.push({ src: [x, y], dst: [nx, ny], type: MoveType.ATTACK });
          } else if (target.type !== PieceType.KING) {
            actions.push({ src: [x, y], dst: [nx, ny], type: MoveType.SACRIFICE });
          }
          break;
        }
        nx += dx;
        ny += dy;
      }
    }
    return;
  }

  if (type === PieceType.KNIGHT) {
    let jumpMask = 0;
    for (let d = 0; d < 8; d++) {
      const dir = KNIGHT_DIRS[d];
      const mx = x + dir[0];
      const my = y + (isWhite ? -dir[1] : dir[1]);
      if (my < 0 || my >= numRows) {
        continue;
      }
      const midRow = rows[my];
      if (!Array.isArray(midRow) || mx < 0 || mx >= midRow.length) {
        continue;
      }
      const mid = midRow[mx];
      if (mid === null || mid === undefined) {
        actions.push({ src: [x, y], dst: [mx, my], type: MoveType.MOVE });
      } else {
        jumpMask |= (1 << d);
      }
    }
    if (jumpMask !== 0) {
      for (let d = 0; d < 8; d++) {
        if ((jumpMask & (1 << d)) === 0) {
          continue;
        }
        const dir = KNIGHT_DIRS[d];
        const jx = x + dir[0] * 2;
        const jy = y + (isWhite ? -dir[1] * 2 : dir[1] * 2);
        if (jy < 0 || jy >= numRows) {
          continue;
        }
        const jumpRow = rows[jy];
        if (!Array.isArray(jumpRow) || jx < 0 || jx >= jumpRow.length) {
          continue;
        }
        const target = jumpRow[jx];
        if (target === null || target === undefined) {
          actions.push({ src: [x, y], dst: [jx, jy], type: MoveType.MOVE });
        } else if (target.side !== side) {
          actions.push({ src: [x, y], dst: [jx, jy], type: MoveType.ATTACK });
        } else if (target.type !== PieceType.KING) {
          actions.push({ src: [x, y], dst: [jx, jy], type: MoveType.SACRIFICE });
        }
      }
    }
    return;
  }

  if (type === PieceType.PAWN) {
    const dirY = isWhite ? -1 : 1;
    const promoY = isWhite ? 0 : 7;
    const ny1 = y + dirY;
    if (ny1 < 0 || ny1 >= numRows) {
      return;
    }
    const row1 = rows[ny1];
    if (!Array.isArray(row1)) {
      return;
    }
    const row1Len = row1.length;

    if (x >= 0 && x < row1Len && (row1[x] === null || row1[x] === undefined)) {
      actions.push({
        src: [x, y],
        dst: [x, ny1],
        type: ny1 === promoY ? MoveType.PROMOTION : MoveType.MOVE
      });
      const ny2 = ny1 + dirY;
      if (ny2 >= 0 && ny2 < numRows) {
        const row2 = rows[ny2];
        if (Array.isArray(row2) && x < row2.length &&
            (row2[x] === null || row2[x] === undefined)) {
          actions.push({
            src: [x, y],
            dst: [x, ny2],
            type: ny2 === promoY ? MoveType.PROMOTION : MoveType.MOVE
          });
        }
      }
    }

    const ep = board.enPassant;
    for (let dx = -1; dx <= 1; dx += 2) {
      const nx = x + dx;
      if (nx < 0 || nx >= row1Len) {
        continue;
      }
      const target = row1[nx];
      if (target !== null && target !== undefined) {
        if (target.side === side) {
          if (target.type !== PieceType.KING) {
            actions.push({ src: [x, y], dst: [nx, ny1], type: MoveType.SACRIFICE });
          }
        } else {
          actions.push({
            src: [x, y],
            dst: [nx, ny1],
            type: ny1 === promoY ? MoveType.PROMOTION_ATTACK : MoveType.ATTACK
          });
        }
      } else if (ep !== null && ep !== undefined &&
                 ep.side !== side && ep.x === nx && ny1 === ep.y + dirY) {
        actions.push({ src: [x, y], dst: [nx, ny1], type: MoveType.EN_PASSANT_ATTACK });
      }
    }
    return;
  }

  // King
  for (let d = 0; d < 8; d++) {
    const dir = KNIGHT_DIRS[d];
    const nx = x + dir[0];
    const ny = y + (isWhite ? -dir[1] : dir[1]);
    if (ny < 0 || ny >= numRows) {
      continue;
    }
    const row = rows[ny];
    if (!Array.isArray(row) || nx < 0 || nx >= row.length) {
      continue;
    }
    const target = row[nx];
    if (target === null || target === undefined) {
      actions.push({ src: [x, y], dst: [nx, ny], type: MoveType.MOVE });
    } else if (target.side !== side) {
      actions.push({ src: [x, y], dst: [nx, ny], type: MoveType.ATTACK });
    }
  }
  if (piece.canCastle && y >= 0 && y < numRows) {
    const row = rows[y];
    if (Array.isArray(row)) {
      const rowLen = row.length;
      const qx = x - 2;
      if (qx >= 0 && qx < rowLen && (row[x - 1] === null || row[x - 1] === undefined)) {
        const rook = row[qx];
        if (rook !== null && rook !== undefined &&
            rook.type === PieceType.ROOK && rook.side === side && rook.canCastle) {
          actions.push({ src: [x, y], dst: [qx, y], type: MoveType.CASTLE });
        }
      }
      const kx = x + 2;
      if (kx >= 0 && kx < rowLen && (row[x + 1] === null || row[x + 1] === undefined)) {
        const rook = row[kx];
        if (rook !== null && rook !== undefined &&
            rook.type === PieceType.ROOK && rook.side === side && rook.canCastle) {
          actions.push({ src: [x, y], dst: [kx, y], type: MoveType.CASTLE });
        }
      }
    }
  }
};

export const genActions = (board, side) => {
  const actions = [];
  const rows = board.getRows();
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (Array.isArray(row)) {
      for (let c = 0; c < row.length; c++) {
        const piece = row[c];
        if (piece !== null && piece !== undefined && piece.side === side) {
          appendActionsForPiece(board, piece, actions);
        }
      }
    } else if (row !== null && row !== undefined && row.side === side) {
      appendActionsForPiece(board, row, actions);
    }
  }
  return actions;
};

export const evaluate = (board, side) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(side);

  if (board.gameStatus !== GameStatus.IN_PROGRESS) {
    return gameEndedValue(board.gameStatus, side);
  }

  let boardValue = 0;
  const rows = board.getRows();
  if (isStd8x5Board(rows)) {
    _whiteMaxPawnY[0] = -1;
    _whiteMaxPawnY[1] = -1;
    _whiteMaxPawnY[2] = -1;
    _whiteMaxPawnY[3] = -1;
    _whiteMaxPawnY[4] = -1;
    _blackMinPawnY[0] = 8;
    _blackMinPawnY[1] = 8;
    _blackMinPawnY[2] = 8;
    _blackMinPawnY[3] = 8;
    _blackMinPawnY[4] = 8;

    for (let r = 0; r < 8; r++) {
      const row = rows[r];
      for (let c = 0; c < 5; c++) {
        const piece = row[c];
        if (piece !== null && piece !== undefined && piece.type === PieceType.PAWN) {
          if (piece.side === Side.WHITE) {
            if (r > _whiteMaxPawnY[c]) {
              _whiteMaxPawnY[c] = r;
            }
          } else if (r < _blackMinPawnY[c]) {
            _blackMinPawnY[c] = r;
          }
        }
      }
    }

    const sideToMove = board.sideToMove;
    for (let r = 0; r < 8; r++) {
      const row = rows[r];
      for (let c = 0; c < 5; c++) {
        const piece = row[c];
        if (piece !== null && piece !== undefined) {
          boardValue += getValueForPiece(board, side, piece, true, rows, sideToMove);
        }
      }
    }
    return roundToMillis(boardValue);
  }

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (Array.isArray(row)) {
      for (let c = 0; c < row.length; c++) {
        const piece = row[c];
        if (piece !== null && piece !== undefined) {
          boardValue += getValueForPiece(board, side, piece, false);
        }
      }
    } else if (row !== null && row !== undefined) {
      boardValue += getValueForPiece(board, side, row, false);
    }
  }

  return roundToMillis(boardValue);
};

initialize();
