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
  DRAW_HALFMOVE_LIMIT,
  EngineOutcome
} from '../core/board.mjs';
import {
  checkNotNullOrUndefined,
  checkArgument
} from '../core/preconditions.mjs';
import {
  TranspositionTable3Way,
  TT_BOUND,
  TT_BOUND_FLAG,
  NO_PACKED_MOVE,
  MOVE_TYPE_CODE,
  MOVE_TYPE_BY_CODE,
  unpackAction
} from '../ai/transpositionTable.mjs';
import {genPackedActions, evaluate, evaluateMutable, winOddsFast} from '../ai/eval.mjs';
import {
  computeBoardHashParts,
  EP_HI,
  EP_LO,
  mix32,
  SIDE_TO_MOVE_HI,
  SIDE_TO_MOVE_LO
} from '../ai/boardHash.mjs';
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
const KING_SCORE = 184;
const ROOK_SCORE = 5.0;
const KNIGHT_SCORE = 2.5;
const PAWN_SCORE = 1.0;

// Exact conserved potential for sacrifice chains: phi(p) = p + 1 (p >= 0), 0.5 (p < 0).
const sacPower = (ownerPow, sacPow) => {
  if (ownerPow < 0) {
    if (ownerPow > sacPow) return ownerPow;
    if (ownerPow === sacPow) return ownerPow + 1;
    return sacPow;
  }
  if (sacPow < 0) return ownerPow;
  return ownerPow + sacPow + 1;
};

const kingScoreBoundAt = (pow) =>
  KING_SCORE * (Math.trunc((1 + winOddsFast(pow, 0)) * 1000) / 1000);

const SQ_X_BOUND = new Int8Array(40);
const SQ_Y_BOUND = new Int8Array(40);
for (let sq = 0; sq < 40; sq++) {
  SQ_X_BOUND[sq] = sq % 5;
  SQ_Y_BOUND[sq] = (sq / 5) | 0;
}

const ALL_DX = new Int8Array([0, 0, 1, -1, 1, 1, -1, -1]);
const ALL_DY = new Int8Array([-1, 1, 0, 0, -1, 1, -1, 1]);

/**
 * Checks whether `side` has at least one legal attack onto `targetSq` in a single ply.
 * Used for exact 1-ply terminal exclusion in computeBoardBounds.
 */
const canSideAttackSquare = (codes, sideBit, targetSq) => {
  const tx = SQ_X_BOUND[targetSq];
  const ty = SQ_Y_BOUND[targetSq];
  const wantRook = sideBit | 3;
  const wantKnight = sideBit | 2;
  const wantPawn = sideBit | 1;
  const wantKing = sideBit | 4;

  // Rook rays (4 orthogonal)
  for (let d = 0; d < 4; d++) {
    const dx = ALL_DX[d];
    const dy = ALL_DY[d];
    let x = tx + dx;
    let y = ty + dy;
    while (x >= 0 && x < 5 && y >= 0 && y < 8) {
      const c = codes[y * 5 + x];
      if (c !== 0) {
        if (c === wantRook) return true;
        break;
      }
      x += dx;
      y += dy;
    }
  }
  // Knight jumps (2 steps over occupied mid) & King (1 step)
  for (let d = 0; d < 8; d++) {
    const dx = ALL_DX[d];
    const dy = ALL_DY[d];
    const mx = tx + dx;
    const my = ty + dy;
    if (mx < 0 || mx >= 5 || my < 0 || my >= 8) continue;
    const mc = codes[my * 5 + mx];
    if (mc === wantKing) return true;
    if (mc !== 0) {
      const jx = mx + dx;
      const jy = my + dy;
      if (jx >= 0 && jx < 5 && jy >= 0 && jy < 8 && codes[jy * 5 + jx] === wantKnight) {
        return true;
      }
    }
  }
  // Pawn diagonal attack (white pawn attacks upward from ty+1; black downward from ty-1)
  const py = sideBit === 0 ? ty + 1 : ty - 1;
  if (py >= 0 && py < 8) {
    if (tx > 0 && codes[py * 5 + tx - 1] === wantPawn) return true;
    if (tx < 4 && codes[py * 5 + tx + 1] === wantPawn) return true;
  }
  return false;
};

const isKingAdjacentToEnemy = (codes, sideBit, kingSq) => {
  const kx = SQ_X_BOUND[kingSq];
  const ky = SQ_Y_BOUND[kingSq];
  for (let d = 0; d < 8; d++) {
    const nx = kx + ALL_DX[d];
    const ny = ky + ALL_DY[d];
    if (nx < 0 || nx >= 5 || ny < 0 || ny >= 8) continue;
    const c = codes[ny * 5 + nx];
    if (c !== 0 && (c & 8) !== sideBit) return true;
  }
  return false;
};

const computeSideNonKingMax = (
  r, n, pPromo, pNear, pFar, nkCount, maxNK1, maxNK2, phi, hasPromo, sPlies,
  eNK, eMinNK, minPowDrop
) => {
  if (nkCount === 0) return 0;
  let maxPow = maxNK1;
  if (hasPromo && maxPow < 0) maxPow = 0;
  if (sPlies >= 1 && nkCount > 1) {
    if (sPlies === 1) {
      const s = sacPower(maxNK1, maxNK2);
      if (s > maxPow) maxPow = s;
    } else {
      const cap = Math.floor(phi) - 1;
      if (cap > maxPow) maxPow = cap;
    }
  }
  const diff = eNK > 0 ? Math.max(0, maxPow - (eMinNK - minPowDrop)) : 0;
  const odds = winOddsFast(maxPow, 0);
  const eHitsR = eNK + 1 < 4 ? eNK + 1 : 4;
  const eHitsN = eNK + 1 < 8 ? eNK + 1 : 8;
  const rMax = ROOK_SCORE * (1.75 + odds + (11 + Math.max(4, 2 * diff) * eHitsR) / 40.0);
  const nMax = KNIGHT_SCORE * (1.75 + odds + (8 + Math.max(4, 2 + 3 * diff) * eHitsN) / 40.0);
  const pNearMax = PAWN_SCORE * (7.25 + odds);
  const pFarMax = PAWN_SCORE * (2.75 + odds);
  const promoMax = Math.max(pNearMax, rMax, nMax);
  return r * rMax + n * nMax + pPromo * promoMax + pNear * pNearMax + pFar * pFarMax;
};

/**
 * Computes a provably sound [minScore, maxScore] bound for any node reachable
 * from MutableSearchBoard `board` in <= `maxPlies` plies with `nextCurSide` to move.
 *
 * Proof summary (from ai/eval.mjs & core/board.mjs):
 * - Kings can NEVER sacrifice or be sacrificed onto (core/board.mjs, core/king.mjs),
 *   so King power is monotonically non-increasing: kPow - minPowDrop <= kPow' <= kPow.
 * - Non-King potential Phi(p) = (p >= 0 ? p + 1 : 0.5) is non-increasing under
 *   sacrifice, attack (-1), and capture; promoting a pawn resets power to 0, which:
 *   - raises Phi(p < 0) from 0.5 -> 1.0 (+0.5) and clamps NKMaxPow >= 0;
 *   - drops power > 0 to 0, clamping minNK <= 0 for enemy usefulAttackCount.
 * - With `isKnownCapture = true`, ply 1 is a fixed non-sacrifice capture by
 *   `nextCurSide` (only `promoSrcSq` may promote on ply 1 and starts subtree at power 0).
 * - Non-King upper bounds cover max XY (0.75), mobility, power-diff usefulAttackCount
 *   (Rook: 2*diff, Knight: 2+3*diff, King: 4), passed pawn (0.5), promo threat (4.5),
 *   and promotion to max(R, N, P) when reachable.
 * - Draw contempt is kingDiff + clamp(-0.15 - 0.35 * matDiff, -4, +3), bounded by
 *   [pKMin - eKMax - 4, pKMax - eKMin + 3]; terminal win/loss is +/-184 (excluded
 *   when plies === 0 or when plies === 1 && !isKnownCapture proves no immediate King attack/suicide).
 */
