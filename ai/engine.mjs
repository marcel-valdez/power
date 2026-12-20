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
  TT_BOUND_FLAG,
  NO_PACKED_MOVE,
  MOVE_TYPE_CODE,
  MOVE_TYPE_BY_CODE,
  unpackAction
} from '../ai/transpositionTable.mjs';
import {genPackedActions, evaluate, evaluateMutable, winOddsFast} from '../ai/eval.mjs';
import {computeBoardHashParts} from '../ai/boardHash.mjs';
import {SearchBoard, MutableSearchBoard} from '../ai/searchBoard.mjs';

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
const DRAW_RISK_HALF_MOVE_THRESHOLD = 34;

export const drawContemptScore = (board, playingSide) => {
  let matDiff = 0;
  if (board._isMutable === true) {
    const codes = board._codes;
    const powers = board._powers;
    const sideBit = playingSide === Side.BLACK ? 8 : 0;
    for (let sq = 0; sq < 40; sq++) {
      const code = codes[sq];
      if (code === 0) continue;
      const t = code & 7;
      let base = 0;
      if (t === 1) base = 1.0;
      else if (t === 2) base = 2.5;
      else if (t === 3) base = 5.0;
      else continue;
      const powMult = 1 + 0.2 * powers[sq];
      const val = base * (powMult < 0.25 ? 0.25 : powMult);
      matDiff += (code & 8) === sideBit ? val : -val;
    }
  } else {
    const rows = board.getRows();
    for (let y = 0; y < rows.length; y++) {
      const row = rows[y];
      for (let x = 0; x < row.length; x++) {
        const piece = row[x];
        if (piece === null || piece === undefined) {
          continue;
        }
        let base = 0;
        if (piece.type === PieceType.PAWN) {
          base = 1.0;
        } else if (piece.type === PieceType.KNIGHT) {
          base = 2.5;
        } else if (piece.type === PieceType.ROOK) {
          base = 5.0;
        }
        if (base !== 0) {
          const powMult = 1 + 0.2 * (piece.power || 0);
          const val = base * (powMult < 0.25 ? 0.25 : powMult);
          matDiff += piece.side === playingSide ? val : -val;
        }
      }
    }
  }
  const raw = -0.15 - 0.35 * matDiff;
  if (raw < -4.0) return -4.0;
  if (raw > 3.0) return 3.0;
  return raw;
};

const TARGET_PIECE_VALUES = Object.freeze({
  [PieceType.KING]: 10,
  [PieceType.ROOK]: 5,
  [PieceType.KNIGHT]: 3,
  [PieceType.PAWN]: 1
});
const TARGET_CODE_VALUES = new Uint8Array([0, 1, 3, 5, 10]);
const SQ_X = new Uint8Array(40);
const SQ_Y = new Uint8Array(40);
for (let sq = 0; sq < 40; sq++) {
  SQ_X[sq] = sq % 5;
  SQ_Y[sq] = (sq / 5) | 0;
}

const MAX_PLY = 64;
const PVS_EPS = 1e-6;
const EVAL_CACHE_SIZE = 65536;
const EVAL_CACHE_MASK = EVAL_CACHE_SIZE - 1;
const EVAL_STM_MIX = 0x9E3779B9;

/**
 * Computes a deterministic move-ordering priority (higher is searched first)
 * so alpha-beta/Star1 cutoffs trigger early and PV/TT best moves are tried first.
 */
