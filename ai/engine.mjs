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

// TranspositionTable stores a 6-bit depthKey in 0..63 where
// depthKey = 63 - remainingDepth (clamped to [0, 63]).
// With this inverted mapping:
// - slotDepthKey <= queryDepthKey  iff  slotRemainingDepth >= queryRemainingDepth
// - TT's smaller-depth replacement prefers entries with larger remainingDepth.
const MAX_TT_DEPTH = 63;

const toDepthKey = (remainingDepth) => {
  const key = MAX_TT_DEPTH - remainingDepth;
  if (key < 0) {
    return 0;
  }
  if (key > MAX_TT_DEPTH) {
    return MAX_TT_DEPTH;
  }
  return key;
};

const fromDepthKey = (depthKey) => MAX_TT_DEPTH - depthKey;

const nowMs = () => performance.now();

const actionsMatch = (a, b) => {
  return a && b &&
    a.type === b.type &&
    a.src[0] === b.src[0] && a.src[1] === b.src[1] &&
    a.dst[0] === b.dst[0] && a.dst[1] === b.dst[1];
};

const createSideCacheView = (tt, side) => ({
  get: (key) => {
    const [h1, h2] = splitKey(key);
    const entry = tt.get(h1, h2, side);
    if (entry === null) {
      return null;
    }
    return {
      score: entry.score,
      action: entry.action,
      depth: entry.depth,
      remainingDepth: fromDepthKey(entry.depth)
    };
  },
  set: (key, result) => {
    if (!result) {
      return false;
    }
    const [h1, h2] = splitKey(key);
    const depthKey = result.remainingDepth !== undefined
      ? toDepthKey(result.remainingDepth)
      : result.depth;
    return tt.store(h1, h2, side, result.score, result.action, depthKey);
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
        (boards, state, depth, depthLimit, searchCtx) => {
          checkNotNullOrUndefined(boards);
          checkNotNullOrUndefined(state);
          checkNotNullOrUndefined(depth);

          if (boards.length === 1) {
            return doComputeMove(boards[0], state, depth, depthLimit, searchCtx);
          }

          const isMax = playingSide === state.curSide;
          let best = doComputeMove(
            boards[0], state, depth, depthLimit, searchCtx);
          if (searchCtx.timedOut || best === null) {
            return null;
          }
          for (let i = 1; i < boards.length; i++) {
            const candidate = doComputeMove(
              boards[i], state, depth, depthLimit, searchCtx);
            if (searchCtx.timedOut || candidate === null) {
              return null;
            }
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

    const startMs = nowMs();
    startTime = startMs;
    const searchBoard = depth === 0 ? (fromBoard(board) || board) : board;
    const depthLimit = getDepthLimitForBoard(searchBoard);
    const searchCtx = {
      deadlineMs: startMs + timeLimitMillis,
      timedOut: false,
      nodes: 0,
      enforceDeadline: true
    };

    if (depth !== 0) {
      const result = doComputeMove(
        searchBoard, state, depth, depthLimit, searchCtx, null);
      endTime = nowMs();
      return result;
    }

    this.cacheHits = 0;
    _tt.nextGeneration();
    const { curSide = playingSide } = state;
    computeBoardHashParts(searchBoard, _hashBuf);
    const h1 = _hashBuf[0];
    const h2 = _hashBuf[1];
    if (_tt.probe(h1, h2, curSide, toDepthKey(depthLimit), _probeOut, true) &&
        isCachedActionLegal(searchBoard, _probeOut.action, curSide, depth)) {
      this.cacheHits++;
      endTime = nowMs();
      return {
        score: _probeOut.score,
        action: _probeOut.action,
        depth: 0,
        remainingDepth: fromDepthKey(_probeOut.depth)
      };
    }

    let pvAction = null;
    let completedResult = null;
    let firstIterResult = null;
    for (let iterDepth = 0; iterDepth <= depthLimit; iterDepth++) {
      if (iterDepth > 0 && nowMs() >= searchCtx.deadlineMs) {
        break;
      }
      searchCtx.timedOut = false;
      searchCtx.enforceDeadline = iterDepth > 0;

      const iterResult = doComputeMove(
        searchBoard, state, depth, iterDepth, searchCtx, pvAction);
      if (iterDepth === 0) {
        firstIterResult = iterResult;
      }

      if (searchCtx.timedOut) {
        break;
      }

      if (iterResult && iterResult.action !== null) {
        completedResult = iterResult;
        pvAction = iterResult.action;
      } else if (iterDepth === 0) {
        break;
      }
    }

    endTime = nowMs();
    return completedResult !== null ? completedResult : firstIterResult;
  };

  const doComputeMove = (
    board, state, depth, depthLimit, searchCtx, pvAction = null) => {
    if (searchCtx.enforceDeadline &&
        (++searchCtx.nodes & 511) === 0 &&
        nowMs() >= searchCtx.deadlineMs) {
      searchCtx.timedOut = true;
      return null;
    }

    if (board.gameStatus !== GameStatus.IN_PROGRESS || depth > depthLimit) {
      return {
        score: evaluate(board, playingSide),
        action: null,
        depth
      };
    }

    let { alpha = -1000, beta = 1000, curSide = playingSide } = state;
    const remainingDepth = depthLimit - depth;
    const depthKey = toDepthKey(remainingDepth);
    computeBoardHashParts(board, _hashBuf);
    const h1 = _hashBuf[0];
    const h2 = _hashBuf[1];
    if (_tt.probe(h1, h2, curSide, depthKey, _probeOut, depth === 0) &&
        isCachedActionLegal(board, _probeOut.action, curSide, depth)) {
      this.cacheHits++;
      return {
        score: _probeOut.score,
        action: _probeOut.action,
        depth,
        remainingDepth: fromDepthKey(_probeOut.depth)
      };
    }

    const isMax = curSide === playingSide;
    const isMin = !isMax;
    const validActions = genActions(board, curSide);
    if (validActions.length === 0) {
      return {
        score: evaluate(board, playingSide),
        action: null,
        depth,
        remainingDepth
      };
    }

    shuffleArray(validActions);
    if (pvAction && !actionsMatch(validActions[0], pvAction)) {
      for (let i = 1; i < validActions.length; i++) {
        if (actionsMatch(validActions[i], pvAction)) {
          const tmp = validActions[0];
          validActions[0] = validActions[i];
          validActions[i] = tmp;
          break;
        }
      }
    }

    let bestScore = isMax ? -1000 : 1000;
    let bestAction = null;
    for (let i = 0; i < validActions.length; i++) {
      const possibilities =
            computePossibleBoards(board, validActions[i]);
      const nextState = { alpha, beta, curSide: nextSide(curSide) };

      let score = 0;
      for (let j = 0; j < possibilities.length; j++) {
        const { boards, odds } = possibilities[j];
        const bestBoardResult = computeBestBoard(
          boards,
          nextState,
          depth + 1,
          depthLimit,
          searchCtx);
        if (searchCtx.timedOut || bestBoardResult === null) {
          return null;
        }
        score += bestBoardResult.score * odds;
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

    if (searchCtx.timedOut) {
      return null;
    }

    const result = { score: bestScore, action: bestAction, depth, remainingDepth };
    _tt.store(h1, h2, curSide, bestScore, bestAction, depthKey);
    return result;
  };

  const resetCache = () => {
    _tt.clear();
    this.cacheHits = 0;
  };
}
