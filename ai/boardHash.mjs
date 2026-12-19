// jshint esversion: 6

import {
  PieceType,
  Side
} from '../core/power.common.mjs';

export const PIECE_TYPE_HASH = {
  [PieceType.PAWN]: 0b00,
  [PieceType.KNIGHT]: 0b01,
  [PieceType.ROOK]: 0b10,
  [PieceType.KING]: 0b11
};

export const SIDE_HASH = {
  [Side.WHITE]: 0b0,
  [Side.BLACK]: 0b1
};

const BOARD_ROWS = 8;
const BOARD_COLS = 5;
const NUM_SQUARES = BOARD_ROWS * BOARD_COLS;
const PIECE_SLOTS = 16; // type (2 bits) | side (1 bit) | canCastle (1 bit)
export const POWER_OFFSET = 32;
const POWER_SLOTS = 64; // power in [-32, 31] -> [0, 63]
const MAX_ROWS_TABLE = 16;
const MAX_ROW_LEN_TABLE = 8;
const EP_SLOTS = NUM_SQUARES * 2;

// Deterministic Mulberry32 PRNG for reproducible Zobrist keys across runs.
let prngState = 0x9e3779b9;
const nextUint32 = () => {
  prngState = (prngState + 0x6d2b79f5) | 0;
  let t = Math.imul(prngState ^ (prngState >>> 15), 1 | prngState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return (t ^ (t >>> 14)) >>> 0;
};

export const PIECE_HI = new Uint32Array(NUM_SQUARES * PIECE_SLOTS);
export const PIECE_LO = new Uint32Array(NUM_SQUARES * PIECE_SLOTS);
export const POWER_HI = new Uint32Array(NUM_SQUARES * POWER_SLOTS);
export const POWER_LO = new Uint32Array(NUM_SQUARES * POWER_SLOTS);
export const EMPTY_HI = new Uint32Array(NUM_SQUARES);
export const EMPTY_LO = new Uint32Array(NUM_SQUARES);
const ROW_SHAPE_HI = new Uint32Array(BOARD_ROWS * MAX_ROW_LEN_TABLE);
const ROW_SHAPE_LO = new Uint32Array(BOARD_ROWS * MAX_ROW_LEN_TABLE);
const ROW_COUNT_HI = new Uint32Array(MAX_ROWS_TABLE + 1);
const ROW_COUNT_LO = new Uint32Array(MAX_ROWS_TABLE + 1);
export const EP_HI = new Uint32Array(EP_SLOTS);
export const EP_LO = new Uint32Array(EP_SLOTS);

for (let i = 0; i < PIECE_HI.length; i++) {
  PIECE_HI[i] = nextUint32();
  PIECE_LO[i] = nextUint32();
}
for (let i = 0; i < POWER_HI.length; i++) {
  POWER_HI[i] = nextUint32();
  POWER_LO[i] = nextUint32();
}
for (let i = 0; i < EMPTY_HI.length; i++) {
  EMPTY_HI[i] = nextUint32();
  EMPTY_LO[i] = nextUint32();
}
for (let i = 0; i < ROW_SHAPE_HI.length; i++) {
  ROW_SHAPE_HI[i] = nextUint32();
  ROW_SHAPE_LO[i] = nextUint32();
}
for (let i = 0; i < ROW_COUNT_HI.length; i++) {
  ROW_COUNT_HI[i] = nextUint32();
  ROW_COUNT_LO[i] = nextUint32();
}
for (let i = 0; i < EP_HI.length; i++) {
  EP_HI[i] = nextUint32();
  EP_LO[i] = nextUint32();
}

// Allocated after existing tables so computeBoardHash() output stays unchanged.
export const SIDE_TO_MOVE_HI = new Uint32Array([nextUint32(), nextUint32()]);
export const SIDE_TO_MOVE_LO = new Uint32Array([nextUint32(), nextUint32()]);

let stdBaseH1 = ROW_COUNT_HI[BOARD_ROWS];
let stdBaseH2 = ROW_COUNT_LO[BOARD_ROWS];
for (let r = 0; r < BOARD_ROWS; r++) {
  const shapeIdx = (r << 3) | BOARD_COLS;
  stdBaseH1 ^= ROW_SHAPE_HI[shapeIdx];
  stdBaseH2 ^= ROW_SHAPE_LO[shapeIdx];
}
export const STD_BOARD_BASE_H1 = stdBaseH1 >>> 0;
export const STD_BOARD_BASE_H2 = stdBaseH2 >>> 0;

export const mix32 = (seed, value) => {
  let x = (seed ^ Math.imul(value | 0, 0x85ebca6b)) | 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) | 0;
  return (x ^ (x >>> 16)) >>> 0;
};

