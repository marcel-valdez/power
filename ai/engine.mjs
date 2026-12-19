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
import {
  TranspositionTable,
  TT_BOUND,
  TT_BOUND_FLAG
} from '../ai/transpositionTable.mjs';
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


// Safe static bounds covering every reachable evaluate() and gameEndedValue() score.
// In ai/eval.mjs: KING = 184 (gameEndedValue = ±184; while IN_PROGRESS both Kings
// are present so |wKing - bKing| < 184). Even with all 5 pawns promoted to Rooks
// (7 Rooks + 2 Knights) at high power diff, non-King material + mobility is < 220,
// so total |score| < 404 << 600.
const VALUE_MIN = -600;
const VALUE_MAX = 600;

const TARGET_PIECE_VALUES = Object.freeze({
  [PieceType.KING]: 10,
  [PieceType.ROOK]: 5,
  [PieceType.KNIGHT]: 3,
  [PieceType.PAWN]: 1
});

const actionsMatch = (a, b) =>
  Boolean(a && b && a.type === b.type && a.src && a.dst && b.src && b.dst &&
    a.src[0] === b.src[0] && a.src[1] === b.src[1] &&
    a.dst[0] === b.dst[0] && a.dst[1] === b.dst[1]);

/**
 * Computes a deterministic move-ordering priority (higher is searched first)
 * so alpha-beta/Star1 cutoffs trigger early and PV/TT best moves are tried first.
 */
const getActionPriority = (board, action, curSide, preferredMove) => {
  if (actionsMatch(action, preferredMove)) {
    return 10000;
  }

  switch (action.type) {
  case MoveType.PROMOTION_ATTACK: {
    const attacker = board.getPieceAt(action.src[0], action.src[1]);
    const defender = board.getPieceAt(action.dst[0], action.dst[1]);
    if (defender && defender.type === PieceType.KING) {
      return 6500;
    }
    const targetValue = defender ? (TARGET_PIECE_VALUES[defender.type] || 0) : 0;
    const winOdds = (attacker && defender)
      ? computePieceWinOdds(attacker, defender)
      : 0;
    return 5000 + targetValue * 100 + Math.round(winOdds * 50);
  }
  case MoveType.PROMOTION:
    return 4500;
  case MoveType.ATTACK:
  case MoveType.EN_PASSANT_ATTACK: {
    const defX = action.dst[0];
    const defY = action.type === MoveType.EN_PASSANT_ATTACK
      ? action.src[1]
      : action.dst[1];
    const attacker = board.getPieceAt(action.src[0], action.src[1]);
    const defender = board.getPieceAt(defX, defY);
    const winOdds = (attacker && defender)
      ? computePieceWinOdds(attacker, defender)
      : 0;
    if (defender && defender.type === PieceType.KING) {
      return 6000 + Math.round(winOdds * 50);
    }
    const targetValue = defender ? (TARGET_PIECE_VALUES[defender.type] || 0) : 0;
    return 2000 + targetValue * 100 + Math.round(winOdds * 50);
  }
  case MoveType.CASTLE:
    return 1000;
  case MoveType.MOVE: {
    const rankBonus = curSide === Side.WHITE
      ? (7 - action.dst[1])
      : action.dst[1];
    const centerBonus = action.dst[0] === 2
      ? 2
      : (action.dst[0] === 1 || action.dst[0] === 3 ? 1 : 0);
    return 500 + rankBonus * 4 + centerBonus;
  }
  case MoveType.SACRIFICE:
    return 100;
  default:
    return 0;
  }
};

