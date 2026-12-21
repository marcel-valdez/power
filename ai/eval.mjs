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
import {
  MOVE_TYPE_CODE,
  NO_PACKED_MOVE,
  packAction
} from './transpositionTable.mjs';


export class BoardEvaluationError extends Error {
  constructor(message) {
    super(message);
  }
}

let PIECE_SCORES = {};
const PAWN_SCORE = 1.0;
const KNIGHT_SCORE = 2.5;
const ROOK_SCORE = 5.0;
const KING_SCORE = ((1*8) + (2.5*2) + (5.0*2)) * 8;

const KNIGHT_DIRS = [
  [0, 1], [0, -1], [1, -1], [1, 0], [1, 1], [-1, -1], [-1, 0], [-1, 1]
];
const KNIGHT_DX = new Int8Array([0, 0, 1, 1, 1, -1, -1, -1]);
const KNIGHT_DY = new Int8Array([1, -1, -1, 0, 1, -1, 0, 1]);
const KNIGHT_DY_WHITE = new Int8Array([-1, 1, 1, 0, -1, 1, 0, -1]);
const ROOK_DX = new Int8Array([0, 0, 1, -1]);
const ROOK_DY = new Int8Array([-1, 1, 0, 0]);
const ROOK_DY_BLACK = new Int8Array([1, -1, 0, 0]);

const WIN_ODDS_OFFSET = 16;
const WIN_ODDS_LUT = new Float64Array(33);
const KING_HM_LUT = new Int32Array(33);
const PAWN_BASE_HM_LUT_W = new Uint16Array(40 * 33);
const PAWN_BASE_HM_LUT_B = new Uint16Array(40 * 33);
const ROOK_LUT_OFF_W = new Uint16Array(40);
const ROOK_LUT_OFF_B = new Uint16Array(40);
const KNIGHT_LUT_OFF_W = new Uint16Array(40);
const KNIGHT_LUT_OFF_B = new Uint16Array(40);
const ROOK_HM_LUT = new Uint16Array(7 * 33 * 32);
const KNIGHT_HM_LUT = new Uint16Array(11 * 33 * 32);

const ROOK_STEP = new Int8Array([-5, 5, 1, -1]);
const ROOK_STEP_B = new Int8Array([5, -5, 1, -1]);
const ROOK_LEN = new Uint8Array(40 * 4);
const ROOK_LEN_B = new Uint8Array(40 * 4);
const KNIGHT_MID_SQ = new Int8Array(40 * 8);
const KNIGHT_JUMP_SQ = new Int8Array(40 * 8);
const KNIGHT_MID_SQ_W = new Int8Array(40 * 8);
const KNIGHT_JUMP_SQ_W = new Int8Array(40 * 8);

const ROOK_XY_WHITE = new Float64Array(40);
const ROOK_XY_BLACK = new Float64Array(40);
const KNIGHT_XY_WHITE = new Float64Array(40);
const KNIGHT_XY_BLACK = new Float64Array(40);
const PAWN_XY_WHITE = new Float64Array(40);
const PAWN_XY_BLACK = new Float64Array(40);
const KING_EG_HM_W = new Int16Array(40);
const KING_EG_HM_B = new Int16Array(40);
const KING_MG_HM_W = new Int16Array(40);
const KING_MG_HM_B = new Int16Array(40);
const KING_MG_RANK_HM_W = new Int16Array([-2000, -2000, -2000, -2000, -2000, -1300, -600, 0]);
const PASSED_PAWN_HM_W = new Int16Array([0, 2000, 1600, 1200, 900, 600, 400, 0]);
const PASSED_PAWN_HM_B = new Int16Array([0, 400, 600, 900, 1200, 1600, 2000, 0]);
const KING_EG_RANK_HM_W = new Int16Array([400, 600, 800, 800, 600, 400, 200, 0]);
const KING_EG_FILE_HM = new Int16Array([0, 200, 400, 200, 0]);

const _whiteMaxPawnY = new Int8Array(5);
const _blackMinPawnY = new Int8Array(5);
const _evalPieces = new Array(40);
const _pawnSqs = new Uint8Array(40);
let _lastPawnPromoQuiet = false;
const SQ_X = new Uint8Array(40);
const SQ_Y = new Uint8Array(40);
for (let sq = 0; sq < 40; sq++) {
  SQ_X[sq] = sq % 5;
  SQ_Y[sq] = (sq / 5) | 0;
}