const _hashScratch = new Uint32Array(2);

export const computeBoardHashParts = (board, out) => {
  const rows = board.getRows();
  const numRows = rows.length;
  let h1;
  let h2;

  if (numRows <= MAX_ROWS_TABLE) {
    h1 = ROW_COUNT_HI[numRows];
    h2 = ROW_COUNT_LO[numRows];
  } else {
    h1 = mix32(0x27d4eb2d, numRows);
    h2 = mix32(0x165667b1, numRows ^ 0x5bd1e995);
  }

  for (let r = 0; r < numRows; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) {
      if (row === null || row === undefined) {
        h1 ^= mix32(0x9e3779b1, r + 1);
        h2 ^= mix32(0x85ebca77, r + 17);
      } else {
        const pieceCode = PIECE_TYPE_HASH[row.type] |
          (SIDE_HASH[row.side] << 2) |
          (row.canCastle ? 8 : 0);
        const power = row.power | 0;
        h1 ^= mix32(r * 31 + 7, pieceCode ^ Math.imul(power, 0x27d4eb2f));
        h2 ^= mix32(r * 53 + 11, (pieceCode << 8) ^ Math.imul(power, 0x165667b1));
      }
      continue;
    }

    const rowLen = row.length;
    if (r < BOARD_ROWS && rowLen < MAX_ROW_LEN_TABLE) {
      const shapeIdx = (r << 3) | rowLen;
      h1 ^= ROW_SHAPE_HI[shapeIdx];
      h2 ^= ROW_SHAPE_LO[shapeIdx];
    } else {
      h1 ^= mix32(0x2c1b3c6d, (r << 16) ^ rowLen);
      h2 ^= mix32(0x297a2d39, (rowLen << 16) ^ r);
    }

    const inStdRow = r < BOARD_ROWS;
    const rowBase = r * BOARD_COLS;

    for (let c = 0; c < rowLen; c++) {
      const piece = row[c];
      if (inStdRow && c < BOARD_COLS) {
        const sq = rowBase + c;
        if (piece === null) {
          h1 ^= EMPTY_HI[sq];
          h2 ^= EMPTY_LO[sq];
        } else {
          const pieceCode = PIECE_TYPE_HASH[piece.type] |
            (SIDE_HASH[piece.side] << 2) |
            (piece.canCastle ? 8 : 0);
          const pIdx = (sq << 4) | pieceCode;
          h1 ^= PIECE_HI[pIdx];
          h2 ^= PIECE_LO[pIdx];

          const power = piece.power | 0;
          if (power >= -32 && power <= 31) {
            const powIdx = (sq << 6) | (power + POWER_OFFSET);
            h1 ^= POWER_HI[powIdx];
            h2 ^= POWER_LO[powIdx];
          } else {
            h1 ^= mix32(sq * 37 + 3, power);
            h2 ^= mix32(sq * 71 + 19, power ^ 0x7feb352d);
          }
        }
      } else if (piece === null) {
        h1 ^= mix32(0x9e3779b1, (r << 8) ^ c);
        h2 ^= mix32(0x85ebca77, (c << 8) ^ r);
      } else {
        const pieceCode = PIECE_TYPE_HASH[piece.type] |
          (SIDE_HASH[piece.side] << 2) |
          (piece.canCastle ? 8 : 0);
        const power = piece.power | 0;
        const coord = (r << 12) ^ (c << 4) ^ pieceCode;
        h1 ^= mix32(coord, power + 0x13579bdf);
        h2 ^= mix32(coord ^ 0x2468ace0, power ^ 0x7feb352d);
      }
    }
  }

  const ep = board.enPassant;
  if (ep !== null && ep !== undefined) {
    const epSide = SIDE_HASH[ep.side];
    if (ep.y >= 0 && ep.y < BOARD_ROWS && ep.x >= 0 && ep.x < BOARD_COLS) {
      const epIdx = ((ep.y * BOARD_COLS + ep.x) << 1) | epSide;
      h1 ^= EP_HI[epIdx];
      h2 ^= EP_LO[epIdx];
    } else {
      const epCoord = ((ep.y & 0xFFFF) << 16) | ((ep.x & 0x7FFF) << 1) | epSide;
      h1 ^= mix32(0x94d049bb, epCoord);
      h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
    }
  }

  out[0] = h1 >>> 0;
  out[1] = h2 >>> 0;
  return out;
};

export const computeBoardHash = (board) => {
  computeBoardHashParts(board, _hashScratch);
  return (BigInt(_hashScratch[0]) << 32n) | BigInt(_hashScratch[1]);
};