export const computeBoardBounds = (
  board, playingSide, nextCurSide, maxPlies, out = new Float64Array(2),
  isKnownCapture = false, promoSrcSq = -1,
  captureSrcSq = -1, captureDstSq = -1, excludeTerminals = false,
  excludeWinTerminal = false
) => {
  if (board._isMutable !== true || board.gameStatus !== GameStatus.IN_PROGRESS) {
    out[0] = VALUE_MIN;
    out[1] = VALUE_MAX;
    return out;
  }
  const codes = board._codes;
  const powers = board._powers;
  const pBit = playingSide === Side.BLACK ? 8 : 0;
  const nBit = nextCurSide === Side.BLACK ? 8 : 0;
  const plies = maxPlies > 0 ? maxPlies : 0;
  let minPowDrop;
  let pPlies;
  let ePlies;
  if (isKnownCapture) {
    const subPlies = plies > 1 ? plies - 1 : 0;
    const oppPlies = (subPlies + 1) >> 1;
    const curPlies = subPlies >> 1;
    minPowDrop = subPlies + 1;
    pPlies = nBit === pBit ? curPlies : oppPlies;
    ePlies = nBit === pBit ? oppPlies : curPlies;
  } else {
    minPowDrop = plies;
    const firstPlies = (plies + 1) >> 1;
    const secondPlies = plies >> 1;
    pPlies = nBit === pBit ? firstPlies : secondPlies;
    ePlies = nBit === pBit ? secondPlies : firstPlies;
  }

  let pHasKing = false; let eHasKing = false;
  let pKingSq = -1; let eKingSq = -1;
  let pKPow = 0; let eKPow = 0;
  let pR = 0; let pN = 0; let pPFar = 0; let pPNear = 0; let pPPromo = 0; let pNK = 0;
  let eR = 0; let eN = 0; let ePFar = 0; let ePNear = 0; let ePPromo = 0; let eNK = 0;
  let pMinNK = 1e9; let pMaxNK1 = -1e9; let pMaxNK2 = -1e9; let pPhi = 0;
  let eMinNK = 1e9; let eMaxNK1 = -1e9; let eMaxNK2 = -1e9; let ePhi = 0;

  for (let sq = 0; sq < 40; sq++) {
    const c = codes[sq];
    if (c === 0) continue;
    const t = c & 7;
    const rawPow = powers[sq];
    if ((c & 8) === pBit) {
      if (t === 4) {
        pHasKing = true;
        pKingSq = sq;
        pKPow = rawPow;
      } else {
        pNK++;
        const isKnownPromo = sq === promoSrcSq;
        const pow = isKnownPromo ? 0 : rawPow;
        let canPromo = isKnownPromo;
        if (t === 3) pR++;
        else if (t === 2) pN++;
        else if (isKnownPromo) {
          pPPromo++;
        } else {
          const y = SQ_Y_BOUND[sq];
          const minDist = (pBit === 0 ? y : 7 - y) - 2 * pPlies;
          if (minDist <= 0) { pPPromo++; canPromo = true; }
          else if (minDist <= 2) pPNear++;
          else pPFar++;
        }
        pPhi += (canPromo && pow < 0) ? 1.0 : (pow >= 0 ? pow + 1 : 0.5);
        if (pow < pMinNK) pMinNK = pow;
        if (canPromo && pMinNK > 0) pMinNK = 0;
        if (pow >= pMaxNK1) { pMaxNK2 = pMaxNK1; pMaxNK1 = pow; }
        else if (pow > pMaxNK2) { pMaxNK2 = pow; }
      }
    } else {
      if (t === 4) {
        eHasKing = true;
        eKingSq = sq;
        eKPow = rawPow;
      } else {
        eNK++;
        const isKnownPromo = sq === promoSrcSq;
        const pow = isKnownPromo ? 0 : rawPow;
        let canPromo = isKnownPromo;
        if (t === 3) eR++;
        else if (t === 2) eN++;
        else if (isKnownPromo) {
          ePPromo++;
        } else {
          const y = SQ_Y_BOUND[sq];
          const minDist = (pBit === 0 ? 7 - y : y) - 2 * ePlies;
          if (minDist <= 0) { ePPromo++; canPromo = true; }
          else if (minDist <= 2) ePNear++;
          else ePFar++;
        }
        ePhi += (canPromo && pow < 0) ? 1.0 : (pow >= 0 ? pow + 1 : 0.5);
        if (pow < eMinNK) eMinNK = pow;
        if (canPromo && eMinNK > 0) eMinNK = 0;
        if (pow >= eMaxNK1) { eMaxNK2 = eMaxNK1; eMaxNK1 = pow; }
        else if (pow > eMaxNK2) { eMaxNK2 = pow; }
      }
    }
  }

  if (!pHasKing || !eHasKing) {
    out[0] = VALUE_MIN;
    out[1] = VALUE_MAX;
    return out;
  }

  const pKMin = kingScoreBoundAt(pKPow - minPowDrop);
  const pKMax = kingScoreBoundAt(pKPow);
  const eKMin = kingScoreBoundAt(eKPow - minPowDrop);
  const eKMax = kingScoreBoundAt(eKPow);
  const pNKMaxSum = computeSideNonKingMax(
    pR, pN, pPPromo, pPNear, pPFar, pNK, pMaxNK1, pMaxNK2, pPhi, pPPromo > 0, pPlies,
    eNK, eMinNK, minPowDrop);
  const eNKMaxSum = computeSideNonKingMax(
    eR, eN, ePPromo, ePNear, ePFar, eNK, eMaxNK1, eMaxNK2, ePhi, ePPromo > 0, ePlies,
    pNK, pMinNK, minPowDrop);

  let lo = pKMin - eKMax - eNKMaxSum - 0.001;
  let hi = pKMax + pNKMaxSum - eKMin + 0.001;
  if (pR + pN + eR + eN - plies <= 2) {
    lo -= 0.6;
    hi += 0.6;
  }
  if (pR + pN + eR + eN + pPPromo + ePPromo > 2) {
    lo -= 1.0;
    hi += 1.0;
  }
  // B20a: multi-attacker King battery (+/-2.50 on turn / +/-1.00 off turn).
  lo -= 2.5;
  hi += 2.5;
  // B28: material-lead trade-down simplification (+/- (6 - majorMinorCount) * 0.20 <= +/-1.20).
  if (pNK > 0 && eNK > 0) {
    const minMm = pR + pN + eR + eN - plies;
    if (minMm < 6) {
      const tdMax = (6 - (minMm > 0 ? minMm : 0)) * 0.2;
      lo -= tdMax;
      hi += tdMax;
    }
  }

  if (plies >= 1) {
    const drawLo = pKMin - eKMax - 4.0;
    const drawHi = pKMax - eKMin + 3.0;
    if (lo > drawLo) lo = drawLo;
    if (hi < drawHi) hi = drawHi;
    if (!excludeTerminals) {
      if (plies === 1 && !isKnownCapture) {
        if (nBit === pBit) {
          if (hi < KING_SCORE && canSideAttackSquare(codes, pBit, eKingSq)) hi = KING_SCORE;
          if (lo > -KING_SCORE && isKingAdjacentToEnemy(codes, pBit, pKingSq)) lo = -KING_SCORE;
        } else {
          if (lo > -KING_SCORE && canSideAttackSquare(codes, nBit, pKingSq)) lo = -KING_SCORE;
          if (hi < KING_SCORE && isKingAdjacentToEnemy(codes, nBit, eKingSq)) hi = KING_SCORE;
        }
      } else if (plies === 2 && isKnownCapture && captureSrcSq >= 0 && captureDstSq >= 0 &&
          ((codes[captureDstSq] & 7) !== 4 || excludeWinTerminal)) {
        const oBit = nBit ^ 8;
        const curKingSq = nBit === pBit ? pKingSq : eKingSq;
        const oppKingSq = nBit === pBit ? eKingSq : pKingSq;
        const savedSrc = codes[captureSrcSq];
        const savedDst = codes[captureDstSq];
        const at = savedSrc & 7;
        const isKingTgt = (savedDst & 7) === 4;
        const isEP = savedDst === 0;
        // Ply 1 clears captureSrcSq in both outcomes; WIN also occupies captureDstSq
        // (and clears epCapSq for en passant). When isKingTgt && excludeWinTerminal,
        // only ALWAYS_LOSE (enemy King survives at captureDstSq) is bounded.
        codes[captureSrcSq] = 0;
        let canNWin;
        if (isKingTgt) {
          canNWin = isKingAdjacentToEnemy(codes, oBit, oppKingSq);
        } else {
          const dx = SQ_X_BOUND[oppKingSq] - SQ_X_BOUND[captureDstSq];
          const dy = SQ_Y_BOUND[oppKingSq] - SQ_Y_BOUND[captureDstSq];
          const dstAdj = dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1;
          canNWin = dstAdj || isKingAdjacentToEnemy(codes, oBit, oppKingSq);
        }
        let canNLose = at === 4 || canSideAttackSquare(codes, oBit, curKingSq);
        if (!canNLose && isEP) {
          const epCapSq = SQ_Y_BOUND[captureSrcSq] * 5 + SQ_X_BOUND[captureDstSq];
          const savedEp = codes[epCapSq];
          codes[captureDstSq] = savedSrc;
          codes[epCapSq] = 0;
          canNLose = canSideAttackSquare(codes, oBit, curKingSq);
          codes[epCapSq] = savedEp;
          codes[captureDstSq] = savedDst;
        }
        codes[captureSrcSq] = savedSrc;
        if (nBit === pBit) {
          if (hi < KING_SCORE && canNWin) hi = KING_SCORE;
          if (lo > -KING_SCORE && canNLose) lo = -KING_SCORE;
        } else {
          if (lo > -KING_SCORE && canNWin) lo = -KING_SCORE;
          if (hi < KING_SCORE && canNLose) hi = KING_SCORE;
        }
      } else {
        if (lo > -KING_SCORE) lo = -KING_SCORE;
        if (hi < KING_SCORE) hi = KING_SCORE;
      }
    }
  }

  out[0] = lo < VALUE_MIN ? VALUE_MIN : lo;
  out[1] = hi > VALUE_MAX ? VALUE_MAX : hi;
  return out;
};

/**
 * Finds a single O(1) legal capture by `side` onto `targetSq` (preferring non-King attacker).
 * Returns NO_PACKED_MOVE if none exists.
 */
const findCaptureOntoSquare = (board, side, targetSq) => {
  const codes = board._codes;
  const sideBit = side === Side.BLACK ? 8 : 0;
  const tc = codes[targetSq];
  if (tc === 0 || (tc & 8) === sideBit) return NO_PACKED_MOVE;
  const tx = SQ_X_BOUND[targetSq];
  const ty = SQ_Y_BOUND[targetSq];
  const promoY = sideBit === 0 ? 0 : 7;
  const wantRook = sideBit | 3;
  const wantKnight = sideBit | 2;
  const wantPawn = sideBit | 1;
  const wantKing = sideBit | 4;
  let kingSrc = -1;

  for (let d = 0; d < 4; d++) {
    const dx = ALL_DX[d];
    const dy = ALL_DY[d];
    let x = tx + dx;
    let y = ty + dy;
    while (x >= 0 && x < 5 && y >= 0 && y < 8) {
      const s = y * 5 + x;
      const c = codes[s];
      if (c !== 0) {
        if (c === wantRook) {
          return (MOVE_TYPE_CODE.ATTACK << 12) | (s << 6) | targetSq;
        }
        break;
      }
      x += dx;
      y += dy;
    }
  }
  const py = sideBit === 0 ? ty + 1 : ty - 1;
  if (py >= 0 && py < 8) {
    const mt = ty === promoY ? MOVE_TYPE_CODE.PROMOTION_ATTACK : MOVE_TYPE_CODE.ATTACK;
    if (tx > 0) {
      const s = py * 5 + tx - 1;
      if (codes[s] === wantPawn) return (mt << 12) | (s << 6) | targetSq;
    }
    if (tx < 4) {
      const s = py * 5 + tx + 1;
      if (codes[s] === wantPawn) return (mt << 12) | (s << 6) | targetSq;
    }
  }
  for (let d = 0; d < 8; d++) {
    const dx = ALL_DX[d];
    const dy = ALL_DY[d];
    const mx = tx + dx;
    const my = ty + dy;
    if (mx < 0 || mx >= 5 || my < 0 || my >= 8) continue;
    const ms = my * 5 + mx;
    const mc = codes[ms];
    if (mc === wantKing) {
      kingSrc = ms;
    } else if (mc !== 0) {
      const jx = mx + dx;
      const jy = my + dy;
      if (jx >= 0 && jx < 5 && jy >= 0 && jy < 8) {
        const js = jy * 5 + jx;
        if (codes[js] === wantKnight) {
          return (MOVE_TYPE_CODE.ATTACK << 12) | (js << 6) | targetSq;
        }
      }
    }
  }
  if (kingSrc >= 0) {
    return (MOVE_TYPE_CODE.ATTACK << 12) | (kingSrc << 6) | targetSq;
  }
  return NO_PACKED_MOVE;
};

const findKingSq = (codes, sideBit) => {
  const want = sideBit | 4;
  for (let sq = 0; sq < 40; sq++) {
    if (codes[sq] === want) return sq;
  }
  return -1;
};