const getPackedMovePriority = (board, packedMove, curSide, preferredPackedMove) => {
  if (packedMove === preferredPackedMove && preferredPackedMove !== NO_PACKED_MOVE) {
    return 10000;
  }

  const typeCode = (packedMove >>> 12) & 0xF;
  const srcIdx = (packedMove >>> 6) & 0x3F;
  const dstIdx = packedMove & 0x3F;

  if (board._isMutable === true) {
    const codes = board._codes;
    const powers = board._powers;
    switch (typeCode) {
    case MOVE_TYPE_CODE.PROMOTION_ATTACK: {
      const dc = codes[dstIdx];
      const dt = dc & 7;
      if (dt === 4) {
        return 6500;
      }
      const ac = codes[srcIdx];
      let winOdds = 0;
      if (ac !== 0 && dc !== 0) {
        const at = ac & 7;
        const dp = at === 4 ? 0 : powers[dstIdx];
        winOdds = winOddsFast(powers[srcIdx], dp);
      }
      return 5000 + TARGET_CODE_VALUES[dt] * 100 + Math.round(winOdds * 50);
    }
    case MOVE_TYPE_CODE.PROMOTION:
      return 4500;
    case MOVE_TYPE_CODE.ATTACK:
    case MOVE_TYPE_CODE.EN_PASSANT_ATTACK: {
      const defIdx = typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK
        ? SQ_Y[srcIdx] * 5 + SQ_X[dstIdx]
        : dstIdx;
      const ac = codes[srcIdx];
      const dc = codes[defIdx];
      const at = ac & 7;
      const dt = dc & 7;
      let winOdds = 0;
      if (ac !== 0 && dc !== 0) {
        const ap = (dt === 4 && at !== 4) ? 0 : powers[srcIdx];
        const dp = (at === 4 && dt !== 4) ? 0 : powers[defIdx];
        winOdds = winOddsFast(ap, dp);
      }
      if (dt === 4) {
        return 6000 + Math.round(winOdds * 50);
      }
      const ev = winOdds * TARGET_CODE_VALUES[dt] - (1 - winOdds) * TARGET_CODE_VALUES[at];
      if (winOdds < 0.5 && ev < 0) {
        return 200 + Math.round(ev * 20);
      }
      return 2000 + Math.round(ev * 100);
    }
    case MOVE_TYPE_CODE.CASTLE:
      return 1000;
    case MOVE_TYPE_CODE.MOVE: {
      const dstX = SQ_X[dstIdx];
      const dstY = SQ_Y[dstIdx];
      const rankBonus = curSide === Side.WHITE ? (7 - dstY) : dstY;
      const centerBonus = dstX === 2 ? 2 : (dstX === 1 || dstX === 3 ? 1 : 0);
      return 500 + rankBonus * 4 + centerBonus;
    }
    case MOVE_TYPE_CODE.SACRIFICE:
      return 100;
    default:
      return 0;
    }
  }

  const srcX = SQ_X[srcIdx];
  const srcY = SQ_Y[srcIdx];
  const dstX = SQ_X[dstIdx];
  const dstY = SQ_Y[dstIdx];

  switch (typeCode) {
  case MOVE_TYPE_CODE.PROMOTION_ATTACK: {
    const attacker = board.getPieceAt(srcX, srcY);
    const defender = board.getPieceAt(dstX, dstY);
    if (defender && defender.type === PieceType.KING) {
      return 6500;
    }
    const targetValue = defender ? (TARGET_PIECE_VALUES[defender.type] || 0) : 0;
    const winOdds = (attacker && defender)
      ? computePieceWinOdds(attacker, defender)
      : 0;
    return 5000 + targetValue * 100 + Math.round(winOdds * 50);
  }
  case MOVE_TYPE_CODE.PROMOTION:
    return 4500;
  case MOVE_TYPE_CODE.ATTACK:
  case MOVE_TYPE_CODE.EN_PASSANT_ATTACK: {
    const defY = typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK ? srcY : dstY;
    const attacker = board.getPieceAt(srcX, srcY);
    const defender = board.getPieceAt(dstX, defY);
    const winOdds = (attacker && defender)
      ? computePieceWinOdds(attacker, defender)
      : 0;
    if (defender && defender.type === PieceType.KING) {
      return 6000 + Math.round(winOdds * 50);
    }
    const targetValue = defender ? (TARGET_PIECE_VALUES[defender.type] || 0) : 0;
    return 2000 + targetValue * 100 + Math.round(winOdds * 50);
  }
  case MOVE_TYPE_CODE.CASTLE:
    return 1000;
  case MOVE_TYPE_CODE.MOVE: {
    const rankBonus = curSide === Side.WHITE ? (7 - dstY) : dstY;
    const centerBonus = dstX === 2 ? 2 : (dstX === 1 || dstX === 3 ? 1 : 0);
    return 500 + rankBonus * 4 + centerBonus;
  }
  case MOVE_TYPE_CODE.SACRIFICE:
    return 100;
  default:
    return 0;
  }
};

