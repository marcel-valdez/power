// jshint esversion: 6

import {
  MoveType,
  Side
} from '../core/power.common.mjs';

const DEFAULT_TT_BUCKETS = 32768;
const MAX_TT_BUCKETS = 0x40000000;
const BOARD_COLS = 5;
const BOARD_ROWS = 8;
const BOARD_SQUARES = BOARD_COLS * BOARD_ROWS;

// meta (Uint32) bit layout:
// bit  0      : occupied (1 bit)
// bit  1      : side (1 bit: 0 = WHITE, 1 = BLACK)
// bit  2      : hasAction (1 bit)
// bits 3..6   : moveType (4 bits)
// bits 7..12  : srcIdx (6 bits, y * 5 + x in 0..39)
// bits 13..18 : dstIdx (6 bits, y * 5 + x in 0..39)
// bits 19..24 : depth (6 bits, 0..63)
// bits 25..28 : generation (4 bits, 0..15)
// bits 29..30 : bound (2 bits: 1 = EXACT, 2 = LOWER, 3 = UPPER, 0 = unused)
// bit  31     : unused
const META_OCCUPIED = 1;
const META_SIDE_SHIFT = 1;
const META_HAS_ACTION = 1 << 2;
const META_MOVE_TYPE_SHIFT = 3;
const META_MOVE_TYPE_MASK = 0xF;
const META_SRC_SHIFT = 7;
const META_DST_SHIFT = 13;
const META_SQ_MASK = 0x3F;
const META_DEPTH_SHIFT = 19;
const META_DEPTH_MASK = 0x3F;
const META_GEN_SHIFT = 25;
const META_GEN_MASK = 0xF;
const META_BOUND_SHIFT = 29;
const META_BOUND_MASK = 0x3;

export const TT_BOUND = Object.freeze({
  EXACT: 1,
  LOWER: 2,
  UPPER: 3
});

export const TT_BOUND_FLAG = Object.freeze({
  [TT_BOUND.EXACT]: 'EXACT',
  [TT_BOUND.LOWER]: 'LOWER',
  [TT_BOUND.UPPER]: 'UPPER'
});

const isValidBound = (bound) =>
  bound === TT_BOUND.EXACT ||
  bound === TT_BOUND.LOWER ||
  bound === TT_BOUND.UPPER;

const shouldReplaceSlot = (newDepth, newBound, existingDepth, existingBound) => (
  newDepth < existingDepth ||
  (newDepth === existingDepth &&
    (newBound === TT_BOUND.EXACT || existingBound !== TT_BOUND.EXACT))
);

export const NO_PACKED_MOVE = -1;

export const MOVE_TYPE_BY_CODE = [
  MoveType.MOVE,
  MoveType.CASTLE,
  MoveType.ATTACK,
  MoveType.EN_PASSANT_ATTACK,
  MoveType.PROMOTION,
  MoveType.PROMOTION_ATTACK,
  MoveType.SACRIFICE
];

export const MOVE_TYPE_CODE = Object.freeze({
  MOVE: 0,
  CASTLE: 1,
  ATTACK: 2,
  EN_PASSANT_ATTACK: 3,
  PROMOTION: 4,
  PROMOTION_ATTACK: 5,
  SACRIFICE: 6
});

const CODE_BY_MOVE_TYPE = Object.assign(Object.create(null), {
  [MoveType.MOVE]: 0,
  [MoveType.CASTLE]: 1,
  [MoveType.ATTACK]: 2,
  [MoveType.EN_PASSANT_ATTACK]: 3,
  [MoveType.PROMOTION]: 4,
  [MoveType.PROMOTION_ATTACK]: 5,
  [MoveType.SACRIFICE]: 6
});

const sideToBit = (side) => {
  if (side === Side.WHITE) {
    return 0;
  }
  if (side === Side.BLACK) {
    return 1;
  }
  throw new RangeError(`Invalid side: ${side}`);
};

const decodePackedMove = (metaWord) => {
  if ((metaWord & META_HAS_ACTION) === 0) {
    return NO_PACKED_MOVE;
  }
  const moveTypeCode = (metaWord >>> META_MOVE_TYPE_SHIFT) & META_MOVE_TYPE_MASK;
  const srcIdx = (metaWord >>> META_SRC_SHIFT) & META_SQ_MASK;
  const dstIdx = (metaWord >>> META_DST_SHIFT) & META_SQ_MASK;
  if (moveTypeCode >= MOVE_TYPE_BY_CODE.length ||
      srcIdx >= BOARD_SQUARES || dstIdx >= BOARD_SQUARES) {
    return NO_PACKED_MOVE;
  }
  return (moveTypeCode << 12) | (srcIdx << 6) | dstIdx;
};

