// jshint esversion: 6

import utils from '../core/utils.mjs';
import {
  GameStatus,
  MoveType,
  PieceType,
  Side
} from '../core/power.common.mjs';
import {
  computePieceWinOdds,
  EngineOutcome
} from '../core/board.mjs';
import {
  checkNotNullOrUndefined,
  checkArgument
} from '../core/preconditions.mjs';
import {TranspositionTable} from '../ai/transpositionTable.mjs';
import {genActions, evaluate} from '../ai/eval.mjs';
import {computeBoardHashParts} from '../ai/boardHash.mjs';
import {SearchBoard, fromBoard} from '../ai/searchBoard.mjs';

/**
 * MinMax Power Engine.
 * It uses traditional minmax algorithm to calculate the next move.
 *
 * Efficiency:
 * - In order to avoid re-evaluating the exact same board more than once
 *   it hashes results from different runs that lead to the same board
 *   this is done by creating a unique hash value for each board and
 *   storing the results from that.
 */


const shuffleArray = (array) => {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * i);
    const temp = array[i];
    array[i] = array[j];
    array[j] = temp;
  }
};

const splitKey = (key) => {
  if (typeof key === 'bigint') {
    return [
      Number((key >> 32n) & 0xFFFFFFFFn) >>> 0,
      Number(key & 0xFFFFFFFFn) >>> 0
    ];
  }
  return [key[0] >>> 0, key[1] >>> 0];
};

const createSideCacheView = (tt, side) => ({
  get: (key) => {
    const [h1, h2] = splitKey(key);
    return tt.get(h1, h2, side);
  },
  set: (key, result) => {
    if (!result) {
      return false;
    }
    const [h1, h2] = splitKey(key);
    return tt.store(h1, h2, side, result.score, result.action, result.depth);
  },
  clear: () => tt.clearSide(side),
  totalSize: () => tt.size(side)
});

const isCachedActionLegal = (board, action, curSide, depth) => {
  if (action === null) {
    return depth !== 0;
  }
  const [x1, y1] = action.src;
  const [x2, y2] = action.dst;
  const rows = board.getRows();
  if (y1 < 0 || y1 >= rows.length || !Array.isArray(rows[y1]) ||
      x1 < 0 || x1 >= rows[y1].length) {
    return false;
  }
  const piece = rows[y1][x1];
  if (piece === null || piece === undefined || piece.side !== curSide) {
    return false;
  }
  if (depth === 0) {
    if (y2 < 0 || y2 >= rows.length || !Array.isArray(rows[y2]) ||
        x2 < 0 || x2 >= rows[y2].length) {
      return false;
    }
    return piece.computeMoveType(board, x2, y2) === action.type;
  }
  return true;
};