const orderActions = (board, validActions, curSide, preferredMove) => {
  const n = validActions.length;
  if (n <= 1) {
    return validActions;
  }
  const priorities = new Array(n);
  for (let i = 0; i < n; i++) {
    priorities[i] = getActionPriority(board, validActions[i], curSide, preferredMove);
  }
  // Stable insertion sort avoids O(n log n) priority recomputations and extra closures.
  for (let i = 1; i < n; i++) {
    const action = validActions[i];
    const priority = priorities[i];
    let j = i - 1;
    while (j >= 0 && priorities[j] < priority) {
      validActions[j + 1] = validActions[j];
      priorities[j + 1] = priorities[j];
      j--;
    }
    validActions[j + 1] = action;
    priorities[j + 1] = priority;
  }
  return validActions;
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

const resolveBound = (result) => {
  if (result.bound !== undefined) {
    return result.bound;
  }
  if (result.flag === 'LOWER') {
    return TT_BOUND.LOWER;
  }
  if (result.flag === 'UPPER') {
    return TT_BOUND.UPPER;
  }
  return TT_BOUND.EXACT;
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
      remainingDepth: fromDepthKey(entry.depth),
      bound: entry.bound,
      flag: TT_BOUND_FLAG[entry.bound]
    };
  },
  set: (key, result) => {
    if (!result) {
      return false;
    }
    const [h1, h2] = splitKey(key);
    const depthKey = typeof result.remainingDepth === 'number'
      ? toDepthKey(result.remainingDepth)
      : result.depth;
    return tt.store(
      h1, h2, side, result.score, result.action, depthKey, resolveBound(result));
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
  const _probeOut = { score: 0, depth: 0, bound: 0, action: null };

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
      const attacker = board.getPieceAt(src[0], src[1]);
      const defender = board.getPieceAt(dst[0], dst[1]);
      const attackWinOdds = computePieceWinOdds(attacker, defender);
      const winBranch = {
        boards: [isSearchBoard
          ? board.applyAction(action, EngineOutcome.ALWAYS_WIN)
          : board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)],
        odds: attackWinOdds
      };
      const loseBranch = {
        boards: [isSearchBoard
          ? board.applyAction(action, EngineOutcome.ALWAYS_LOSE)
          : board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
        odds: 1 - attackWinOdds
      };
      // Terminal-first for King captures (resolves in O(1)); otherwise higher odds first.
      const winFirst = (defender && defender.type === PieceType.KING) ||
        attackWinOdds >= 0.5;
      return winFirst ? [winBranch, loseBranch] : [loseBranch, winBranch];
    }
    case MoveType.EN_PASSANT_ATTACK: {
      const [x1, y1] = src;
      const [x2] = dst;
      const attacker = board.getPieceAt(x1, y1);
      const enPassantPiece = board.getPieceAt(x2, y1);
      const attackWinOdds = computePieceWinOdds(attacker, enPassantPiece);
      const winBranch = {
        boards: [isSearchBoard
          ? board.applyAction(action, EngineOutcome.ALWAYS_WIN)
          : board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN)],
        odds: attackWinOdds
      };
      const loseBranch = {
        boards: [isSearchBoard
          ? board.applyAction(action, EngineOutcome.ALWAYS_LOSE)
          : board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
        odds: 1 - attackWinOdds
      };
      return attackWinOdds >= 0.5
        ? [winBranch, loseBranch]
        : [loseBranch, winBranch];
    }
    case MoveType.PROMOTION_ATTACK: {
      const attacker = board.getPieceAt(src[0], src[1]);
      const defender = board.getPieceAt(dst[0], dst[1]);
      const promoAttackWinOdds = computePieceWinOdds(attacker, defender);
      const winFirst = (defender && defender.type === PieceType.KING) ||
        promoAttackWinOdds >= 0.5;
      if (isSearchBoard) {
        const loseBranch = {
          boards: [board.applyAction(action, EngineOutcome.ALWAYS_LOSE)],
          odds: 1 - promoAttackWinOdds
        };
        const winBranch = {
          boards: [
            board.applyAction(action, EngineOutcome.ALWAYS_WIN, PieceType.ROOK),
            board.applyAction(action, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT)
          ],
          odds: promoAttackWinOdds
        };
        return winFirst ? [winBranch, loseBranch] : [loseBranch, winBranch];
      }
      const promoBoard = board.makeMove(src, dst, EngineOutcome.ALWAYS_WIN);
      const loseBranch = {
        boards: [board.makeMove(src, dst, EngineOutcome.ALWAYS_LOSE)],
        odds: 1 - promoAttackWinOdds
      };
      const winBranch = {
        boards: [
          promoBoard.setPromotion(PieceType.ROOK),
          promoBoard.setPromotion(PieceType.KNIGHT)
        ],
        odds: promoAttackWinOdds
      };
      return winFirst ? [winBranch, loseBranch] : [loseBranch, winBranch];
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

          let { alpha = -Infinity, beta = Infinity, curSide } = state;
          const alphaWindow = alpha;
          const betaWindow = beta;
          const isMax = playingSide === curSide;
          let best = doComputeMove(
            boards[0],
            { alpha, beta, curSide },
            depth,
            depthLimit,
            searchCtx);
          if (searchCtx.timedOut || best === null) {
            return null;
          }
          if (isMax) {
            alpha = Math.max(alpha, best.score);
          } else {
            beta = Math.min(beta, best.score);
          }
          for (let i = 1; i < boards.length && beta > alpha; i++) {
            const candidate = doComputeMove(
              boards[i],
              { alpha, beta, curSide },
              depth,
              depthLimit,
              searchCtx);
            if (searchCtx.timedOut || candidate === null) {
              return null;
            }
            if ((isMax && candidate.score > best.score) ||
                (!isMax && candidate.score < best.score)) {
              best = candidate;
            }
            if (isMax) {
              alpha = Math.max(alpha, candidate.score);
            } else {
              beta = Math.min(beta, candidate.score);
            }
          }
          let bound;
          if (best.score <= alphaWindow) {
            bound = TT_BOUND.UPPER;
          } else if (best.score >= betaWindow) {
            bound = TT_BOUND.LOWER;
          } else {
            bound = TT_BOUND.EXACT;
          }
          return {
            score: best.score,
            action: best.action,
            depth: best.depth,
            remainingDepth: best.remainingDepth,
            bound,
            flag: TT_BOUND_FLAG[bound]
          };
        };

  /**
   * Evaluates a 2-outcome chance node E = p1 * v1 + p2 * v2 with exact Star1
   * alpha-beta bounds over [VALUE_MIN, VALUE_MAX].
   */
  const evaluateChanceNode = (
    possibilities,
    alpha,
    beta,
    nextCurSide,
    nextDepth,
    depthLimit,
    searchCtx
  ) => {
    const p1 = possibilities[0].odds;
    const p2 = possibilities[1].odds;
    const b1List = possibilities[0].boards;
    const b2List = possibilities[1].boards;

    if (p1 === 0) {
      return computeBestBoard(
        b2List,
        { alpha, beta, curSide: nextCurSide },
        nextDepth,
        depthLimit,
        searchCtx);
    }
    if (p2 === 0) {
      return computeBestBoard(
        b1List,
        { alpha, beta, curSide: nextCurSide },
        nextDepth,
        depthLimit,
        searchCtx);
    }

    let a1 = Number.isFinite(alpha)
      ? (alpha - p2 * VALUE_MAX) / p1
      : -Infinity;
    let b1 = Number.isFinite(beta)
      ? (beta - p2 * VALUE_MIN) / p1
      : Infinity;

    if (a1 >= VALUE_MAX) {
      return { score: VALUE_MAX, bound: TT_BOUND.UPPER };
    }
    if (b1 <= VALUE_MIN) {
      return { score: VALUE_MIN, bound: TT_BOUND.LOWER };
    }
    if (a1 >= b1) {
      a1 = -Infinity;
      b1 = Infinity;
    }

    let r1 = computeBestBoard(
      b1List,
      { alpha: a1, beta: b1, curSide: nextCurSide },
      nextDepth,
      depthLimit,
      searchCtx);
    if (searchCtx.timedOut || r1 === null) {
      return null;
    }

    let v1 = r1.score;
    let upperE = p1 * v1 + p2 * VALUE_MAX;
    let lowerE = p1 * v1 + p2 * VALUE_MIN;

    if (r1.bound === TT_BOUND.UPPER && upperE <= alpha) {
      return { score: upperE, bound: TT_BOUND.UPPER };
    }
    if (r1.bound === TT_BOUND.LOWER && lowerE >= beta) {
      return { score: lowerE, bound: TT_BOUND.LOWER };
    }
    if (r1.bound !== TT_BOUND.EXACT) {
      // Rare floating-point rounding mismatch (or TT bound edge): re-search exact.
      r1 = computeBestBoard(
        b1List,
        { alpha: -Infinity, beta: Infinity, curSide: nextCurSide },
        nextDepth,
        depthLimit,
        searchCtx);
      if (searchCtx.timedOut || r1 === null) {
        return null;
      }
      v1 = r1.score;
      upperE = p1 * v1 + p2 * VALUE_MAX;
      lowerE = p1 * v1 + p2 * VALUE_MIN;
    }

    if (upperE <= alpha) {
      return { score: upperE, bound: TT_BOUND.UPPER };
    }
    if (lowerE >= beta) {
      return { score: lowerE, bound: TT_BOUND.LOWER };
    }

    let a2 = Number.isFinite(alpha)
      ? (alpha - p1 * v1) / p2
      : -Infinity;
    let b2 = Number.isFinite(beta)
      ? (beta - p1 * v1) / p2
      : Infinity;
    if (a2 >= b2) {
      a2 = -Infinity;
      b2 = Infinity;
    }

    let r2 = computeBestBoard(
      b2List,
      { alpha: a2, beta: b2, curSide: nextCurSide },
      nextDepth,
      depthLimit,
      searchCtx);
    if (searchCtx.timedOut || r2 === null) {
      return null;
    }

    let score = p1 * v1 + p2 * r2.score;
    if ((r2.bound === TT_BOUND.UPPER && score > alpha) ||
        (r2.bound === TT_BOUND.LOWER && score < beta)) {
      // Rare floating-point rounding mismatch: re-search branch 2 exact.
      r2 = computeBestBoard(
        b2List,
        { alpha: -Infinity, beta: Infinity, curSide: nextCurSide },
        nextDepth,
        depthLimit,
        searchCtx);
      if (searchCtx.timedOut || r2 === null) {
        return null;
      }
      score = p1 * v1 + p2 * r2.score;
    }

    return { score, bound: r2.bound };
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
    state = { alpha: -Infinity, beta: Infinity, curSide: playingSide },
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
    let h1;
    let h2;
    if (searchBoard instanceof SearchBoard) {
      h1 = searchBoard._h1;
      h2 = searchBoard._h2;
    } else {
      computeBoardHashParts(searchBoard, _hashBuf);
      h1 = _hashBuf[0];
      h2 = _hashBuf[1];
    }
    _probeOut.action = null;
    _probeOut.bound = 0;
    if (_tt.probe(h1, h2, curSide, toDepthKey(depthLimit), _probeOut, true) &&
        _probeOut.bound === TT_BOUND.EXACT &&
        isCachedActionLegal(searchBoard, _probeOut.action, curSide, depth)) {
      this.cacheHits++;
      endTime = nowMs();
      return {
        score: _probeOut.score,
        action: _probeOut.action,
        depth: 0,
        remainingDepth: fromDepthKey(_probeOut.depth),
        bound: TT_BOUND.EXACT,
        flag: TT_BOUND_FLAG[TT_BOUND.EXACT]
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
        depth,
        remainingDepth: Math.max(0, Math.min(MAX_TT_DEPTH, depthLimit - depth)),
        bound: TT_BOUND.EXACT,
        flag: TT_BOUND_FLAG[TT_BOUND.EXACT]
      };
    }

    let { alpha = -Infinity, beta = Infinity, curSide = playingSide } = state;
    const remainingDepth = Math.max(0, Math.min(MAX_TT_DEPTH, depthLimit - depth));
    const depthKey = toDepthKey(remainingDepth);
    let h1;
    let h2;
    if (board instanceof SearchBoard) {
      h1 = board._h1;
      h2 = board._h2;
    } else {
      computeBoardHashParts(board, _hashBuf);
      h1 = _hashBuf[0];
      h2 = _hashBuf[1];
    }
    _probeOut.action = null;
    _probeOut.bound = 0;
    const ttHit = _tt.probe(h1, h2, curSide, depthKey, _probeOut, true);
    const ttMove = _probeOut.action;
    if (ttHit && isCachedActionLegal(board, _probeOut.action, curSide, depth)) {
      const ttBound = _probeOut.bound;
      const ttRemainingDepth = fromDepthKey(_probeOut.depth);
      if (ttBound === TT_BOUND.EXACT) {
        this.cacheHits++;
        return {
          score: _probeOut.score,
          action: _probeOut.action,
          depth,
          remainingDepth: ttRemainingDepth,
          bound: TT_BOUND.EXACT,
          flag: TT_BOUND_FLAG[TT_BOUND.EXACT]
        };
      }
      if (ttBound === TT_BOUND.LOWER) {
        alpha = Math.max(alpha, _probeOut.score);
      } else if (ttBound === TT_BOUND.UPPER) {
        beta = Math.min(beta, _probeOut.score);
      }
      if (alpha >= beta) {
        this.cacheHits++;
        return {
          score: _probeOut.score,
          action: _probeOut.action,
          depth,
          remainingDepth: ttRemainingDepth,
          bound: ttBound,
          flag: TT_BOUND_FLAG[ttBound]
        };
      }
    }

    const alphaWindow = alpha;
    const betaWindow = beta;
    const isMax = curSide === playingSide;
    const isMin = !isMax;
    const validActions = orderActions(
      board, genActions(board, curSide), curSide, pvAction || ttMove);
    if (validActions.length === 0) {
      return {
        score: evaluate(board, playingSide),
        action: null,
        depth,
        remainingDepth,
        bound: TT_BOUND.EXACT,
        flag: TT_BOUND_FLAG[TT_BOUND.EXACT]
      };
    }

    const oppSide = nextSide(curSide);
    let bestScore = isMax ? -Infinity : Infinity;
    let bestAction = null;
    for (let i = 0; i < validActions.length; i++) {
      const action = validActions[i];
      const possibilities = computePossibleBoards(board, action);

      let score;
      if (possibilities.length === 1) {
        const res = computeBestBoard(
          possibilities[0].boards,
          { alpha, beta, curSide: oppSide },
          depth + 1,
          depthLimit,
          searchCtx);
        if (searchCtx.timedOut || res === null) {
          return null;
        }
        score = res.score;
      } else {
        const res = evaluateChanceNode(
          possibilities,
          alpha,
          beta,
          oppSide,
          depth + 1,
          depthLimit,
          searchCtx);
        if (searchCtx.timedOut || res === null) {
          return null;
        }
        score = res.score;
      }

      if (isMax && bestScore < score) {
        bestScore = score;
        bestAction = action;
        alpha = Math.max(alpha, bestScore);
        if (beta <= alpha) {
          break;
        }
      } else if (isMin && bestScore > score) {
        bestScore = score;
        bestAction = action;
        beta = Math.min(beta, bestScore);
        if (beta <= alpha) {
          break;
        }
      }
    }

    if (searchCtx.timedOut) {
      return null;
    }

    let bound;
    if (bestScore <= alphaWindow) {
      bound = TT_BOUND.UPPER;
    } else if (bestScore >= betaWindow) {
      bound = TT_BOUND.LOWER;
    } else {
      bound = TT_BOUND.EXACT;
    }

    const result = {
      score: bestScore,
      action: bestAction,
      depth,
      remainingDepth,
      bound,
      flag: TT_BOUND_FLAG[bound]
    };
    _tt.store(h1, h2, curSide, bestScore, bestAction, depthKey, bound);
    return result;
  };

  const resetCache = () => {
    _tt.clear();
    this.cacheHits = 0;
  };
}