export function packAction(action) {
  if (action === null || action === undefined) {
    return NO_PACKED_MOVE;
  }
  const moveTypeCode = CODE_BY_MOVE_TYPE[action.type];
  if (moveTypeCode === undefined ||
      !isValidCoordPair(action.src) ||
      !isValidCoordPair(action.dst)) {
    return NO_PACKED_MOVE;
  }
  const srcIdx = action.src[1] * BOARD_COLS + action.src[0];
  const dstIdx = action.dst[1] * BOARD_COLS + action.dst[0];
  return (moveTypeCode << 12) | (srcIdx << 6) | dstIdx;
}

export function unpackAction(packed) {
  if (!Number.isInteger(packed) || packed < 0) {
    return null;
  }
  const moveTypeCode = (packed >>> 12) & META_MOVE_TYPE_MASK;
  const type = MOVE_TYPE_BY_CODE[moveTypeCode];
  if (type === undefined) {
    return null;
  }
  const srcIdx = (packed >>> 6) & META_SQ_MASK;
  const dstIdx = packed & META_SQ_MASK;
  if (srcIdx >= BOARD_SQUARES || dstIdx >= BOARD_SQUARES) {
    return null;
  }
  return {
    src: [srcIdx % BOARD_COLS, (srcIdx / BOARD_COLS) | 0],
    dst: [dstIdx % BOARD_COLS, (dstIdx / BOARD_COLS) | 0],
    type
  };
}

export function decodeAction(metaWord) {
  if ((metaWord & META_HAS_ACTION) === 0) {
    return null;
  }
  const moveTypeCode = (metaWord >>> META_MOVE_TYPE_SHIFT) & META_MOVE_TYPE_MASK;
  const type = MOVE_TYPE_BY_CODE[moveTypeCode];
  if (type === undefined) {
    return null;
  }
  const srcIdx = (metaWord >>> META_SRC_SHIFT) & META_SQ_MASK;
  const dstIdx = (metaWord >>> META_DST_SHIFT) & META_SQ_MASK;
  if (srcIdx >= BOARD_SQUARES || dstIdx >= BOARD_SQUARES) {
    return null;
  }
  const srcX = srcIdx % BOARD_COLS;
  const srcY = (srcIdx / BOARD_COLS) | 0;
  const dstX = dstIdx % BOARD_COLS;
  const dstY = (dstIdx / BOARD_COLS) | 0;
  return {
    src: [srcX, srcY],
    dst: [dstX, dstY],
    type
  };
}

const isValidCoordPair = (coord) => (
  Array.isArray(coord) &&
  coord.length === 2 &&
  Number.isInteger(coord[0]) &&
  Number.isInteger(coord[1]) &&
  coord[0] >= 0 && coord[0] < BOARD_COLS &&
  coord[1] >= 0 && coord[1] < BOARD_ROWS
);

export class TranspositionTable {
  constructor(buckets = DEFAULT_TT_BUCKETS) {
    if (!Number.isInteger(buckets) || buckets < 1 || buckets > MAX_TT_BUCKETS ||
        (buckets & (buckets - 1)) !== 0) {
      throw new RangeError(
        `TranspositionTable buckets must be a power of 2 in [1, ${MAX_TT_BUCKETS}]. Got: ${buckets}`);
    }

    const slots = buckets * 2;
    this._buckets = buckets;
    this._bucketMask = buckets - 1;
    this._slots = slots;
    this._generation = 0;

    // Default 32768 buckets (65536 slots): 256 KB + 256 KB + 512 KB + 256 KB = 1.25 MiB fixed.
    this._keyHi = new Uint32Array(slots);
    this._keyLo = new Uint32Array(slots);
    this._score = new Float64Array(slots);
    this._meta = new Uint32Array(slots);
    this.hits = 0;
  }

  get bucketCount() {
    return this._buckets;
  }

  get slotCount() {
    return this._slots;
  }

  get generation() {
    return this._generation;
  }

  get byteLength() {
    return this._keyHi.byteLength +
      this._keyLo.byteLength +
      this._score.byteLength +
      this._meta.byteLength;
  }