export function Engine({
  maxDepth = 3,
  playingSide = null,
  timeLimitMillis = 30000
}) {

  checkArgument(() => maxDepth >= 0, 'Depth can\'t be less than 0');
  checkArgument(() => playingSide === Side.WHITE || playingSide === Side.BLACK,
    'Side needs to be Side.WHITE or Side.BLACK');

  const _tt = new TranspositionTable();
  const _hashBuf = new Uint32Array(2);
  const _probeOut = { score: 0, depth: 0, action: null };

  // START: analytics
  this.whiteCache = createSideCacheView(_tt, Side.WHITE);
  this.blackCache = createSideCacheView(_tt, Side.BLACK);
  this.cacheHits = 0;
  let startTime = 0;
  let endTime = 0;
  this.lastDuration = () => {
    return endTime - startTime;
  };
  // END: analytics


  const nextSide = (side) => {
    return side === Side.WHITE ? Side.BLACK : Side.WHITE;
  };

  const computePossibleBoards = (board, action) => {
    const { src, dst, type } = action;
    const isSearchBoard = board instanceof SearchBoard;

    switch(type) {
    case MoveType.MOVE:
    case MoveType.CASTLE:
      return [{
        boards: [isSearchBoard ? board.applyAction(action) : board.makeMove(src, dst)],
        odds: 1.0
      }];
    case MoveType.ATTACK: {
      const attackWinOdds =
        computePieceWinOdds(board.getPieceAt(...src), board.getPieceAt(...dst));
      return [
        {
          boards: [isSearchBoard
            ? board.applyAction(action, EngineOutcome.ALWAYS_WIN)
            : board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)],
          odds: attackWinOdds
        },
        {
          boards: [isSearchBoard
            ? board.applyAction(action, EngineOutcome.ALWAYS_LOSE)
            : board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
          odds: 1 - attackWinOdds
        }
      ];
    }
    case MoveType.EN_PASSANT_ATTACK: {
      const [x1,y1] = src;
      const [x2] = dst;
      const attacker = board.getPieceAt(x1,y1);
      let enPassantPiece = board.getPieceAt(x2, y1);
      const attackWinOdds =
        computePieceWinOdds(attacker, enPassantPiece);
      return [
        {
          boards: [isSearchBoard
            ? board.applyAction(action, EngineOutcome.ALWAYS_WIN)
            : board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)],
          odds: attackWinOdds
        },
        {
          boards: [isSearchBoard
            ? board.applyAction(action, EngineOutcome.ALWAYS_LOSE)
            : board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
          odds: 1 - attackWinOdds
        }
      ];
    }
    case MoveType.PROMOTION_ATTACK: {
      const promoAttackWinOdds =
        computePieceWinOdds(board.getPieceAt(...src), board.getPieceAt(...dst));
      if (isSearchBoard) {
        return [
          {
            boards: [board.applyAction(action, EngineOutcome.ALWAYS_LOSE)],
            odds: 1 - promoAttackWinOdds
          },
          {
            boards: [
              board.applyAction(action, EngineOutcome.ALWAYS_WIN, PieceType.ROOK),
              board.applyAction(action, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT)
            ],
            odds: promoAttackWinOdds
          }
        ];
      }
      const promoBoard = board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN);
      return [
        {
          boards: [board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
          odds: 1 - promoAttackWinOdds
        },
        {
          boards: [
            promoBoard.setPromotion(PieceType.ROOK),
            promoBoard.setPromotion(PieceType.KNIGHT)
          ],
          odds: promoAttackWinOdds
        }
      ];
    }
    case MoveType.SACRIFICE:
      // only one possible board
      return [{
        boards: [isSearchBoard ? board.applyAction(action) : board.makeMove(src, dst)],
        odds: 1.0
      }];
    case MoveType.PROMOTION: {
      if (isSearchBoard) {
        return [
          {
            boards: [
              board.applyAction(action, EngineOutcome.NONE, PieceType.ROOK),
              board.applyAction(action, EngineOutcome.NONE, PieceType.KNIGHT)
            ],
            odds: 1.0
          }
        ];
      }
      const promotionPending = board.makeMove(src, dst);
      return [
        {
          boards: [
            promotionPending.setPromotion(PieceType.ROOK),
            promotionPending.setPromotion(PieceType.KNIGHT)
          ],
          odds: 1.0
        }
      ];
    }
    default:
      throw new Error(`Invalid move type: ${type}`);
    }
  };

  /**
   * Evaluates multiple boards and returns the one with the best value.
   */
  const computeBestBoard =
        (boards, state, depth, depthLimit, timeLimit) => {
          checkNotNullOrUndefined(boards);
          checkNotNullOrUndefined(state);
          checkNotNullOrUndefined(depth);

          if (boards.length === 1) {
            return doComputeMove(boards[0], state, depth, depthLimit, timeLimit);
          }

          const isMax = playingSide === state.curSide;
          let best = doComputeMove(
            boards[0], state, depth, depthLimit, timeLimit);
          for (let i = 1; i < boards.length; i++) {
            const candidate = doComputeMove(
              boards[i], state, depth, depthLimit, timeLimit);
            if ((isMax && candidate.score > best.score) ||
                (!isMax && candidate.score < best.score)) {
              best = candidate;
            }
          }
          return best;
        };

  const getDepthLimitForBoard = (board) => {
    let pieceCount = 0;
    const rows = board.getRows();
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (Array.isArray(row)) {
        for (let c = 0; c < row.length; c++) {
          if (row[c] !== null && row[c] !== undefined) {
            pieceCount++;
          }
        }
      } else if (row !== null && row !== undefined) {
        pieceCount++;
      }
    }
    if (pieceCount <= 15 && pieceCount > 10) {
      return Math.round(maxDepth * 1.1);
    }

    if (pieceCount <= 10 && pieceCount > 5) {
      return Math.round(maxDepth * 1.2);
    }

    if (pieceCount <= 5) {
      return Math.round(maxDepth * 1.3);
    }

    return maxDepth;
  };

  this.computeMove = (
    board,
    state = { alpha: -1000, beta: 1000, curSide: playingSide },
    depth = 0) => {

    let timeLimit = 0;
    let searchBoard = board;
    if (depth == 0) {
      this.cacheHits = 0;
      _tt.nextGeneration();
      startTime = new Date();
      timeLimit = startTime + timeLimitMillis;
      searchBoard = fromBoard(board) || board;
    }

    const depthLimit = getDepthLimitForBoard(searchBoard);
    return doComputeMove(searchBoard, state, depth, depthLimit, timeLimit);
  };

  const now = () => {
    return new Date();
  };

  const reachedTotalTimeLimit = () => {
    return ((now() - startTime) >= timeLimitMillis);
  };

  const doComputeMove = (board, state, depth, depthLimit, branchTimeLimit) => {
    if (board.gameStatus !== GameStatus.IN_PROGRESS ||
        depth > depthLimit ||
        // This check isn't thread-safe
        now() >= branchTimeLimit ||
        reachedTotalTimeLimit()) {
      return {
        score: evaluate(board, playingSide),
        action: null,
        depth
      };
    }

    let { alpha = -1000, beta = 1000, curSide = playingSide } = state;
    computeBoardHashParts(board, _hashBuf);
    const h1 = _hashBuf[0];
    const h2 = _hashBuf[1];
    if (_tt.probe(h1, h2, curSide, depth, _probeOut, depth === 0) &&
        isCachedActionLegal(board, _probeOut.action, curSide, depth)) {
      this.cacheHits++;
      if (depth === 0) {
        endTime = new Date();
      }
      return {
        score: _probeOut.score,
        action: _probeOut.action,
        depth: _probeOut.depth
      };
    }

    const isMax = curSide === playingSide;
    const isMin = !isMax;
    const validActions = genActions(board, curSide);
    shuffleArray(validActions);
    let bestScore = isMax ? -1000 : 1000;
    let bestAction = null;
    for(let i = 0; i < validActions.length; i++) {
      const possibilities =
            computePossibleBoards(board, validActions[i]);
      const nextState = { alpha, beta, curSide: nextSide(curSide) };
      let actionTimeLimit = branchTimeLimit;
      if (depth === 0) {
        actionTimeLimit = now() + (branchTimeLimit / validActions.length);
      }

      let score = 0;
      for (let j = 0; j < possibilities.length; j++) {
        const { boards, odds } = possibilities[j];
        const { score: possibleScore } = computeBestBoard(
          boards,
          nextState,
          depth + 1,
          depthLimit,
          actionTimeLimit);
        score += possibleScore * odds;
      }

      if (isMax && bestScore < score) {
        bestScore = score;
        bestAction = validActions[i];
        alpha = Math.max(alpha, bestScore);
        if (beta <= alpha) {
          break;
        }
      } else if (isMin && bestScore > score) {
        bestScore = score;
        bestAction = validActions[i];
        beta = Math.min(beta, bestScore);
        if (beta <= alpha) {
          break;
        }
      }
    }

    const result = { score: bestScore, action: bestAction, depth };
    _tt.store(h1, h2, curSide, bestScore, bestAction, depth);
    if (depth === 0) {
      endTime = new Date();
    }
    return result;
  };

  const resetCache = () => {
    _tt.clear();
    this.cacheHits = 0;
  };
}