const initialize = () => {
  PIECE_SCORES[PieceType.PAWN] = PAWN_SCORE;
  PIECE_SCORES[PieceType.KNIGHT] = KNIGHT_SCORE;
  PIECE_SCORES[PieceType.ROOK] = ROOK_SCORE;
  PIECE_SCORES[PieceType.KING] = KING_SCORE;

  for (let d = -WIN_ODDS_OFFSET; d <= WIN_ODDS_OFFSET; d++) {
    WIN_ODDS_LUT[d + WIN_ODDS_OFFSET] = computeWinOdds(d, 0);
  }

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 5; x++) {
      const idx = y * 5 + x;
      let horiz = 0;
      if (x === 2) {
        horiz = 0.25;
      } else if (x === 1 || x === 3) {
        horiz = 0.1;
      }

      ROOK_XY_WHITE[idx] = horiz + (y === 0 ? 0.25 : (y === 1 ? 0.5 : 0));
      ROOK_XY_BLACK[idx] = horiz + (y === 7 ? 0.25 : (y === 6 ? 0.5 : 0));

      KNIGHT_XY_WHITE[idx] = horiz + (y === 0 ? 0.1 : ((y === 1 || y === 3) ? 0.33 : (y === 2 ? 0.5 : 0)));
      KNIGHT_XY_BLACK[idx] = horiz + (y === 7 ? 0.1 : ((y === 6 || y === 4) ? 0.33 : (y === 5 ? 0.5 : 0)));

      PAWN_XY_WHITE[idx] = horiz + (
        y === 5 ? 0.1 : (y === 4 ? 0.2 : (y === 3 ? 0.25 : (y === 2 ? 0.33 : (y === 1 ? 0.5 : 0))))
      );
      PAWN_XY_BLACK[idx] = horiz + (
        y === 2 ? 0.1 : (y === 3 ? 0.2 : (y === 4 ? 0.25 : (y === 5 ? 0.33 : (y === 6 ? 0.5 : 0))))
      );
      const egHm = KING_EG_FILE_HM[x] + KING_EG_RANK_HM_W[y];
      KING_EG_HM_W[idx] = egHm;
      KING_EG_HM_B[(7 - y) * 5 + x] = egHm;
      const mgHm = KING_MG_RANK_HM_W[y];
      KING_MG_HM_W[idx] = mgHm;
      KING_MG_HM_B[(7 - y) * 5 + x] = mgHm;

      const rb = idx << 2;
      ROOK_LEN[rb] = y;
      ROOK_LEN[rb + 1] = 7 - y;
      ROOK_LEN[rb + 2] = 4 - x;
      ROOK_LEN[rb + 3] = x;
      ROOK_LEN_B[rb] = 7 - y;
      ROOK_LEN_B[rb + 1] = y;
      ROOK_LEN_B[rb + 2] = 4 - x;
      ROOK_LEN_B[rb + 3] = x;

      const kb = idx << 3;
      for (let d = 0; d < 8; d++) {
        const dx = KNIGHT_DX[d];
        const dy = KNIGHT_DY[d];
        const mx = x + dx;
        const my = y + dy;
        if (my < 0 || my >= 8 || mx < 0 || mx >= 5) {
          KNIGHT_MID_SQ[kb + d] = -1;
          KNIGHT_JUMP_SQ[kb + d] = -1;
        } else {
          KNIGHT_MID_SQ[kb + d] = my * 5 + mx;
          const jx = mx + dx;
          const jy = my + dy;
          KNIGHT_JUMP_SQ[kb + d] = (jy < 0 || jy >= 8 || jx < 0 || jx >= 5) ? -1 : (jy * 5 + jx);
        }
        const dyW = KNIGHT_DY_WHITE[d];
        const myW = y + dyW;
        if (myW < 0 || myW >= 8 || mx < 0 || mx >= 5) {
          KNIGHT_MID_SQ_W[kb + d] = -1;
          KNIGHT_JUMP_SQ_W[kb + d] = -1;
        } else {
          KNIGHT_MID_SQ_W[kb + d] = myW * 5 + mx;
          const jxW = mx + dx;
          const jyW = myW + dyW;
          KNIGHT_JUMP_SQ_W[kb + d] = (jyW < 0 || jyW >= 8 || jxW < 0 || jxW >= 5) ? -1 : (jyW * 5 + jxW);
        }
      }
    }
  }

  for (let i = 0; i < 33; i++) {
    const odds = WIN_ODDS_LUT[i];
    KING_HM_LUT[i] = (((1 + odds) * 1000) | 0) * 368;
    const base = i * 40;
    for (let sq = 0; sq < 40; sq++) {
      PAWN_BASE_HM_LUT_W[base + sq] = (((1 + odds + PAWN_XY_WHITE[sq]) * 1000) | 0) * 2;
      PAWN_BASE_HM_LUT_B[base + sq] = (((1 + odds + PAWN_XY_BLACK[sq]) * 1000) | 0) * 2;
    }
  }

  const rookXyVals = [];
  const rookXyMap = new Map();
  const knightXyVals = [];
  const knightXyMap = new Map();
  for (let sq = 0; sq < 40; sq++) {
    const rxyW = ROOK_XY_WHITE[sq];
    if (!rookXyMap.has(rxyW)) {
      rookXyMap.set(rxyW, rookXyVals.length);
      rookXyVals.push(rxyW);
    }
    ROOK_LUT_OFF_W[sq] = rookXyMap.get(rxyW) * (33 * 32);

    const kxyW = KNIGHT_XY_WHITE[sq];
    if (!knightXyMap.has(kxyW)) {
      knightXyMap.set(kxyW, knightXyVals.length);
      knightXyVals.push(kxyW);
    }
    KNIGHT_LUT_OFF_W[sq] = knightXyMap.get(kxyW) * (33 * 32);
  }
  for (let sq = 0; sq < 40; sq++) {
    ROOK_LUT_OFF_B[sq] = rookXyMap.get(ROOK_XY_BLACK[sq]) * (33 * 32);
    KNIGHT_LUT_OFF_B[sq] = knightXyMap.get(KNIGHT_XY_BLACK[sq]) * (33 * 32);
  }
  for (let id = 0; id < rookXyVals.length; id++) {
    const xy = rookXyVals[id];
    const idBase = id * (33 * 32);
    for (let i = 0; i < 33; i++) {
      const odds = WIN_ODDS_LUT[i];
      const pBase = idBase + (i << 5);
      for (let n = 0; n < 32; n++) {
        const posMult = ((n / 20.0) / 2.0) + xy;
        ROOK_HM_LUT[pBase + n] = (((1 + odds + posMult) * 1000) | 0) * 10;
      }
    }
  }
  for (let id = 0; id < knightXyVals.length; id++) {
    const xy = knightXyVals[id];
    const idBase = id * (33 * 32);
    for (let i = 0; i < 33; i++) {
      const odds = WIN_ODDS_LUT[i];
      const pBase = idBase + (i << 5);
      for (let n = 0; n < 32; n++) {
        const posMult = xy + ((n / 20.0) / 2.0);
        KNIGHT_HM_LUT[pBase + n] = (((1 + odds + posMult) * 1000) | 0) * 5;
      }
    }
  }
};

export const winOddsFast = (attackPower, defendPower) => {
  const diff = attackPower - defendPower;
  if (diff >= -WIN_ODDS_OFFSET && diff <= WIN_ODDS_OFFSET) {
    return WIN_ODDS_LUT[diff + WIN_ODDS_OFFSET];
  }
  return computeWinOdds(attackPower, defendPower);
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
const PROMO_ALLY_KNIGHT_IMM_BONUS = 1.5;
const PROMO_ALLY_KNIGHT_OFF_BONUS = 0.5;
const PROMO_NEG_POWER_BONUS = 0.5;
const PROMO_HIGH_POWER_STEP = 0.5;
const PROMO_FORK_IMM_BONUS = 1.0;
const PROMO_FORK_OFF_BONUS = 2.0;
const PROMO_FORK_IMM_HM = ((PROMO_FORK_IMM_BONUS * 1000) | 0) * 2;
const PROMO_FORK_OFF_HM = ((PROMO_FORK_OFF_BONUS * 1000) | 0) * 2;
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
  if (!passed) {
    return 0;
  }
  const y = pawn.y;
  if (y < 0 || y > 7) {
    return PASSED_PAWN_BONUS;
  }
  return (pawn.side === Side.WHITE ? PASSED_PAWN_HM_W[y] : PASSED_PAWN_HM_B[y]) / 2000;
};