  nextGeneration() {
    this._generation = (this._generation + 1) & META_GEN_MASK;
  }

  clear() {
    this._meta.fill(0);
    this.hits = 0;
  }

  clearSide(side) {
    const sideBit = sideToBit(side);
    const meta = this._meta;
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i];
      if ((m & META_OCCUPIED) !== 0 && ((m >>> META_SIDE_SHIFT) & 1) === sideBit) {
        meta[i] = 0;
      }
    }
  }

  size(side = null) {
    const meta = this._meta;
    const filterSide = side !== null ? sideToBit(side) : -1;
    let count = 0;
    for (let i = 0; i < meta.length; i++) {
      const m = meta[i];
      if ((m & META_OCCUPIED) !== 0 &&
          (filterSide === -1 || ((m >>> META_SIDE_SHIFT) & 1) === filterSide)) {
        count++;
      }
    }
    return count;
  }

  probe(h1, h2, side, depth, out = null, decode = true) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const s0 = ((u1 ^ u2) & this._bucketMask) << 1;
    const s1 = s0 + 1;

    const meta = this._meta;
    const keyHi = this._keyHi;
    const keyLo = this._keyLo;

    const m0 = meta[s0];
    if ((m0 & META_OCCUPIED) !== 0 &&
        keyHi[s0] === u1 &&
        keyLo[s0] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      if (d0 <= depth) {
        this.hits++;
        if (out !== null) {
          out.score = this._score[s0];
          out.depth = d0;
          out.bound = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
          out.action = decode ? decodeAction(m0) : null;
        }
        return true;
      }
      if (out !== null && decode) {
        out.action = decodeAction(m0);
      }
      return false;
    }

    const m1 = meta[s1];
    if ((m1 & META_OCCUPIED) !== 0 &&
        keyHi[s1] === u1 &&
        keyLo[s1] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      if (d1 <= depth) {
        this.hits++;
        if (out !== null) {
          out.score = this._score[s1];
          out.depth = d1;
          out.bound = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
          out.action = decode ? decodeAction(m1) : null;
        }
        return true;
      }
      if (out !== null && decode) {
        out.action = decodeAction(m1);
      }
    }

    return false;
  }

  probePacked(h1, h2, side, depth, out) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const s0 = ((u1 ^ u2) & this._bucketMask) << 1;
    const s1 = s0 + 1;

    const meta = this._meta;
    const keyHi = this._keyHi;
    const keyLo = this._keyLo;

    const m0 = meta[s0];
    if ((m0 & META_OCCUPIED) !== 0 &&
        keyHi[s0] === u1 &&
        keyLo[s0] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      out.packedMove = decodePackedMove(m0);
      if (d0 <= depth) {
        this.hits++;
        out.score = this._score[s0];
        out.depth = d0;
        out.bound = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
        return true;
      }
      return false;
    }

    const m1 = meta[s1];
    if ((m1 & META_OCCUPIED) !== 0 &&
        keyHi[s1] === u1 &&
        keyLo[s1] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      out.packedMove = decodePackedMove(m1);
      if (d1 <= depth) {
        this.hits++;
        out.score = this._score[s1];
        out.depth = d1;
        out.bound = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
        return true;
      }
      return false;
    }

    out.packedMove = NO_PACKED_MOVE;
    return false;
  }

  get(h1, h2, side) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const s0 = ((u1 ^ u2) & this._bucketMask) << 1;
    const s1 = s0 + 1;

    const meta = this._meta;
    const keyHi = this._keyHi;
    const keyLo = this._keyLo;

    const m0 = meta[s0];
    if ((m0 & META_OCCUPIED) !== 0 &&
        keyHi[s0] === u1 &&
        keyLo[s0] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      return {
        score: this._score[s0],
        action: decodeAction(m0),
        depth: (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK,
        bound: (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK
      };
    }

    const m1 = meta[s1];
    if ((m1 & META_OCCUPIED) !== 0 &&
        keyHi[s1] === u1 &&
        keyLo[s1] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      return {
        score: this._score[s1],
        action: decodeAction(m1),
        depth: (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK,
        bound: (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK
      };
    }

    return null;
  }

  store(h1, h2, side, score, action, depth, bound = TT_BOUND.EXACT) {
    if (!Number.isInteger(depth) || depth < 0 || depth > META_DEPTH_MASK ||
        !isValidBound(bound)) {
      return false;
    }

    const sideBit = sideToBit(side);
    let hasAction = 0;
    let moveTypeCode = 0;
    let srcIdx = 0;
    let dstIdx = 0;

    if (action !== null && action !== undefined) {
      moveTypeCode = CODE_BY_MOVE_TYPE[action.type];
      if (moveTypeCode === undefined ||
          !isValidCoordPair(action.src) ||
          !isValidCoordPair(action.dst)) {
        return false;
      }
      hasAction = META_HAS_ACTION;
      srcIdx = action.src[1] * BOARD_COLS + action.src[0];
      dstIdx = action.dst[1] * BOARD_COLS + action.dst[0];
    }

    return this._writeSlot(
      h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound
    );
  }

  storePacked(h1, h2, side, score, packedMove, depth, bound = TT_BOUND.EXACT) {
    if (!Number.isInteger(depth) || depth < 0 || depth > META_DEPTH_MASK ||
        !isValidBound(bound)) {
      return false;
    }

    const sideBit = sideToBit(side);
    let hasAction = 0;
    let moveTypeCode = 0;
    let srcIdx = 0;
    let dstIdx = 0;

    if (packedMove !== NO_PACKED_MOVE && packedMove !== undefined && packedMove !== null) {
      if (!Number.isInteger(packedMove) || packedMove < 0) {
        return false;
      }
      moveTypeCode = (packedMove >>> 12) & META_MOVE_TYPE_MASK;
      srcIdx = (packedMove >>> 6) & META_SQ_MASK;
      dstIdx = packedMove & META_SQ_MASK;
      if (moveTypeCode >= MOVE_TYPE_BY_CODE.length ||
          srcIdx >= BOARD_SQUARES || dstIdx >= BOARD_SQUARES) {
        return false;
      }
      hasAction = META_HAS_ACTION;
    }

    return this._writeSlot(
      h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound
    );
  }

  _writeSlot(h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const gen = this._generation;
    const newMeta = (
      META_OCCUPIED |
      (sideBit << META_SIDE_SHIFT) |
      hasAction |
      (moveTypeCode << META_MOVE_TYPE_SHIFT) |
      (srcIdx << META_SRC_SHIFT) |
      (dstIdx << META_DST_SHIFT) |
      (depth << META_DEPTH_SHIFT) |
      (gen << META_GEN_SHIFT) |
      (bound << META_BOUND_SHIFT)
    ) >>> 0;

    const s0 = ((u1 ^ u2) & this._bucketMask) << 1;
    const s1 = s0 + 1;
    const keyHi = this._keyHi;
    const keyLo = this._keyLo;
    const scores = this._score;
    const meta = this._meta;

    const m0 = meta[s0];
    const m0Occupied = (m0 & META_OCCUPIED) !== 0;
    const m1 = meta[s1];
    const m1Occupied = (m1 & META_OCCUPIED) !== 0;

    if (m0Occupied &&
        keyHi[s0] === u1 &&
        keyLo[s0] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const g0 = (m0 >>> META_GEN_SHIFT) & META_GEN_MASK;
      const b0 = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (g0 !== gen || shouldReplaceSlot(depth, bound, d0, b0)) {
        scores[s0] = score;
        meta[s0] = newMeta;
        return true;
      }
      return false;
    }

    if (m1Occupied &&
        keyHi[s1] === u1 &&
        keyLo[s1] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const g1 = (m1 >>> META_GEN_SHIFT) & META_GEN_MASK;
      const b1 = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (g1 !== gen || shouldReplaceSlot(depth, bound, d1, b1)) {
        scores[s1] = score;
        meta[s1] = newMeta;
        return true;
      }
      return false;
    }

    if (!m0Occupied) {
      keyHi[s0] = u1;
      keyLo[s0] = u2;
      scores[s0] = score;
      meta[s0] = newMeta;
      return true;
    }

    const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
    const g0 = (m0 >>> META_GEN_SHIFT) & META_GEN_MASK;
    const b0 = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
    const g1 = (m1 >>> META_GEN_SHIFT) & META_GEN_MASK;

    if (g0 !== gen) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const b1 = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (!m1Occupied || g1 !== gen) {
        // Demote stale slot 0 to slot 1 only when slot 1 is not live current-generation.
        keyHi[s1] = keyHi[s0];
        keyLo[s1] = keyLo[s0];
        scores[s1] = scores[s0];
        meta[s1] = m0;
        keyHi[s0] = u1;
        keyLo[s0] = u2;
        scores[s0] = score;
        meta[s0] = newMeta;
      } else if (!shouldReplaceSlot(depth, bound, d1, b1)) {
        // Promote strictly deeper (or equal-depth EXACT vs non-EXACT) live slot 1 to slot 0;
        // place the new entry in slot 1.
        keyHi[s0] = keyHi[s1];
        keyLo[s0] = keyLo[s1];
        scores[s0] = scores[s1];
        meta[s0] = m1;
        keyHi[s1] = u1;
        keyLo[s1] = u2;
        scores[s1] = score;
        meta[s1] = newMeta;
      } else {
        keyHi[s0] = u1;
        keyLo[s0] = u2;
        scores[s0] = score;
        meta[s0] = newMeta;
      }
      return true;
    }

    if (shouldReplaceSlot(depth, bound, d0, b0)) {
      // Depth-preferred slot 0: demote existing slot 0 to slot 1.
      keyHi[s1] = keyHi[s0];
      keyLo[s1] = keyLo[s0];
      scores[s1] = scores[s0];
      meta[s1] = m0;
      keyHi[s0] = u1;
      keyLo[s0] = u2;
      scores[s0] = score;
      meta[s0] = newMeta;
      return true;
    }

    // Slot 1: always-replace fallback preserving deeper current-gen slot 0.
    keyHi[s1] = u1;
    keyLo[s1] = u2;
    scores[s1] = score;
    meta[s1] = newMeta;
    return true;
  }
}

// Single-cache-line 3-way 64-byte AoS Transposition Table.
// Per-bucket layout (64 bytes, 8-byte aligned):
//   Float64Array[b*8 + 0..2]  : score0, score1, score2        (bytes 0..23)
//   Uint32Array[b*16 + 6..8]  : meta0, keyHi0, keyLo0         (bytes 24..35)
//   Uint32Array[b*16 + 9..11] : meta1, keyHi1, keyLo1         (bytes 36..47)
//   Uint32Array[b*16 + 12..14]: meta2, keyHi2, keyLo2         (bytes 48..59)
//   Uint32Array[b*16 + 15]    : padding                       (bytes 60..63)
export class TranspositionTable3Way {
  constructor(buckets = DEFAULT_TT_BUCKETS) {
    if (!Number.isInteger(buckets) || buckets < 1 || buckets > (MAX_TT_BUCKETS >>> 1) ||
        (buckets & (buckets - 1)) !== 0) {
      throw new RangeError(
        `TranspositionTable3Way buckets must be a power of 2 in [1, ${MAX_TT_BUCKETS >>> 1}]. Got: ${buckets}`);
    }

    this._buckets = buckets;
    this._bucketMask = buckets - 1;
    this._slots = buckets * 3;
    this._generation = 0;

    // Default 32768 buckets (98304 slots): 32768 * 64 = 2.0 MiB fixed.
    // 65536 buckets (196608 slots): 65536 * 64 = 4.0 MiB fixed (-1.0 MiB vs 131072x2 SoA).
    const buffer = new ArrayBuffer(buckets * 64);
    this._buffer = buffer;
    this._scores = new Float64Array(buffer);
    this._words = new Uint32Array(buffer);
    this.hits = 0;
  }

  get bucketCount() {
    return this._buckets;
  }

  get slotCount() {
    return this._slots;
  }

  get generation() {
    return this._generation;
  }

  get byteLength() {
    return this._buffer.byteLength;
  }

  nextGeneration() {
    this._generation = (this._generation + 1) & META_GEN_MASK;
  }

  clear() {
    const words = this._words;
    const len = words.length;
    for (let w0 = 0; w0 < len; w0 += 16) {
      words[w0 + 6] = 0;
      words[w0 + 9] = 0;
      words[w0 + 12] = 0;
    }
    this.hits = 0;
  }

  clearSide(side) {
    const sideBit = sideToBit(side);
    const words = this._words;
    const len = words.length;
    for (let w0 = 0; w0 < len; w0 += 16) {
      const m0 = words[w0 + 6];
      if ((m0 & META_OCCUPIED) !== 0 && ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
        words[w0 + 6] = 0;
      }
      const m1 = words[w0 + 9];
      if ((m1 & META_OCCUPIED) !== 0 && ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
        words[w0 + 9] = 0;
      }
      const m2 = words[w0 + 12];
      if ((m2 & META_OCCUPIED) !== 0 && ((m2 >>> META_SIDE_SHIFT) & 1) === sideBit) {
        words[w0 + 12] = 0;
      }
    }
  }

  size(side = null) {
    const words = this._words;
    const len = words.length;
    const filterSide = side !== null ? sideToBit(side) : -1;
    let count = 0;
    for (let w0 = 0; w0 < len; w0 += 16) {
      const m0 = words[w0 + 6];
      if ((m0 & META_OCCUPIED) !== 0 &&
          (filterSide === -1 || ((m0 >>> META_SIDE_SHIFT) & 1) === filterSide)) {
        count++;
      }
      const m1 = words[w0 + 9];
      if ((m1 & META_OCCUPIED) !== 0 &&
          (filterSide === -1 || ((m1 >>> META_SIDE_SHIFT) & 1) === filterSide)) {
        count++;
      }
      const m2 = words[w0 + 12];
      if ((m2 & META_OCCUPIED) !== 0 &&
          (filterSide === -1 || ((m2 >>> META_SIDE_SHIFT) & 1) === filterSide)) {
        count++;
      }
    }
    return count;
  }

  probe(h1, h2, side, depth, out = null, decode = true) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const b = (u1 ^ u2) & this._bucketMask;
    const w0 = b << 4;
    const words = this._words;

    const m0 = words[w0 + 6];
    if ((m0 & META_OCCUPIED) !== 0 &&
        words[w0 + 7] === u1 &&
        words[w0 + 8] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      if (d0 <= depth) {
        this.hits++;
        if (out !== null) {
          out.score = this._scores[b << 3];
          out.depth = d0;
          out.bound = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
          out.action = decode ? decodeAction(m0) : null;
        }
        return true;
      }
      if (out !== null && decode) {
        out.action = decodeAction(m0);
      }
      return false;
    }

    const m1 = words[w0 + 9];
    if ((m1 & META_OCCUPIED) !== 0 &&
        words[w0 + 10] === u1 &&
        words[w0 + 11] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      if (d1 <= depth) {
        this.hits++;
        if (out !== null) {
          out.score = this._scores[(b << 3) + 1];
          out.depth = d1;
          out.bound = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
          out.action = decode ? decodeAction(m1) : null;
        }
        return true;
      }
      if (out !== null && decode) {
        out.action = decodeAction(m1);
      }
      return false;
    }

    const m2 = words[w0 + 12];
    if ((m2 & META_OCCUPIED) !== 0 &&
        words[w0 + 13] === u1 &&
        words[w0 + 14] === u2 &&
        ((m2 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d2 = (m2 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      if (d2 <= depth) {
        this.hits++;
        if (out !== null) {
          out.score = this._scores[(b << 3) + 2];
          out.depth = d2;
          out.bound = (m2 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
          out.action = decode ? decodeAction(m2) : null;
        }
        return true;
      }
      if (out !== null && decode) {
        out.action = decodeAction(m2);
      }
    }

    return false;
  }

  probePacked(h1, h2, side, depth, out) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const b = (u1 ^ u2) & this._bucketMask;
    const w0 = b << 4;
    const words = this._words;

    const m0 = words[w0 + 6];
    if ((m0 & META_OCCUPIED) !== 0 &&
        words[w0 + 7] === u1 &&
        words[w0 + 8] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      out.packedMove = decodePackedMove(m0);
      if (d0 <= depth) {
        this.hits++;
        out.score = this._scores[b << 3];
        out.depth = d0;
        out.bound = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
        return true;
      }
      return false;
    }

    const m1 = words[w0 + 9];
    if ((m1 & META_OCCUPIED) !== 0 &&
        words[w0 + 10] === u1 &&
        words[w0 + 11] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      out.packedMove = decodePackedMove(m1);
      if (d1 <= depth) {
        this.hits++;
        out.score = this._scores[(b << 3) + 1];
        out.depth = d1;
        out.bound = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
        return true;
      }
      return false;
    }

    const m2 = words[w0 + 12];
    if ((m2 & META_OCCUPIED) !== 0 &&
        words[w0 + 13] === u1 &&
        words[w0 + 14] === u2 &&
        ((m2 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d2 = (m2 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      out.packedMove = decodePackedMove(m2);
      if (d2 <= depth) {
        this.hits++;
        out.score = this._scores[(b << 3) + 2];
        out.depth = d2;
        out.bound = (m2 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
        return true;
      }
      return false;
    }

    out.packedMove = NO_PACKED_MOVE;
    return false;
  }

  get(h1, h2, side) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const sideBit = sideToBit(side);
    const b = (u1 ^ u2) & this._bucketMask;
    const w0 = b << 4;
    const words = this._words;

    const m0 = words[w0 + 6];
    if ((m0 & META_OCCUPIED) !== 0 &&
        words[w0 + 7] === u1 &&
        words[w0 + 8] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      return {
        score: this._scores[b << 3],
        action: decodeAction(m0),
        depth: (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK,
        bound: (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK
      };
    }

    const m1 = words[w0 + 9];
    if ((m1 & META_OCCUPIED) !== 0 &&
        words[w0 + 10] === u1 &&
        words[w0 + 11] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      return {
        score: this._scores[(b << 3) + 1],
        action: decodeAction(m1),
        depth: (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK,
        bound: (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK
      };
    }

    const m2 = words[w0 + 12];
    if ((m2 & META_OCCUPIED) !== 0 &&
        words[w0 + 13] === u1 &&
        words[w0 + 14] === u2 &&
        ((m2 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      return {
        score: this._scores[(b << 3) + 2],
        action: decodeAction(m2),
        depth: (m2 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK,
        bound: (m2 >>> META_BOUND_SHIFT) & META_BOUND_MASK
      };
    }

    return null;
  }

  store(h1, h2, side, score, action, depth, bound = TT_BOUND.EXACT) {
    if (!Number.isInteger(depth) || depth < 0 || depth > META_DEPTH_MASK ||
        !isValidBound(bound)) {
      return false;
    }

    const sideBit = sideToBit(side);
    let hasAction = 0;
    let moveTypeCode = 0;
    let srcIdx = 0;
    let dstIdx = 0;

    if (action !== null && action !== undefined) {
      moveTypeCode = CODE_BY_MOVE_TYPE[action.type];
      if (moveTypeCode === undefined ||
          !isValidCoordPair(action.src) ||
          !isValidCoordPair(action.dst)) {
        return false;
      }
      hasAction = META_HAS_ACTION;
      srcIdx = action.src[1] * BOARD_COLS + action.src[0];
      dstIdx = action.dst[1] * BOARD_COLS + action.dst[0];
    }

    return this._writeSlot(
      h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound
    );
  }

  storePacked(h1, h2, side, score, packedMove, depth, bound = TT_BOUND.EXACT) {
    if (!Number.isInteger(depth) || depth < 0 || depth > META_DEPTH_MASK ||
        !isValidBound(bound)) {
      return false;
    }

    const sideBit = sideToBit(side);
    let hasAction = 0;
    let moveTypeCode = 0;
    let srcIdx = 0;
    let dstIdx = 0;

    if (packedMove !== NO_PACKED_MOVE && packedMove !== undefined && packedMove !== null) {
      if (!Number.isInteger(packedMove) || packedMove < 0) {
        return false;
      }
      moveTypeCode = (packedMove >>> 12) & META_MOVE_TYPE_MASK;
      srcIdx = (packedMove >>> 6) & META_SQ_MASK;
      dstIdx = packedMove & META_SQ_MASK;
      if (moveTypeCode >= MOVE_TYPE_BY_CODE.length ||
          srcIdx >= BOARD_SQUARES || dstIdx >= BOARD_SQUARES) {
        return false;
      }
      hasAction = META_HAS_ACTION;
    }

    return this._writeSlot(
      h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound
    );
  }

  _writeSlot(h1, h2, sideBit, score, hasAction, moveTypeCode, srcIdx, dstIdx, depth, bound) {
    const u1 = h1 >>> 0;
    const u2 = h2 >>> 0;
    const gen = this._generation;
    const newMeta = (
      META_OCCUPIED |
      (sideBit << META_SIDE_SHIFT) |
      hasAction |
      (moveTypeCode << META_MOVE_TYPE_SHIFT) |
      (srcIdx << META_SRC_SHIFT) |
      (dstIdx << META_DST_SHIFT) |
      (depth << META_DEPTH_SHIFT) |
      (gen << META_GEN_SHIFT) |
      (bound << META_BOUND_SHIFT)
    ) >>> 0;

    const b = (u1 ^ u2) & this._bucketMask;
    const s0 = b << 3;
    const w0 = b << 4;
    const words = this._words;
    const scores = this._scores;

    const m0 = words[w0 + 6];
    const m0Occ = (m0 & META_OCCUPIED) !== 0;
    if (m0Occ &&
        words[w0 + 7] === u1 &&
        words[w0 + 8] === u2 &&
        ((m0 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d0 = (m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const g0 = (m0 >>> META_GEN_SHIFT) & META_GEN_MASK;
      const b0 = (m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (g0 !== gen || shouldReplaceSlot(depth, bound, d0, b0)) {
        scores[s0] = score;
        words[w0 + 6] = newMeta;
        return true;
      }
      return false;
    }

    const m1 = words[w0 + 9];
    const m1Occ = (m1 & META_OCCUPIED) !== 0;
    if (m1Occ &&
        words[w0 + 10] === u1 &&
        words[w0 + 11] === u2 &&
        ((m1 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d1 = (m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const g1 = (m1 >>> META_GEN_SHIFT) & META_GEN_MASK;
      const b1 = (m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (g1 !== gen || shouldReplaceSlot(depth, bound, d1, b1)) {
        scores[s0 + 1] = score;
        words[w0 + 9] = newMeta;
        return true;
      }
      return false;
    }

    const m2 = words[w0 + 12];
    const m2Occ = (m2 & META_OCCUPIED) !== 0;
    if (m2Occ &&
        words[w0 + 13] === u1 &&
        words[w0 + 14] === u2 &&
        ((m2 >>> META_SIDE_SHIFT) & 1) === sideBit) {
      const d2 = (m2 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK;
      const g2 = (m2 >>> META_GEN_SHIFT) & META_GEN_MASK;
      const b2 = (m2 >>> META_BOUND_SHIFT) & META_BOUND_MASK;
      if (g2 !== gen || shouldReplaceSlot(depth, bound, d2, b2)) {
        scores[s0 + 2] = score;
        words[w0 + 12] = newMeta;
        return true;
      }
      return false;
    }

    if (!m0Occ) {
      scores[s0] = score;
      words[w0 + 6] = newMeta;
      words[w0 + 7] = u1;
      words[w0 + 8] = u2;
      return true;
    }
    if (!m1Occ) {
      scores[s0 + 1] = score;
      words[w0 + 9] = newMeta;
      words[w0 + 10] = u1;
      words[w0 + 11] = u2;
      return true;
    }
    if (!m2Occ) {
      scores[s0 + 2] = score;
      words[w0 + 12] = newMeta;
      words[w0 + 13] = u1;
      words[w0 + 14] = u2;
      return true;
    }

    // All 3 occupied: evict stale first, then shallowest (largest depth),
    // then non-EXACT, breaking ties toward higher slot index (2 -> 1 -> 0).
    const r0 = ((((m0 >>> META_GEN_SHIFT) & META_GEN_MASK) !== gen ? 1 : 0) << 8) |
      (((m0 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK) << 1) |
      (((m0 >>> META_BOUND_SHIFT) & META_BOUND_MASK) !== TT_BOUND.EXACT ? 1 : 0);
    const r1 = ((((m1 >>> META_GEN_SHIFT) & META_GEN_MASK) !== gen ? 1 : 0) << 8) |
      (((m1 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK) << 1) |
      (((m1 >>> META_BOUND_SHIFT) & META_BOUND_MASK) !== TT_BOUND.EXACT ? 1 : 0);
    const r2 = ((((m2 >>> META_GEN_SHIFT) & META_GEN_MASK) !== gen ? 1 : 0) << 8) |
      (((m2 >>> META_DEPTH_SHIFT) & META_DEPTH_MASK) << 1) |
      (((m2 >>> META_BOUND_SHIFT) & META_BOUND_MASK) !== TT_BOUND.EXACT ? 1 : 0);

    let victim = 0;
    let vRank = r0;
    if (r1 >= vRank) {
      victim = 1;
      vRank = r1;
    }
    if (r2 >= vRank) {
      victim = 2;
    }

    const vw = w0 + 6 + victim * 3;
    scores[s0 + victim] = score;
    words[vw] = newMeta;
    words[vw + 1] = u1;
    words[vw + 2] = u2;
    return true;
  }
}