export const drawContemptScore = (board, playingSide) => {
  let matDiff = 0;
  let kingDiff = 0;
  if (board._isMutable === true) {
    const codes = board._codes;
    const powers = board._powers;
    const sideBit = playingSide === Side.BLACK ? 8 : 0;
    for (let sq = 0; sq < 40; sq++) {
      const code = codes[sq];
      if (code === 0) continue;
      const t = code & 7;
      if (t === 4) {
        const kVal = kingScoreBoundAt(powers[sq]);
        kingDiff += (code & 8) === sideBit ? kVal : -kVal;
        continue;
      }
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
        if (piece.type === PieceType.KING) {
          const kVal = kingScoreBoundAt(piece.power || 0);
          kingDiff += piece.side === playingSide ? kVal : -kVal;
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
  let nonKing = -0.15 - 0.35 * matDiff;
  if (nonKing < -4.0) nonKing = -4.0;
  else if (nonKing > 3.0) nonKing = 3.0;
  return nonKing + kingDiff;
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
const PVS_ZERO_TOL = PVS_EPS * 1.001;
const PROBCUT_MIN_DEPTH = 4;
const PROBCUT_SIGMA = 8.0;
const PROBCUT_REDUCTION = 3;
const ENGINE_TT_BUCKETS = 131072; // 131,072 x 3-way 64-byte AoS buckets = 8.0 MiB (393,216 slots)
const EVAL_CACHE_BUCKETS = 16384; // 16,384 x 2-way 32-byte AoS buckets = 512 KiB (32,768 slots x 16B)
const EVAL_CACHE_BUCKET_MASK = EVAL_CACHE_BUCKETS - 1;
const EVAL_STM_HI_1 = SIDE_TO_MOVE_HI[1];
const EVAL_STM_LO_1 = SIDE_TO_MOVE_LO[1];

const QUIET_PRIO_W = new Int16Array(40);
const QUIET_PRIO_B = new Int16Array(40);
const SQ_PAIR_COUNT = 40 * 64; // 2560: direct (m & 0xFFF) = (srcIdx << 6) | dstIdx indexing (max 2535)
const QUIET_HIST_SIZE = 2 * SQ_PAIR_COUNT; // 5120: [sideHistBase + (m & 0xFFF)]
const QUIET_HIST_MAX = 400; // max quiet prio = 530 + 400 = 930 < 1000 (CASTLE)
const KING_RISK_PENALTY = 25;
const KING_QUIET_OFFSET = 35;
const isMoveOrCastle = (tc) =>
  tc === MOVE_TYPE_CODE.MOVE || tc === MOVE_TYPE_CODE.CASTLE;
for (let sq = 0; sq < 40; sq++) {
  const x = SQ_X[sq];
  const y = SQ_Y[sq];
  const centerBonus = x === 2 ? 2 : (x === 1 || x === 3 ? 1 : 0);
  QUIET_PRIO_W[sq] = 500 + (7 - y) * 4 + centerBonus;
  QUIET_PRIO_B[sq] = 500 + y * 4 + centerBonus;
}

/**
 * Computes a deterministic move-ordering priority (higher is searched first)
 * so alpha-beta/Star1 cutoffs trigger early and PV/TT best moves are tried first.
 */
export const getPackedMovePriority = (
  board, packedMove, curSide, preferredPackedMove, quietHistory = null
) => {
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
      if (dt === 1) {
        return 5600;
      }
      const ac = codes[srcIdx];
      let winOdds = 0;
      if (ac !== 0 && dc !== 0) {
        const at = ac & 7;
        const dp = at === 4 ? 0 : powers[dstIdx];
        winOdds = winOddsFast(powers[srcIdx], dp);
      }
      if (winOdds < 0.5) {
        return 3900 + Math.round(winOdds * 200);
      }
      return 5000 + TARGET_CODE_VALUES[dt] * 100 + Math.round(winOdds * 50);
    }
    case MOVE_TYPE_CODE.PROMOTION: {
      const dt = codes[dstIdx] & 7;
      return dt === 0 ? 4500 : (dt === 1 ? 4300 : (dt === 2 ? 3800 : 150));
    }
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
      const ev = winOdds * TARGET_CODE_VALUES[dt] - (1 - winOdds) * (at === 4 ? KING_RISK_PENALTY : TARGET_CODE_VALUES[at]);
      if (ev < 0 || (at === 4 && winOdds < 0.75)) {
        const p = 200 + Math.round(ev * 20);
        return p < 0 ? 0 : p;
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
      let p = 500 + rankBonus * 4 + centerBonus;
      if ((codes[srcIdx] & 7) === 4) {
        p -= KING_QUIET_OFFSET;
      }
      if (quietHistory !== null && srcIdx < 40 && dstIdx < 40) {
        const h = quietHistory[(curSide === Side.BLACK ? SQ_PAIR_COUNT : 0) + (packedMove & 0xFFF)];
        if (h > 0) {
          p += h > QUIET_HIST_MAX ? QUIET_HIST_MAX : h;
        }
      }
      return p;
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
    if (defender && defender.type === PieceType.PAWN) {
      return 5600;
    }
    const targetValue = defender ? (TARGET_PIECE_VALUES[defender.type] || 0) : 0;
    const winOdds = (attacker && defender)
      ? computePieceWinOdds(attacker, defender)
      : 0;
    if (winOdds < 0.5) {
      return 3900 + Math.round(winOdds * 200);
    }
    return 5000 + targetValue * 100 + Math.round(winOdds * 50);
  }
  case MOVE_TYPE_CODE.PROMOTION: {
    const defender = board.getPieceAt(dstX, dstY);
    if (!defender) {
      return 4500;
    }
    if (defender.type === PieceType.PAWN) {
      return 4300;
    }
    if (defender.type === PieceType.KNIGHT) {
      return 3800;
    }
    return 150;
  }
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
    const attackerValue = attacker
      ? (attacker.type === PieceType.KING ? KING_RISK_PENALTY : (TARGET_PIECE_VALUES[attacker.type] || 0))
      : 0;
    const ev = winOdds * targetValue - (1 - winOdds) * attackerValue;
    if (ev < 0 || (attacker && attacker.type === PieceType.KING && winOdds < 0.75)) {
      const p = 200 + Math.round(ev * 20);
      return p < 0 ? 0 : p;
    }
    return 2000 + Math.round(ev * 100);
  }
  case MOVE_TYPE_CODE.CASTLE:
    return 1000;
  case MOVE_TYPE_CODE.MOVE: {
    const rankBonus = curSide === Side.WHITE ? (7 - dstY) : dstY;
    const centerBonus = dstX === 2 ? 2 : (dstX === 1 || dstX === 3 ? 1 : 0);
    let p = 500 + rankBonus * 4 + centerBonus;
    const srcPiece = board.getPieceAt(srcX, srcY);
    if (srcPiece && srcPiece.type === PieceType.KING) {
      p -= KING_QUIET_OFFSET;
    }
    if (quietHistory !== null && srcIdx < 40 && dstIdx < 40) {
      const h = quietHistory[(curSide === Side.BLACK ? SQ_PAIR_COUNT : 0) + (packedMove & 0xFFF)];
      if (h > 0) {
        p += h > QUIET_HIST_MAX ? QUIET_HIST_MAX : h;
      }
    }
    return p;
  }
  case MOVE_TYPE_CODE.SACRIFICE:
    return 100;
  default:
    return 0;
  }
};

export const orderPackedMoves = (
  board, moves, count, curSide, preferredPackedMove, quietHistory = null
) => {
  if (count <= 1) {
    return;
  }
  const hasPref = preferredPackedMove !== NO_PACKED_MOVE;
  if (board._isMutable === true) {
    const codes = board._codes;
    const powers = board._powers;
    const quietPrio = curSide === Side.WHITE ? QUIET_PRIO_W : QUIET_PRIO_B;
    const sideHistBase = curSide === Side.BLACK ? SQ_PAIR_COUNT : 0;
    const hasHist = quietHistory !== null;
    for (let i = 0; i < count; i++) {
      const m = moves[i];
      let p;
      const typeCode = m >>> 12;
      if (typeCode === MOVE_TYPE_CODE.MOVE) {
        const srcIdx = (m >>> 6) & 0x3F;
        const dstIdx = m & 0x3F;
        p = quietPrio[dstIdx];
        if ((codes[srcIdx] & 7) === 4) {
          p -= KING_QUIET_OFFSET;
        }
        if (hasHist) {
          const h = quietHistory[sideHistBase + (m & 0xFFF)];
          if (h > 0) {
            p += h > QUIET_HIST_MAX ? QUIET_HIST_MAX : h;
          }
        }
      } else if (typeCode === MOVE_TYPE_CODE.ATTACK ||
                 typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
        const srcIdx = (m >>> 6) & 0x3F;
        const dstIdx = m & 0x3F;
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
          p = 6000 + Math.round(winOdds * 50);
        } else {
          const ev = winOdds * TARGET_CODE_VALUES[dt] - (1 - winOdds) * (at === 4 ? KING_RISK_PENALTY : TARGET_CODE_VALUES[at]);
          if (ev < 0 || (at === 4 && winOdds < 0.75)) {
            p = 200 + Math.round(ev * 20);
            // Clamp defensively (e.g. King-attacks-Pawn as winOdds -> 0) so sign bit 31 stays 0.
            if (p < 0) {
              p = 0;
            }
          } else {
            p = 2000 + Math.round(ev * 100);
          }
        }
      } else if (typeCode === MOVE_TYPE_CODE.SACRIFICE) {
        p = 100;
      } else if (typeCode === MOVE_TYPE_CODE.CASTLE) {
        p = 1000;
      } else if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
        const dt = codes[m & 0x3F] & 7;
        p = dt === 0 ? 4500 : (dt === 1 ? 4300 : (dt === 2 ? 3800 : 150));
      } else if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
        const srcIdx = (m >>> 6) & 0x3F;
        const dstIdx = m & 0x3F;
        const dc = codes[dstIdx];
        const dt = dc & 7;
        if (dt === 4) {
          p = 6500;
        } else if (dt === 1) {
          p = 5600;
        } else {
          const ac = codes[srcIdx];
          let winOdds = 0;
          if (ac !== 0 && dc !== 0) {
            const at = ac & 7;
            const dp = at === 4 ? 0 : powers[dstIdx];
            winOdds = winOddsFast(powers[srcIdx], dp);
          }
          p = winOdds < 0.5
            ? 3900 + Math.round(winOdds * 200)
            : 5000 + TARGET_CODE_VALUES[dt] * 100 + Math.round(winOdds * 50);
        }
      } else {
        p = 0;
      }
      moves[i] = (p << 16) | m;
    }
    if (hasPref) {
      for (let i = 0; i < count; i++) {
        if ((moves[i] & 0xFFFF) === preferredPackedMove) {
          moves[i] = (10000 << 16) | preferredPackedMove;
          break;
        }
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      const m = moves[i];
      let p = getPackedMovePriority(board, m, curSide, preferredPackedMove, quietHistory);
      if (p < 0) {
        p = 0;
      }
      moves[i] = (p << 16) | m;
    }
  }
  // Stable insertion sort on packed (prio << 16) | move; sign bit 31 and low 16 bits of pKey are 0.
  for (let i = 1; i < count; i++) {
    const packed = moves[i];
    const pKey = packed & 0x7FFF0000;
    let j = i - 1;
    while (j >= 0 && moves[j] < pKey) {
      moves[j + 1] = moves[j];
      j--;
    }
    moves[j + 1] = packed;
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

/**
 * Exact legality check for a packed move on a MutableSearchBoard, matching
 * genPackedActionsMutable across all 4 piece types and all 7 move types.
 */
export const isDeterministicMoveTypeCode = (tc) => ((0x53 >>> tc) & 1) !== 0;

export const isQuietPackedMove = (packedMove) => {
  if (packedMove === NO_PACKED_MOVE) {
    return false;
  }
  const tc = (packedMove >>> 12) & 0xF;
  return tc === MOVE_TYPE_CODE.MOVE ||
    tc === MOVE_TYPE_CODE.CASTLE ||
    tc === MOVE_TYPE_CODE.SACRIFICE;
};

export const recordKillerMove = (killer1, killer2, depth, packedMove) => {
  if (depth > 0 && depth < MAX_PLY && isQuietPackedMove(packedMove)) {
    if (killer1[depth] !== packedMove) {
      killer2[depth] = killer1[depth];
      killer1[depth] = packedMove;
    }
  }
};

/**
 * Stably reorders packed root moves by descending previous-iteration scores,
 * keeping `preferred` (pvPacked) strictly at index 0 when present there.
 * Populates `outSortKeys[i]` with each move's matched previous score (or NaN).
 */
export const orderRootMovesByPrevScores = (
  moves, count, preferred, prevMoves, prevScores, prevCount, outSortKeys
) => {
  if (count <= 0) {
    return;
  }
  for (let i = 0; i < count; i++) {
    const mv = moves[i] & 0xFFFF;
    let found = NaN;
    for (let j = 0; j < prevCount; j++) {
      if (prevMoves[j] === mv) {
        found = prevScores[j];
        break;
      }
    }
    outSortKeys[i] = found;
  }
  if (count <= 1 || prevCount <= 0) {
    return;
  }
  const startIdx = (preferred !== NO_PACKED_MOVE && (moves[0] & 0xFFFF) === preferred) ? 1 : 0;
  for (let i = startIdx + 1; i < count; i++) {
    const packed = moves[i];
    const key = outSortKeys[i];
    const cmpKey = key === key ? key : -Infinity;
    let j = i - 1;
    while (j >= startIdx) {
      const prevKey = outSortKeys[j];
      const prevCmp = prevKey === prevKey ? prevKey : -Infinity;
      if (prevCmp >= cmpKey) {
        break;
      }
      moves[j + 1] = moves[j];
      outSortKeys[j + 1] = prevKey;
      j--;
    }
    moves[j + 1] = packed;
    outSortKeys[j + 1] = key;
  }
};

/**
 * B40: Decides whether to adopt the best completed root move from a timed-out
 * iteration instead of reverting to the previous iteration's PV.
 */
export const shouldRescueRootPartial = (
  timedOut, rescueActive, move0Done, move0Score, prevBestScore,
  partialBest, prevBestPacked, partialScore
) => {
  if (!timedOut || !rescueActive || !move0Done || partialBest === NO_PACKED_MOVE) {
    return false;
  }
  return move0Score <= prevBestScore - 1.5 ||
    (partialBest !== prevBestPacked && partialScore > move0Score);
};

/**
 * B56: Moves that must never be skipped by late-budget root-tail pruning:
 * promotions, promotion-attacks, and attacks targeting a King.
 */
export const isRootTailPruneProtected = (packedMove, codes) => {
  const tc = (packedMove >>> 12) & 0xF;
  if (tc === MOVE_TYPE_CODE.PROMOTION || tc === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
    return true;
  }
  if (tc === MOVE_TYPE_CODE.ATTACK || tc === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
    if (codes !== null && codes !== undefined && (codes[packedMove & 0x3F] & 7) === 4) {
      return true;
    }
  }
  return false;
};

export const isPackedMoveLegalMutable = (board, packedMove, curSide) => {
  if (board._isMutable !== true || (packedMove & ~0x7FFF) !== 0) {
    return false;
  }
  const typeCode = (packedMove >>> 12) & 0xF;
  if (typeCode > 6) {
    return false;
  }
  const srcIdx = (packedMove >>> 6) & 0x3F;
  const dstIdx = packedMove & 0x3F;
  if (srcIdx >= 40 || dstIdx >= 40 || srcIdx === dstIdx) {
    return false;
  }
  const codes = board._codes;
  const sideBit = curSide === Side.BLACK ? 8 : 0;
  const sc = codes[srcIdx];
  if (sc === 0 || (sc & 8) !== sideBit) {
    return false;
  }
  const pt = sc & 7;
  const tc = codes[dstIdx];
  if (typeCode === MOVE_TYPE_CODE.MOVE || typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
    if (tc !== 0) return false;
  } else if (typeCode === MOVE_TYPE_CODE.ATTACK || typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
    if (tc === 0 || (tc & 8) === sideBit) return false;
  } else if (typeCode === MOVE_TYPE_CODE.SACRIFICE) {
    if (tc === 0 || (tc & 8) !== sideBit || (tc & 7) === 4) return false;
  } else if (typeCode === MOVE_TYPE_CODE.CASTLE) {
    if (tc !== (sideBit | 3)) return false;
  } else if (tc !== 0 && ((tc & 8) !== sideBit || (tc & 7) === 4)) {
    return false;
  }
  const sx = SQ_X[srcIdx];
  const sy = SQ_Y[srcIdx];
  const dx = SQ_X[dstIdx];
  const dy = SQ_Y[dstIdx];
  const ddx = dx - sx;
  const ddy = dy - sy;

  if (pt === 1) {
    const isWhite = sideBit === 0;
    const dirY = isWhite ? -1 : 1;
    const promoY = isWhite ? 0 : 7;
    if (ddx === 0) {
      if (tc !== 0) {
        return false;
      }
      const wantType = dy === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.MOVE;
      if (typeCode !== wantType) {
        return false;
      }
      if (ddy === dirY) {
        return true;
      }
      if (ddy === dirY + dirY) {
        return codes[srcIdx + (isWhite ? -5 : 5)] === 0;
      }
      return false;
    }
    if ((ddx === 1 || ddx === -1) && ddy === dirY) {
      if (tc !== 0) {
        if ((tc & 8) === sideBit) {
          if ((tc & 7) === 4) {
            return false;
          }
          const wantType = dy === promoY ? MOVE_TYPE_CODE.PROMOTION : MOVE_TYPE_CODE.SACRIFICE;
          return typeCode === wantType;
        }
        const wantType = dy === promoY ? MOVE_TYPE_CODE.PROMOTION_ATTACK : MOVE_TYPE_CODE.ATTACK;
        return typeCode === wantType;
      }
      if (typeCode !== MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
        return false;
      }
      const ep = board.enPassant;
      return ep !== null && ep !== undefined && ep.side !== curSide && ep.x === dx && ep.y === sy;
    }
    return false;
  }

  if (pt === 2) {
    const adx = ddx < 0 ? -ddx : ddx;
    const ady = ddy < 0 ? -ddy : ddy;
    if (adx <= 1 && ady <= 1) {
      return tc === 0 && typeCode === MOVE_TYPE_CODE.MOVE;
    }
    if ((adx === 2 && (ady === 0 || ady === 2)) || (adx === 0 && ady === 2)) {
      const midSq = (srcIdx + dstIdx) >> 1;
      if (codes[midSq] === 0) {
        return false;
      }
      if (tc === 0) return typeCode === MOVE_TYPE_CODE.MOVE;
      if ((tc & 8) !== sideBit) return typeCode === MOVE_TYPE_CODE.ATTACK;
      if ((tc & 7) !== 4) return typeCode === MOVE_TYPE_CODE.SACRIFICE;
      return false;
    }
    return false;
  }

  if (pt === 3) {
    let step;
    if (ddx === 0) step = ddy > 0 ? 5 : -5;
    else if (ddy === 0) step = ddx > 0 ? 1 : -1;
    else return false;
    for (let sq = srcIdx + step; sq !== dstIdx; sq += step) {
      if (codes[sq] !== 0) {
        return false;
      }
    }
    if (tc === 0) return typeCode === MOVE_TYPE_CODE.MOVE;
    if ((tc & 8) !== sideBit) return typeCode === MOVE_TYPE_CODE.ATTACK;
    if ((tc & 7) !== 4) return typeCode === MOVE_TYPE_CODE.SACRIFICE;
    return false;
  }

  if (pt === 4) {
    const adx = ddx < 0 ? -ddx : ddx;
    const ady = ddy < 0 ? -ddy : ddy;
    if (adx <= 1 && ady <= 1) {
      if (tc === 0) return typeCode === MOVE_TYPE_CODE.MOVE;
      if ((tc & 8) !== sideBit) return typeCode === MOVE_TYPE_CODE.ATTACK;
      return false;
    }
    if (ady === 0 && adx === 2) {
      if (typeCode !== MOVE_TYPE_CODE.CASTLE) {
        return false;
      }
      const castles = board._castles;
      return castles[srcIdx] !== 0 &&
        castles[dstIdx] !== 0 &&
        (tc & 7) === 3 &&
        (tc & 8) === sideBit &&
        codes[(srcIdx + dstIdx) >> 1] === 0;
    }
  }
  return false;
};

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

  const _tt = new TranspositionTable3Way(ENGINE_TT_BUCKETS);
  const _evalBuf = new ArrayBuffer(EVAL_CACHE_BUCKETS * 32);
  const _evalKeys = new Uint32Array(_evalBuf);
  const _evalVals = new Float64Array(_evalBuf);
  _evalVals.fill(NaN);
  const _hashBuf = new Uint32Array(2);
  const _probeOutPacked = { score: 0, depth: 0, bound: 0, packedMove: NO_PACKED_MOVE };
  const _boundBuf = new Float64Array(2);
  const _boundBuf2 = new Float64Array(2);
  const _star2ProbeOut = { score: 0, depth: 0, bound: 0, packedMove: NO_PACKED_MOVE };
  let _star2DidPrune = false;
  const _plyMoves = Array.from({ length: MAX_PLY }, () => new Int32Array(128));
  const _counterMoves = new Int32Array(SQ_PAIR_COUNT);
  const _followUpMoves = new Int32Array(SQ_PAIR_COUNT);
  const _quietHistory = new Int16Array(QUIET_HIST_SIZE);
  const _moveStack = new Int32Array(MAX_PLY).fill(-1);
  const _killer1 = new Int32Array(MAX_PLY).fill(NO_PACKED_MOVE);
  const _killer2 = new Int32Array(MAX_PLY).fill(NO_PACKED_MOVE);
  const _rootPrevMoves = new Int32Array(128);
  const _rootPrevScores = new Float64Array(128);
  const _rootCurMoves = new Int32Array(128);
  const _rootCurScores = new Float64Array(128);
  const _rootSortKeys = new Float64Array(128);
  const _mutableBoard = new MutableSearchBoard();
  _mutableBoard._fastMode = true;

  // START: analytics
  this.whiteCache = createSideCacheView(_tt, Side.WHITE);
  this.blackCache = createSideCacheView(_tt, Side.BLACK);
  this._killer1 = _killer1;
  this._killer2 = _killer2;
  this._evalKeys = _evalKeys;
  this._evalVals = _evalVals;
  this._counterMoves = _counterMoves;
  this._followUpMoves = _followUpMoves;
  this._quietHistory = _quietHistory;
  this._moveStack = _moveStack;
  this._rootPrevMoves = _rootPrevMoves;
  this._rootPrevScores = _rootPrevScores;
  this.rootPrevCount = 0;
  this.rootRescueCount = 0;
  this.rootTailPrunedCount = 0;
  this.lmpPrunedCount = 0;
  this.cacheHits = 0;
  this.evalCacheHits = 0;
  this.killerCutoffs = 0;
  this.followUpCutoffs = 0;
  this.probCutoffs = 0;
  let startTime = 0;
  let endTime = 0;
  this.lastDuration = () => {
    return endTime - startTime;
  };
  // END: analytics


  const recordQuietHistory = (curSide, packedMove, remainingDepth) => {
    const srcIdx = (packedMove >>> 6) & 0x3F;
    const dstIdx = packedMove & 0x3F;
    if (srcIdx >= 40 || dstIdx >= 40) {
      return;
    }
    const idx = (curSide === Side.BLACK ? SQ_PAIR_COUNT : 0) + (packedMove & 0xFFF);
    const bonus = remainingDepth > 0 ? remainingDepth * remainingDepth : 1;
    const nextVal = _quietHistory[idx] + bonus;
    _quietHistory[idx] = nextVal > QUIET_HIST_MAX ? QUIET_HIST_MAX : nextVal;
  };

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

    if (bound1 === TT_BOUND.UPPER && (upperE <= alpha || (Number.isFinite(alpha) && v1 <= a1))) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return Number.isFinite(alpha) ? Math.min(upperE, alpha) : upperE;
    }
    if (bound1 === TT_BOUND.LOWER && (lowerE >= beta || (Number.isFinite(beta) && v1 >= b1))) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return Number.isFinite(beta) ? Math.max(lowerE, beta) : lowerE;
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
    if (bound2 === TT_BOUND.UPPER && Number.isFinite(alpha) && v2 <= a2) {
      score = Math.min(score, alpha);
    } else if (bound2 === TT_BOUND.LOWER && Number.isFinite(beta) && v2 >= b2) {
      score = Math.max(score, beta);
    } else if ((bound2 === TT_BOUND.UPPER && score > alpha) ||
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
    board, sq1, sq2, typeCode, outcome, isPromo,
    alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, prevMoveKey = -1
  ) => {
    if (!isPromo) {
      if (typeCode === MOVE_TYPE_CODE.ATTACK) {
        board.makeAttackMoveSq(sq1, sq2, outcome === EngineOutcome.ALWAYS_WIN);
        const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
        board.unmakeAttackMove();
        return s;
      }
      board.makeMoveCoords(SQ_X[sq1], SQ_Y[sq1], SQ_X[sq2], SQ_Y[sq2], typeCode, outcome, null);
      const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE, prevMoveKey);
      board.unmakeMove();
      return s;
    }
    const x1 = SQ_X[sq1];
    const y1 = SQ_Y[sq1];
    const x2 = SQ_X[sq2];
    const y2 = SQ_Y[sq2];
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
      const scout = (beta - alpha) > PVS_ZERO_TOL &&
        (isMax ? Number.isFinite(alpha) : Number.isFinite(beta));
      board.makeMoveCoords(x1, y1, x2, y2, typeCode, outcome, PieceType.KNIGHT);
      let s1 = scout
        ? searchNode(
          board,
          isMax ? alpha : beta - PVS_EPS,
          isMax ? alpha + PVS_EPS : beta,
          oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE)
        : searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
      if (searchCtx.timedOut) {
        board.unmakeMove();
        return NaN;
      }
      if (scout && s1 > alpha && s1 < beta && searchCtx.lastBound !== TT_BOUND.EXACT) {
        s1 = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
        if (searchCtx.timedOut) {
          board.unmakeMove();
          return NaN;
        }
      }
      board.unmakeMove();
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
   * Star2 single-reply King-capture probe on outcome1, continuing searchNode on
   * the already-made board when no cutoff occurs. Returns NaN when not applicable
   * (caller runs evalMutableBranch); otherwise writes searchCtx.lastBound and returns v1 or pruned bound.
   */
  const tryStar2KingProbe = (
    board, sq1, sq2, typeCode, outcome1, p1, p2,
    alpha, beta, a1, b1, effNodeMin, effNodeMax, oppSide, nextDepth, depthLimit, searchCtx
  ) => {
    const isAtk = typeCode === MOVE_TYPE_CODE.ATTACK;
    _star2DidPrune = false;
    if (isAtk) {
      board.makeAttackMoveSq(sq1, sq2, outcome1 === EngineOutcome.ALWAYS_WIN);
    } else {
      board.makeMoveCoords(SQ_X[sq1], SQ_Y[sq1], SQ_X[sq2], SQ_Y[sq2], typeCode, outcome1, null);
    }
    const isDrawRisk1 = board._hasRepRisk ||
      board.halfMoveClock + Math.max(0, depthLimit - nextDepth) + 1 >= DRAW_HALFMOVE_LIMIT;
    let probeMove = NO_PACKED_MOVE;
    if (board.gameStatus === GameStatus.IN_PROGRESS &&
        board._isSearchRep !== true &&
        !isDrawRisk1) {
      _star2ProbeOut.packedMove = NO_PACKED_MOVE;
      _star2ProbeOut.bound = 0;
      const reqDepthKey = toDepthKey(Math.max(0, Math.min(MAX_TT_DEPTH, depthLimit - nextDepth)));
      if (_tt.probePacked(board._h1, board._h2, oppSide, reqDepthKey, _star2ProbeOut) &&
          isCachedPackedMoveLegal(board, _star2ProbeOut.packedMove, oppSide, nextDepth)) {
        const pb = _star2ProbeOut.bound;
        const ps = _star2ProbeOut.score;
        const ttSufficient = pb === TT_BOUND.EXACT ||
          (pb === TT_BOUND.LOWER && ps >= b1) ||
          (pb === TT_BOUND.UPPER && ps <= a1);
        if (ttSufficient) {
          this.cacheHits++;
          searchCtx.lastBound = pb;
          _star2DidPrune = false;
          if (isAtk) board.unmakeAttackMove();
          else board.unmakeMove();
          return ps;
        }
      }
      const oppKingSq = oppSide === Side.BLACK ? board._wKingSq : board._bKingSq;
      if (oppKingSq >= 0) {
        const kingCap = findCaptureOntoSquare(board, oppSide, oppKingSq);
        if (kingCap !== NO_PACKED_MOVE) {
          probeMove = kingCap;
          const replyOpp = nextSide(oppSide);
          if (oppSide !== playingSide) {
            const ps = evalMovePacked(
              board, probeMove, a1, a1 + PVS_EPS, replyOpp, nextDepth + 1, depthLimit, searchCtx);
            if (searchCtx.timedOut) {
              if (isAtk) board.unmakeAttackMove();
              else board.unmakeMove();
              return NaN;
            }
            if (ps <= a1 && searchCtx.lastBound !== TT_BOUND.LOWER) {
              const uE = p1 * ps + p2 * effNodeMax;
              if (uE <= alpha || Number.isFinite(alpha)) {
                if (isAtk) board.unmakeAttackMove();
                else board.unmakeMove();
                searchCtx.lastBound = TT_BOUND.UPPER;
                _star2DidPrune = true;
                return Number.isFinite(alpha) ? Math.min(uE, alpha) : uE;
              }
            }
          } else {
            const ps = evalMovePacked(
              board, probeMove, b1 - PVS_EPS, b1, replyOpp, nextDepth + 1, depthLimit, searchCtx);
            if (searchCtx.timedOut) {
              if (isAtk) board.unmakeAttackMove();
              else board.unmakeMove();
              return NaN;
            }
            if (ps >= b1 && searchCtx.lastBound !== TT_BOUND.UPPER) {
              const lE = p1 * ps + p2 * effNodeMin;
              if (lE >= beta || Number.isFinite(beta)) {
                if (isAtk) board.unmakeAttackMove();
                else board.unmakeMove();
                searchCtx.lastBound = TT_BOUND.LOWER;
                _star2DidPrune = true;
                return Number.isFinite(beta) ? Math.max(lE, beta) : lE;
              }
            }
          }
        }
      }
    }
    let v1 = searchNode(board, a1, b1, oppSide, nextDepth, depthLimit, searchCtx, probeMove);
    if (searchCtx.timedOut) {
      if (isAtk) board.unmakeAttackMove();
      else board.unmakeMove();
      return NaN;
    }
    const bound1 = searchCtx.lastBound;
    const upperE = p1 * v1 + p2 * effNodeMax;
    const lowerE = p1 * v1 + p2 * effNodeMin;
    const provenUpper1 = bound1 === TT_BOUND.UPPER &&
      (upperE <= alpha || (Number.isFinite(alpha) && v1 <= a1));
    const provenLower1 = bound1 === TT_BOUND.LOWER &&
      (lowerE >= beta || (Number.isFinite(beta) && v1 >= b1));
    if (!provenUpper1 && !provenLower1 && bound1 !== TT_BOUND.EXACT) {
      v1 = searchNode(board, -Infinity, Infinity, oppSide, nextDepth, depthLimit, searchCtx, probeMove);
      if (searchCtx.timedOut) {
        if (isAtk) board.unmakeAttackMove();
        else board.unmakeMove();
        return NaN;
      }
    }
    if (isAtk) board.unmakeAttackMove();
    else board.unmakeMove();
    _star2DidPrune = false;
    return v1;
  };

  /**
   * Evaluates branch 2 at nextDepth === depthLimit with an exact 1-ply boardBound
   * check that excludes unreachable +/-184 terminals before searching outcome2.
   */
  const evalBranch2Exact1Ply = (
    board, sq1, sq2, typeCode, outcome2, p1, p2, v1,
    alpha, beta, oppSide, nextDepth, depthLimit, searchCtx
  ) => {
    const isAtk2 = typeCode === MOVE_TYPE_CODE.ATTACK;
    if (isAtk2) {
      board.makeAttackMoveSq(sq1, sq2, outcome2 === EngineOutcome.ALWAYS_WIN);
    } else {
      board.makeMoveCoords(SQ_X[sq1], SQ_Y[sq1], SQ_X[sq2], SQ_Y[sq2], typeCode, outcome2, null);
    }
    if ((Number.isFinite(alpha) || Number.isFinite(beta)) &&
        board.gameStatus === GameStatus.IN_PROGRESS &&
        board._isSearchRep !== true) {
      computeBoardBounds(board, playingSide, oppSide, 1, _boundBuf2);
      const uE2 = p1 * v1 + p2 * _boundBuf2[1];
      if (uE2 <= alpha) {
        if (isAtk2) board.unmakeAttackMove();
        else board.unmakeMove();
        searchCtx.lastBound = TT_BOUND.UPPER;
        return uE2;
      }
      const lE2 = p1 * v1 + p2 * _boundBuf2[0];
      if (lE2 >= beta) {
        if (isAtk2) board.unmakeAttackMove();
        else board.unmakeMove();
        searchCtx.lastBound = TT_BOUND.LOWER;
        return lE2;
      }
    }
    let a2 = Number.isFinite(alpha) ? (alpha - p1 * v1) / p2 : -Infinity;
    let b2 = Number.isFinite(beta) ? (beta - p1 * v1) / p2 : Infinity;
    if (a2 >= b2) {
      a2 = -Infinity;
      b2 = Infinity;
    }
    let v2 = searchNode(board, a2, b2, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
    if (searchCtx.timedOut) {
      if (isAtk2) board.unmakeAttackMove();
      else board.unmakeMove();
      return NaN;
    }
    let bound2 = searchCtx.lastBound;
    let score2 = p1 * v1 + p2 * v2;
    if (bound2 === TT_BOUND.UPPER && Number.isFinite(alpha) && v2 <= a2) {
      score2 = Math.min(score2, alpha);
    } else if (bound2 === TT_BOUND.LOWER && Number.isFinite(beta) && v2 >= b2) {
      score2 = Math.max(score2, beta);
    } else if ((bound2 === TT_BOUND.UPPER && score2 > alpha) ||
        (bound2 === TT_BOUND.LOWER && score2 < beta)) {
      v2 = searchNode(board, -Infinity, Infinity, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE);
      if (searchCtx.timedOut) {
        if (isAtk2) board.unmakeAttackMove();
        else board.unmakeMove();
        return NaN;
      }
      bound2 = searchCtx.lastBound;
      score2 = p1 * v1 + p2 * v2;
    }
    if (isAtk2) board.unmakeAttackMove();
    else board.unmakeMove();
    searchCtx.lastBound = bound2;
    return score2;
  };

  /**
   * Lazy Star1/Star2 two-outcome chance node using in-place make/unmake.
   * Branch 2 is never made or searched if branch 1 produces a Star1/Star2 cutoff.
   */
  const evalMutableChance = (
    board, sq1, sq2, typeCode,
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
        board, sq1, sq2, typeCode, outcome2, isPromo2,
        alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }
    if (p2 === 0) {
      if (!Number.isNaN(fixedV1)) {
        searchCtx.lastBound = TT_BOUND.EXACT;
        return fixedV1;
      }
      return evalMutableBranch(
        board, sq1, sq2, typeCode, outcome1, isPromo1,
        alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    }

    const hasWindow = Number.isFinite(alpha) || Number.isFinite(beta);
    const isInterior = nextDepth <= depthLimit;
    const hasFixedV2 = !Number.isNaN(fixedV2);
    let effNodeMin = nodeMin;
    let effNodeMax = nodeMax;
    if (hasFixedV2) {
      effNodeMin = fixedV2;
      effNodeMax = fixedV2;
    } else if (hasWindow && isInterior && nodeMin === VALUE_MIN && nodeMax === VALUE_MAX) {
      const promoSrcSq = isPromo2 ? sq1 : -1;
      computeBoardBounds(
        board, playingSide, nextSide(oppSide), depthLimit + 2 - nextDepth,
        _boundBuf, true, promoSrcSq, sq1, sq2, false, !Number.isNaN(fixedV1));
      effNodeMin = _boundBuf[0];
      effNodeMax = _boundBuf[1];
    } else if (hasWindow && !isInterior && !Number.isNaN(fixedV1) && nodeMin === VALUE_MIN && nodeMax === VALUE_MAX) {
      // Frontier chance node with terminal fixedV1 (+/-184): outcome2 is non-terminal (or draw).
      const promoSrcSq = isPromo2 ? sq1 : -1;
      computeBoardBounds(
        board, playingSide, nextSide(oppSide), 1,
        _boundBuf, true, promoSrcSq, -1, -1, true);
      effNodeMin = _boundBuf[0];
      effNodeMax = _boundBuf[1];
    }

    let v1;
    let bound1;
    let effMin = effNodeMin;
    let effMax = effNodeMax;
    let upperE = 0;
    let lowerE = 0;
    const useLocalBounds = !isInterior &&
      Number.isNaN(fixedV1) &&
      !hasFixedV2 &&
      nodeMin === VALUE_MIN &&
      nodeMax === VALUE_MAX;

    let a1 = -Infinity;
    let b1 = Infinity;
    if (!Number.isNaN(fixedV1)) {
      v1 = fixedV1;
      bound1 = TT_BOUND.EXACT;
    } else {
      a1 = Number.isFinite(alpha) ? (alpha - p2 * effNodeMax) / p1 : -Infinity;
      b1 = Number.isFinite(beta) ? (beta - p2 * effNodeMin) / p1 : Infinity;
      if (a1 >= effNodeMax && !hasFixedV2 && effNodeMax <= alpha) {
        searchCtx.lastBound = TT_BOUND.UPPER;
        return effNodeMax;
      }
      if (b1 <= effNodeMin && !hasFixedV2 && effNodeMin >= beta) {
        searchCtx.lastBound = TT_BOUND.LOWER;
        return effNodeMin;
      }
      if (a1 >= b1) {
        a1 = -Infinity;
        b1 = Infinity;
      }

      if (isInterior && !isPromo1 && board._isMutable === true) {
        const oppIsMin = oppSide !== playingSide;
        const canProbe = (oppIsMin && Number.isFinite(a1) && (hasFixedV2 || a1 >= effNodeMin)) ||
          (!oppIsMin && Number.isFinite(b1) && (hasFixedV2 || b1 <= effNodeMax));
        if (canProbe) {
          v1 = tryStar2KingProbe(
            board, sq1, sq2, typeCode, outcome1, p1, p2,
            alpha, beta, a1, b1, effNodeMin, effNodeMax, oppSide, nextDepth, depthLimit, searchCtx);
          if (searchCtx.timedOut) {
            return NaN;
          }
          bound1 = searchCtx.lastBound;
          if (_star2DidPrune) {
            return v1;
          }
        }
      }

      if (bound1 === undefined) {
        v1 = evalMutableBranch(
          board, sq1, sq2, typeCode, outcome1, isPromo1,
          a1, b1, oppSide, nextDepth, depthLimit, searchCtx);
        if (searchCtx.timedOut) {
          return NaN;
        }
        bound1 = searchCtx.lastBound;
      }
    }

    if (useLocalBounds) {
      effMin = Math.max(VALUE_MIN, v1 - 100);
      effMax = Math.min(VALUE_MAX, v1 + 100);
    }
    upperE = p1 * v1 + p2 * effMax;
    lowerE = p1 * v1 + p2 * effMin;

    if (bound1 === TT_BOUND.UPPER && (upperE <= alpha || (Number.isFinite(alpha) && v1 <= a1))) {
      searchCtx.lastBound = TT_BOUND.UPPER;
      return Number.isFinite(alpha) ? Math.min(upperE, alpha) : upperE;
    }
    if (bound1 === TT_BOUND.LOWER && (lowerE >= beta || (Number.isFinite(beta) && v1 >= b1))) {
      searchCtx.lastBound = TT_BOUND.LOWER;
      return Number.isFinite(beta) ? Math.max(lowerE, beta) : lowerE;
    }
    if (bound1 !== TT_BOUND.EXACT) {
      v1 = evalMutableBranch(
        board, sq1, sq2, typeCode, outcome1, isPromo1,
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
    let a2 = -Infinity;
    let b2 = Infinity;
    if (hasFixedV2) {
      v2 = fixedV2;
      bound2 = TT_BOUND.EXACT;
    } else if (nextDepth === depthLimit && !isPromo2 && board._isMutable === true) {
      return evalBranch2Exact1Ply(
        board, sq1, sq2, typeCode, outcome2, p1, p2, v1,
        alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
    } else {
      a2 = Number.isFinite(alpha) ? (alpha - p1 * v1) / p2 : -Infinity;
      b2 = Number.isFinite(beta) ? (beta - p1 * v1) / p2 : Infinity;
      if (a2 >= b2) {
        a2 = -Infinity;
        b2 = Infinity;
      }

      v2 = evalMutableBranch(
        board, sq1, sq2, typeCode, outcome2, isPromo2,
        a2, b2, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bound2 = searchCtx.lastBound;
    }
    let score = p1 * v1 + p2 * v2;
    if (bound2 === TT_BOUND.UPPER && Number.isFinite(alpha) && v2 <= a2) {
      score = Math.min(score, alpha);
    } else if (bound2 === TT_BOUND.LOWER && Number.isFinite(beta) && v2 >= b2) {
      score = Math.max(score, beta);
    } else if ((bound2 === TT_BOUND.UPPER && score > alpha) ||
        (bound2 === TT_BOUND.LOWER && score < beta)) {
      v2 = evalMutableBranch(
        board, sq1, sq2, typeCode, outcome2, isPromo2,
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

    const moveDepth = nextDepth - 1;
    const isTrackedQuiet = isMoveOrCastle(typeCode);
    const curMoveKey = (isTrackedQuiet && srcIdx < 40 && dstIdx < 40) ? (packedMove & 0xFFF) : -1;
    if (moveDepth >= 0 && moveDepth < MAX_PLY) {
      _moveStack[moveDepth] = curMoveKey;
    }

    if (board._isMutable === true) {
      if (typeCode === MOVE_TYPE_CODE.MOVE) {
        board.makeQuietMoveSq(srcIdx, dstIdx);
        const s = searchNode(board, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE, curMoveKey);
        board.unmakeQuietMove();
        return s;
      }
      if (typeCode === MOVE_TYPE_CODE.CASTLE ||
          typeCode === MOVE_TYPE_CODE.SACRIFICE) {
        return evalMutableBranch(
          board, srcIdx, dstIdx, typeCode, EngineOutcome.NONE, false,
          alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, curMoveKey);
      }
      if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
        return evalMutableBranch(
          board, srcIdx, dstIdx, typeCode, EngineOutcome.NONE, true,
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
        const winFirst = dt === 4 || (at === 4 ? odds > 0.5 : odds >= 0.5);
        return winFirst
          ? evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_WIN, false, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedWin, fixedLose)
          : evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, false, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedLose, fixedWin);
      }
      if (typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
        const odds = winOddsFast(powers[srcIdx], powers[SQ_Y[srcIdx] * 5 + SQ_X[dstIdx]]);
        return odds >= 0.5
          ? evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_WIN, false, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx)
          : evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, false, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
        const dt = codes[dstIdx] & 7;
        if (dt === 1) {
          return evalMutableBranch(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_WIN, true, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
        }
        const ap = dt === 4 ? 0 : powers[srcIdx];
        const odds = winOddsFast(ap, powers[dstIdx]);
        const fixedWin = dt === 4 ? (oppSide !== playingSide ? 184 : -184) : NaN;
        if (dt === 4 && nextDepth - 1 === searchCtx.rootDepth) {
          searchCtx.lastPromotion = PieceType.ROOK;
        }
        const winFirst = dt === 4 || odds >= 0.5;
        return winFirst
          ? evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_WIN, true, odds, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, fixedWin, NaN)
          : evalMutableChance(board, srcIdx, dstIdx, typeCode, EngineOutcome.ALWAYS_LOSE, false, 1 - odds, EngineOutcome.ALWAYS_WIN, true, odds, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NaN, fixedWin);
      }
      throw new Error(`Invalid move type code: ${typeCode}`);
    }

    const x1 = SQ_X[srcIdx];
    const y1 = SQ_Y[srcIdx];
    const x2 = SQ_X[dstIdx];
    const y2 = SQ_Y[dstIdx];
    const isSB = board instanceof SearchBoard;

    if (typeCode === MOVE_TYPE_CODE.MOVE ||
        typeCode === MOVE_TYPE_CODE.CASTLE ||
        typeCode === MOVE_TYPE_CODE.SACRIFICE) {
      const nextBoard = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MOVE_TYPE_BY_CODE[typeCode])
        : board.makeMove([x1, y1], [x2, y2]);
      return searchNode(nextBoard, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx, NO_PACKED_MOVE, curMoveKey);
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
      let bWinRook;
      let bWinKnight;
      if (isSB) {
        bWinRook = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.ROOK);
        bWinKnight = board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT);
      } else {
        const promoBoard = board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_WIN);
        bWinRook = promoBoard.setPromotion(PieceType.ROOK);
        bWinKnight = promoBoard.setPromotion(PieceType.KNIGHT);
      }
      if (defender && defender.type === PieceType.PAWN) {
        return evalTwoChoices(bWinRook, bWinKnight, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      }
      const odds = computePieceWinOdds(attacker, defender);
      const bLose = isSB
        ? board.applyActionCoords(x1, y1, x2, y2, MoveType.PROMOTION_ATTACK, EngineOutcome.ALWAYS_LOSE)
        : board.makeMove([x1, y1], [x2, y2], EngineOutcome.ALWAYS_LOSE);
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
    const isTimeCapped = timeLimitMillis <= 5000;
    const searchCtx = {
      startMs,
      deadlineMs: startMs + timeLimitMillis,
      timedOut: false,
      nodes: 0,
      enforceDeadline: true,
      lastBound: TT_BOUND.EXACT,
      lastPromotion: null,
      rootDepth: depth,
      rootBestPacked: NO_PACKED_MOVE,
      rootBestPromotion: null,
      rootRemainingDepth: 0,
      rootRecordScores: false,
      rootPrevCount: 0,
      rootCurCount: 0,
      rootRescueActive: false,
      rootMove0Done: false,
      rootMove0Score: NaN,
      rootPartialBest: NO_PACKED_MOVE,
      rootPartialScore: -Infinity,
      rootPartialPromotion: null,
      rootPrevBestPacked: NO_PACKED_MOVE,
      rootPrevBestScore: NaN,
      rootTailPruneEligible: false,
      tailPruneElapsedThreshold: timeLimitMillis * 0.65,
      inProbCut: false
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
    this.killerCutoffs = 0;
    this.followUpCutoffs = 0;
    this.probCutoffs = 0;
    this.rootPrevCount = 0;
    this.rootRescueCount = 0;
    this.rootTailPrunedCount = 0;
    this.lmpPrunedCount = 0;
    _counterMoves.fill(0);
    _followUpMoves.fill(0);
    for (let i = 0; i < QUIET_HIST_SIZE; i++) {
      _quietHistory[i] >>= 1;
    }
    _moveStack.fill(-1);
    _killer1.fill(NO_PACKED_MOVE);
    _killer2.fill(NO_PACKED_MOVE);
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
      (searchBoard._hasRepRisk || searchBoard.halfMoveClock + depthLimit + 1 >= DRAW_HALFMOVE_LIMIT);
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
      searchCtx.rootRecordScores = iterDepth >= 1;
      searchCtx.rootPrevCount = iterDepth >= 2 ? this.rootPrevCount : 0;
      searchCtx.rootCurCount = 0;
      searchCtx.rootRescueActive = isTimeCapped &&
        iterDepth >= 2 &&
        searchCtx.enforceDeadline &&
        pvPacked !== NO_PACKED_MOVE &&
        completedResult !== null;
      searchCtx.rootMove0Done = false;
      searchCtx.rootMove0Score = NaN;
      searchCtx.rootPartialBest = NO_PACKED_MOVE;
      searchCtx.rootPartialScore = -Infinity;
      searchCtx.rootPartialPromotion = null;
      searchCtx.rootPrevBestPacked = pvPacked;
      searchCtx.rootPrevBestScore = completedResult !== null ? completedResult.score : NaN;
      searchCtx.rootTailPruneEligible = isTimeCapped &&
        iterDepth >= 4 &&
        searchCtx.enforceDeadline &&
        this.rootPrevCount > 0;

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
        if (shouldRescueRootPartial(
              true,
              searchCtx.rootRescueActive,
              searchCtx.rootMove0Done,
              searchCtx.rootMove0Score,
              searchCtx.rootPrevBestScore,
              searchCtx.rootPartialBest,
              searchCtx.rootPrevBestPacked,
              searchCtx.rootPartialScore)) {
          const promo = isPromoPacked(searchCtx.rootPartialBest)
            ? (searchCtx.rootPartialPromotion !== null
              ? searchCtx.rootPartialPromotion
              : PieceType.ROOK)
            : null;
          completedResult = {
            score: searchCtx.rootPartialScore,
            action: buildRootAction(searchCtx.rootPartialBest, promo),
            depth: 0,
            remainingDepth: iterDepth,
            bound: TT_BOUND.LOWER,
            flag: TT_BOUND_FLAG[TT_BOUND.LOWER]
          };
          this.rootRescueCount++;
        }
        break;
      }

      if (searchCtx.rootCurCount > 0) {
        const n = searchCtx.rootCurCount;
        for (let k = 0; k < n; k++) {
          _rootPrevMoves[k] = _rootCurMoves[k];
          _rootPrevScores[k] = _rootCurScores[k];
        }
        this.rootPrevCount = n;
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
        const stmBlack = board._stmBit === 1;
        let eh1 = stmBlack ? ((board._h1 ^ EVAL_STM_HI_1) >>> 0) : (board._h1 >>> 0);
        let eh2 = stmBlack ? ((board._h2 ^ EVAL_STM_LO_1) >>> 0) : (board._h2 >>> 0);
        const ep = board.enPassant;
        if (ep !== null) {
          const epSide = ep.side === Side.BLACK ? 1 : 0;
          const ex = ep.x;
          const ey = ep.y;
          if (ey >= 0 && ey < 8 && ex >= 0 && ex < 5) {
            const epIdx = ((ey * 5 + ex) << 1) | epSide;
            eh1 = (eh1 ^ EP_HI[epIdx]) >>> 0;
            eh2 = (eh2 ^ EP_LO[epIdx]) >>> 0;
          } else {
            const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
            eh1 = (eh1 ^ mix32(0x94d049bb, epCoord)) >>> 0;
            eh2 = (eh2 ^ mix32(0xbf58476d, epCoord ^ 0x369dea0f)) >>> 0;
          }
        }
        const bIdx = (eh1 ^ eh2) & EVAL_CACHE_BUCKET_MASK;
        const k0 = bIdx << 3;
        const v0 = (bIdx << 2) + 1;
        const c0 = _evalVals[v0];
        if (c0 === c0 && _evalKeys[k0] === eh1 && _evalKeys[k0 + 1] === eh2) {
          this.evalCacheHits++;
          return c0;
        }
        const k1 = k0 + 4;
        const v1 = v0 + 2;
        const c1 = _evalVals[v1];
        if (c1 === c1 && _evalKeys[k1] === eh1 && _evalKeys[k1 + 1] === eh2) {
          this.evalCacheHits++;
          _evalKeys[k1] = _evalKeys[k0];
          _evalKeys[k1 + 1] = _evalKeys[k0 + 1];
          _evalVals[v1] = c0;
          _evalKeys[k0] = eh1;
          _evalKeys[k0 + 1] = eh2;
          _evalVals[v0] = c1;
          return c1;
        }
        const score = evaluateMutable(board, playingSide);
        _evalKeys[k1] = _evalKeys[k0];
        _evalKeys[k1 + 1] = _evalKeys[k0 + 1];
        _evalVals[v1] = c0;
        _evalKeys[k0] = eh1;
        _evalKeys[k0 + 1] = eh2;
        _evalVals[v0] = score;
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
      isDrawRisk = board._hasRepRisk ||
        board.halfMoveClock + remainingDepth + 1 >= DRAW_HALFMOVE_LIMIT;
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
    if (!(isRoot && depth === 0) &&
        !isDrawRisk &&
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

    const isMax = curSide === playingSide;
    if (board._isMutable === true &&
        !isRoot &&
        remainingDepth >= PROBCUT_MIN_DEPTH &&
        (beta - alpha) <= PVS_ZERO_TOL &&
        Number.isFinite(alpha) &&
        Number.isFinite(beta) &&
        !isDrawRisk &&
        Math.abs(alpha) < 100 &&
        !searchCtx.inProbCut) {
      const ownSideBit = curSide === Side.BLACK ? 8 : 0;
      const ownKingSq = curSide === Side.BLACK ? board._bKingSq : board._wKingSq;
      if (ownKingSq >= 0 && !canSideAttackSquare(board._codes, ownSideBit ^ 8, ownKingSq)) {
        const pcDepthLimit = depthLimit - PROBCUT_REDUCTION;
        const pcA = isMax ? (beta + PROBCUT_SIGMA - PVS_EPS) : (alpha - PROBCUT_SIGMA);
        const pcB = isMax ? (beta + PROBCUT_SIGMA) : (alpha - PROBCUT_SIGMA + PVS_EPS);
        searchCtx.inProbCut = true;
        const pcScore = searchNode(
          board, pcA, pcB, curSide, depth, pcDepthLimit, searchCtx, NO_PACKED_MOVE, prevMoveKey);
        searchCtx.inProbCut = false;
        if (searchCtx.timedOut) {
          return NaN;
        }
        if (isMax && pcScore >= pcB && searchCtx.lastBound !== TT_BOUND.UPPER) {
          this.probCutoffs++;
          searchCtx.lastBound = TT_BOUND.LOWER;
          return beta;
        }
        if (!isMax && pcScore <= pcA && searchCtx.lastBound !== TT_BOUND.LOWER) {
          this.probCutoffs++;
          searchCtx.lastBound = TT_BOUND.UPPER;
          return alpha;
        }
      }
    }

    const alphaWindow = alpha;
    const betaWindow = beta;
    const isMin = !isMax;
    const oppSide = nextSide(curSide);
    const nextDepth = depth + 1;
    const allowPvs = remainingDepth >= 1;
    const preferred = pvPackedMove !== NO_PACKED_MOVE ? pvPackedMove : ttPacked;
    // Snapshot countermove and follow-up before searching preferred: deeper nodes can overwrite the same key.
    const cmMove = (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) ? _counterMoves[prevMoveKey] : 0;
    const prevOwnMoveKey = (depth >= 2 && depth < MAX_PLY) ? _moveStack[depth - 2] : -1;
    const fuMove = (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) ? _followUpMoves[prevOwnMoveKey] : 0;
    let bestScore = isMax ? -Infinity : Infinity;
    let bestPacked = NO_PACKED_MOVE;
    let bestPromo = null;
    let skipPreferred = NO_PACKED_MOVE;

    if (!isRoot && board._isMutable === true && preferred !== NO_PACKED_MOVE &&
        isPackedMoveLegalMutable(board, preferred, curSide)) {
      const score = evalMovePacked(
        board, preferred, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
      if (searchCtx.timedOut) {
        return NaN;
      }
      bestScore = score;
      bestPacked = preferred;
      skipPreferred = preferred;
      if (isMax) {
        alpha = Math.max(alpha, bestScore);
      } else {
        beta = Math.min(beta, bestScore);
      }
      if (beta <= alpha) {
        recordKillerMove(_killer1, _killer2, depth, preferred);
        const prefTc = (preferred >>> 12) & 0xF;
        if (isMoveOrCastle(prefTc)) {
          if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) {
            _counterMoves[prevMoveKey] = preferred;
          }
          if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) {
            _followUpMoves[prevOwnMoveKey] = preferred;
          }
          if (prefTc === MOVE_TYPE_CODE.MOVE) {
            recordQuietHistory(curSide, preferred, remainingDepth);
          }
        }
        const bound = bestScore <= alphaWindow
          ? TT_BOUND.UPPER
          : (bestScore >= betaWindow ? TT_BOUND.LOWER : TT_BOUND.EXACT);
        if (!isDrawRisk) {
          _tt.storePacked(h1, h2, curSide, bestScore, bestPacked, depthKey, bound);
        }
        searchCtx.lastBound = bound;
        return bestScore;
      }
    }

    // Stage follow-up, countermove, and per-ply quiet killers before genPackedActions to cut off without movegen.
    let firstTried = skipPreferred !== NO_PACKED_MOVE;
    let stagedCount = skipPreferred !== NO_PACKED_MOVE ? 1 : 0;
    let skipFu = NO_PACKED_MOVE;
    let skipCm = NO_PACKED_MOVE;
    let skipK1 = NO_PACKED_MOVE;
    let skipK2 = NO_PACKED_MOVE;
    if (!isRoot && board._isMutable === true) {
      const k1 = (depth > 0 && depth < MAX_PLY) ? _killer1[depth] : NO_PACKED_MOVE;
      const k2 = (depth > 0 && depth < MAX_PLY) ? _killer2[depth] : NO_PACKED_MOVE;
      let stagedSlot = 0;
      while (stagedSlot < 4) {
        let mv;
        if (stagedSlot === 0) {
          mv = (fuMove !== 0 && fuMove !== preferred) ? fuMove : NO_PACKED_MOVE;
        } else if (stagedSlot === 1) {
          mv = (cmMove !== 0 && cmMove !== preferred && cmMove !== fuMove) ? cmMove : NO_PACKED_MOVE;
        } else if (stagedSlot === 2) {
          mv = (depth > 0 && k1 !== NO_PACKED_MOVE && k1 !== preferred && k1 !== fuMove && k1 !== cmMove) ? k1 : NO_PACKED_MOVE;
        } else {
          mv = (depth > 0 && k2 !== NO_PACKED_MOVE && k2 !== preferred && k2 !== fuMove && k2 !== cmMove && k2 !== k1) ? k2 : NO_PACKED_MOVE;
        }
        const curSlot = stagedSlot++;
        if (mv === NO_PACKED_MOVE || !isPackedMoveLegalMutable(board, mv, curSide)) {
          continue;
        }
        let score;
        if (firstTried && allowPvs && (beta - alpha) > PVS_ZERO_TOL &&
            (isMax ? Number.isFinite(alpha) : Number.isFinite(beta))) {
          if (isMax) {
            score = evalMovePacked(
              board, mv, alpha, alpha + PVS_EPS, oppSide, nextDepth, depthLimit, searchCtx);
            if (searchCtx.timedOut) {
              return NaN;
            }
            if (score > alpha && score < beta && searchCtx.lastBound !== TT_BOUND.EXACT) {
              score = evalMovePacked(
                board, mv, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
            }
          } else {
            score = evalMovePacked(
              board, mv, beta - PVS_EPS, beta, oppSide, nextDepth, depthLimit, searchCtx);
            if (searchCtx.timedOut) {
              return NaN;
            }
            if (score < beta && score > alpha && searchCtx.lastBound !== TT_BOUND.EXACT) {
              score = evalMovePacked(
                board, mv, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
            }
          }
        } else {
          score = evalMovePacked(
            board, mv, alpha, beta, oppSide, nextDepth, depthLimit, searchCtx);
        }
        if (searchCtx.timedOut) {
          return NaN;
        }
        firstTried = true;
        stagedCount++;
        if (curSlot === 0) {
          skipFu = mv;
        } else if (curSlot === 1) {
          skipCm = mv;
        } else if (curSlot === 2) {
          skipK1 = mv;
        } else {
          skipK2 = mv;
        }
        if (isMax && bestScore < score) {
          bestScore = score;
          bestPacked = mv;
          alpha = Math.max(alpha, bestScore);
          if (beta <= alpha) {
            const mvTc = (mv >>> 12) & 0xF;
            const mvTrack = isMoveOrCastle(mvTc);
            if (curSlot >= 2) {
              this.killerCutoffs++;
              recordKillerMove(_killer1, _killer2, depth, mv);
              if (mvTrack) {
                if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) {
                  _counterMoves[prevMoveKey] = mv;
                }
                if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) {
                  _followUpMoves[prevOwnMoveKey] = mv;
                }
              }
            } else if (curSlot === 0) {
              this.followUpCutoffs++;
              if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT && mvTrack) {
                _counterMoves[prevMoveKey] = mv;
              }
            } else if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT && mvTrack) {
              _followUpMoves[prevOwnMoveKey] = mv;
            }
            if (mvTc === MOVE_TYPE_CODE.MOVE) {
              recordQuietHistory(curSide, mv, remainingDepth);
            }
            const bound = bestScore <= alphaWindow
              ? TT_BOUND.UPPER
              : (bestScore >= betaWindow ? TT_BOUND.LOWER : TT_BOUND.EXACT);
            if (!isDrawRisk) {
              _tt.storePacked(h1, h2, curSide, bestScore, bestPacked, depthKey, bound);
            }
            searchCtx.lastBound = bound;
            return bestScore;
          }
        } else if (isMin && bestScore > score) {
          bestScore = score;
          bestPacked = mv;
          beta = Math.min(beta, bestScore);
          if (beta <= alpha) {
            const mvTc = (mv >>> 12) & 0xF;
            const mvTrack = isMoveOrCastle(mvTc);
            if (curSlot >= 2) {
              this.killerCutoffs++;
              recordKillerMove(_killer1, _killer2, depth, mv);
              if (mvTrack) {
                if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) {
                  _counterMoves[prevMoveKey] = mv;
                }
                if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) {
                  _followUpMoves[prevOwnMoveKey] = mv;
                }
              }
            } else if (curSlot === 0) {
              this.followUpCutoffs++;
              if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT && mvTrack) {
                _counterMoves[prevMoveKey] = mv;
              }
            } else if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT && mvTrack) {
              _followUpMoves[prevOwnMoveKey] = mv;
            }
            if (mvTc === MOVE_TYPE_CODE.MOVE) {
              recordQuietHistory(curSide, mv, remainingDepth);
            }
            const bound = bestScore <= alphaWindow
              ? TT_BOUND.UPPER
              : (bestScore >= betaWindow ? TT_BOUND.LOWER : TT_BOUND.EXACT);
            if (!isDrawRisk) {
              _tt.storePacked(h1, h2, curSide, bestScore, bestPacked, depthKey, bound);
            }
            searchCtx.lastBound = bound;
            return bestScore;
          }
        }
      }
    }

    const moves = depth < MAX_PLY ? _plyMoves[depth] : new Int32Array(128);
    const moveCount = genPackedActions(board, curSide, moves);
    if (moveCount === 0) {
      searchCtx.lastBound = TT_BOUND.EXACT;
      if (isRoot) {
        searchCtx.rootBestPacked = NO_PACKED_MOVE;
        searchCtx.rootRemainingDepth = remainingDepth;
      }
      return evaluate(board, playingSide);
    }

    let orderCount = moveCount;
    if (skipPreferred !== NO_PACKED_MOVE || skipFu !== NO_PACKED_MOVE ||
        skipCm !== NO_PACKED_MOVE ||
        skipK1 !== NO_PACKED_MOVE || skipK2 !== NO_PACKED_MOVE) {
      let w = 0;
      for (let k = 0; k < moveCount; k++) {
        const mv = moves[k];
        if (mv !== skipPreferred && mv !== skipFu && mv !== skipCm &&
            mv !== skipK1 && mv !== skipK2) {
          moves[w++] = mv;
        }
      }
      orderCount = w;
    }
    orderPackedMoves(
      board, moves, orderCount, curSide,
      skipPreferred !== NO_PACKED_MOVE ? NO_PACKED_MOVE : preferred,
      _quietHistory);
    if (board._isMutable !== true &&
        skipCm === NO_PACKED_MOVE && cmMove !== 0 && cmMove !== preferred &&
        cmMove !== skipFu && orderCount > 1) {
      const startIdx = skipPreferred !== NO_PACKED_MOVE ? 0 : 1;
      for (let i = startIdx; i < orderCount; i++) {
        if ((moves[i] & 0xFFFF) === cmMove) {
          const curPrio = moves[i] >>> 16;
          if (curPrio < 1000) {
            const mpKey = (curPrio + 300) << 16;
            const cmPacked = mpKey | cmMove;
            let j = i - 1;
            while (j >= 0 && moves[j] < mpKey) {
              moves[j + 1] = moves[j];
              j--;
            }
            moves[j + 1] = cmPacked;
          }
          break;
        }
      }
    }

    const useRootPrevOrder = isRoot && searchCtx.rootPrevCount > 0;
    if (useRootPrevOrder) {
      orderRootMovesByPrevScores(
        moves, orderCount,
        skipPreferred !== NO_PACKED_MOVE ? NO_PACKED_MOVE : preferred,
        _rootPrevMoves, _rootPrevScores, searchCtx.rootPrevCount,
        _rootSortKeys);
    }

    const lmpMinMoves = remainingDepth === 0 ? 10 : 14;
    const lmpHistBase = curSide === Side.BLACK ? SQ_PAIR_COUNT : 0;
    let lmpReady = false;
    let lmpEnemyKingX = -10;
    let lmpEnemyKingY = -10;
    let lmpCodes = null;
    if (!isRoot &&
        remainingDepth <= 1 &&
        !isDrawRisk &&
        board._isMutable === true &&
        (betaWindow - alphaWindow) <= PVS_ZERO_TOL &&
        orderCount > 6 &&
        (stagedCount + orderCount) > lmpMinMoves) {
      lmpCodes = board._codes;
      let hasLmpCandidate = false;
      const tailStart = lmpMinMoves - stagedCount;
      for (let k = tailStart > 0 ? tailStart : 0; k < orderCount; k++) {
        const km = moves[k];
        if (((km >>> 12) & 0xF) === MOVE_TYPE_CODE.MOVE &&
            _quietHistory[lmpHistBase + (km & 0xFFF)] === 0) {
          hasLmpCandidate = true;
          break;
        }
      }
      if (hasLmpCandidate) {
        const ownKingSq = curSide === Side.BLACK ? board._bKingSq : board._wKingSq;
        const enemyKingSq = oppSide === Side.BLACK ? board._bKingSq : board._wKingSq;
        if (ownKingSq >= 0 && enemyKingSq >= 0 &&
            !canSideAttackSquare(lmpCodes, oppSide === Side.BLACK ? 8 : 0, ownKingSq)) {
          lmpEnemyKingX = SQ_X[enemyKingSq];
          lmpEnemyKingY = SQ_Y[enemyKingSq];
          lmpReady = true;
        }
      }
    }
    let lmpPruned = false;
    let rootTailPrunedHere = false;
    for (let i = 0; i < orderCount; i++) {
      const packedMove = moves[i] & 0xFFFF;
      if (isRoot &&
          searchCtx.rootTailPruneEligible &&
          i >= 4 &&
          alpha !== -Infinity &&
          useRootPrevOrder) {
        const prevScore = _rootSortKeys[i];
        if (!Number.isNaN(prevScore) &&
            (alpha - prevScore) > 6.0 &&
            (nowMs() - searchCtx.startMs) >= searchCtx.tailPruneElapsedThreshold &&
            !isRootTailPruneProtected(
              packedMove, board._isMutable === true ? board._codes : null)) {
          this.rootTailPrunedCount++;
          rootTailPrunedHere = true;
          if (searchCtx.rootRecordScores && searchCtx.rootCurCount < 128) {
            const idx = searchCtx.rootCurCount++;
            _rootCurMoves[idx] = packedMove;
            _rootCurScores[idx] = prevScore;
          }
          continue;
        }
      }
      if (isRoot) {
        searchCtx.lastPromotion = null;
      }
      let score;
      const tc = (packedMove >>> 12) & 0xF;
      if (lmpReady &&
          tc === MOVE_TYPE_CODE.MOVE &&
          (stagedCount + i) >= lmpMinMoves) {
        const srcIdx = (packedMove >>> 6) & 0x3F;
        const dstIdx = packedMove & 0x3F;
        if (_quietHistory[lmpHistBase + (packedMove & 0xFFF)] === 0) {
          const dstX = SQ_X[dstIdx];
          const dstY = SQ_Y[dstIdx];
          const isPromoThreat = (lmpCodes[srcIdx] & 7) === 1 &&
            (curSide === Side.WHITE ? dstY <= 2 : dstY >= 5);
          const kdx = dstX - lmpEnemyKingX;
          const kdy = dstY - lmpEnemyKingY;
          let isKingThreat = false;
          if (kdx >= -1 && kdx <= 1 && kdy >= -1 && kdy <= 1) {
            isKingThreat = true;
          } else {
            const mp = lmpCodes[srcIdx] & 7;
            if (mp === 3) {
              if (dstX === lmpEnemyKingX || dstY === lmpEnemyKingY) {
                const step = dstX === lmpEnemyKingX ? (dstY < lmpEnemyKingY ? 5 : -5) : (dstX < lmpEnemyKingX ? 1 : -1);
                const eSq = lmpEnemyKingY * 5 + lmpEnemyKingX;
                let clear = true;
                for (let sq = dstIdx + step; sq !== eSq; sq += step) {
                  if (lmpCodes[sq] !== 0) { clear = false; break; }
                }
                isKingThreat = clear;
              }
            } else if (mp === 2 &&
                ((kdx === 2 || kdx === -2) && (kdy === 0 || kdy === 2 || kdy === -2) ||
                 (kdx === 0 && (kdy === 2 || kdy === -2)))) {
              const midSq = (dstIdx + lmpEnemyKingY * 5 + lmpEnemyKingX) >> 1;
              if (lmpCodes[midSq] !== 0) isKingThreat = true;
            }
          }
          if (!isPromoThreat && !isKingThreat) {
            this.lmpPrunedCount++;
            lmpPruned = true;
            continue;
          }
        }
      }
      const isDet = ((0x53 >>> tc) & 1) !== 0;
      if ((i > 0 || firstTried) &&
          allowPvs && isDet &&
          (beta - alpha) > PVS_ZERO_TOL &&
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

      if (isRoot) {
        if (searchCtx.rootRecordScores && searchCtx.rootCurCount < 128) {
          const idx = searchCtx.rootCurCount++;
          _rootCurMoves[idx] = packedMove;
          _rootCurScores[idx] = score;
        }
        if (searchCtx.rootRescueActive) {
          if (packedMove === searchCtx.rootPrevBestPacked) {
            searchCtx.rootMove0Done = true;
            searchCtx.rootMove0Score = score;
          }
          if (isMax && score > searchCtx.rootPartialScore) {
            searchCtx.rootPartialScore = score;
            searchCtx.rootPartialBest = packedMove;
            searchCtx.rootPartialPromotion = searchCtx.lastPromotion;
          }
        }
      }

      if (isMax && bestScore < score) {
        bestScore = score;
        bestPacked = packedMove;
        if (isRoot) {
          bestPromo = searchCtx.lastPromotion;
        }
        alpha = Math.max(alpha, bestScore);
        if (beta <= alpha) {
          recordKillerMove(_killer1, _killer2, depth, packedMove);
          const pmTc = (packedMove >>> 12) & 0xF;
          if (isMoveOrCastle(pmTc)) {
            if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) {
              _counterMoves[prevMoveKey] = packedMove;
            }
            if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) {
              _followUpMoves[prevOwnMoveKey] = packedMove;
            }
            if (pmTc === MOVE_TYPE_CODE.MOVE) {
              recordQuietHistory(curSide, packedMove, remainingDepth);
            }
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
          recordKillerMove(_killer1, _killer2, depth, packedMove);
          const pmTc = (packedMove >>> 12) & 0xF;
          if (isMoveOrCastle(pmTc)) {
            if (prevMoveKey >= 0 && prevMoveKey < SQ_PAIR_COUNT) {
              _counterMoves[prevMoveKey] = packedMove;
            }
            if (prevOwnMoveKey >= 0 && prevOwnMoveKey < SQ_PAIR_COUNT) {
              _followUpMoves[prevOwnMoveKey] = packedMove;
            }
            if (pmTc === MOVE_TYPE_CODE.MOVE) {
              recordQuietHistory(curSide, packedMove, remainingDepth);
            }
          }
          break;
        }
      }
    }

    if (searchCtx.timedOut) {
      return NaN;
    }

    let bound;
    if (rootTailPrunedHere) {
      bound = TT_BOUND.LOWER;
    } else if (bestScore <= alphaWindow) {
      bound = TT_BOUND.UPPER;
    } else if (bestScore >= betaWindow) {
      bound = TT_BOUND.LOWER;
    } else {
      bound = TT_BOUND.EXACT;
    }

    if (lmpPruned && bound === TT_BOUND.EXACT) {
      bound = isMax ? TT_BOUND.UPPER : TT_BOUND.LOWER;
    }

    if (!isDrawRisk && !rootTailPrunedHere &&
        (!lmpPruned || (isMax && bound === TT_BOUND.LOWER) || (isMin && bound === TT_BOUND.UPPER))) {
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
    _evalVals.fill(NaN);
    _followUpMoves.fill(0);
    _quietHistory.fill(0);
    _moveStack.fill(-1);
    _killer1.fill(NO_PACKED_MOVE);
    _killer2.fill(NO_PACKED_MOVE);
    this.cacheHits = 0;
    this.evalCacheHits = 0;
    this.killerCutoffs = 0;
    this.followUpCutoffs = 0;
    this.probCutoffs = 0;
    this.rootPrevCount = 0;
    this.rootRescueCount = 0;
    this.rootTailPrunedCount = 0;
    this.lmpPrunedCount = 0;
  };
  this._resetCache = resetCache;
  this.resetCache = resetCache;
}
