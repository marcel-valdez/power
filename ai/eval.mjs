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
let PIECE_MOVES = {};

const PAWN_MOVES = [
  [ 0, 1 ], [ 0, 2 ],
  [ -1, 1 ], [ 1, 1 ],
];

const KNIGHT_MOVES = [
  // single square
  [0,1], [0,-1], [1,-1], [1,0], [1,1], [-1,-1], [-1,0], [-1,1],
  // two square
  [0,2], [0,-2], [2,-2], [2,0], [2,2], [-2,-2], [-2,0], [-2,2],
];

const KING_MOVES = [
  // single square
  [0,1], [0,-1], [1,-1], [1,0], [1,1], [-1,-1], [-1,0], [-1,1],
  // castle
  [-2,0], [2,0]
];

const initialize = () => {
  PIECE_SCORES[PieceType.PAWN] = 1.0;
  PIECE_SCORES[PieceType.KNIGHT] = 2.5;
  PIECE_SCORES[PieceType.ROOK] = 5.0;
  PIECE_SCORES[PieceType.KING] = ((1*8) + (2.5*2) + (5.0*2)) * 8;

  PIECE_MOVES[PieceType.PAWN] = PAWN_MOVES;
  PIECE_MOVES[PieceType.KNIGHT] = KNIGHT_MOVES;
  PIECE_MOVES[PieceType.KING] = KING_MOVES;
};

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

  const {x, y} = knight;
  const isWhite = knight.side === Side.WHITE;
  const pieceMoves = PIECE_MOVES[knight.type];
  let moveCount = 0;
  let usefulAttackCount = 0;

  for (let i = 0; i < pieceMoves.length; i++) {
    const move = pieceMoves[i];
    const x2 = x + move[0];
    const y2 = y + (isWhite ? -move[1] : move[1]);
    const type = knight.computeMoveType(board, x2, y2);
    if (type === MoveType.INVALID) {
      continue;
    }

    moveCount++;
    if (type === MoveType.ATTACK) {
      const defender = board.getPieceAt(x2, y2);
      if (defender.type === PieceType.ROOK) {
        usefulAttackCount += 2 + (Math.max(0, knight.power - defender.power) * 3);
      } else if (defender.type === PieceType.KING) {
        usefulAttackCount += 4;
      } else if (defender.type === PieceType.KNIGHT &&
          defender.power < knight.power) {
        usefulAttackCount += (knight.power - defender.power) * 2;
      } else if (defender.type === PieceType.PAWN &&
          defender.power < knight.power) {
        usefulAttackCount += knight.power - defender.power;
      }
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

const getPawnMovementMultiplier = (board, pawn) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(pawn);

  return isPassedPawn(board, pawn) ? PASSED_PAWN_BONUS : 0;
};

const getPawnPositionMultiplier = (board, pawn) => {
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

  return horizontalMultiplier + verticalMultiplier +
    getPawnMovementMultiplier(board, pawn);
};

const getMultiplierForPiece = (board, piece) => {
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
    positionMultiplier = getPawnPositionMultiplier(board, piece);
    break;
  }
  return roundToMillis(1 + computeWinOdds(piece.power, 0) + positionMultiplier);
};

const getValueForPiece = (board, side, piece) => {
  checkNotNullOrUndefined(board);
  checkNotNullOrUndefined(side);
  checkNotNullOrUndefined(piece);

  if (utils.isNullOrUndefined(piece)) {
    return 0;
  }

  const pieceValue = PIECE_SCORES[piece.type];
  const pieceScore = pieceValue * getMultiplierForPiece(board, piece);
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
  const {x, y} = piece;
  const isWhite = piece.side === Side.WHITE;
  if (piece.type === PieceType.ROOK) {
    const rows = board.getRows();
    if (!Array.isArray(rows[0])) {
      return;
    }
    const numRows = rows.length;
    const side = piece.side;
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
  const pieceMoves = PIECE_MOVES[piece.type];
  for (let i = 0; i < pieceMoves.length; i++) {
    const move = pieceMoves[i];
    const x2 = x + move[0];
    const y2 = y + (isWhite ? -move[1] : move[1]);
    const type = piece.computeMoveType(board, x2, y2);
    if (type !== MoveType.INVALID) {
      actions.push({
        src: [x, y],
        dst: [x2, y2],
        type
      });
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
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (Array.isArray(row)) {
      for (let c = 0; c < row.length; c++) {
        const piece = row[c];
        if (piece !== null && piece !== undefined) {
          boardValue += getValueForPiece(board, side, piece);
        }
      }
    } else if (row !== null && row !== undefined) {
      boardValue += getValueForPiece(board, side, row);
    }
  }

  return roundToMillis(boardValue);
};

initialize();