const orderPackedMoves = (board, moves, prios, count, curSide, preferredPackedMove) => {
  if (count <= 1) {
    return;
  }
  for (let i = 0; i < count; i++) {
    prios[i] = getPackedMovePriority(board, moves[i], curSide, preferredPackedMove);
  }
  // Stable insertion sort avoids O(n log n) priority recomputations and extra closures.
  for (let i = 1; i < count; i++) {
    const move = moves[i];
    const prio = prios[i];
    let j = i - 1;
    while (j >= 0 && prios[j] < prio) {
      moves[j + 1] = moves[j];
      prios[j + 1] = prios[j];
      j--;
    }
    moves[j + 1] = move;
    prios[j + 1] = prio;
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

const isCachedPackedMoveLegal = (board, packedMove, curSide, depth) => {
  if (packedMove === NO_PACKED_MOVE) {
    return depth !== 0;
  }
  const typeCode = (packedMove >>> 12) & 0xF;
  const type = MOVE_TYPE_BY_CODE[typeCode];
  if (type === undefined) {
    return false;
  }
  const srcIdx = (packedMove >>> 6) & 0x3F;
  if (board._isMutable === true && depth !== 0) {
    if (srcIdx >= 40) return false;
    const code = board._codes[srcIdx];
    return code !== 0 && (code & 8) === (curSide === Side.BLACK ? 8 : 0);
  }
  const dstIdx = packedMove & 0x3F;
  const x1 = srcIdx % 5;
  const y1 = (srcIdx / 5) | 0;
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
    const x2 = dstIdx % 5;
    const y2 = (dstIdx / 5) | 0;
    if (y2 < 0 || y2 >= rows.length || !Array.isArray(rows[y2]) ||
        x2 < 0 || x2 >= rows[y2].length) {
      return false;
    }
    return piece.computeMoveType(board, x2, y2) === type;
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
  const _evalKeyHi = new Uint32Array(EVAL_CACHE_SIZE);
  const _evalKeyLo = new Uint32Array(EVAL_CACHE_SIZE);
  const _evalVal = new Float64Array(EVAL_CACHE_SIZE);
  const _evalStm = new Uint8Array(EVAL_CACHE_SIZE);
  const _hashBuf = new Uint32Array(2);
  const _probeOutPacked = { score: 0, depth: 0, bound: 0, packedMove: NO_PACKED_MOVE };
  const _plyMoves = Array.from({ length: MAX_PLY }, () => new Int32Array(128));
  const _plyPrios = Array.from({ length: MAX_PLY }, () => new Int32Array(128));
  const _counterMoves = new Int32Array(1600);
  const _mutableBoard = new MutableSearchBoard();
  _mutableBoard._fastMode = true;

  // START: analytics
  this.whiteCache = createSideCacheView(_tt, Side.WHITE);
  this.blackCache = createSideCacheView(_tt, Side.BLACK);
  this.cacheHits = 0;
  this.evalCacheHits = 0;
  let startTime = 0;
  let endTime = 0;
  this.lastDuration = () => {
    return endTime - startTime;
  };
  // END: analytics


  const nextSide = (side) => {
    return side === Side.WHITE ? Side.BLACK : Side.WHITE;
  };

  const isPromoPacked = (packedMove) => {
    if (packedMove === NO_PACKED_MOVE) {
      return false;
    }
    const tc = (packedMove >>> 12) & 0xF;
    return tc === MOVE_TYPE_CODE.PROMOTION || tc === MOVE_TYPE_CODE.PROMOTION_ATTACK;
  };

  /**
   * Evaluates 2 promotion boards (Rook / Knight) and returns best scalar score,
   * setting searchCtx.lastBound (and searchCtx.lastPromotion at root).
   */
  const evalTwoChoices = (
    b0, b1, alpha, beta, curSide, depth, depthLimit, searchCtx
  ) => {
    const alphaWindow = alpha;
    const betaWindow = beta;
    const isMax = playingSide !== curSide;
    let bestScore = searchNode(b0, alpha, beta, curSide, depth, depthLimit, searchCtx, NO_PACKED_MOVE);
    if (searchCtx.timedOut) {
      return NaN;
    }
    let bestPromo = PieceType.ROOK;
    if (isMax) {
      alpha = Math.max(alpha, bestScore);
    } else {
      beta = Math.min(beta, bestScore);
    }
    if (beta > alpha) {
      const s1 = searchNode(b1, alpha, beta, curSide, depth, depthLimit, searchCtx, NO_PACKED_MOVE);
      if (searchCtx.timedOut) {
        return NaN;
      }
      if ((isMax && s1 > bestScore) || (!isMax && s1 < bestScore)) {
        bestScore = s1;
        bestPromo = PieceType.KNIGHT;
      }
    }
    if (depth - 1 === searchCtx.rootDepth) {
      searchCtx.lastPromotion = bestPromo;
    }
    if (bestScore <= alphaWindow) {
      searchCtx.lastBound = TT_BOUND.UPPER;
    } else if (bestScore >= betaWindow) {
      searchCtx.lastBound = TT_BOUND.LOWER;
    } else {
      searchCtx.lastBound = TT_BOUND.EXACT;
    }
    return bestScore;
  };

  /**
   * Evaluates a 2-outcome chance node E = p1 * v1 + p2 * v2 with exact Star1
   * alpha-beta bounds over [VALUE_MIN, VALUE_MAX], zero wrapper allocations.
   */
  const evalChanceTwoBranches = (
    b1a, b1b, p1, b2a, b2b, p2,
    alpha, beta, nextCurSide, nextDepth, depthLimit, searchCtx
  ) => {
    if (p1 === 0) {
      return b2b === null
        ? searchNode(b2a, alpha, beta, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
        : evalTwoChoices(b2a, b2b, alpha, beta, nextCurSide, nextDepth, depthLimit, searchCtx);
    }
    if (p2 === 0) {
      return b1b === null
        ? searchNode(b1a, alpha, beta, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
        : evalTwoChoices(b1a, b1b, alpha, beta, nextCurSide, nextDepth, depthLimit, searchCtx);
    }

    let a1 = Number.isFinite(alpha)
      ? (alpha - p2 * VALUE_MAX) / p1
      : -Infinity;
    let b1 = Number.isFinite(beta)
      ? (beta - p2 * VALUE_MIN) / p1
      : Infinity;

    if (a1 >= VALUE_MAX) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return VALUE_MAX;
    }
    if (b1 <= VALUE_MIN) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return VALUE_MIN;
    }
    if (a1 >= b1) {
      a1 = -Infinity;
      b1 = Infinity;
    }

    let v1 = b1b === null
      ? searchNode(b1a, a1, b1, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
      : evalTwoChoices(b1a, b1b, a1, b1, nextCurSide, nextDepth, depthLimit, searchCtx);
    if (searchCtx.timedOut) {
      return NaN;
    }
    let bound1 = searchCtx.lastBound;
    let upperE = p1 * v1 + p2 * VALUE_MAX;
    let lowerE = p1 * v1 + p2 * VALUE_MIN;

    if (bound1 === TT_BOUND.UPPER && upperE <= alpha) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return upperE;
    }
    if (bound1 === TT_BOUND.LOWER && lowerE >= beta) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return lowerE;
    }
    if (bound1 !== TT_BOUND.EXACT) {
      v1 = b1b === null
        ? searchNode(b1a, -Infinity, Infinity, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
        : evalTwoChoices(b1a, b1b, -Infinity, Infinity, nextCurSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      upperE = p1 * v1 + p2 * VALUE_MAX;
      lowerE = p1 * v1 + p2 * VALUE_MIN;
    }

    if (upperE <= alpha) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return upperE;
    }
    if (lowerE >= beta) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return lowerE;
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

    let v2 = b2b === null
      ? searchNode(b2a, a2, b2, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
      : evalTwoChoices(b2a, b2b, a2, b2, nextCurSide, nextDepth, depthLimit, searchCtx);
    if (searchCtx.timedOut) {
      return NaN;
    }
    let bound2 = searchCtx.lastBound;
    let score = p1 * v1 + p2 * v2;
    if ((bound2 === TT_BOUND.UPPER && score > alpha) ||
        (bound2 === TT_BOUND.LOWER && score < beta)) {
      v2 = b2b === null
        ? searchNode(b2a, -Infinity, Infinity, nextCurSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
        : evalTwoChoices(b2a, b2b, -Infinity, Infinity, nextCurSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bound2 = searchCtx.lastBound;
      score = p1 * v1 + p2 * v2;
    }

    searchCtx.lastBound = bound2;
    return score;
  };

  const evalMutableBranch = (
    board, x1, y1, x2, y2, typeCode, outcome, isPromo,
    alpha, beta, oppSide, nextDepth, depthLimit, searchCtx
  ) => {
    if (!isPromo) {
      if (typeCode === MOVE_TYPE_CODE.ATTACK) {
        board.makeAttackMove(x1, y1, x2, y2, outcome === EngineOutcome.ALWAYS_WIN);
        const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
        board.unmakeAttackMove();
        return s;
      }
      board.makeMoveCoords(x1, y1, x2, y2, typeCode, outcome, null);
      const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
      board.unmakeMove();
      return s;
    }
    const alphaWindow = alpha;
    const betaWindow = beta;
    const isMax = playingSide !== oppSide;
    board.makeMoveCoords(x1, y1, x2, y2, typeCode, outcome, PieceType.ROOK);
    let bestScore = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
    board.unmakeMove();
    if (searchCtx.timedOut) {
      return NaN;
    }
    let bestPromo = PieceType.ROOK;
    if (isMax) {
      alpha = Math.max(alpha, bestScore);
    } else {
      beta = Math.min(beta, bestScore);
    }
    if (beta > alpha) {
      board.makeMoveCoords(x1, y1, x2, y2, typeCode, outcome, PieceType.KNIGHT);
      const s1 = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
      board.unmakeMove();
      if (searchCtx.timedOut) {
        return NaN;
      }
      if ((isMax && s1 > bestScore) || (!isMax && s1 < bestScore)) {
        bestScore = s1;
        bestPromo = PieceType.KNIGHT;
      }
    }
    if (nextDepth - 1 === searchCtx.rootDepth) {
      searchCtx.lastPromotion = bestPromo;
    }
    if (bestScore <= alphaWindow) {
      searchCtx.lastBound = TT_BOUND.UPPER;
    } else if (bestScore >= betaWindow) {
      searchCtx.lastBound = TT_BOUND.LOWER;
    } else {
      searchCtx.lastBound = TT_BOUND.EXACT;
    }
    return bestScore;
  };

  /**
   * Lazy Star1 two-outcome chance node using in-place make/unmake.
   * Branch 2 is never made or searched if branch 1 produces a Star1 cutoff.
   */
  const evalMutableChance = (
    board, x1, y1, x2, y2, typeCode,
    outcome1, isPromo1, p1,
    outcome2, isPromo2, p2,
    alpha, beta, oppSide, nextDepth, depthLimit, searchCtx,
    fixedV1 = NaN, fixedV2 = NaN,
    nodeMin = VALUE_MIN, nodeMax = VALUE_MAX
  ) => {
    if (p1 === 0) {
      if (!Number.isNaN(fixedV2)) {
        searchCtx.lastBound = TT_BOUND.EXACT;
        return fixedV2;
      }
      return evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome2, isPromo2,
        alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }
    if (p2 === 0) {
      if (!Number.isNaN(fixedV1)) {
        searchCtx.lastBound = TT_BOUND.EXACT;
        return fixedV1;
      }
      return evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome1, isPromo1,
        alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    let v1;
    let bound1;
    if (!Number.isNaN(fixedV1)) {
      v1 = fixedV1;
      bound1 = TT_BOUND.EXACT;
    } else {
      let a1 = Number.isFinite(alpha) ? (alpha - p2 * nodeMax) / p1 : -Infinity;
      let b1 = Number.isFinite(beta) ? (beta - p2 * nodeMin) / p1 : Infinity;
      if (a1 >= nodeMax) {
        searchCtx.lastBound = TT_BOUND.UPPER;
        return nodeMax;
      }
      if (b1 <= nodeMin) {
        searchCtx.lastBound = TT_BOUND.LOWER;
        return nodeMin;
      }
      if (a1 >= b1) {
        a1 = -Infinity;
        b1 = Infinity;
      }

      v1 = evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome1, isPromo1,
        a1, b1, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bound1 = searchCtx.lastBound;
    }
    const useLocalBounds = nextDepth > depthLimit &&
      Number.isNaN(fixedV1) &&
      Number.isNaN(fixedV2) &&
      nodeMin === VALUE_MIN &&
      nodeMax === VALUE_MAX;
    let effMin = useLocalBounds ? Math.max(VALUE_MIN, v1 - 100) : nodeMin;
    let effMax = useLocalBounds ? Math.min(VALUE_MAX, v1 + 100) : nodeMax;
    let upperE = p1 * v1 + p2 * effMax;
    let lowerE = p1 * v1 + p2 * effMin;

    if (bound1 === TT_BOUND.UPPER && upperE <= alpha) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return upperE;
    }
    if (bound1 === TT_BOUND.LOWER && lowerE >= beta) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return lowerE;
    }
    if (bound1 !== TT_BOUND.EXACT) {
      v1 = evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome1, isPromo1,
        -Infinity, Infinity, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      if (useLocalBounds) {
        effMin = Math.max(VALUE_MIN, v1 - 100);
        effMax = Math.min(VALUE_MAX, v1 + 100);
      }
      upperE = p1 * v1 + p2 * effMax;
      lowerE = p1 * v1 + p2 * effMin;
    }

    if (upperE <= alpha) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return upperE;
    }
    if (lowerE >= beta) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return lowerE;
    }

    let v2;
    let bound2;
    if (!Number.isNaN(fixedV2)) {
      v2 = fixedV2;
      bound2 = TT_BOUND.EXACT;
    } else {
      let a2 = Number.isFinite(alpha) ? (alpha - p1 * v1) / p2 : -Infinity;
      let b2 = Number.isFinite(beta) ? (beta - p1 * v1) / p2 : Infinity;
      if (a2 >= b2) {
        a2 = -Infinity;
        b2 = Infinity;
      }

      v2 = evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome2, isPromo2,
        a2, b2, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bound2 = searchCtx.lastBound;
    }
    let score = p1 * v1 + p2 * v2;
    if ((bound2 === TT_BOUND.UPPER && score > alpha) ||
        (bound2 === TT_BOUND.LOWER && score < beta)) {
      v2 = evalMutableBranch(
        board, x1, y1, x2, y2, typeCode, outcome2, isPromo2,
        -Infinity, Infinity, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bound2 = searchCtx.lastBound;
      score = p1 * v1 + p2 * v2;
    }

    searchCtx.lastBound = bound2;
    return score;
  };

  const evalMovePacked = (
    board, packedMove, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx
  ) => {
    const typeCode = (packedMove >>> 12) & 0xF;
    const srcIdx = (packedMove >>> 6) & 0x3F;
    const dstIdx = packedMove & 0x3F;
    const x1 = srcIdx % 5;
    const y1 = (srcIdx / 5) | 0;
    const x2 = dstIdx % 5;
    const y2 = (dstIdx / 5) | 0;

    if (board._isMutable === true) {
      if (typeCode === MOVE_TYPE_CODE.MOVE) {
        board.makeQuietMove(x1, y1, x2, y2);
        const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE, srcIdx * 40 + dstIdx);
        board.unmakeQuietMove();
        return s;
      }
      if (typeCode === MOVE_TYPE_CODE.CASTLE ||
          typeCode === MOVE_TYPE_CODE.SACRIFICE) {
        return evalMutableBranch(
          board, x1, y1, x2, y2, typeCode, EngineOutcome.NONE, false,
          alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
        return evalMutableBranch(
          board, x1, y1, x2, y2, typeCode, EngineOutcome.NONE, true,
          alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      const codes = board._codes;
      const powers = board._powers;
      if (typeCode === MOVE_TYPE_CODE.ATTACK) {
        const at = codes[srcIdx] & 7;
        const dt = codes[dstIdx] & 7;
        const ap = (dt === 4 && at !== 4) ? 0 : powers[srcIdx];
        const dp = (at === 4 && dt !== 4) ? 0 : powers[dstIdx];
        const odds = winOddsFast(ap, dp);
        const atkSideIsPlaying = oppSide !== playingSide;
        const fixedWin = dt === 4 ? (atkSideIsPlaying ? 184 : -184) : NaN;
        const fixedLose = at === 4 ? (atkSideIsPlaying ? -184 : 184) : NaN;
        const winFirst = dt === 4 || odds >= 0.5;
        return winFirst
          ? evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_WIN, false, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedWin, fixedLose)
          : evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, false, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedLose, fixedWin);
      }
      if (typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
        const odds = winOddsFast(powers[srcIdx], powers[y1 * 5 + x2]);
        return odds >= 0.5
          ? evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_WIN, false, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx)
          : evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, false, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
        const dt = codes[dstIdx] & 7;
        if (dt === 1) {
          return evalMutableBranch(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_WIN, true, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
        }
        const ap = dt === 4 ? 0 : powers[srcIdx];
        const odds = winOddsFast(ap, powers[dstIdx]);
        const fixedWin = dt === 4 ? (oppSide !== playingSide ? 184 : -184) : NaN;
        if (dt === 4 && nextDepth - 1 === searchCtx.rootDepth) {
          searchCtx.lastPromotion = PieceType.ROOK;
        }
        const winFirst = dt === 4 || odds >= 0.5;
        return winFirst
          ? evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_WIN, true, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedWin, NaN)
          : evalMutableChance(board, x1, y1, x2, y2, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, true, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NaN, fixedWin);
      }
      throw new Error(`Invalid move type code: ${typeCode}`);
    }

    const isSB = board instanceof SearchBoard;

    if (typeCode === MOVE_TYPE_CODE.MOVE ||
        typeCode === MOVE_TYPE_CODE.CASTLE ||
        typeCode === MOVE_TYPE_CODE.SACRIFICE) {
      const nextBoard = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MOVE_TYPE_BY_CODE[typeCode])
        : board.makeMove([x1, y1], [x2, y2]);
      return searchNode(nextBoard, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
    }

    if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
      let bRook;
      let bKnight;
      if (isSB) {
        bRook = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION, EngineOutcome.NONE, PieceType.ROOK);
        bKnight = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION, EngineOutcome.NONE, PieceType.KNIGHT);
      } else {
        const pending = board.makeMove([x1, y1], [x2, y2]);
        bRook = pending.setPromotion(PieceType.ROOK);
        bKnight = pending.setPromotion(PieceType.KNIGHT);
      }
      return evalTwoChoices(bRook, bKnight, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    if (typeCode === MOVE_TYPE_CODE.ATTACK) {
      const attacker = board.getPieceAt(x1, y1);
      const defender = board.getPieceAt(x2, y2);
      const odds = computePieceWinOdds(attacker, defender);
      const bWin = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MoveType.ATTACK, EngineOutcome.ALWAYS_WIN)
        : board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_WIN);
      const bLose = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MoveType.ATTACK, EngineOutcome.ALWAYS_LOSE)
        : board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_LOSE);
      const winFirst = (defender && defender.type === PieceType.KING) || odds >= 0.5;
      return winFirst
        ? evalChanceTwoBranches(bWin, null, odds, bLose, null, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx)
        : evalChanceTwoBranches(bLose, null, 1 - odds, bWin, null, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    if (typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
      const attacker = board.getPieceAt(x1, y1);
      const epPiece = board.getPieceAt(x2, y1);
      const odds = computePieceWinOdds(attacker, epPiece);
      const bWin = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MoveType.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_WIN)
        : board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_WIN);
      const bLose = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MoveType.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_LOSE)
        : board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_LOSE);
      return odds >= 0.5
        ? evalChanceTwoBranches(bWin, null, odds, bLose, null, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx)
        : evalChanceTwoBranches(bLose, null, 1 - odds, bWin, null, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
      const attacker = board.getPieceAt(x1, y1);
      const defender = board.getPieceAt(x2, y2);
      const odds = computePieceWinOdds(attacker, defender);
      let bWinRook;
      let bWinKnight;
      let bLose;
      if (isSB) {
        bLose = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_LOSE);
        bWinRook = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.ROOK);
        bWinKnight = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT);
      } else {
        const promoBoard = board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_WIN);
        bLose = board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_LOSE);
        bWinRook = promoBoard.setPromotion(PieceType.ROOK);
        bWinKnight = promoBoard.setPromotion(PieceType.KNIGHT);
      }
      const winFirst = (defender && defender.type === PieceType.KING) || odds >= 0.5;
      return winFirst
        ? evalChanceTwoBranches(bWinRook, bWinKnight, odds, bLose, null, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx)
        : evalChanceTwoBranches(bLose, null, 1 - odds, bWinRook, bWinKnight, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    throw new Error(`Invalid move type code: ${typeCode}`);
  };

  const getDepthLimitForBoard = (board) => {
    let pieceCount = 0;
    if (board._isMutable === true) {
      const codes = board._codes;
      for (let sq = 0; sq < 40; sq++) {
        if (codes[sq] !== 0) pieceCount++;
      }
    } else {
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
    const searchBoard = depth === 0
      ? (_mutableBoard.loadFromBoard(board) ? _mutableBoard : board)
      : board;
    const depthLimit = getDepthLimitForBoard(searchBoard);
    const {
      alpha: rootAlpha = -Infinity,
      beta: rootBeta = Infinity,
      curSide = playingSide
    } = state;
    const searchCtx = {
      deadlineMs: startMs + timeLimitMillis,
      timedOut: false,
      nodes: 0,
      enforceDeadline: true,
      lastBound: TT_BOUND.EXACT,
      lastPromotion: null,
      rootDepth: depth,
      rootBestPacked: NO_PACKED_MOVE,
      rootBestPromotion: null,
      rootRemainingDepth: 0
    };

    const buildRootAction = (packedMove, promotion) => {
      const action = unpackAction(packedMove);
      if (action &&
          promotion !== null &&
          (action.type === MoveType.PROMOTION || action.type === MoveType.PROMOTION_ATTACK)) {
        action.promotion = promotion;
      }
      return action;
    };

    if (depth !== 0) {
      const score = searchNode(
        searchBoard, rootAlpha, rootBeta, curSide, depth, depthLimit, searchCtx, NO_PACKED_MOVE);
      endTime = nowMs();
      if (searchCtx.timedOut) {
        return null;
      }
      const bound = searchCtx.lastBound;
      return {
        score,
        action: buildRootAction(searchCtx.rootBestPacked, searchCtx.rootBestPromotion),
        depth,
        remainingDepth: searchCtx.rootRemainingDepth,
        bound,
        flag: TT_BOUND_FLAG[bound]
      };
    }

    this.cacheHits = 0;
    this.evalCacheHits = 0;
    _counterMoves.fill(0);
    _tt.nextGeneration();
    let h1;
    let h2;
    if (searchBoard._isFastBoard === true) {
      h1 = searchBoard._h1;
      h2 = searchBoard._h2;
    } else {
      computeBoardHashParts(searchBoard, _hashBuf);
      h1 = _hashBuf[0];
      h2 = _hashBuf[1];
    }
    const rootDrawRisk = searchBoard._isFastBoard === true &&
      (searchBoard._hasRepRisk || searchBoard.halfMoveClock >= DRAW_RISK_HALF_MOVE_THRESHOLD);
    _probeOutPacked.packedMove = NO_PACKED_MOVE;
    _probeOutPacked.bound = 0;
    if (!rootDrawRisk &&
        _tt.probePacked(h1, h2, curSide, toDepthKey(depthLimit), _probeOutPacked) &&
        _probeOutPacked.bound === TT_BOUND.EXACT &&
        !isPromoPacked(_probeOutPacked.packedMove) &&
        isCachedPackedMoveLegal(searchBoard, _probeOutPacked.packedMove, curSide, depth)) {
      this.cacheHits++;
      endTime = nowMs();
      return {
        score: _probeOutPacked.score,
        action: unpackAction(_probeOutPacked.packedMove),
        depth: 0,
        remainingDepth: fromDepthKey(_probeOutPacked.depth),
        bound: TT_BOUND.EXACT,
        flag: TT_BOUND_FLAG[TT_BOUND.EXACT]
      };
    }

    let pvPacked = NO_PACKED_MOVE;
    let completedResult = null;
    let firstIterResult = null;
    for (let iterDepth = 0; iterDepth <= depthLimit; iterDepth++) {
      if (iterDepth > 0 && nowMs() >= searchCtx.deadlineMs) {
        break;
      }
      searchCtx.timedOut = false;
      searchCtx.enforceDeadline = iterDepth > 0;
      searchCtx.rootBestPacked = NO_PACKED_MOVE;
      searchCtx.rootBestPromotion = null;
      searchCtx.rootRemainingDepth = 0;

      const score = searchNode(
        searchBoard, rootAlpha, rootBeta, curSide, depth, iterDepth, searchCtx, pvPacked);
      if (iterDepth === 0) {
        const bound = searchCtx.lastBound;
        firstIterResult = {
          score,
          action: buildRootAction(searchCtx.rootBestPacked, searchCtx.rootBestPromotion),
          depth: 0,
          remainingDepth: searchCtx.rootRemainingDepth,
          bound,
          flag: TT_BOUND_FLAG[bound]
        };
      }

      if (searchCtx.timedOut) {
        break;
      }

      if (searchCtx.rootBestPacked !== NO_PACKED_MOVE) {
        const bound = searchCtx.lastBound;
        completedResult = {
          score,
          action: buildRootAction(searchCtx.rootBestPacked, searchCtx.rootBestPromotion),
          depth: 0,
          remainingDepth: searchCtx.rootRemainingDepth,
          bound,
          flag: TT_BOUND_FLAG[bound]
        };
        pvPacked = searchCtx.rootBestPacked;
      } else if (iterDepth === 0) {
        break;
      }
    }

    endTime = nowMs();
    return completedResult !== null ? completedResult : firstIterResult;
  };

  const searchNode = (
    board, alpha, beta, curSide, depth, depthLimit, searchCtx, pvPackedMove, prevMoveKey = -1) => {
    if (searchCtx.enforceDeadline &&
        (++searchCtx.nodes & 511) === 0 &&
        nowMs() >= searchCtx.deadlineMs) {
      searchCtx.timedOut = true;
      return NaN;
    }

    const remainingDepth = Math.max(0, Math.min(MAX_TT_DEPTH, depthLimit - depth));
    const isSearchRep = depth > 0 && board._isSearchRep === true;
    if (board.gameStatus !== GameStatus.IN_PROGRESS || isSearchRep || depth > depthLimit) {
      searchCtx.lastBound = TT_BOUND.EXACT;
      if (depth === searchCtx.rootDepth) {
        searchCtx.rootBestPacked = NO_PACKED_MOVE;
        searchCtx.rootRemainingDepth = remainingDepth;
      }
      if (board.gameStatus === GameStatus.DRAW || isSearchRep) {
        return drawContemptScore(board, playingSide);
      }
      if (board._isMutable === true && board.gameStatus === GameStatus.IN_PROGRESS) {
        const stm = board.sideToMove === Side.BLACK ? 2 : 1;
        const eh1 = board._h1 >>> 0;
        const eh2 = board._h2 >>> 0;
        const eIdx = (eh1 ^ eh2 ^ (stm === 2 ? EVAL_STM_MIX : 0)) & EVAL_CACHE_MASK;
        if (_evalStm[eIdx] === stm && _evalKeyHi[eIdx] === eh1 && _evalKeyLo[eIdx] === eh2) {
          this.evalCacheHits++;
          return _evalVal[eIdx];
        }
        const score = evaluateMutable(board, playingSide);
        _evalStm[eIdx] = stm;
        _evalKeyHi[eIdx] = eh1;
        _evalKeyLo[eIdx] = eh2;
        _evalVal[eIdx] = score;
        return score;
      }
      return evaluate(board, playingSide);
    }

    const depthKey = toDepthKey(remainingDepth);
    let h1;
    let h2;
    let isDrawRisk = false;
    if (board._isFastBoard === true) {
      h1 = board._h1;
      h2 = board._h2;
      isDrawRisk = board._hasRepRisk || board.halfMoveClock >= DRAW_RISK_HALF_MOVE_THRESHOLD;
    } else {
      computeBoardHashParts(board, _hashBuf);
      h1 = _hashBuf[0];
      h2 = _hashBuf[1];
    }
    _probeOutPacked.packedMove = NO_PACKED_MOVE;
    _probeOutPacked.bound = 0;
    const ttHit = _tt.probePacked(h1, h2, curSide, depthKey, _probeOutPacked);
    const ttPacked = _probeOutPacked.packedMove;
    const isRoot = depth === searchCtx.rootDepth;
    if (!isDrawRisk &&
        ttHit &&
        !(isRoot && isPromoPacked(ttPacked)) &&
        isCachedPackedMoveLegal(board, ttPacked, curSide, depth)) {
      const ttBound = _probeOutPacked.bound;
      const ttRemainingDepth = fromDepthKey(_probeOutPacked.depth);
      if (ttBound === TT_BOUND.EXACT) {
        this.cacheHits++;
        searchCtx.lastBound = TT_BOUND.EXACT;
        if (isRoot) {
          searchCtx.rootBestPacked = ttPacked;
          searchCtx.rootRemainingDepth = ttRemainingDepth;
        }
        return _probeOutPacked.score;
      }
      if (ttBound === TT_BOUND.LOWER) {
        alpha = Math.max(alpha, _probeOutPacked.score);
      } else if (ttBound === TT_BOUND.UPPER) {
        beta = Math.min(beta, _probeOutPacked.score);
      }
      if (alpha >= beta) {
        this.cacheHits++;
        searchCtx.lastBound = ttBound;
        if (isRoot) {
          searchCtx.rootBestPacked = ttPacked;
          searchCtx.rootRemainingDepth = ttRemainingDepth;
        }
        return _probeOutPacked.score;
      }
    }

    const alphaWindow = alpha;
    const betaWindow = beta;
    const isMax = curSide === playingSide;
    const isMin = !isMax;
    const moves = depth < MAX_PLY ? _plyMoves[depth] : new Int32Array(128);
    const prios = depth < MAX_PLY ? _plyPrios[depth] : new Int32Array(128);
    const moveCount = genPackedActions(board, curSide, moves);
    if (moveCount === 0) {
      searchCtx.lastBound = TT_BOUND.EXACT;
      if (isRoot) {
        searchCtx.rootBestPacked = NO_PACKED_MOVE;
        searchCtx.rootRemainingDepth = remainingDepth;
      }
      return evaluate(board, playingSide);
    }

    const preferred = pvPackedMove !== NO_PACKED_MOVE ? pvPackedMove : ttPacked;
    orderPackedMoves(board, moves, prios, moveCount, curSide, preferred);
    const cmMove = (prevMoveKey >= 0 && prevMoveKey < 1600) ? _counterMoves[prevMoveKey] : 0;
    if (cmMove !== 0 && cmMove !== preferred && moveCount > 1) {
      for (let i = 1; i < moveCount; i++) {
        if (moves[i] === cmMove && prios[i] < 1000) {
          const mp = prios[i] + 300;
          let j = i - 1;
          while (j >= 0 && prios[j] < mp) {
            moves[j + 1] = moves[j];
            prios[j + 1] = prios[j];
            j--;
          }
          moves[j + 1] = cmMove;
          prios[j + 1] = mp;
          break;
        }
      }
    }

    const oppSide = nextSide(curSide);
    const nextDepth = depth + 1;
    const allowPvs = remainingDepth >= 1;
    let bestScore = isMax ? -Infinity : Infinity;
    let bestPacked = NO_PACKED_MOVE;
    let bestPromo = null;
    for (let i = 0; i < moveCount; i++) {
      const packedMove = moves[i];
      if (isRoot) {
        searchCtx.lastPromotion = null;
      }
      let score;
      const tc = (packedMove >>> 12) & 0xF;
      const isDet = tc === MOVE_TYPE_CODE.MOVE ||
        tc === MOVE_TYPE_CODE.CASTLE ||
        tc === MOVE_TYPE_CODE.SACRIFICE ||
        tc === MOVE_TYPE_CODE.PROMOTION;
      if (i > 0 && allowPvs && isDet && (beta - alpha) > PVS_EPS &&
          (isMax ? Number.isFinite(alpha) : Number.isFinite(beta))) {
        if (isMax) {
          score = evalMovePacked(
            board, packedMove, alpha, alpha + PVS_EPS, oppSide, nextDepth, depthLimit, searchCtx);
          if (searchCtx.timedOut) {
            return NaN;
          }
          if (score > alpha && score < beta && searchCtx.lastBound !== TT_BOUND.EXACT) {
            if (isRoot) {
              searchCtx.lastPromotion = null;
            }
            score = evalMovePacked(
              board, packedMove, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
          }
        } else {
          score = evalMovePacked(
            board, packedMove, beta - PVS_EPS, beta, oppSide, nextDepth, depthLimit, searchCtx);
          if (searchCtx.timedOut) {
            return NaN;
          }
          if (score < beta && score > alpha && searchCtx.lastBound !== TT_BOUND.EXACT) {
            if (isRoot) {
              searchCtx.lastPromotion = null;
            }
            score = evalMovePacked(
              board, packedMove, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
          }
        }
      } else {
        score = evalMovePacked(
          board, packedMove, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      if (searchCtx.timedOut) {
        return NaN;
      }

      if (isMax && bestScore < score) {
        bestScore = score;
        bestPacked = packedMove;
        if (isRoot) {
          bestPromo = searchCtx.lastPromotion;
        }
        alpha = Math.max(alpha, bestScore);
        if (beta <= alpha) {
          if (prevMoveKey >= 0 && prevMoveKey < 1600 && ((packedMove >>> 12) & 0xF) === MOVE_TYPE_CODE.MOVE) {
            _counterMoves[prevMoveKey] = packedMove;
          }
          break;
        }
      } else if (isMin && bestScore > score) {
        bestScore = score;
        bestPacked = packedMove;
        if (isRoot) {
          bestPromo = searchCtx.lastPromotion;
        }
        beta = Math.min(beta, bestScore);
        if (beta <= alpha) {
          if (prevMoveKey >= 0 && prevMoveKey < 1600 && ((packedMove >>> 12) & 0xF) === MOVE_TYPE_CODE.MOVE) {
            _counterMoves[prevMoveKey] = packedMove;
          }
          break;
        }
      }
    }

    if (searchCtx.timedOut) {
      return NaN;
    }

    let bound;
    if (bestScore <= alphaWindow) {
      bound = TT_BOUND.UPPER;
    } else if (bestScore >= betaWindow) {
      bound = TT_BOUND.LOWER;
    } else {
      bound = TT_BOUND.EXACT;
    }

    if (!isDrawRisk) {
      _tt.storePacked(h1, h2, curSide, bestScore, bestPacked, depthKey, bound);
    }
    searchCtx.lastBound = bound;
    if (isRoot) {
      searchCtx.rootBestPacked = bestPacked;
      searchCtx.rootBestPromotion = bestPromo;
      searchCtx.rootRemainingDepth = remainingDepth;
    }
    return bestScore;
  };

  const resetCache = () => {
    _tt.clear();
    _evalStm.fill(0);
    this.cacheHits = 0;
    this.evalCacheHits = 0;
  };
}