const getPawnTacticalBonus = (rows, pawn, sideToMove) => {
  _lastPawnPromoQuiet = false;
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
  let bestAllyKnightBonus = 0;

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
        if (target !== null && target !== undefined) {
          if (target.side === side) {
            if (target.type === PieceType.PAWN) {
              canPromoQuiet = true;
            } else if (target.type === PieceType.KNIGHT && target.power < 2) {
              const baseKnightPromo = isOwnTurn ? PROMO_ALLY_KNIGHT_IMM_BONUS : PROMO_ALLY_KNIGHT_OFF_BONUS;
              const knightBonus = target.power <= 0 ? baseKnightPromo : baseKnightPromo * 0.5;
              if (knightBonus > bestAllyKnightBonus) {
                bestAllyKnightBonus = knightBonus;
              }
            }
          } else {
            let odds;
            if (target.type === PieceType.PAWN) {
              odds = 1.0;
            } else if (target.type === PieceType.KING) {
              odds = winOddsFast(0, target.power);
            } else {
              odds = winOddsFast(power, target.power);
            }
            if (odds > bestPromoAttackOdds) {
              bestPromoAttackOdds = odds;
            }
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
    _lastPawnPromoQuiet = true;
    if (power < 0) {
      bonus = basePromo + PROMO_NEG_POWER_BONUS;
    } else if (power >= 2) {
      const discount = Math.min(power - 1, 3) * PROMO_HIGH_POWER_STEP;
      bonus = Math.max(0.5, basePromo - discount);
    } else {
      bonus = basePromo;
    }
  } else {
    if (bestPromoAttackOdds > 0) {
      bonus = basePromo * bestPromoAttackOdds;
      if (power < 0) {
        bonus += PROMO_NEG_POWER_BONUS * bestPromoAttackOdds;
      }
    }
    if (bestAllyKnightBonus > bonus) {
      bonus = bestAllyKnightBonus;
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
            actions.push({
              src: [x, y],
              dst: [nx, ny1],
              type: ny1 === promoY ? MoveType.PROMOTION : MoveType.SACRIFICE
            });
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

const genPackedActionsStd8x5 = (board, rows, side, outMoves) => {
  const isWhite = side === Side.WHITE;
  const rookDy = isWhite ? ROOK_DY : ROOK_DY_BLACK;
  const knightDy = isWhite ? KNIGHT_DY_WHITE : KNIGHT_DY;
  const dirY = isWhite ? -1 : 1;
  const promoY = isWhite ? 0 : 7;
  const ep = board.enPassant;
  let count = 0;

  for (let y = 0; y < 8; y++) {
    const row = rows[y];
    for (let x = 0; x < 5; x++) {
      const piece = row[x];
      if (piece === null || piece === undefined || piece.side !== side) {
        continue;
      }
      const pType = piece.type;
      const srcShift = (y * 5 + x) << 6;

      if (pType === PieceType.ROOK) {
        for (let d = 0; d < 4; d++) {
          const dx = ROOK_DX[d];
          const dy = rookDy[d];
          let nx = x + dx;
          let ny = y + dy;
          while (ny >= 0 && ny < 8 && nx >= 0 && nx < 5) {
            const target = rows[ny][nx];
            if (target === null || target === undefined) {
              outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | (ny * 5 + nx);
            } else {
              if (target.side !== side) {
                outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | (ny * 5 + nx);
              } else if (target.type !== PieceType.KING) {
                outMoves[count++] = (MOVE_TYPE_CODE.SACRIFICE << 12) | srcShift | (ny * 5 + nx);
              }
              break;
            }
            nx += dx;
            ny += dy;
          }
        }
      } else if (pType === PieceType.KNIGHT) {
        let jumpMask = 0;
        for (let d = 0; d < 8; d++) {
          const mx = x + KNIGHT_DX[d];
          const my = y + knightDy[d];
          if (my < 0 || my >= 8 || mx < 0 || mx >= 5) {
            continue;
          }
          const mid = rows[my][mx];
          if (mid === null || mid === undefined) {
            outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | (my * 5 + mx);
          } else {
            jumpMask |= (1 << d);
          }
        }
        if (jumpMask !== 0) {
          for (let d = 0; d < 8; d++) {
            if ((jumpMask & (1 << d)) === 0) {
              continue;
            }
            const jx = x + KNIGHT_DX[d] * 2;
            const jy = y + knightDy[d] * 2;
            if (jy < 0 || jy >= 8 || jx < 0 || jx >= 5) {
              continue;
            }
            const target = rows[jy][jx];
            if (target === null || target === undefined) {
              outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | (jy * 5 + jx);
            } else if (target.side !== side) {
              outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | (jy * 5 + jx);
            } else if (target.type !== PieceType.KING) {
              outMoves[count++] = (MOVE_TYPE_CODE.SACRIFICE << 12) | srcShift | (jy * 5 + jx);
            }
          }
        }
      } else if (pType === PieceType.PAWN) {
        const ny1 = y + dirY;
        if (ny1 < 0 || ny1 >= 8) {
          continue;
        }
        const row1 = rows[ny1];
        if (row1[x] === null || row1[x] === undefined) {
          const tc1 = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.MOVE;
          outMoves[count++] = (tc1 << 12) | srcShift | (ny1 * 5 + x);
          const ny2 = ny1 + dirY;
          if (ny2 >= 0 && ny2 < 8 && (rows[ny2][x] === null || rows[ny2][x] === undefined)) {
            const tc2 = ny2 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.MOVE;
            outMoves[count++] = (tc2 << 12) | srcShift | (ny2 * 5 + x);
          }
        }
        for (let dx = -1; dx <= 1; dx += 2) {
          const nx = x + dx;
          if (nx < 0 || nx >= 5) {
            continue;
          }
          const target = row1[nx];
          if (target !== null && target !== undefined) {
            if (target.side === side) {
              if (target.type !== PieceType.KING) {
                const tc = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.SACRIFICE;
                outMoves[count++] = (tc << 12) | srcShift | (ny1 * 5 + nx);
              }
            } else {
              const tc = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION_ATTACK : MOVE_TYPE_CODE.ATTACK;
              outMoves[count++] = (tc << 12) | srcShift | (ny1 * 5 + nx);
            }
          } else if (ep !== null && ep !== undefined &&
                     ep.side !== side && ep.x === nx && ep.y === y) {
            outMoves[count++] = (MOVE_TYPE_CODE.EN_PASSANT_ATTACK << 12) | srcShift | (ny1 * 5 + nx);
          }
        }
      } else {
        // King
        for (let d = 0; d < 8; d++) {
          const nx = x + KNIGHT_DX[d];
          const ny = y + knightDy[d];
          if (ny < 0 || ny >= 8 || nx < 0 || nx >= 5) {
            continue;
          }
          const target = rows[ny][nx];
          if (target === null || target === undefined) {
            outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | (ny * 5 + nx);
          } else if (target.side !== side) {
            outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | (ny * 5 + nx);
          }
        }
        if (piece.canCastle) {
          const qx = x - 2;
          if (qx >= 0 && (row[x - 1] === null || row[x - 1] === undefined)) {
            const rook = row[qx];
            if (rook !== null && rook !== undefined &&
                rook.type === PieceType.ROOK && rook.side === side && rook.canCastle) {
              outMoves[count++] = (MOVE_TYPE_CODE.CASTLE << 12) | srcShift | (y * 5 + qx);
            }
          }
          const kx = x + 2;
          if (kx < 5 && (row[x + 1] === null || row[x + 1] === undefined)) {
            const rook = row[kx];
            if (rook !== null && rook !== undefined &&
                rook.type === PieceType.ROOK && rook.side === side && rook.canCastle) {
              outMoves[count++] = (MOVE_TYPE_CODE.CASTLE << 12) | srcShift | (y * 5 + kx);
            }
          }
        }
      }
    }
  }
  return count;
};

/**
 * Zero-object packed Int32 move generator over MutableSearchBoard._codes/_castles.
 * Exact unsorted order parity with genPackedActionsStd8x5.
 */
export const genPackedActionsMutable = (board, side, outMoves) => {
  const codes = board._codes;
  const castles = board._castles;
  const isWhite = side === Side.WHITE;
  const sideBit = isWhite ? 0 : 8;
  const dirSq = isWhite ? -5 : 5;
  const promoY = isWhite ? 0 : 7;
  const rookSteps = isWhite ? ROOK_STEP : ROOK_STEP_B;
  const rookLens = isWhite ? ROOK_LEN : ROOK_LEN_B;
  const kMid = isWhite ? KNIGHT_MID_SQ_W : KNIGHT_MID_SQ;
  const kJump = isWhite ? KNIGHT_JUMP_SQ_W : KNIGHT_JUMP_SQ;
  const ep = board.enPassant;
  const hasEp = ep !== null && ep !== undefined && ep.side !== side;
  const epX = hasEp ? ep.x : -1;
  const epY = hasEp ? ep.y : -1;
  let count = 0;

  for (let sq = 0; sq < 40; sq++) {
    const code = codes[sq];
    if (code === 0 || (code & 8) !== sideBit) {
      continue;
    }
    const pType = code & 7;
    const srcShift = sq << 6;

    if (pType === 3) {
      const rb = sq << 2;
      for (let d = 0; d < 4; d++) {
        const len = rookLens[rb + d];
        if (len === 0) continue;
        const step = rookSteps[d];
        let tSq = sq;
        for (let s = 0; s < len; s++) {
          tSq += step;
          const tc = codes[tSq];
          if (tc === 0) {
            outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | tSq;
          } else {
            if ((tc & 8) !== sideBit) {
              outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | tSq;
            } else if ((tc & 7) !== 4) {
              outMoves[count++] = (MOVE_TYPE_CODE.SACRIFICE << 12) | srcShift | tSq;
            }
            break;
          }
        }
      }
    } else if (pType === 2) {
      const kb = sq << 3;
      let jumpMask = 0;
      for (let d = 0; d < 8; d++) {
        const mSq = kMid[kb + d];
        if (mSq < 0) continue;
        if (codes[mSq] === 0) {
          outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | mSq;
        } else {
          jumpMask |= (1 << d);
        }
      }
      if (jumpMask !== 0) {
        for (let d = 0; d < 8; d++) {
          if ((jumpMask & (1 << d)) === 0) continue;
          const jSq = kJump[kb + d];
          if (jSq < 0) continue;
          const tc = codes[jSq];
          if (tc === 0) {
            outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | jSq;
          } else if ((tc & 8) !== sideBit) {
            outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | jSq;
          } else if ((tc & 7) !== 4) {
            outMoves[count++] = (MOVE_TYPE_CODE.SACRIFICE << 12) | srcShift | jSq;
          }
        }
      }
    } else if (pType === 1) {
      const y = SQ_Y[sq];
      const ny1 = isWhite ? y - 1 : y + 1;
      if (ny1 < 0 || ny1 >= 8) continue;
      const fSq = sq + dirSq;
      if (codes[fSq] === 0) {
        const tc1 = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.MOVE;
        outMoves[count++] = (tc1 << 12) | srcShift | fSq;
        const fSq2 = fSq + dirSq;
        if (fSq2 >= 0 && fSq2 < 40 && codes[fSq2] === 0) {
          const ny2 = isWhite ? ny1 - 1 : ny1 + 1;
          const tc2 = ny2 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.MOVE;
          outMoves[count++] = (tc2 << 12) | srcShift | fSq2;
        }
      }
      const x = SQ_X[sq];
      if (x > 0) {
        const dSq = fSq - 1;
        const tc = codes[dSq];
        if (tc !== 0) {
          if ((tc & 8) === sideBit) {
            if ((tc & 7) !== 4) {
              const mt = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.SACRIFICE;
              outMoves[count++] = (mt << 12) | srcShift | dSq;
            }
          } else {
            const mt = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION_ATTACK : MOVE_TYPE_CODE.ATTACK;
            outMoves[count++] = (mt << 12) | srcShift | dSq;
          }
        } else if (hasEp && epX === x - 1 && epY === y) {
          outMoves[count++] = (MOVE_TYPE_CODE.EN_PASSANT_ATTACK << 12) | srcShift | dSq;
        }
      }
      if (x < 4) {
        const dSq = fSq + 1;
        const tc = codes[dSq];
        if (tc !== 0) {
          if ((tc & 8) === sideBit) {
            if ((tc & 7) !== 4) {
              const mt = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.SACRIFICE;
              outMoves[count++] = (mt << 12) | srcShift | dSq;
            }
          } else {
            const mt = ny1 === promoY ? MOVE_TYPE_CODE.PROMOTION_ATTACK : MOVE_TYPE_CODE.ATTACK;
            outMoves[count++] = (mt << 12) | srcShift | dSq;
          }
        } else if (hasEp && epX === x + 1 && epY === y) {
          outMoves[count++] = (MOVE_TYPE_CODE.EN_PASSANT_ATTACK << 12) | srcShift | dSq;
        }
      }
    } else {
      const kb = sq << 3;
      for (let d = 0; d < 8; d++) {
        const tSq = kMid[kb + d];
        if (tSq < 0) continue;
        const tc = codes[tSq];
        if (tc === 0) {
          outMoves[count++] = (MOVE_TYPE_CODE.MOVE << 12) | srcShift | tSq;
        } else if ((tc & 8) !== sideBit) {
          outMoves[count++] = (MOVE_TYPE_CODE.ATTACK << 12) | srcShift | tSq;
        }
      }
      if (castles[sq] !== 0) {
        const x = SQ_X[sq];
        if (x >= 2 && codes[sq - 1] === 0) {
          const rSq = sq - 2;
          const rc = codes[rSq];
          if ((rc & 7) === 3 && (rc & 8) === sideBit && castles[rSq] !== 0) {
            outMoves[count++] = (MOVE_TYPE_CODE.CASTLE << 12) | srcShift | rSq;
          }
        }
        if (x <= 2 && codes[sq + 1] === 0) {
          const rSq = sq + 2;
          const rc = codes[rSq];
          if ((rc & 7) === 3 && (rc & 8) === sideBit && castles[rSq] !== 0) {
            outMoves[count++] = (MOVE_TYPE_CODE.CASTLE << 12) | srcShift | rSq;
          }
        }
      }
    }
  }
  return count;
};

export const genPackedActions = (board, side, outMoves) => {
  if (board._isMutable === true) {
    return genPackedActionsMutable(board, side, outMoves);
  }
  const rows = board.getRows();
  if (board._isFastBoard === true || isStd8x5Board(rows)) {
    return genPackedActionsStd8x5(board, rows, side, outMoves);
  }
  const actions = genActions(board, side);
  let count = 0;
  for (let i = 0; i < actions.length; i++) {
    const packed = packAction(actions[i]);
    if (packed !== NO_PACKED_MOVE) {
      outMoves[count++] = packed;
    }
  }
  return count;
};

const roundToMillisFast = (n) => ((n >= -2000000 && n <= 2000000) ? (((n * 1000) | 0) / 1000) : (Math.trunc(n * 1000) / 1000));

/**
 * Fused single-pass Int32 half-millis flat typed-array evaluator for MutableSearchBoard (8x5).
 * Exact half-millis mathematical evaluation (0.0005-pt units) with L1d-resident Uint16Array LUTs
 * for Rook/Knight/Pawn base scores and Int32Array LUT for King (codes: 1=P,2=N,3=R,4=K; bit 3 = BLACK).
 */
export const evaluateMutable = (board, side) => {
  const codes = board._codes;
  const powers = board._powers;
  const stmBlack = board._stmBit === 1;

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

  let pawnCount = 0;
  let majorMinorCount = 0;
  let wNonKing = 0;
  let bNonKing = 0;
  let matDiff = 0;
  let wKingEgHm = 0;
  let bKingEgHm = 0;
  let wKingMgHm = 0;
  let bKingMgHm = 0;
  let wKingSq = -1;
  let bKingSq = -1;
  let wKingPow = 0;
  let bKingPow = 0;
  let wKingAtk = 0;
  let bKingAtk = 0;
  let totalHm = 0;

  // Pass 1: score King, Rook, Knight immediately in Int32 half-millis; defer only Pawns.
  for (let sq = 0; sq < 40; sq++) {
    const code = codes[sq];
    if (code === 0) {
      continue;
    }
    const pType = code & 7;
    const pSideBit = code & 8;
    const isWhite = pSideBit === 0;

    if (pType === 1) {
      _pawnSqs[pawnCount++] = sq;
      const y = SQ_Y[sq];
      const x = SQ_X[sq];
      if (isWhite) {
        wNonKing++;
        matDiff += 1;
        if (y > _whiteMaxPawnY[x]) _whiteMaxPawnY[x] = y;
      } else {
        bNonKing++;
        matDiff -= 1;
        if (y < _blackMinPawnY[x]) _blackMinPawnY[x] = y;
      }
      continue;
    }

    const power = powers[sq];
    let phm;

    if (pType === 3) {
      majorMinorCount++;
      if (isWhite) { wNonKing++; matDiff += 5; } else { bNonKing++; matDiff -= 5; }
      let actionsCount = 0;
      let usefulAttackCount = 0;
      const rb = sq << 2;
      for (let d = 0; d < 4; d++) {
        const len = ROOK_LEN[rb + d];
        const step = ROOK_STEP[d];
        let tSq = sq;
        for (let k = 0; k < len; k++) {
          tSq += step;
          const tc = codes[tSq];
          if (tc === 0) {
            actionsCount++;
          } else {
            if ((tc & 8) !== pSideBit) {
              actionsCount++;
              const tt = tc & 7;
              if (tt === 4) {
                usefulAttackCount += 4;
                if (isWhite) wKingAtk++;
                else bKingAtk++;
              } else {
                const tp = powers[tSq];
                if (tp < power) {
                  usefulAttackCount += tt === 3 ? (power - tp) * 2 : (tt === 2 ? power - tp : 0);
                }
              }
            } else if ((tc & 7) !== 4) {
              actionsCount++;
            }
            break;
          }
        }
      }

      const n = actionsCount + usefulAttackCount;
      if (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET && n < 32) {
        phm = ROOK_HM_LUT[(isWhite ? ROOK_LUT_OFF_W[sq] : ROOK_LUT_OFF_B[sq]) + ((power + WIN_ODDS_OFFSET) << 5) + n];
      } else {
        const posMult = (n / 20.0) / 2.0 + (isWhite ? ROOK_XY_WHITE[sq] : ROOK_XY_BLACK[sq]);
        const odds = (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET)
          ? WIN_ODDS_LUT[power + WIN_ODDS_OFFSET]
          : computeWinOdds(power, 0);
        phm = (((1 + odds + posMult) * 1000) | 0) * 10;
      }
    } else if (pType === 2) {
      majorMinorCount++;
      if (isWhite) { wNonKing++; matDiff += 3; } else { bNonKing++; matDiff -= 3; }
      let moveCount = 0;
      let usefulAttackCount = 0;
      const kb = sq << 3;
      for (let d = 0; d < 8; d++) {
        const mSq = KNIGHT_MID_SQ[kb + d];
        if (mSq < 0) {
          continue;
        }
        if (codes[mSq] === 0) {
          moveCount++;
          continue;
        }
        const jSq = KNIGHT_JUMP_SQ[kb + d];
        if (jSq < 0) {
          continue;
        }
        const tc = codes[jSq];
        if (tc === 0) {
          moveCount++;
        } else if ((tc & 8) !== pSideBit) {
          moveCount++;
          const tt = tc & 7;
          if (tt === 3) {
            const diff = power - powers[jSq];
            usefulAttackCount += 2 + (diff > 0 ? diff * 3 : 0);
          } else if (tt === 4) {
            usefulAttackCount += 4;
            if (isWhite) wKingAtk++;
            else bKingAtk++;
          } else {
            const tp = powers[jSq];
            if (tp < power) {
              usefulAttackCount += tt === 2 ? (power - tp) * 2 : (power - tp);
            }
          }
        } else if ((tc & 7) !== 4) {
          moveCount++;
        }
      }

      const n = moveCount + usefulAttackCount;
      if (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET && n < 32) {
        phm = KNIGHT_HM_LUT[(isWhite ? KNIGHT_LUT_OFF_W[sq] : KNIGHT_LUT_OFF_B[sq]) + ((power + WIN_ODDS_OFFSET) << 5) + n];
      } else {
        const posMult = (isWhite ? KNIGHT_XY_WHITE[sq] : KNIGHT_XY_BLACK[sq]) + (n / 20.0) / 2.0;
        const odds = (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET)
          ? WIN_ODDS_LUT[power + WIN_ODDS_OFFSET]
          : computeWinOdds(power, 0);
        phm = (((1 + odds + posMult) * 1000) | 0) * 5;
      }
    } else {
      phm = (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET)
        ? KING_HM_LUT[power + WIN_ODDS_OFFSET]
        : (((1 + computeWinOdds(power, 0)) * 1000) | 0) * 368;
      if (isWhite) {
        wKingSq = sq;
        wKingPow = power;
        wKingEgHm += KING_EG_HM_W[sq];
        wKingMgHm += KING_MG_HM_W[sq];
      } else {
        bKingSq = sq;
        bKingPow = power;
        bKingEgHm += KING_EG_HM_B[sq];
        bKingMgHm += KING_MG_HM_B[sq];
      }
    }

    totalHm += isWhite ? phm : -phm;
  }

  // Pass 2: score deferred Pawns only (now that _whiteMaxPawnY/_blackMinPawnY are complete).
  let wPromoThreats = 0;
  let bPromoThreats = 0;
  for (let i = 0; i < pawnCount; i++) {
    const sq = _pawnSqs[i];
    const code = codes[sq];
    const pSideBit = code & 8;
    const isWhite = pSideBit === 0;
    const power = powers[sq];
    const x = SQ_X[sq];
    const y = SQ_Y[sq];

    let passed = false;
    if (isWhite) {
      if (y > 0) {
        passed = _blackMinPawnY[x] >= y &&
          (x === 0 || _blackMinPawnY[x - 1] >= y) &&
          (x === 4 || _blackMinPawnY[x + 1] >= y);
      }
    } else if (y < 7) {
      passed = _whiteMaxPawnY[x] <= y &&
        (x === 0 || _whiteMaxPawnY[x - 1] <= y) &&
        (x === 4 || _whiteMaxPawnY[x + 1] <= y);
    }

    let tacticalBonus = 0;
    if (y !== (isWhite ? 0 : 7)) {
      const dirSq = isWhite ? -5 : 5;
      const frontSq = sq + dirSq;
      if (isWhite) {
        if (bKingSq >= 0 && ((x > 0 && frontSq - 1 === bKingSq) || (x < 4 && frontSq + 1 === bKingSq))) {
          wKingAtk++;
        }
      } else if (wKingSq >= 0 && ((x > 0 && frontSq - 1 === wKingSq) || (x < 4 && frontSq + 1 === wKingSq))) {
        bKingAtk++;
      }
      const fc = codes[frontSq];
      const oneStepY = isWhite ? 1 : 6;
      const twoStepY = isWhite ? 2 : 5;
      if (y === oneStepY || y === twoStepY || fc !== 0) {
        const isOwnTurn = isWhite ? !stmBlack : stmBlack;
        const basePromo = isOwnTurn ? PROMO_THREAT_IMM_BONUS : PROMO_THREAT_OFF_BONUS;
        let canPromoQuiet = false;
        let bestPromoAttackOdds = 0;
        let bestAllyKnightBonus = 0;

        if (y === oneStepY) {
          if (fc === 0) {
            canPromoQuiet = true;
          } else {
            for (let dx = -1; dx <= 1; dx += 2) {
              const nx = x + dx;
              if (nx < 0 || nx >= 5) continue;
              const dSq = frontSq + dx;
              const tc = codes[dSq];
              if (tc !== 0) {
                if ((tc & 8) === pSideBit) {
                  const tt = tc & 7;
                  if (tt === 1) {
                    canPromoQuiet = true;
                  } else if (tt === 2) {
                    const kp = powers[dSq];
                    if (kp < 2) {
                      const baseKnightPromo = isOwnTurn ? PROMO_ALLY_KNIGHT_IMM_BONUS : PROMO_ALLY_KNIGHT_OFF_BONUS;
                      const knightBonus = kp <= 0 ? baseKnightPromo : baseKnightPromo * 0.5;
                      if (knightBonus > bestAllyKnightBonus) {
                        bestAllyKnightBonus = knightBonus;
                      }
                    }
                  }
                } else {
                  const tt = tc & 7;
                  let odds;
                  if (tt === 1) {
                    odds = 1.0;
                  } else {
                    const diff = (tt === 4 ? 0 : power) - powers[dSq];
                    odds = (diff >= -WIN_ODDS_OFFSET && diff <= WIN_ODDS_OFFSET)
                      ? WIN_ODDS_LUT[diff + WIN_ODDS_OFFSET]
                      : computeWinOdds(tt === 4 ? 0 : power, powers[dSq]);
                  }
                  if (odds > bestPromoAttackOdds) bestPromoAttackOdds = odds;
                }
              }
            }
          }
        } else if (y === twoStepY && fc === 0 && codes[frontSq + dirSq] === 0) {
          canPromoQuiet = true;
        }

        if (canPromoQuiet) {
          if (isWhite) {
            wPromoThreats++;
          } else {
            bPromoThreats++;
          }
          if (power < 0) {
            tacticalBonus = basePromo + PROMO_NEG_POWER_BONUS;
          } else if (power >= 2) {
            const discount = (power - 1 < 3 ? power - 1 : 3) * PROMO_HIGH_POWER_STEP;
            tacticalBonus = basePromo - discount;
            if (tacticalBonus < 0.5) tacticalBonus = 0.5;
          } else {
            tacticalBonus = basePromo;
          }
        } else {
          if (bestPromoAttackOdds > 0) {
            tacticalBonus = basePromo * bestPromoAttackOdds;
            if (power < 0) {
              tacticalBonus += PROMO_NEG_POWER_BONUS * bestPromoAttackOdds;
            }
          }
          if (bestAllyKnightBonus > tacticalBonus) {
            tacticalBonus = bestAllyKnightBonus;
          }
        }

        if (fc !== 0) {
          const hasDiagEnemy =
            (x > 0 && codes[frontSq - 1] !== 0 && (codes[frontSq - 1] & 8) !== pSideBit) ||
            (x < 4 && codes[frontSq + 1] !== 0 && (codes[frontSq + 1] & 8) !== pSideBit);
          if (!hasDiagEnemy) {
            tacticalBonus += BLOCKED_PAWN_PENALTY;
          }
        }
      }
    }

    let phm;
    if (!passed && tacticalBonus === 0 && power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET) {
      phm = isWhite
        ? PAWN_BASE_HM_LUT_W[(power + WIN_ODDS_OFFSET) * 40 + sq]
        : PAWN_BASE_HM_LUT_B[(power + WIN_ODDS_OFFSET) * 40 + sq];
    } else {
      const xyMult = isWhite ? PAWN_XY_WHITE[sq] : PAWN_XY_BLACK[sq];
      const rawPassed = passed ? (isWhite ? PASSED_PAWN_HM_W[y] : PASSED_PAWN_HM_B[y]) : 0;
      const passedBonus = (rawPassed && tacticalBonus === BLOCKED_PAWN_PENALTY ? (rawPassed >> 1) : rawPassed) / 2000;
      const posMult = xyMult + passedBonus + tacticalBonus;
      const odds = (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET)
        ? WIN_ODDS_LUT[power + WIN_ODDS_OFFSET]
        : computeWinOdds(power, 0);
      phm = (((1 + odds + posMult) * 1000) | 0) * 2;
    }

    totalHm += isWhite ? phm : -phm;
  }

  if (wPromoThreats >= 2) {
    totalHm += stmBlack ? PROMO_FORK_OFF_HM : PROMO_FORK_IMM_HM;
  }
  if (bPromoThreats >= 2) {
    totalHm -= stmBlack ? PROMO_FORK_IMM_HM : PROMO_FORK_OFF_HM;
  }
  if (majorMinorCount <= 2) {
    totalHm += wKingEgHm - bKingEgHm;
  } else {
    totalHm += wKingMgHm - bKingMgHm;
  }
  if (wKingAtk >= 2) {
    totalHm += stmBlack ? 2000 : 5000;
  } else if (wKingAtk === 1 && bKingPow < 0 && !stmBlack) {
    totalHm += 2000;
  }
  if (bKingAtk >= 2) {
    totalHm -= stmBlack ? 5000 : 2000;
  } else if (bKingAtk === 1 && wKingPow < 0 && stmBlack) {
    totalHm -= 2000;
  }
  if (wNonKing > 0 && bNonKing > 0 && majorMinorCount < 6) {
    if (matDiff >= 4) {
      totalHm += (6 - majorMinorCount) * 400;
    } else if (matDiff <= -4) {
      totalHm -= (6 - majorMinorCount) * 400;
    }
  }

  const hm = side === Side.BLACK ? -totalHm : totalHm;
  return ((hm < 0 ? hm + 1 : hm) >> 1) / 1000;
};

const evaluateStd8x5 = (rows, side, sideToMove) => {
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

  let pieceCount = 0;
  let wKingSq = -1;
  let bKingSq = -1;
  let wKingPow = 0;
  let bKingPow = 0;
  let wNonKing = 0;
  let bNonKing = 0;
  let matDiff = 0;
  for (let r = 0; r < 8; r++) {
    const row = rows[r];
    for (let c = 0; c < 5; c++) {
      const piece = row[c];
      if (piece !== null && piece !== undefined) {
        _evalPieces[pieceCount++] = piece;
        if (piece.type === PieceType.PAWN) {
          if (piece.side === Side.WHITE) {
            wNonKing++;
            matDiff += 1;
            if (r > _whiteMaxPawnY[c]) {
              _whiteMaxPawnY[c] = r;
            }
          } else {
            bNonKing++;
            matDiff -= 1;
            if (r < _blackMinPawnY[c]) {
              _blackMinPawnY[c] = r;
            }
          }
        } else if (piece.type === PieceType.KING) {
          if (piece.side === Side.WHITE) {
            wKingSq = r * 5 + c;
            wKingPow = piece.power;
          } else {
            bKingSq = r * 5 + c;
            bKingPow = piece.power;
          }
        } else if (piece.type === PieceType.ROOK) {
          if (piece.side === Side.WHITE) { wNonKing++; matDiff += 5; } else { bNonKing++; matDiff -= 5; }
        } else if (piece.type === PieceType.KNIGHT) {
          if (piece.side === Side.WHITE) { wNonKing++; matDiff += 3; } else { bNonKing++; matDiff -= 3; }
        }
      }
    }
  }

  let boardValue = 0;
  let wPromoThreats = 0;
  let bPromoThreats = 0;
  let majorMinorCount = 0;
  let wKingEgHm = 0;
  let bKingEgHm = 0;
  let wKingMgHm = 0;
  let bKingMgHm = 0;
  let wKingAtk = 0;
  let bKingAtk = 0;
  for (let i = 0; i < pieceCount; i++) {
    const piece = _evalPieces[i];
    const pSide = piece.side;
    const pType = piece.type;
    const x = piece.x;
    const y = piece.y;
    const power = piece.power;
    const isWhite = pSide === Side.WHITE;

    let pieceValue;
    let posMult;

    if (pType === PieceType.KING) {
      pieceValue = KING_SCORE;
      posMult = 0;
      if (isWhite) {
        wKingSq = y * 5 + x;
        wKingPow = power;
        wKingEgHm += KING_EG_HM_W[wKingSq];
        wKingMgHm += KING_MG_HM_W[wKingSq];
      } else {
        bKingSq = y * 5 + x;
        bKingPow = power;
        bKingEgHm += KING_EG_HM_B[bKingSq];
        bKingMgHm += KING_MG_HM_B[bKingSq];
      }
    } else if (pType === PieceType.ROOK) {
      majorMinorCount++;
      pieceValue = ROOK_SCORE;
      let actionsCount = 0;
      let usefulAttackCount = 0;

      for (let d = 0; d < 4; d++) {
        const dx = ROOK_DX[d];
        const dy = ROOK_DY[d];
        let nx = x + dx;
        let ny = y + dy;
        while (ny >= 0 && ny < 8 && nx >= 0 && nx < 5) {
          const target = rows[ny][nx];
          if (target === null || target === undefined) {
            actionsCount += 1;
          } else {
            if (target.side !== pSide) {
              actionsCount += 1;
              if (target.type === PieceType.KING) {
                usefulAttackCount += 4;
                if (isWhite) wKingAtk++;
                else bKingAtk++;
              } else if (target.type === PieceType.ROOK && target.power < power) {
                usefulAttackCount += (power - target.power) * 2;
              } else if (target.type === PieceType.KNIGHT && target.power < power) {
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

      const movMult = ((actionsCount + usefulAttackCount) / 20.0) / 2.0;
      const xyIdx = y * 5 + x;
      posMult = movMult + (isWhite ? ROOK_XY_WHITE[xyIdx] : ROOK_XY_BLACK[xyIdx]);
    } else if (pType === PieceType.KNIGHT) {
      majorMinorCount++;
      pieceValue = KNIGHT_SCORE;
      let moveCount = 0;
      let usefulAttackCount = 0;

      for (let d = 0; d < 8; d++) {
        const dx = KNIGHT_DX[d];
        const dy = KNIGHT_DY[d];
        const mx = x + dx;
        const my = y + dy;
        if (my < 0 || my >= 8 || mx < 0 || mx >= 5) {
          continue;
        }
        const mid = rows[my][mx];
        if (mid === null || mid === undefined) {
          moveCount++;
          continue;
        }
        const jx = mx + dx;
        const jy = my + dy;
        if (jy < 0 || jy >= 8 || jx < 0 || jx >= 5) {
          continue;
        }
        const target = rows[jy][jx];
        if (target === null || target === undefined) {
          moveCount++;
        } else if (target.side !== pSide) {
          moveCount++;
          if (target.type === PieceType.ROOK) {
            usefulAttackCount += 2 + (Math.max(0, power - target.power) * 3);
          } else if (target.type === PieceType.KING) {
            usefulAttackCount += 4;
            if (isWhite) wKingAtk++;
            else bKingAtk++;
          } else if (target.type === PieceType.KNIGHT && target.power < power) {
            usefulAttackCount += (power - target.power) * 2;
          } else if (target.type === PieceType.PAWN && target.power < power) {
            usefulAttackCount += power - target.power;
          }
        } else if (target.type !== PieceType.KING) {
          moveCount++;
        }
      }

      const movMult = ((moveCount + usefulAttackCount) / 20.0) / 2.0;
      const xyIdx = y * 5 + x;
      posMult = (isWhite ? KNIGHT_XY_WHITE[xyIdx] : KNIGHT_XY_BLACK[xyIdx]) + movMult;
    } else {
      pieceValue = PAWN_SCORE;
      const xyIdx = y * 5 + x;
      const xyMult = isWhite ? PAWN_XY_WHITE[xyIdx] : PAWN_XY_BLACK[xyIdx];
      const rawPassed = isPassedPawnFast(x, y, pSide)
        ? (isWhite ? PASSED_PAWN_HM_W[y] : PASSED_PAWN_HM_B[y])
        : 0;
      const promoY = isWhite ? 0 : 7;
      let tacticalBonus = 0;
      if (y !== promoY) {
        const frontY = isWhite ? y - 1 : y + 1;
        const frontSq = frontY * 5 + x;
        if (isWhite) {
          if (bKingSq >= 0 && ((x > 0 && frontSq - 1 === bKingSq) || (x < 4 && frontSq + 1 === bKingSq))) {
            wKingAtk++;
          }
        } else if (wKingSq >= 0 && ((x > 0 && frontSq - 1 === wKingSq) || (x < 4 && frontSq + 1 === wKingSq))) {
          bKingAtk++;
        }
        const fp = rows[frontY][x];
        if (y === (isWhite ? 1 : 6) || y === (isWhite ? 2 : 5) ||
            (fp !== null && fp !== undefined)) {
          tacticalBonus = getPawnTacticalBonus(rows, piece, sideToMove);
          if (_lastPawnPromoQuiet) {
            if (isWhite) {
              wPromoThreats++;
            } else {
              bPromoThreats++;
            }
          }
        }
      }
      const passedBonus = (rawPassed && tacticalBonus === BLOCKED_PAWN_PENALTY ? (rawPassed >> 1) : rawPassed) / 2000;
      posMult = xyMult + passedBonus + tacticalBonus;
    }

    const odds = (power >= -WIN_ODDS_OFFSET && power <= WIN_ODDS_OFFSET)
      ? WIN_ODDS_LUT[power + WIN_ODDS_OFFSET]
      : computeWinOdds(power, 0);
    const pieceScore = pieceValue * roundToMillisFast(1 + odds + posMult);
    if (pSide === side) {
      boardValue += pieceScore;
    } else {
      boardValue -= pieceScore;
    }
  }

  const stmBlack = sideToMove === Side.BLACK;
  const wFork = wPromoThreats >= 2 ? (stmBlack ? PROMO_FORK_OFF_BONUS : PROMO_FORK_IMM_BONUS) : 0;
  const bFork = bPromoThreats >= 2 ? (stmBlack ? PROMO_FORK_IMM_BONUS : PROMO_FORK_OFF_BONUS) : 0;
  const wBat = wKingAtk >= 2
    ? (stmBlack ? 1.0 : 2.5)
    : (wKingAtk === 1 && bKingPow < 0 && !stmBlack ? 1.0 : 0);
  const bBat = bKingAtk >= 2
    ? (stmBlack ? 2.5 : 1.0)
    : (bKingAtk === 1 && wKingPow < 0 && stmBlack ? 1.0 : 0);
  const kNet = majorMinorCount <= 2
    ? (wKingEgHm - bKingEgHm) / 2000
    : (wKingMgHm - bKingMgHm) / 2000;
  boardValue += side === Side.WHITE ? (wFork - bFork + kNet + wBat - bBat) : (bFork - wFork - kNet + bBat - wBat);
  if (wNonKing > 0 && bNonKing > 0 && majorMinorCount < 6) {
    if (matDiff >= 4) {
      const bonus = (6 - majorMinorCount) * 0.2;
      boardValue += side === Side.WHITE ? bonus : -bonus;
    } else if (matDiff <= -4) {
      const bonus = (6 - majorMinorCount) * 0.2;
      boardValue += side === Side.WHITE ? -bonus : bonus;
    }
  }
  return roundToMillisFast(boardValue);
};

export const evaluate = (board, side) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(side);

  if (board.gameStatus !== GameStatus.IN_PROGRESS) {
    return gameEndedValue(board.gameStatus, side);
  }

  if (board._isMutable === true) {
    return evaluateMutable(board, side);
  }

  const rows = board.getRows();
  if (board._isFastBoard === true || isStd8x5Board(rows)) {
    return evaluateStd8x5(rows, side, board.sideToMove);
  }

  let boardValue = 0;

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
