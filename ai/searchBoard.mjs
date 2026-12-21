// jshint esversion: 8

import {
  GameStatus,
  MoveType,
  PieceType,
  Side
} from '../core/power.common.mjs';
import {
  DRAW_HALFMOVE_LIMIT,
  EngineOutcome,
  computePieceWinOdds,
  computeSacrificePower
} from '../core/board.mjs';
import {
  EMPTY_HI,
  EMPTY_LO,
  EP_HI,
  EP_LO,
  PIECE_HI,
  PIECE_LO,
  PIECE_TYPE_HASH,
  POWER_HI,
  POWER_LO,
  POWER_OFFSET,
  SIDE_HASH,
  SIDE_TO_MOVE_HI,
  SIDE_TO_MOVE_LO,
  STD_BOARD_BASE_H1,
  STD_BOARD_BASE_H2,
  mix32
} from '../ai/boardHash.mjs';
import {MOVE_TYPE_CODE} from '../ai/transpositionTable.mjs';

const BOARD_HEIGHT = 8;
const BOARD_WIDTH = 5;
const SQ_X = new Int8Array(40);
const SQ_Y = new Int8Array(40);
for (let sq = 0; sq < 40; sq++) {
  SQ_X[sq] = sq % BOARD_WIDTH;
  SQ_Y[sq] = (sq / BOARD_WIDTH) | 0;
}
const MAX_UNDO_PLY = 64;
const RH_SIZE = 512;
const RH_MASK = RH_SIZE - 1;
const RH_MAX_ENTRIES = 256;

const VALID_SIDE = {
  [Side.WHITE]: true,
  [Side.BLACK]: true
};

const _hBuf = new Uint32Array(2);
const _keyInv = new Uint32Array(3); // [pieceCount, pawnH1, pawnH2]
const STM_HI_0 = SIDE_TO_MOVE_HI[0];
const STM_LO_0 = SIDE_TO_MOVE_LO[0];
const STM_HI_1 = SIDE_TO_MOVE_HI[1];
const STM_LO_1 = SIDE_TO_MOVE_LO[1];

// Maps eval code (1=P,2=N,3=R,4=K; bit 3=BLACK) to Zobrist pieceCode (without castle bit).
const EVAL_CODE_TO_PIECE_HASH = new Uint8Array(16);
EVAL_CODE_TO_PIECE_HASH[1] = PIECE_TYPE_HASH[PieceType.PAWN] | (SIDE_HASH[Side.WHITE] << 2);
EVAL_CODE_TO_PIECE_HASH[2] = PIECE_TYPE_HASH[PieceType.KNIGHT] | (SIDE_HASH[Side.WHITE] << 2);
EVAL_CODE_TO_PIECE_HASH[3] = PIECE_TYPE_HASH[PieceType.ROOK] | (SIDE_HASH[Side.WHITE] << 2);
EVAL_CODE_TO_PIECE_HASH[4] = PIECE_TYPE_HASH[PieceType.KING] | (SIDE_HASH[Side.WHITE] << 2);
EVAL_CODE_TO_PIECE_HASH[9] = PIECE_TYPE_HASH[PieceType.PAWN] | (SIDE_HASH[Side.BLACK] << 2);
EVAL_CODE_TO_PIECE_HASH[10] = PIECE_TYPE_HASH[PieceType.KNIGHT] | (SIDE_HASH[Side.BLACK] << 2);
EVAL_CODE_TO_PIECE_HASH[11] = PIECE_TYPE_HASH[PieceType.ROOK] | (SIDE_HASH[Side.BLACK] << 2);
EVAL_CODE_TO_PIECE_HASH[12] = PIECE_TYPE_HASH[PieceType.KING] | (SIDE_HASH[Side.BLACK] << 2);

const xorEvalCodeAt = (sq, code, rawPower, canCastle) => {
  const pieceCode = EVAL_CODE_TO_PIECE_HASH[code] | (canCastle ? 8 : 0);
  const pIdx = (sq << 4) | pieceCode;
  _hBuf[0] ^= PIECE_HI[pIdx];
  _hBuf[1] ^= PIECE_LO[pIdx];

  const power = rawPower | 0;
  if (power >= -32 && power <= 31) {
    const powIdx = (sq << 6) | (power + POWER_OFFSET);
    _hBuf[0] ^= POWER_HI[powIdx];
    _hBuf[1] ^= POWER_LO[powIdx];
  } else {
    _hBuf[0] ^= mix32(sq * 37 + 3, power);
    _hBuf[1] ^= mix32(sq * 71 + 19, power ^ 0x7feb352d);
  }
};

const xorRawPieceAt = (sq, type, side, rawPower, canCastle) => {
  const pieceCode = PIECE_TYPE_HASH[type] |
    (SIDE_HASH[side] << 2) |
    (canCastle ? 8 : 0);
  const pIdx = (sq << 4) | pieceCode;
  _hBuf[0] ^= PIECE_HI[pIdx];
  _hBuf[1] ^= PIECE_LO[pIdx];

  const power = rawPower | 0;
  if (power >= -32 && power <= 31) {
    const powIdx = (sq << 6) | (power + POWER_OFFSET);
    _hBuf[0] ^= POWER_HI[powIdx];
    _hBuf[1] ^= POWER_LO[powIdx];
  } else {
    _hBuf[0] ^= mix32(sq * 37 + 3, power);
    _hBuf[1] ^= mix32(sq * 71 + 19, power ^ 0x7feb352d);
  }
};

const xorPieceAt = (sq, piece) => {
  if (piece === null) {
    _hBuf[0] ^= EMPTY_HI[sq];
    _hBuf[1] ^= EMPTY_LO[sq];
    return;
  }
  xorRawPieceAt(sq, piece.type, piece.side, piece.power, piece.canCastle);
};

const xorRawEnPassant = (x, y, side) => {
  const epSide = SIDE_HASH[side];
  if (y >= 0 && y < BOARD_HEIGHT && x >= 0 && x < BOARD_WIDTH) {
    const epIdx = ((y * BOARD_WIDTH + x) << 1) | epSide;
    _hBuf[0] ^= EP_HI[epIdx];
    _hBuf[1] ^= EP_LO[epIdx];
  } else {
    const epCoord = ((y & 0xFFFF) << 16) | ((x & 0x7FFF) << 1) | epSide;
    _hBuf[0] ^= mix32(0x94d049bb, epCoord);
    _hBuf[1] ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
  }
};

const xorEnPassant = (ep) => {
  if (ep !== null) {
    xorRawEnPassant(ep.x, ep.y, ep.side);
  }
};

const formatRepKey = (h1, h2) => (
  (h1 >>> 0).toString(16).padStart(8, '0') + ':' +
  (h2 >>> 0).toString(16).padStart(8, '0')
);

const insertRootHistory = (map, h1, h2, count) => {
  const existing = map.get(h1);
  let node = existing;
  while (node !== undefined) {
    if (node.h2 === h2) {
      node.count += count;
      return;
    }
    node = node.next;
  }
  map.set(h1, { h2, count, next: existing });
};

const isValidPieceTuple = (cell) => (
  Array.isArray(cell) &&
  cell.length === 4 &&
  Object.prototype.hasOwnProperty.call(PIECE_TYPE_HASH, cell[0]) &&
  Object.prototype.hasOwnProperty.call(VALID_SIDE, cell[1]) &&
  typeof cell[2] === 'number'
);

const hashCorePositionKey = (rawKey) => {
  let parsed;
  try {
    parsed = JSON.parse(rawKey);
  } catch (e) {
    return false;
  }

  if (parsed === null || typeof parsed !== 'object') {
    return false;
  }

  const { s, e, t } = parsed;
  if (!Array.isArray(s) || s.length !== BOARD_HEIGHT) {
    return false;
  }
  if (!Object.prototype.hasOwnProperty.call(VALID_SIDE, t)) {
    return false;
  }
  if (e !== null) {
    if (!Array.isArray(e) || e.length !== 3 ||
        typeof e[0] !== 'number' || typeof e[1] !== 'number' ||
        !Object.prototype.hasOwnProperty.call(VALID_SIDE, e[2])) {
      return false;
    }
  }

  _hBuf[0] = STD_BOARD_BASE_H1;
  _hBuf[1] = STD_BOARD_BASE_H2;
  let pieceCount = 0;
  let pawnH1 = 0;
  let pawnH2 = 0;
  for (let y = 0; y < BOARD_HEIGHT; y++) {
    const row = s[y];
    if (!Array.isArray(row) || row.length !== BOARD_WIDTH) {
      return false;
    }
    const rowBase = y * BOARD_WIDTH;
    for (let x = 0; x < BOARD_WIDTH; x++) {
      const cell = row[x];
      const sq = rowBase + x;
      if (cell === null) {
        _hBuf[0] ^= EMPTY_HI[sq];
        _hBuf[1] ^= EMPTY_LO[sq];
      } else if (isValidPieceTuple(cell)) {
        xorRawPieceAt(sq, cell[0], cell[1], cell[2], Boolean(cell[3]));
        pieceCount++;
        if (cell[0] === PieceType.PAWN) {
          const pIdx = (sq << 4) | (SIDE_HASH[cell[1]] << 2);
          pawnH1 ^= PIECE_HI[pIdx];
          pawnH2 ^= PIECE_LO[pIdx];
        }
      } else {
        return false;
      }
    }
  }

  if (e !== null) {
    xorRawEnPassant(e[0], e[1], e[2]);
  }
  const sideIdx = SIDE_HASH[t];
  _hBuf[0] ^= SIDE_TO_MOVE_HI[sideIdx];
  _hBuf[1] ^= SIDE_TO_MOVE_LO[sideIdx];
  _keyInv[0] = pieceCount;
  _keyInv[1] = pawnH1 >>> 0;
  _keyInv[2] = pawnH2 >>> 0;
  return true;
};

const isBasicValidMove = (piece, board, x, y) => {
  if (x === piece.x && y === piece.y) {
    return false;
  }
  if (!board.isWithinBoundaries(x, y)) {
    return false;
  }
  const target = board.getPieceAt(x, y);
  if (target !== null &&
      target.side === piece.side &&
      target.type === PieceType.KING) {
    return false;
  }
  return true;
};

class SearchPiece {
  constructor(type, side, power, x, y, canCastle) {
    this.type = type;
    this.side = side;
    this.power = power;
    this.x = x;
    this.y = y;
    this.canCastle = canCastle;
  }

  computeMoveType(board, x, y) {
    switch (this.type) {
    case PieceType.PAWN:
      return computePawnMoveType(this, board, x, y);
    case PieceType.KNIGHT:
      return computeKnightMoveType(this, board, x, y);
    case PieceType.ROOK:
      return computeRookMoveType(this, board, x, y);
    case PieceType.KING:
      return computeKingMoveType(this, board, x, y);
    default:
      return MoveType.INVALID;
    }
  }
}

const computePawnMoveType = (piece, board, x, y) => {
  if (!isBasicValidMove(piece, board, x, y)) {
    return MoveType.INVALID;
  }

  const deltaX = Math.abs(x - piece.x);
  const deltaY = Math.abs(y - piece.y);

  if ((piece.side === Side.WHITE && y > piece.y) ||
      (piece.side === Side.BLACK && y < piece.y)) {
    return MoveType.INVALID;
  }
  if (deltaX > 0 && deltaY === 0) {
    return MoveType.INVALID;
  }
  if (deltaY > 2 || deltaX > 1 || (deltaX === 1 && deltaY >= 2)) {
    return MoveType.INVALID;
  }

  if (deltaX === 1 && deltaY === 1) {
    const target = board.getPieceAt(x, y);
    if (target === null) {
      const enPassant = board.enPassant;
      if (enPassant !== null &&
          enPassant.side !== piece.side &&
          enPassant.x === x &&
          ((piece.side === Side.WHITE && y === enPassant.y - 1) ||
           (piece.side === Side.BLACK && y === enPassant.y + 1))) {
        return MoveType.EN_PASSANT_ATTACK;
      }
      return MoveType.INVALID;
    }
    if (target.side === piece.side) {
      if ((y === 0 && piece.side === Side.WHITE) ||
          (y === 7 && piece.side === Side.BLACK)) {
        return MoveType.PROMOTION;
      }
      return MoveType.SACRIFICE;
    }
    if ((y === 0 && piece.side === Side.WHITE) ||
        (y === 7 && piece.side === Side.BLACK)) {
      return MoveType.PROMOTION_ATTACK;
    }
    return MoveType.ATTACK;
  }

  if (deltaY === 2) {
    const midY = piece.side === Side.WHITE ? y + 1 : y - 1;
    if (board.getPieceAt(x, midY) !== null) {
      return MoveType.INVALID;
    }
  }

  if (deltaY >= 1) {
    if (board.getPieceAt(x, y) !== null) {
      return MoveType.INVALID;
    }
    if ((piece.side === Side.WHITE && y === 0) ||
        (piece.side === Side.BLACK && y === 7)) {
      return MoveType.PROMOTION;
    }
    return MoveType.MOVE;
  }

  return MoveType.INVALID;
};

const computeKnightMoveType = (piece, board, x, y) => {
  const deltaX = Math.abs(x - piece.x);
  const deltaY = Math.abs(y - piece.y);

  if (x === piece.x && y === piece.y) {
    return MoveType.INVALID;
  }
  if (!board.isWithinBoundaries(x, y)) {
    return MoveType.INVALID;
  }
  if (deltaX > 2 || deltaY > 2) {
    return MoveType.INVALID;
  }
  if ((deltaX === 1 && deltaY === 2) || (deltaY === 1 && deltaX === 2)) {
    return MoveType.INVALID;
  }

  if (deltaX <= 1 && deltaY <= 1) {
    return board.getPieceAt(x, y) !== null ? MoveType.INVALID : MoveType.MOVE;
  }

  if ((deltaX === 0 && board.getPieceAt(x, piece.y + (y - piece.y) / 2) === null) ||
      (deltaY === 0 && board.getPieceAt(piece.x + (x - piece.x) / 2, y) === null) ||
      (deltaY > 1 && deltaX > 1 &&
       board.getPieceAt(piece.x + (x - piece.x) / 2, piece.y + (y - piece.y) / 2) === null)) {
    return MoveType.INVALID;
  }

  const target = board.getPieceAt(x, y);
  if (target !== null) {
    if (target.side === piece.side) {
      return target.type === PieceType.KING ? MoveType.INVALID : MoveType.SACRIFICE;
    }
    return MoveType.ATTACK;
  }
  return MoveType.MOVE;
};

const computeRookMoveType = (piece, board, x, y) => {
  if (!isBasicValidMove(piece, board, x, y)) {
    return MoveType.INVALID;
  }

  const deltaX = Math.abs(x - piece.x);
  const deltaY = Math.abs(y - piece.y);

  if (deltaX > 0 && deltaY > 0) {
    return MoveType.INVALID;
  }

  if (deltaX > 1) {
    const start = piece.x < x ? piece.x : x;
    const end = piece.x < x ? x : piece.x;
    for (let i = start + 1; i < end; i++) {
      if (board.getPieceAt(i, y) !== null) {
        return MoveType.INVALID;
      }
    }
  }

  if (deltaY > 1) {
    const start = piece.y < y ? piece.y : y;
    const end = piece.y < y ? y : piece.y;
    for (let i = start + 1; i < end; i++) {
      if (board.getPieceAt(x, i) !== null) {
        return MoveType.INVALID;
      }
    }
  }

  const target = board.getPieceAt(x, y);
  if (target !== null) {
    return target.side === piece.side ? MoveType.SACRIFICE : MoveType.ATTACK;
  }
  return MoveType.MOVE;
};

const computeKingMoveType = (piece, board, x, y) => {
  if (!isBasicValidMove(piece, board, x, y)) {
    return MoveType.INVALID;
  }

  const deltaX = Math.abs(x - piece.x);
  const deltaY = Math.abs(y - piece.y);

  if (piece.canCastle && deltaY === 0 && deltaX > 1) {
    const midX = (piece.x < x ? piece.x : x) + 1;
    if (board.getPieceAt(midX, y) !== null) {
      return MoveType.INVALID;
    }
    const maybeRook = board.getPieceAt(x, y);
    if (maybeRook !== null &&
        maybeRook !== undefined &&
        maybeRook.type === PieceType.ROOK &&
        maybeRook.side === piece.side &&
        maybeRook.canCastle) {
      return MoveType.CASTLE;
    }
  }

  if (deltaX > 1 || deltaY > 1) {
    return MoveType.INVALID;
  }

  const target = board.getPieceAt(x, y);
  if (target !== null) {
    return target.side === piece.side ? MoveType.INVALID : MoveType.ATTACK;
  }
  return MoveType.MOVE;
};

const resolveAttackerWins = (attacker, defender, predefinedOutcome) => {
  if (predefinedOutcome === EngineOutcome.ALWAYS_WIN) {
    return true;
  }
  if (predefinedOutcome === EngineOutcome.ALWAYS_LOSE) {
    return false;
  }
  return Math.random() < computePieceWinOdds(attacker, defender);
};

const cloneRowsFor = (rows, y1, y2, y3 = -1) => {
  const nextRows = rows.slice();
  nextRows[y1] = nextRows[y1].slice();
  if (y2 !== y1) {
    nextRows[y2] = nextRows[y2].slice();
  }
  if (y3 >= 0 && y3 !== y1 && y3 !== y2) {
    nextRows[y3] = nextRows[y3].slice();
  }
  return nextRows;
};

const setCell = (nextRows, x, y, newPiece) => {
  const row = nextRows[y];
  const oldPiece = row[x];
  const sq = y * BOARD_WIDTH + x;
  xorPieceAt(sq, oldPiece);
  xorPieceAt(sq, newPiece);
  row[x] = newPiece;
};

export class SearchBoard {
  constructor(
    rows,
    h1,
    h2,
    enPassant,
    gameStatus,
    sideToMove,
    halfMoveClock,
    rootHistory,
    historyNode,
    promotion = null,
    hasRepRisk = false,
    rootRepH1 = 0,
    rootRepH2 = 0,
    isSearchRep = false
  ) {
    this._rows = rows;
    this._h1 = h1 >>> 0;
    this._h2 = h2 >>> 0;
    this.enPassant = enPassant;
    this.gameStatus = gameStatus;
    this.sideToMove = sideToMove;
    this.halfMoveClock = halfMoveClock;
    this._rootHistory = rootHistory;
    this._historyNode = historyNode;
    this._promotion = promotion;
    this._hasRepRisk = hasRepRisk;
    this._rootRepH1 = rootRepH1 >>> 0;
    this._rootRepH2 = rootRepH2 >>> 0;
    this._isSearchRep = isSearchRep;
    this._isFastBoard = true;
  }

  get pendingPromotion() {
    return this._promotion !== null;
  }

  get positionHistory() {
    const history = {};
    for (const [h1, rootNode] of this._rootHistory.entries()) {
      let cur = rootNode;
      while (cur !== undefined) {
        history[formatRepKey(h1, cur.h2)] = cur.count;
        cur = cur.next;
      }
    }
    const chain = [];
    let node = this._historyNode;
    while (node !== null) {
      chain.push(node);
      node = node.prev;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      history[formatRepKey(chain[i].h1, chain[i].h2)] = chain[i].count;
    }
    return history;
  }

  getRows() {
    return this._rows;
  }

  getRow(rowIdx) {
    if (rowIdx < 0 || rowIdx >= BOARD_HEIGHT) {
      throw `Row indices can only be values 0-7. Got: ${rowIdx}.`;
    }
    return this._rows[rowIdx];
  }

  getPieceAt(x, y) {
    return this._rows[y][x];
  }

  containsPieceAt(x, y) {
    return this._rows[y][x] !== null;
  }

  isWithinBoundaries(x, y) {
    return x >= 0 && y >= 0 && y < BOARD_HEIGHT && x < BOARD_WIDTH;
  }

  _completeTurn(nextRows, enPassant, gameStatus, promotion, movingSide, resetHalfMoveClock) {
    if (this.enPassant !== enPassant) {
      xorEnPassant(this.enPassant);
      xorEnPassant(enPassant);
    }
    const nextH1 = _hBuf[0];
    const nextH2 = _hBuf[1];

    if (gameStatus !== GameStatus.IN_PROGRESS || promotion !== null) {
      return new SearchBoard(
        nextRows,
        nextH1,
        nextH2,
        enPassant,
        gameStatus,
        this.sideToMove,
        this.halfMoveClock,
        this._rootHistory,
        this._historyNode,
        promotion,
        this._hasRepRisk,
        this._rootRepH1,
        this._rootRepH2,
        false
      );
    }

    const nextSide = movingSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    const nextSideIdx = SIDE_HASH[nextSide];
    const repH1 = (nextH1 ^ SIDE_TO_MOVE_HI[nextSideIdx]) >>> 0;
    const repH2 = (nextH2 ^ SIDE_TO_MOVE_LO[nextSideIdx]) >>> 0;
    let prevCount = -1;
    let inSearchCycle = false;
    let node = this._historyNode;
    while (node !== null) {
      if (node.h1 === repH1 && node.h2 === repH2) {
        prevCount = node.count;
        inSearchCycle = true;
        break;
      }
      node = node.prev;
    }
    if (prevCount < 0) {
      prevCount = 0;
      let rootNode = this._rootHistory.get(repH1);
      while (rootNode !== undefined) {
        if (rootNode.h2 === repH2) {
          prevCount = rootNode.count;
          break;
        }
        rootNode = rootNode.next;
      }
    }
    if (!resetHalfMoveClock && !inSearchCycle &&
        repH1 === this._rootRepH1 && repH2 === this._rootRepH2) {
      inSearchCycle = true;
    }
    const nextCount = prevCount + 1;
    const nextHistoryNode = { h1: repH1, h2: repH2, count: nextCount, prev: this._historyNode };
    const nextHalfMoveClock = resetHalfMoveClock ? 0 : this.halfMoveClock + 1;
    const nextHasRepRisk = resetHalfMoveClock ? false : (nextCount >= 2 || this._hasRepRisk);
    const nextIsSearchRep = resetHalfMoveClock ? false : inSearchCycle;
    const nextGameStatus = (nextCount >= 3 || nextHalfMoveClock >= DRAW_HALFMOVE_LIMIT)
      ? GameStatus.DRAW
      : GameStatus.IN_PROGRESS;

    return new SearchBoard(
      nextRows,
      nextH1,
      nextH2,
      enPassant,
      nextGameStatus,
      nextSide,
      nextHalfMoveClock,
      this._rootHistory,
      nextHistoryNode,
      null,
      nextHasRepRisk,
      this._rootRepH1,
      this._rootRepH2,
      nextIsSearchRep
    );
  }

  setPromotion(pieceType = PieceType.ROOK) {
    const promo = this._promotion;
    const x = promo.x;
    const y = promo.y;
    const promotionSide = promo.side;
    const promotedType = pieceType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
    const promotedPiece = new SearchPiece(promotedType, promotionSide, 0, x, y, false);

    _hBuf[0] = this._h1;
    _hBuf[1] = this._h2;
    const nextRows = cloneRowsFor(this._rows, y, y);
    setCell(nextRows, x, y, promotedPiece);

    return this._completeTurn(
      nextRows,
      this.enPassant,
      this.gameStatus,
      null,
      promotionSide,
      true
    );
  }

  _applyPromotionOutcome(srcPiece, x1, y1, x2, y2, enPassant, nextStatus, promotionType) {
    _hBuf[0] = this._h1;
    _hBuf[1] = this._h2;
    const nextRows = cloneRowsFor(this._rows, y1, y2);
    setCell(nextRows, x1, y1, null);
    if (promotionType !== null) {
      const promotedType = promotionType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
      setCell(nextRows, x2, y2, new SearchPiece(promotedType, srcPiece.side, 0, x2, y2, false));
      return this._completeTurn(
        nextRows,
        enPassant,
        nextStatus,
        null,
        srcPiece.side,
        true
      );
    }

    const movedPawn = enPassant !== null
      ? enPassant
      : new SearchPiece(srcPiece.type, srcPiece.side, srcPiece.power, x2, y2, false);
    setCell(nextRows, x2, y2, movedPawn);
    return this._completeTurn(
      nextRows,
      enPassant,
      nextStatus,
      movedPawn,
      srcPiece.side,
      true
    );
  }

  applyAction(action, predefinedOutcome = EngineOutcome.NONE, promotionType = null) {
    const { src, dst, type } = action;
    return this.applyActionCoords(
      src[0], src[1], dst[0], dst[1], type, predefinedOutcome, promotionType);
  }

  applyActionCoords(x1, y1, x2, y2, type, predefinedOutcome = EngineOutcome.NONE, promotionType = null) {
    const srcPiece = this._rows[y1][x1];

    switch (type) {
    case MoveType.MOVE: {
      const movedPiece = new SearchPiece(
        srcPiece.type,
        srcPiece.side,
        srcPiece.power,
        x2,
        y2,
        false
      );
      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2);
      setCell(nextRows, x1, y1, null);
      setCell(nextRows, x2, y2, movedPiece);

      const enPassant =
        srcPiece.type === PieceType.PAWN && Math.abs(y1 - y2) === 2
          ? movedPiece
          : null;
      const resetsHalfMove = srcPiece.type === PieceType.PAWN;
      return this._completeTurn(
        nextRows,
        enPassant,
        this.gameStatus,
        null,
        srcPiece.side,
        resetsHalfMove
      );
    }
    case MoveType.CASTLE: {
      const rook = this._rows[y2][x2];
      const rookX = (x1 < x2 ? x1 : x2) + 1;
      const movedKing = new SearchPiece(
        srcPiece.type,
        srcPiece.side,
        srcPiece.power,
        x2,
        y2,
        false
      );
      const movedRook = new SearchPiece(
        rook.type,
        rook.side,
        rook.power,
        rookX,
        y2,
        false
      );
      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2);
      setCell(nextRows, x1, y1, null);
      setCell(nextRows, x2, y2, movedKing);
      setCell(nextRows, rookX, y2, movedRook);

      return this._completeTurn(
        nextRows,
        null,
        this.gameStatus,
        null,
        srcPiece.side,
        false
      );
    }
    case MoveType.ATTACK: {
      const defender = this._rows[y2][x2];
      const attackerWins = resolveAttackerWins(srcPiece, defender, predefinedOutcome);
      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2);
      setCell(nextRows, x1, y1, null);

      let nextStatus = this.gameStatus;
      if (attackerWins) {
        setCell(nextRows, x2, y2, new SearchPiece(
          srcPiece.type,
          srcPiece.side,
          srcPiece.power - 1,
          x2,
          y2,
          false
        ));
        if (defender.type === PieceType.KING) {
          nextStatus = srcPiece.side === Side.WHITE
            ? GameStatus.WHITE_WON
            : GameStatus.BLACK_WON;
        }
      } else {
        setCell(nextRows, x2, y2, new SearchPiece(
          defender.type,
          defender.side,
          defender.power - 1,
          x2,
          y2,
          false
        ));
        if (srcPiece.type === PieceType.KING) {
          nextStatus = defender.side === Side.BLACK
            ? GameStatus.BLACK_WON
            : GameStatus.WHITE_WON;
        }
      }

      return this._completeTurn(
        nextRows,
        null,
        nextStatus,
        null,
        srcPiece.side,
        true
      );
    }
    case MoveType.SACRIFICE: {
      const dstPiece = this._rows[y2][x2];
      if (dstPiece.type === PieceType.KING) {
        return this;
      }
      const newPower = computeSacrificePower(srcPiece.power, dstPiece.power);
      const sacrificedOnto = new SearchPiece(
        srcPiece.type,
        srcPiece.side,
        newPower,
        x2,
        y2,
        false
      );
      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2);
      setCell(nextRows, x1, y1, null);
      setCell(nextRows, x2, y2, sacrificedOnto);

      return this._completeTurn(
        nextRows,
        null,
        this.gameStatus,
        null,
        srcPiece.side,
        true
      );
    }
    case MoveType.EN_PASSANT_ATTACK: {
      const ep = this.enPassant;
      const attackerWins = resolveAttackerWins(srcPiece, ep, predefinedOutcome);
      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2, ep.y);
      setCell(nextRows, x1, y1, null);
      if (attackerWins) {
        setCell(nextRows, ep.x, ep.y, null);
        setCell(nextRows, x2, y2, new SearchPiece(
          srcPiece.type,
          srcPiece.side,
          srcPiece.power - 1,
          x2,
          y2,
          false
        ));
      } else {
        setCell(nextRows, ep.x, ep.y, new SearchPiece(
          ep.type,
          ep.side,
          ep.power - 1,
          ep.x,
          ep.y,
          false
        ));
      }

      return this._completeTurn(
        nextRows,
        null,
        this.gameStatus,
        null,
        srcPiece.side,
        true
      );
    }
    case MoveType.PROMOTION: {
      const isDoubleStep = srcPiece.type === PieceType.PAWN && Math.abs(y1 - y2) === 2;
      const enPassant = isDoubleStep
        ? new SearchPiece(srcPiece.type, srcPiece.side, srcPiece.power, x2, y2, false)
        : null;
      return this._applyPromotionOutcome(
        srcPiece,
        x1,
        y1,
        x2,
        y2,
        enPassant,
        this.gameStatus,
        promotionType
      );
    }
    case MoveType.PROMOTION_ATTACK: {
      const defender = this._rows[y2][x2];
      const attackerWins = resolveAttackerWins(srcPiece, defender, predefinedOutcome);

      // Match core/board.mjs doPromotionAttack literally: when defender is a PAWN
      // on the promotion rank and wins, core checks `winner.type === PAWN` and
      // promotes the attacking pawn instead.
      if (attackerWins || defender.type === PieceType.PAWN) {
        const nextStatus = (attackerWins && defender.type === PieceType.KING)
          ? (srcPiece.side === Side.WHITE ? GameStatus.WHITE_WON : GameStatus.BLACK_WON)
          : this.gameStatus;
        return this._applyPromotionOutcome(
          srcPiece,
          x1,
          y1,
          x2,
          y2,
          null,
          nextStatus,
          promotionType
        );
      }

      _hBuf[0] = this._h1;
      _hBuf[1] = this._h2;
      const nextRows = cloneRowsFor(this._rows, y1, y2);
      setCell(nextRows, x1, y1, null);
      setCell(nextRows, x2, y2, new SearchPiece(
        defender.type,
        defender.side,
        defender.power - 1,
        x2,
        y2,
        false
      ));
      return this._completeTurn(
        nextRows,
        null,
        this.gameStatus,
        null,
        srcPiece.side,
        true
      );
    }
    default:
      throw new Error(`Unsupported move type: ${type}`);
    }
  }
}

const toSearchPiece = (piece) => {
  if (piece === null || piece === undefined) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(PIECE_TYPE_HASH, piece.type) ||
      !Object.prototype.hasOwnProperty.call(VALID_SIDE, piece.side) ||
      typeof piece.power !== 'number' ||
      typeof piece.x !== 'number' ||
      typeof piece.y !== 'number') {
    return undefined;
  }
  return new SearchPiece(
    piece.type,
    piece.side,
    piece.power,
    piece.x,
    piece.y,
    Boolean(piece.canCastle)
  );
};

export const fromBoard = (board) => {
  if (board instanceof SearchBoard) {
    return board;
  }
  if (board === null || board === undefined || typeof board.getRows !== 'function') {
    return null;
  }
  if (board.pendingPromotion) {
    return null;
  }

  const rawRows = board.getRows();
  if (!Array.isArray(rawRows) || rawRows.length !== BOARD_HEIGHT) {
    return null;
  }

  const rows = new Array(BOARD_HEIGHT);
  for (let y = 0; y < BOARD_HEIGHT; y++) {
    const rawRow = rawRows[y];
    if (!Array.isArray(rawRow) || rawRow.length !== BOARD_WIDTH) {
      return null;
    }
    const row = new Array(BOARD_WIDTH);
    for (let x = 0; x < BOARD_WIDTH; x++) {
      const piece = toSearchPiece(rawRow[x]);
      if (piece === undefined) {
        return null;
      }
      row[x] = piece;
    }
    rows[y] = row;
  }

  const rawEnPassant = board.enPassant;
  const enPassant = rawEnPassant === null || rawEnPassant === undefined
    ? null
    : toSearchPiece(rawEnPassant);
  if (enPassant === undefined) {
    return null;
  }

  const sideToMove = Object.prototype.hasOwnProperty.call(VALID_SIDE, board.sideToMove)
    ? board.sideToMove
    : Side.WHITE;
  const halfMoveClock =
    typeof board.halfMoveClock === 'number' &&
    Number.isFinite(board.halfMoveClock) &&
    board.halfMoveClock >= 0
      ? Math.floor(board.halfMoveClock)
      : 0;
  const gameStatus = board.gameStatus || GameStatus.IN_PROGRESS;

  _hBuf[0] = STD_BOARD_BASE_H1;
  _hBuf[1] = STD_BOARD_BASE_H2;
  let rootPieceCount = 0;
  let rootPawnH1 = 0;
  let rootPawnH2 = 0;
  for (let y = 0; y < BOARD_HEIGHT; y++) {
    const row = rows[y];
    const rowBase = y * BOARD_WIDTH;
    for (let x = 0; x < BOARD_WIDTH; x++) {
      const piece = row[x];
      const sq = rowBase + x;
      xorPieceAt(sq, piece);
      if (piece !== null) {
        rootPieceCount++;
        if (piece.type === PieceType.PAWN) {
          const pIdx = (sq << 4) | (SIDE_HASH[piece.side] << 2);
          rootPawnH1 ^= PIECE_HI[pIdx];
          rootPawnH2 ^= PIECE_LO[pIdx];
        }
      }
    }
  }
  xorEnPassant(enPassant);
  const rootH1 = _hBuf[0];
  const rootH2 = _hBuf[1];
  const rootSideIdx = SIDE_HASH[sideToMove];
  const rootRepH1 = (rootH1 ^ SIDE_TO_MOVE_HI[rootSideIdx]) >>> 0;
  const rootRepH2 = (rootH2 ^ SIDE_TO_MOVE_LO[rootSideIdx]) >>> 0;
  rootPawnH1 >>>= 0;
  rootPawnH2 >>>= 0;

  let rootHasTwofold = false;
  const rootHistory = new Map();
  const rawHistory = board.positionHistory;
  if (rawHistory !== null && rawHistory !== undefined && typeof rawHistory === 'object') {
    const keys = Object.keys(rawHistory);
    for (let i = 0; i < keys.length; i++) {
      const rawKey = keys[i];
      const count = rawHistory[rawKey];
      if (!hashCorePositionKey(rawKey) || typeof count !== 'number' || !Number.isFinite(count)) {
        return null;
      }
      if (count >= 2 &&
          _keyInv[0] === rootPieceCount &&
          _keyInv[1] === rootPawnH1 &&
          _keyInv[2] === rootPawnH2) {
        rootHasTwofold = true;
      }
      insertRootHistory(rootHistory, _hBuf[0], _hBuf[1], count);
    }
  }

  return new SearchBoard(
    rows,
    rootH1,
    rootH2,
    enPassant,
    gameStatus,
    sideToMove,
    halfMoveClock,
    rootHistory,
    null,
    null,
    rootHasTwofold,
    rootRepH1,
    rootRepH2,
    false
  );
};

const encodeEvalCode = (type, side) => {
  const t = type === PieceType.PAWN
    ? 1
    : (type === PieceType.KNIGHT ? 2 : (type === PieceType.ROOK ? 3 : 4));
  return side === Side.BLACK ? (t | 8) : t;
};

export class MutableSearchBoard {
  constructor() {
    this._isFastBoard = true;
    this._isMutable = true;
    this._rows = Array.from({ length: BOARD_HEIGHT }, () => [null, null, null, null, null]);
    this._codes = new Uint8Array(BOARD_HEIGHT * BOARD_WIDTH);
    this._powers = new Int8Array(BOARD_HEIGHT * BOARD_WIDTH);
    this._castles = new Uint8Array(BOARD_HEIGHT * BOARD_WIDTH);
    this._fastMode = false;
    this._piecePool = Array.from(
      { length: BOARD_HEIGHT * BOARD_WIDTH },
      () => new SearchPiece(PieceType.PAWN, Side.WHITE, 0, 0, 0, false)
    );
    this._epPool = Array.from(
      { length: MAX_UNDO_PLY },
      () => new SearchPiece(PieceType.PAWN, Side.WHITE, 0, 0, 0, false)
    );
    this._epScratch = new SearchPiece(PieceType.PAWN, Side.WHITE, 0, 0, 0, false);
    this._undoStack = Array.from({ length: MAX_UNDO_PLY }, () => ({
      moveTypeCode: 0,
      h1: 0,
      h2: 0,
      enPassant: null,
      gameStatus: GameStatus.IN_PROGRESS,
      stmBit: 0,
      halfMoveClock: 0,
      hasRepRisk: false,
      isSearchRep: false,
      pushedHist: false,
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
      sq1: 0,
      sq2: 0,
      srcPiece: null,
      srcOldType: PieceType.PAWN,
      srcOldCode: 0,
      srcOldPower: 0,
      srcOldCanCastle: false,
      dstPiece: null,
      dstOldCode: 0,
      dstOldPower: 0,
      dstOldCanCastle: false,
      auxPiece: null,
      auxX1: 0,
      auxY1: 0,
      auxOldCode: 0,
      auxOldPower: 0,
      auxOldCanCastle: false,
    }));
    this._ply = 0;
    this._rhH1 = new Uint32Array(RH_SIZE);
    this._rhH2 = new Uint32Array(RH_SIZE);
    this._rhCount = new Uint8Array(RH_SIZE);
    this._rhGen = new Uint16Array(RH_SIZE);
    this._rhCurGen = 1;
    this._rhEntries = 0;
    this._rhOverflow = null;
    this._histH1 = new Uint32Array(MAX_UNDO_PLY);
    this._histH2 = new Uint32Array(MAX_UNDO_PLY);
    this._histCount = new Uint8Array(MAX_UNDO_PLY);
    this._histLen = 0;
    this._h1 = 0;
    this._h2 = 0;
    this.enPassant = null;
    this.gameStatus = GameStatus.IN_PROGRESS;
    this.sideToMove = Side.WHITE;
    this._stmBit = 0;
    this.halfMoveClock = 0;
    this._hasRepRisk = false;
    this._rootRepH1 = 0;
    this._rootRepH2 = 0;
    this._isSearchRep = false;
    this._wKingSq = -1;
    this._bKingSq = -1;
  }

  getRows() {
    return this._rows;
  }

  getRow(rowIdx) {
    if (rowIdx < 0 || rowIdx >= BOARD_HEIGHT) {
      throw `Row indices can only be values 0-7. Got: ${rowIdx}.`;
    }
    return this._rows[rowIdx];
  }

  getPieceAt(x, y) {
    return this._rows[y][x];
  }

  containsPieceAt(x, y) {
    return this._rows[y][x] !== null;
  }

  isWithinBoundaries(x, y) {
    return x >= 0 && y >= 0 && y < BOARD_HEIGHT && x < BOARD_WIDTH;
  }

  _resetRootHistory() {
    this._rhEntries = 0;
    this._rhOverflow = null;
    if (this._rhCurGen === 0xFFFF) {
      this._rhGen.fill(0);
      this._rhCurGen = 1;
    } else {
      this._rhCurGen++;
    }
  }

  _insertRootHistory(h1, h2, count) {
    const uh1 = h1 >>> 0;
    const uh2 = h2 >>> 0;
    if (this._rhOverflow !== null) {
      insertRootHistory(this._rhOverflow, uh1, uh2, count);
      return;
    }
    const gen = this._rhCurGen;
    const rhGen = this._rhGen;
    const rhH1 = this._rhH1;
    const rhH2 = this._rhH2;
    const rhCount = this._rhCount;
    let idx = (uh1 ^ uh2) & RH_MASK;
    while (rhGen[idx] === gen) {
      if (rhH1[idx] === uh1 && rhH2[idx] === uh2) {
        const sum = rhCount[idx] + count;
        rhCount[idx] = sum < 255 ? sum : 255;
        return;
      }
      idx = (idx + 1) & RH_MASK;
    }
    if (this._rhEntries >= RH_MAX_ENTRIES) {
      const overflow = new Map();
      for (let i = 0; i < RH_SIZE; i++) {
        if (rhGen[i] === gen) {
          insertRootHistory(overflow, rhH1[i], rhH2[i], rhCount[i]);
        }
      }
      insertRootHistory(overflow, uh1, uh2, count);
      this._rhOverflow = overflow;
      return;
    }
    rhGen[idx] = gen;
    rhH1[idx] = uh1;
    rhH2[idx] = uh2;
    rhCount[idx] = count < 255 ? count : 255;
    this._rhEntries++;
  }

  _lookupRootHistory(h1, h2) {
    if (this._rhEntries === 0) {
      return 0;
    }
    if (this._rhOverflow !== null) {
      let rootNode = this._rhOverflow.get(h1);
      while (rootNode !== undefined) {
        if (rootNode.h2 === h2) {
          return rootNode.count;
        }
        rootNode = rootNode.next;
      }
      return 0;
    }
    const gen = this._rhCurGen;
    const rhGen = this._rhGen;
    const rhH1 = this._rhH1;
    const rhH2 = this._rhH2;
    let idx = (h1 ^ h2) & RH_MASK;
    while (rhGen[idx] === gen) {
      if (rhH1[idx] === h1 && rhH2[idx] === h2) {
        return this._rhCount[idx];
      }
      idx = (idx + 1) & RH_MASK;
    }
    return 0;
  }

  loadFromBoard(board) {
    if (board === null || board === undefined || typeof board.getRows !== 'function') {
      return false;
    }
    if (board.pendingPromotion) {
      return false;
    }
    const srcRows = board.getRows();
    if (!Array.isArray(srcRows) || srcRows.length !== BOARD_HEIGHT) {
      return false;
    }

    let poolIdx = 0;
    this._wKingSq = -1;
    this._bKingSq = -1;
    _hBuf[0] = STD_BOARD_BASE_H1;
    _hBuf[1] = STD_BOARD_BASE_H2;
    let rootPieceCount = 0;
    let rootPawnH1 = 0;
    let rootPawnH2 = 0;

    for (let y = 0; y < BOARD_HEIGHT; y++) {
      const srcRow = srcRows[y];
      if (!Array.isArray(srcRow) || srcRow.length !== BOARD_WIDTH) {
        return false;
      }
      const dstRow = this._rows[y];
      const rowBase = y * BOARD_WIDTH;
      for (let x = 0; x < BOARD_WIDTH; x++) {
        const raw = srcRow[x];
        const sq = rowBase + x;
        if (raw === null || raw === undefined) {
          dstRow[x] = null;
          this._codes[sq] = 0;
          this._powers[sq] = 0;
          this._castles[sq] = 0;
          _hBuf[0] ^= EMPTY_HI[sq];
          _hBuf[1] ^= EMPTY_LO[sq];
        } else {
          if (!Object.prototype.hasOwnProperty.call(PIECE_TYPE_HASH, raw.type) ||
              !Object.prototype.hasOwnProperty.call(VALID_SIDE, raw.side) ||
              !Number.isInteger(raw.power) || raw.power < -100 || raw.power > 100) {
            return false;
          }
          const slot = this._piecePool[poolIdx++];
          slot.type = raw.type;
          slot.side = raw.side;
          slot.power = raw.power;
          slot.x = x;
          slot.y = y;
          slot.canCastle = Boolean(raw.canCastle);
          dstRow[x] = slot;
          this._codes[sq] = encodeEvalCode(slot.type, slot.side);
          this._powers[sq] = slot.power;
          this._castles[sq] = slot.canCastle ? 1 : 0;
          xorRawPieceAt(sq, slot.type, slot.side, slot.power, slot.canCastle);
          rootPieceCount++;
          if (slot.type === PieceType.PAWN) {
            const pIdx = (sq << 4) | (SIDE_HASH[slot.side] << 2);
            rootPawnH1 ^= PIECE_HI[pIdx];
            rootPawnH2 ^= PIECE_LO[pIdx];
          } else if (slot.type === PieceType.KING) {
            if (slot.side === Side.WHITE) this._wKingSq = sq;
            else this._bKingSq = sq;
          }
        }
      }
    }

    const rawEp = board.enPassant;
    let ep = null;
    if (rawEp !== null && rawEp !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(PIECE_TYPE_HASH, rawEp.type) ||
          !Object.prototype.hasOwnProperty.call(VALID_SIDE, rawEp.side) ||
          typeof rawEp.power !== 'number' || !Number.isFinite(rawEp.power)) {
        return false;
      }
      const ex = typeof rawEp.x === 'number' ? rawEp.x : -1;
      const ey = typeof rawEp.y === 'number' ? rawEp.y : -1;
      const onBoard = (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH)
        ? this._rows[ey][ex]
        : null;
      if (onBoard !== null &&
          onBoard.type === rawEp.type &&
          onBoard.side === rawEp.side &&
          onBoard.power === rawEp.power &&
          onBoard.canCastle === Boolean(rawEp.canCastle)) {
        ep = onBoard;
      } else {
        const scratch = this._epScratch;
        scratch.type = rawEp.type;
        scratch.side = rawEp.side;
        scratch.power = rawEp.power;
        scratch.x = ex;
        scratch.y = ey;
        scratch.canCastle = Boolean(rawEp.canCastle);
        ep = scratch;
      }
    }
    xorEnPassant(ep);

    const sideToMove = Object.prototype.hasOwnProperty.call(VALID_SIDE, board.sideToMove)
      ? board.sideToMove
      : Side.WHITE;
    const halfMoveClock =
      typeof board.halfMoveClock === 'number' &&
      Number.isFinite(board.halfMoveClock) &&
      board.halfMoveClock >= 0
        ? Math.floor(board.halfMoveClock)
        : 0;
    const gameStatus = board.gameStatus || GameStatus.IN_PROGRESS;
    const rootH1 = _hBuf[0] >>> 0;
    const rootH2 = _hBuf[1] >>> 0;
    const rootSideIdx = SIDE_HASH[sideToMove];
    const rootRepH1 = (rootH1 ^ SIDE_TO_MOVE_HI[rootSideIdx]) >>> 0;
    const rootRepH2 = (rootH2 ^ SIDE_TO_MOVE_LO[rootSideIdx]) >>> 0;
    rootPawnH1 >>>= 0;
    rootPawnH2 >>>= 0;

    let rootHasTwofold = false;
    this._resetRootHistory();
    const rawHistory = board.positionHistory;
    if (rawHistory !== null && rawHistory !== undefined && typeof rawHistory === 'object') {
      const keys = Object.keys(rawHistory);
      for (let i = 0; i < keys.length; i++) {
        const rawKey = keys[i];
        const count = rawHistory[rawKey];
        if (!hashCorePositionKey(rawKey) || typeof count !== 'number' || !Number.isFinite(count)) {
          return false;
        }
        if (count >= 2 &&
            _keyInv[0] === rootPieceCount &&
            _keyInv[1] === rootPawnH1 &&
            _keyInv[2] === rootPawnH2) {
          rootHasTwofold = true;
        }
        this._insertRootHistory(_hBuf[0], _hBuf[1], count);
      }
    }

    this._h1 = rootH1;
    this._h2 = rootH2;
    this.enPassant = ep;
    this.gameStatus = gameStatus;
    this.sideToMove = sideToMove;
    this._stmBit = rootSideIdx;
    this.halfMoveClock = halfMoveClock;
    this._hasRepRisk = rootHasTwofold;
    this._rootRepH1 = rootRepH1;
    this._rootRepH2 = rootRepH2;
    this._isSearchRep = false;
    this._ply = 0;
    this._histLen = 0;
    return true;
  }

  _finishTurn(nextH1Raw, nextH2Raw, movingSideBit, nextEp, nextStatus, resetHalfMove, promoPending) {
    const nextH1 = nextH1Raw >>> 0;
    const nextH2 = nextH2Raw >>> 0;
    this._h1 = nextH1;
    this._h2 = nextH2;
    this.enPassant = nextEp;

    if (nextStatus !== GameStatus.IN_PROGRESS || promoPending) {
      this.gameStatus = nextStatus;
      this._isSearchRep = false;
      return false;
    }

    const nextBit = movingSideBit ^ 1;
    const nextSide = nextBit === 1 ? Side.BLACK : Side.WHITE;
    const repH1 = (nextH1 ^ (nextBit === 1 ? STM_HI_1 : STM_HI_0)) >>> 0;
    const repH2 = (nextH2 ^ (nextBit === 1 ? STM_LO_1 : STM_LO_0)) >>> 0;
    const hLen = this._histLen;
    const histH1 = this._histH1;
    const histH2 = this._histH2;
    const histCount = this._histCount;

    if (resetHalfMove) {
      histH1[hLen] = repH1;
      histH2[hLen] = repH2;
      histCount[hLen] = 1;
      this._histLen = hLen + 1;
      this._stmBit = nextBit;
      this.sideToMove = nextSide;
      this.halfMoveClock = 0;
      this._hasRepRisk = false;
      this._isSearchRep = false;
      this.gameStatus = GameStatus.IN_PROGRESS;
      return true;
    }

    const hmc = this.halfMoveClock;
    const nextHalfMove = hmc + 1;
    const minIdx = hLen > nextHalfMove ? hLen - nextHalfMove : 0;
    let prevCount = 0;
    let inSearchCycle = false;
    for (let i = hLen - 2; i >= minIdx; i -= 2) {
      if (histH1[i] === repH1 && histH2[i] === repH2) {
        prevCount = histCount[i];
        inSearchCycle = true;
        break;
      }
    }
    if (!inSearchCycle && hmc >= hLen) {
      if (this._rhEntries !== 0) {
        prevCount = this._lookupRootHistory(repH1, repH2);
      }
      if (repH1 === this._rootRepH1 && repH2 === this._rootRepH2) {
        inSearchCycle = true;
      }
    }

    const nextCount = prevCount + 1;
    histH1[hLen] = repH1;
    histH2[hLen] = repH2;
    histCount[hLen] = nextCount < 255 ? nextCount : 255;
    this._histLen = hLen + 1;

    this._stmBit = nextBit;
    this.sideToMove = nextSide;
    this.halfMoveClock = nextHalfMove;
    this._hasRepRisk = nextCount >= 2 || this._hasRepRisk;
    this._isSearchRep = inSearchCycle;
    this.gameStatus = (nextCount >= 3 || nextHalfMove >= DRAW_HALFMOVE_LIMIT)
      ? GameStatus.DRAW
      : GameStatus.IN_PROGRESS;
    return true;
  }

  makeQuietMove(x1, y1, x2, y2) {
    this.makeQuietMoveSq(y1 * BOARD_WIDTH + x1, y2 * BOARD_WIDTH + x2);
  }

  makeQuietMoveSq(sq1, sq2) {
    const ply = this._ply;
    const frame = this._undoStack[ply];
    this._ply = ply + 1;

    let h1 = this._h1;
    let h2 = this._h2;
    const oldEp = this.enPassant;
    const oldStatus = this.gameStatus;
    frame.moveTypeCode = MOVE_TYPE_CODE.MOVE;
    frame.h1 = h1;
    frame.h2 = h2;
    frame.enPassant = oldEp;
    frame.gameStatus = oldStatus;
    frame.stmBit = this._stmBit;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.sq1 = sq1;
    frame.sq2 = sq2;

    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const srcPower = powers[sq1];
    const srcCanCastle = castles[sq1] !== 0;
    const srcIsPawn = (srcCode & 7) === 1;
    const srcSideBit = (srcCode & 8) >>> 3;
    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];

    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }

    const pIdx1 = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    const pIdx2 = (sq2 << 4) | srcPieceHash;
    h1 ^= PIECE_HI[pIdx1] ^ PIECE_HI[pIdx2] ^ EMPTY_HI[sq1] ^ EMPTY_HI[sq2];
    h2 ^= PIECE_LO[pIdx1] ^ PIECE_LO[pIdx2] ^ EMPTY_LO[sq1] ^ EMPTY_LO[sq2];
    if (srcPower >= -32 && srcPower <= 31) {
      const pOff = srcPower + POWER_OFFSET;
      const powIdx1 = (sq1 << 6) | pOff;
      const powIdx2 = (sq2 << 6) | pOff;
      h1 ^= POWER_HI[powIdx1] ^ POWER_HI[powIdx2];
      h2 ^= POWER_LO[powIdx1] ^ POWER_LO[powIdx2];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower) ^ mix32(sq2 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d) ^ mix32(sq2 * 71 + 19, srcPower ^ 0x7feb352d);
    }

    if (!this._fastMode) {
      const x1 = SQ_X[sq1];
      const y1 = SQ_Y[sq1];
      const x2 = SQ_X[sq2];
      const y2 = SQ_Y[sq2];
      frame.x1 = x1;
      frame.y1 = y1;
      frame.x2 = x2;
      frame.y2 = y2;
      const rows = this._rows;
      const src = rows[y1][x1];
      frame.srcPiece = src;
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y1][x1] = null;
      rows[y2][x2] = src;
    }
    frame.srcOldCanCastle = srcCanCastle;
    codes[sq2] = srcCode;
    powers[sq2] = srcPower;
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;
    if (srcCode === 4) this._wKingSq = sq2;
    else if (srcCode === 12) this._bKingSq = sq2;

    let nextEp = null;
    let resetHalfMove = false;
    if (srcIsPawn) {
      resetHalfMove = true;
      if (sq1 - sq2 === 10 || sq2 - sq1 === 10) {
        if (this._fastMode) {
          const epObj = this._epPool[ply];
          epObj.side = srcSideBit === 1 ? Side.BLACK : Side.WHITE;
          epObj.x = SQ_X[sq2];
          epObj.y = SQ_Y[sq2];
          nextEp = epObj;
        } else {
          nextEp = frame.srcPiece;
        }
        const epIdx = (sq2 << 1) | srcSideBit;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      }
    }

    frame.pushedHist = this._finishTurn(h1, h2, srcSideBit, nextEp, oldStatus, resetHalfMove, false);
  }

  unmakeQuietMove() {
    const frame = this._undoStack[--this._ply];
    if (frame.pushedHist) {
      this._histLen--;
    }
    const prevBit = frame.stmBit;
    this._stmBit = prevBit;
    this.sideToMove = prevBit === 1 ? Side.BLACK : Side.WHITE;
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const sq1 = frame.sq1;
    const sq2 = frame.sq2;
    if (!this._fastMode) {
      const x1 = frame.x1;
      const y1 = frame.y1;
      const x2 = frame.x2;
      const y2 = frame.y2;
      const rows = this._rows;
      const src = frame.srcPiece;
      src.x = x1;
      src.y = y1;
      src.canCastle = frame.srcOldCanCastle;
      rows[y1][x1] = src;
      rows[y2][x2] = null;
    }
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    codes[sq1] = codes[sq2];
    powers[sq1] = powers[sq2];
    if (codes[sq1] === 4) this._wKingSq = sq1;
    else if (codes[sq1] === 12) this._bKingSq = sq1;
    codes[sq2] = 0;
    powers[sq2] = 0;
    castles[sq1] = frame.srcOldCanCastle ? 1 : 0;
    castles[sq2] = 0;
  }

  makeAttackMove(x1, y1, x2, y2, attackerWins) {
    this.makeAttackMoveSq(y1 * BOARD_WIDTH + x1, y2 * BOARD_WIDTH + x2, attackerWins);
  }

  makeAttackMoveSq(sq1, sq2, attackerWins) {
    const ply = this._ply;
    const frame = this._undoStack[ply];
    this._ply = ply + 1;

    let h1 = this._h1;
    let h2 = this._h2;
    const oldEp = this.enPassant;
    const oldStatus = this.gameStatus;
    frame.moveTypeCode = MOVE_TYPE_CODE.ATTACK;
    frame.h1 = h1;
    frame.h2 = h2;
    frame.enPassant = oldEp;
    frame.gameStatus = oldStatus;
    frame.stmBit = this._stmBit;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.sq1 = sq1;
    frame.sq2 = sq2;

    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const dstCode = codes[sq2];
    const srcPower = powers[sq1];
    const dstPower = powers[sq2];
    const srcCanCastle = castles[sq1] !== 0;
    const dstCanCastle = castles[sq2] !== 0;
    frame.srcOldCode = srcCode;
    frame.dstOldCode = dstCode;
    frame.srcOldPower = srcPower;
    frame.dstOldPower = dstPower;
    frame.srcOldCanCastle = srcCanCastle;
    frame.dstOldCanCastle = dstCanCastle;

    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const dstPieceHash = EVAL_CODE_TO_PIECE_HASH[dstCode];
    const pSrc1 = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    h1 ^= PIECE_HI[pSrc1] ^ EMPTY_HI[sq1];
    h2 ^= PIECE_LO[pSrc1] ^ EMPTY_LO[sq1];
    if (srcPower >= -32 && srcPower <= 31) {
      const powIdx1 = (sq1 << 6) | (srcPower + POWER_OFFSET);
      h1 ^= POWER_HI[powIdx1];
      h2 ^= POWER_LO[powIdx1];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d);
    }

    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;

    let nextStatus = oldStatus;
    const fast = this._fastMode;
    if (attackerWins) {
      const newPower = srcPower - 1;
      codes[sq2] = srcCode;
      powers[sq2] = newPower;

      const pDstOld = (sq2 << 4) | dstPieceHash | (dstCanCastle ? 8 : 0);
      const pSrcNew = (sq2 << 4) | srcPieceHash;
      h1 ^= PIECE_HI[pDstOld] ^ PIECE_HI[pSrcNew];
      h2 ^= PIECE_LO[pDstOld] ^ PIECE_LO[pSrcNew];
      if (dstPower >= -32 && dstPower <= 31) {
        const powDst = (sq2 << 6) | (dstPower + POWER_OFFSET);
        h1 ^= POWER_HI[powDst];
        h2 ^= POWER_LO[powDst];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, dstPower);
        h2 ^= mix32(sq2 * 71 + 19, dstPower ^ 0x7feb352d);
      }
      if (newPower >= -32 && newPower <= 31) {
        const powNew = (sq2 << 6) | (newPower + POWER_OFFSET);
        h1 ^= POWER_HI[powNew];
        h2 ^= POWER_LO[powNew];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, newPower);
        h2 ^= mix32(sq2 * 71 + 19, newPower ^ 0x7feb352d);
      }

      if ((dstCode & 7) === 4) {
        nextStatus = (srcCode & 8) === 0 ? GameStatus.WHITE_WON : GameStatus.BLACK_WON;
        if (dstCode === 4) this._wKingSq = -1;
        else this._bKingSq = -1;
      }
      if (srcCode === 4) this._wKingSq = sq2;
      else if (srcCode === 12) this._bKingSq = sq2;
      if (!fast) {
        const x1 = SQ_X[sq1];
        const y1 = SQ_Y[sq1];
        const x2 = SQ_X[sq2];
        const y2 = SQ_Y[sq2];
        frame.x1 = x1;
        frame.y1 = y1;
        frame.x2 = x2;
        frame.y2 = y2;
        const rows = this._rows;
        const src = rows[y1][x1];
        frame.srcPiece = src;
        frame.dstPiece = rows[y2][x2];
        src.power = newPower;
        src.x = x2;
        src.y = y2;
        src.canCastle = false;
        rows[y1][x1] = null;
        rows[y2][x2] = src;
      }
    } else {
      const newPower = dstPower - 1;
      powers[sq2] = newPower;

      if (dstCanCastle) {
        const pDstOld = (sq2 << 4) | dstPieceHash | 8;
        const pDstNew = (sq2 << 4) | dstPieceHash;
        h1 ^= PIECE_HI[pDstOld] ^ PIECE_HI[pDstNew];
        h2 ^= PIECE_LO[pDstOld] ^ PIECE_LO[pDstNew];
      }
      if (dstPower >= -31 && dstPower <= 31) {
        const powBase = (sq2 << 6) | (dstPower + POWER_OFFSET);
        h1 ^= POWER_HI[powBase] ^ POWER_HI[powBase - 1];
        h2 ^= POWER_LO[powBase] ^ POWER_LO[powBase - 1];
      } else {
        if (dstPower >= -32 && dstPower <= 31) {
          const powDst = (sq2 << 6) | (dstPower + POWER_OFFSET);
          h1 ^= POWER_HI[powDst];
          h2 ^= POWER_LO[powDst];
        } else {
          h1 ^= mix32(sq2 * 37 + 3, dstPower);
          h2 ^= mix32(sq2 * 71 + 19, dstPower ^ 0x7feb352d);
        }
        if (newPower >= -32 && newPower <= 31) {
          const powNew = (sq2 << 6) | (newPower + POWER_OFFSET);
          h1 ^= POWER_HI[powNew];
          h2 ^= POWER_LO[powNew];
        } else {
          h1 ^= mix32(sq2 * 37 + 3, newPower);
          h2 ^= mix32(sq2 * 71 + 19, newPower ^ 0x7feb352d);
        }
      }

      if ((srcCode & 7) === 4) {
        nextStatus = (dstCode & 8) !== 0 ? GameStatus.BLACK_WON : GameStatus.WHITE_WON;
        if (srcCode === 4) this._wKingSq = -1;
        else this._bKingSq = -1;
      }
      if (!fast) {
        const x1 = SQ_X[sq1];
        const y1 = SQ_Y[sq1];
        const x2 = SQ_X[sq2];
        const y2 = SQ_Y[sq2];
        frame.x1 = x1;
        frame.y1 = y1;
        frame.x2 = x2;
        frame.y2 = y2;
        const rows = this._rows;
        const dst = rows[y2][x2];
        frame.srcPiece = rows[y1][x1];
        frame.dstPiece = dst;
        dst.power = newPower;
        dst.canCastle = false;
        rows[y1][x1] = null;
      }
    }

    frame.pushedHist = this._finishTurn(h1, h2, (srcCode & 8) >>> 3, null, nextStatus, true, false);
  }

  unmakeAttackMove() {
    const frame = this._undoStack[--this._ply];
    if (frame.pushedHist) {
      this._histLen--;
    }
    const prevBit = frame.stmBit;
    this._stmBit = prevBit;
    this.sideToMove = prevBit === 1 ? Side.BLACK : Side.WHITE;
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const sq1 = frame.sq1;
    const sq2 = frame.sq2;
    if (!this._fastMode) {
      const x1 = frame.x1;
      const y1 = frame.y1;
      const x2 = frame.x2;
      const y2 = frame.y2;
      const rows = this._rows;
      const src = frame.srcPiece;
      src.power = frame.srcOldPower;
      src.x = x1;
      src.y = y1;
      src.canCastle = frame.srcOldCanCastle;
      rows[y1][x1] = src;

      const dst = frame.dstPiece;
      dst.power = frame.dstOldPower;
      dst.x = x2;
      dst.y = y2;
      dst.canCastle = frame.dstOldCanCastle;
      rows[y2][x2] = dst;
    }
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    codes[sq1] = frame.srcOldCode;
    powers[sq1] = frame.srcOldPower;
    codes[sq2] = frame.dstOldCode;
    powers[sq2] = frame.dstOldPower;
    if (frame.srcOldCode === 4) this._wKingSq = sq1;
    else if (frame.srcOldCode === 12) this._bKingSq = sq1;
    if (frame.dstOldCode === 4) this._wKingSq = sq2;
    else if (frame.dstOldCode === 12) this._bKingSq = sq2;
    castles[sq1] = frame.srcOldCanCastle ? 1 : 0;
    castles[sq2] = frame.dstOldCanCastle ? 1 : 0;
  }

  _makeCastle(frame, src, x1, y1, x2, y2, oldEp, oldStatus, h1, h2) {
    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }
    const rookX = (x1 < x2 ? x1 : x2) + 1;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const sqR = y2 * BOARD_WIDTH + rookX;
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const rookCode = codes[sq2];
    const srcPower = powers[sq1];
    const rookPower = powers[sq2];
    const srcCanCastle = castles[sq1] !== 0;
    const rookCanCastle = castles[sq2] !== 0;
    frame.srcOldCode = srcCode;
    frame.dstOldCode = rookCode;
    frame.dstOldPower = rookPower;
    frame.dstOldCanCastle = rookCanCastle;
    frame.auxX1 = rookX;
    frame.auxY1 = y2;

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const rookPieceHash = EVAL_CODE_TO_PIECE_HASH[rookCode];
    const pSrcOld = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    const pSrcNew = (sq2 << 4) | srcPieceHash;
    const pRookOld = (sq2 << 4) | rookPieceHash | (rookCanCastle ? 8 : 0);
    const pRookNew = (sqR << 4) | rookPieceHash;
    h1 ^= PIECE_HI[pSrcOld] ^ PIECE_HI[pSrcNew] ^ PIECE_HI[pRookOld] ^ PIECE_HI[pRookNew] ^ EMPTY_HI[sq1] ^ EMPTY_HI[sqR];
    h2 ^= PIECE_LO[pSrcOld] ^ PIECE_LO[pSrcNew] ^ PIECE_LO[pRookOld] ^ PIECE_LO[pRookNew] ^ EMPTY_LO[sq1] ^ EMPTY_LO[sqR];
    if (srcPower >= -32 && srcPower <= 31) {
      const pOff = srcPower + POWER_OFFSET;
      const pow1 = (sq1 << 6) | pOff;
      const pow2 = (sq2 << 6) | pOff;
      h1 ^= POWER_HI[pow1] ^ POWER_HI[pow2];
      h2 ^= POWER_LO[pow1] ^ POWER_LO[pow2];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower) ^ mix32(sq2 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d) ^ mix32(sq2 * 71 + 19, srcPower ^ 0x7feb352d);
    }
    if (rookPower >= -32 && rookPower <= 31) {
      const pOff = rookPower + POWER_OFFSET;
      const pow1 = (sq2 << 6) | pOff;
      const pow2 = (sqR << 6) | pOff;
      h1 ^= POWER_HI[pow1] ^ POWER_HI[pow2];
      h2 ^= POWER_LO[pow1] ^ POWER_LO[pow2];
    } else {
      h1 ^= mix32(sq2 * 37 + 3, rookPower) ^ mix32(sqR * 37 + 3, rookPower);
      h2 ^= mix32(sq2 * 71 + 19, rookPower ^ 0x7feb352d) ^ mix32(sqR * 71 + 19, rookPower ^ 0x7feb352d);
    }

    codes[sq2] = srcCode;
    powers[sq2] = srcPower;
    codes[sqR] = rookCode;
    powers[sqR] = rookPower;
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;
    castles[sqR] = 0;
    if (srcCode === 4) this._wKingSq = sq2;
    else if (srcCode === 12) this._bKingSq = sq2;
    if (!this._fastMode) {
      const rows = this._rows;
      const rook = rows[y2][x2];
      frame.dstPiece = rook;
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rook.x = rookX;
      rook.y = y2;
      rook.canCastle = false;
      rows[y1][x1] = null;
      rows[y2][x2] = src;
      rows[y2][rookX] = rook;
    }

    frame.pushedHist = this._finishTurn(h1, h2, (srcCode & 8) >>> 3, null, oldStatus, false, false);
  }

  _makeSacrifice(frame, src, x1, y1, x2, y2, oldEp, oldStatus, h1, h2) {
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const dstCode = codes[sq2];
    if ((dstCode & 7) === 4) {
      frame.moveTypeCode = -1;
      return;
    }
    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }
    const srcPower = powers[sq1];
    const dstPower = powers[sq2];
    const srcCanCastle = castles[sq1] !== 0;
    const dstCanCastle = castles[sq2] !== 0;
    frame.srcOldCode = srcCode;
    frame.dstOldCode = dstCode;
    frame.dstOldPower = dstPower;
    frame.dstOldCanCastle = dstCanCastle;
    const newPower = computeSacrificePower(srcPower, dstPower);

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const dstPieceHash = EVAL_CODE_TO_PIECE_HASH[dstCode];
    const pSrcOld = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    const pDstOld = (sq2 << 4) | dstPieceHash | (dstCanCastle ? 8 : 0);
    const pSrcNew = (sq2 << 4) | srcPieceHash;
    h1 ^= PIECE_HI[pSrcOld] ^ PIECE_HI[pDstOld] ^ PIECE_HI[pSrcNew] ^ EMPTY_HI[sq1];
    h2 ^= PIECE_LO[pSrcOld] ^ PIECE_LO[pDstOld] ^ PIECE_LO[pSrcNew] ^ EMPTY_LO[sq1];
    if (srcPower >= -32 && srcPower <= 31) {
      const pow1 = (sq1 << 6) | (srcPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow1];
      h2 ^= POWER_LO[pow1];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d);
    }
    if (dstPower >= -32 && dstPower <= 31) {
      const pow2 = (sq2 << 6) | (dstPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow2];
      h2 ^= POWER_LO[pow2];
    } else {
      h1 ^= mix32(sq2 * 37 + 3, dstPower);
      h2 ^= mix32(sq2 * 71 + 19, dstPower ^ 0x7feb352d);
    }
    if (newPower >= -32 && newPower <= 31) {
      const powNew = (sq2 << 6) | (newPower + POWER_OFFSET);
      h1 ^= POWER_HI[powNew];
      h2 ^= POWER_LO[powNew];
    } else {
      h1 ^= mix32(sq2 * 37 + 3, newPower);
      h2 ^= mix32(sq2 * 71 + 19, newPower ^ 0x7feb352d);
    }

    codes[sq2] = srcCode;
    powers[sq2] = newPower;
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;
    if (!this._fastMode) {
      const rows = this._rows;
      const dst = rows[y2][x2];
      frame.dstPiece = dst;
      src.power = newPower;
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y1][x1] = null;
      rows[y2][x2] = src;
    }
    frame.pushedHist = this._finishTurn(h1, h2, (srcCode & 8) >>> 3, null, oldStatus, true, false);
  }

  _makeEnPassant(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, h1, h2) {
    if (oldEp !== null) {
      const ex0 = oldEp.x;
      const ey0 = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey0 >= 0 && ey0 < BOARD_HEIGHT && ex0 >= 0 && ex0 < BOARD_WIDTH) {
        const epIdx = ((ey0 * BOARD_WIDTH + ex0) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey0 & 0xFFFF) << 16) | ((ex0 & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }
    const ep = oldEp;
    const ex = ep.x;
    const ey = ep.y;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const sqEp = ey * BOARD_WIDTH + ex;
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const epCode = codes[sqEp];
    const srcPower = powers[sq1];
    const epPower = powers[sqEp];
    const srcCanCastle = castles[sq1] !== 0;
    const epCanCastle = castles[sqEp] !== 0;
    frame.srcOldCode = srcCode;
    frame.auxOldCode = epCode;
    frame.auxX1 = ex;
    frame.auxY1 = ey;
    frame.auxOldPower = epPower;
    frame.auxOldCanCastle = epCanCastle;
    const attackerWins = predefinedOutcome === EngineOutcome.ALWAYS_WIN
      ? true
      : (predefinedOutcome === EngineOutcome.ALWAYS_LOSE
        ? false
        : resolveAttackerWins(src, ep, predefinedOutcome));

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const epPieceHash = EVAL_CODE_TO_PIECE_HASH[epCode];
    const pSrcOld = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    h1 ^= PIECE_HI[pSrcOld] ^ EMPTY_HI[sq1];
    h2 ^= PIECE_LO[pSrcOld] ^ EMPTY_LO[sq1];
    if (srcPower >= -32 && srcPower <= 31) {
      const pow1 = (sq1 << 6) | (srcPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow1];
      h2 ^= POWER_LO[pow1];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d);
    }
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;

    if (attackerWins) {
      const pEpOld = (sqEp << 4) | epPieceHash | (epCanCastle ? 8 : 0);
      const pSrcNew = (sq2 << 4) | srcPieceHash;
      h1 ^= PIECE_HI[pEpOld] ^ PIECE_HI[pSrcNew] ^ EMPTY_HI[sqEp] ^ EMPTY_HI[sq2];
      h2 ^= PIECE_LO[pEpOld] ^ PIECE_LO[pSrcNew] ^ EMPTY_LO[sqEp] ^ EMPTY_LO[sq2];
      if (epPower >= -32 && epPower <= 31) {
        const powEp = (sqEp << 6) | (epPower + POWER_OFFSET);
        h1 ^= POWER_HI[powEp];
        h2 ^= POWER_LO[powEp];
      } else {
        h1 ^= mix32(sqEp * 37 + 3, epPower);
        h2 ^= mix32(sqEp * 71 + 19, epPower ^ 0x7feb352d);
      }
      const newPower = srcPower - 1;
      if (newPower >= -32 && newPower <= 31) {
        const powNew = (sq2 << 6) | (newPower + POWER_OFFSET);
        h1 ^= POWER_HI[powNew];
        h2 ^= POWER_LO[powNew];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, newPower);
        h2 ^= mix32(sq2 * 71 + 19, newPower ^ 0x7feb352d);
      }
      codes[sqEp] = 0;
      powers[sqEp] = 0;
      castles[sqEp] = 0;
      codes[sq2] = srcCode;
      powers[sq2] = newPower;
      castles[sq2] = 0;
      if (!this._fastMode) {
        const rows = this._rows;
        frame.auxPiece = ep;
        rows[y1][x1] = null;
        rows[ey][ex] = null;
        src.power = newPower;
        src.x = x2;
        src.y = y2;
        src.canCastle = false;
        rows[y2][x2] = src;
      }
    } else {
      if (epCanCastle) {
        const pEpOld = (sqEp << 4) | epPieceHash | 8;
        const pEpNew = (sqEp << 4) | epPieceHash;
        h1 ^= PIECE_HI[pEpOld] ^ PIECE_HI[pEpNew];
        h2 ^= PIECE_LO[pEpOld] ^ PIECE_LO[pEpNew];
      }
      const newPower = epPower - 1;
      if (epPower >= -31 && epPower <= 31) {
        const powBase = (sqEp << 6) | (epPower + POWER_OFFSET);
        h1 ^= POWER_HI[powBase] ^ POWER_HI[powBase - 1];
        h2 ^= POWER_LO[powBase] ^ POWER_LO[powBase - 1];
      } else {
        if (epPower >= -32 && epPower <= 31) {
          const powEp = (sqEp << 6) | (epPower + POWER_OFFSET);
          h1 ^= POWER_HI[powEp];
          h2 ^= POWER_LO[powEp];
        } else {
          h1 ^= mix32(sqEp * 37 + 3, epPower);
          h2 ^= mix32(sqEp * 71 + 19, epPower ^ 0x7feb352d);
        }
        if (newPower >= -32 && newPower <= 31) {
          const powNew = (sqEp << 6) | (newPower + POWER_OFFSET);
          h1 ^= POWER_HI[powNew];
          h2 ^= POWER_LO[powNew];
        } else {
          h1 ^= mix32(sqEp * 37 + 3, newPower);
          h2 ^= mix32(sqEp * 71 + 19, newPower ^ 0x7feb352d);
        }
      }
      powers[sqEp] = newPower;
      castles[sqEp] = 0;
      if (!this._fastMode) {
        const rows = this._rows;
        frame.auxPiece = ep;
        rows[y1][x1] = null;
        ep.power = newPower;
        ep.canCastle = false;
      }
    }
    frame.pushedHist = this._finishTurn(h1, h2, (srcCode & 8) >>> 3, null, oldStatus, true, false);
  }

  _makePromotion(ply, frame, src, x1, y1, x2, y2, oldEp, oldStatus, promoType, h1, h2) {
    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const dstCode = codes[sq2];
    const srcPower = powers[sq1];
    const dstPower = powers[sq2];
    const srcCanCastle = castles[sq1] !== 0;
    const dstCanCastle = castles[sq2] !== 0;
    const srcSideBit = srcCode & 8;

    let nextEp = null;
    if ((srcCode & 7) === 1 && (y1 - y2 === 2 || y2 - y1 === 2)) {
      const epObj = this._epPool[ply];
      epObj.type = PieceType.PAWN;
      epObj.side = srcSideBit === 0 ? Side.WHITE : Side.BLACK;
      epObj.power = srcPower;
      epObj.x = x2;
      epObj.y = y2;
      epObj.canCastle = false;
      nextEp = epObj;
    }

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const pSrcOld = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    h1 ^= PIECE_HI[pSrcOld] ^ EMPTY_HI[sq1];
    h2 ^= PIECE_LO[pSrcOld] ^ EMPTY_LO[sq1];
    if (srcPower >= -32 && srcPower <= 31) {
      const pow1 = (sq1 << 6) | (srcPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow1];
      h2 ^= POWER_LO[pow1];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d);
    }
    if (dstCode !== 0) {
      const pDstOld = (sq2 << 4) | EVAL_CODE_TO_PIECE_HASH[dstCode] | (dstCanCastle ? 8 : 0);
      h1 ^= PIECE_HI[pDstOld];
      h2 ^= PIECE_LO[pDstOld];
      if (dstPower >= -32 && dstPower <= 31) {
        const pow2 = (sq2 << 6) | (dstPower + POWER_OFFSET);
        h1 ^= POWER_HI[pow2];
        h2 ^= POWER_LO[pow2];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, dstPower);
        h2 ^= mix32(sq2 * 71 + 19, dstPower ^ 0x7feb352d);
      }
    } else {
      h1 ^= EMPTY_HI[sq2];
      h2 ^= EMPTY_LO[sq2];
    }

    let promoPending = false;
    let nextCode = srcCode;
    let nextPower = srcPower;
    if (promoType !== null) {
      nextCode = srcSideBit | (promoType === PieceType.ROOK ? 3 : 2);
      nextPower = 0;
    } else {
      promoPending = true;
    }
    frame.srcOldCode = srcCode;
    frame.dstOldCode = dstCode;
    frame.dstOldPower = dstCode !== 0 ? dstPower : 0;
    frame.dstOldCanCastle = dstCode !== 0 ? dstCanCastle : false;
    codes[sq2] = nextCode;
    powers[sq2] = nextPower;
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;
    if (!this._fastMode) {
      const rows = this._rows;
      frame.dstPiece = rows[y2][x2];
      if (promoType !== null) {
        src.type = promoType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
        src.power = 0;
      }
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y1][x1] = null;
      rows[y2][x2] = src;
    }
    const pNext = (sq2 << 4) | EVAL_CODE_TO_PIECE_HASH[nextCode];
    h1 ^= PIECE_HI[pNext];
    h2 ^= PIECE_LO[pNext];
    if (nextPower >= -32 && nextPower <= 31) {
      const powNext = (sq2 << 6) | (nextPower + POWER_OFFSET);
      h1 ^= POWER_HI[powNext];
      h2 ^= POWER_LO[powNext];
    } else {
      h1 ^= mix32(sq2 * 37 + 3, nextPower);
      h2 ^= mix32(sq2 * 71 + 19, nextPower ^ 0x7feb352d);
    }
    if (nextEp !== null) {
      const epIdx = (sq2 << 1) | (srcSideBit >>> 3);
      h1 ^= EP_HI[epIdx];
      h2 ^= EP_LO[epIdx];
    }
    frame.pushedHist = this._finishTurn(h1, h2, srcSideBit >>> 3, nextEp, oldStatus, true, promoPending);
  }

  _makePromotionAttack(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, promoType, h1, h2) {
    if (oldEp !== null) {
      const ex = oldEp.x;
      const ey = oldEp.y;
      const epSide = oldEp.side === Side.BLACK ? 1 : 0;
      if (ey >= 0 && ey < BOARD_HEIGHT && ex >= 0 && ex < BOARD_WIDTH) {
        const epIdx = ((ey * BOARD_WIDTH + ex) << 1) | epSide;
        h1 ^= EP_HI[epIdx];
        h2 ^= EP_LO[epIdx];
      } else {
        const epCoord = ((ey & 0xFFFF) << 16) | ((ex & 0x7FFF) << 1) | epSide;
        h1 ^= mix32(0x94d049bb, epCoord);
        h2 ^= mix32(0xbf58476d, epCoord ^ 0x369dea0f);
      }
    }
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const srcCode = codes[sq1];
    const dstCode = codes[sq2];
    const srcPower = powers[sq1];
    const dstPower = powers[sq2];
    const srcCanCastle = castles[sq1] !== 0;
    const dstCanCastle = castles[sq2] !== 0;
    const srcSideBit = srcCode & 8;
    frame.srcOldCode = srcCode;
    frame.dstOldCode = dstCode;
    frame.dstOldPower = dstPower;
    frame.dstOldCanCastle = dstCanCastle;
    const attackerWins = predefinedOutcome === EngineOutcome.ALWAYS_WIN
      ? true
      : (predefinedOutcome === EngineOutcome.ALWAYS_LOSE
        ? false
        : resolveAttackerWins(src, this._rows[y2][x2], predefinedOutcome));

    const srcPieceHash = EVAL_CODE_TO_PIECE_HASH[srcCode];
    const dstPieceHash = EVAL_CODE_TO_PIECE_HASH[dstCode];
    const pSrcOld = (sq1 << 4) | srcPieceHash | (srcCanCastle ? 8 : 0);
    const pDstOld = (sq2 << 4) | dstPieceHash | (dstCanCastle ? 8 : 0);
    h1 ^= PIECE_HI[pSrcOld] ^ PIECE_HI[pDstOld] ^ EMPTY_HI[sq1];
    h2 ^= PIECE_LO[pSrcOld] ^ PIECE_LO[pDstOld] ^ EMPTY_LO[sq1];
    if (srcPower >= -32 && srcPower <= 31) {
      const pow1 = (sq1 << 6) | (srcPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow1];
      h2 ^= POWER_LO[pow1];
    } else {
      h1 ^= mix32(sq1 * 37 + 3, srcPower);
      h2 ^= mix32(sq1 * 71 + 19, srcPower ^ 0x7feb352d);
    }
    if (dstPower >= -32 && dstPower <= 31) {
      const pow2 = (sq2 << 6) | (dstPower + POWER_OFFSET);
      h1 ^= POWER_HI[pow2];
      h2 ^= POWER_LO[pow2];
    } else {
      h1 ^= mix32(sq2 * 37 + 3, dstPower);
      h2 ^= mix32(sq2 * 71 + 19, dstPower ^ 0x7feb352d);
    }
    codes[sq1] = 0;
    powers[sq1] = 0;
    castles[sq1] = 0;
    castles[sq2] = 0;

    let nextStatus = oldStatus;
    let promoPending = false;
    if (attackerWins || (dstCode & 7) === 1) {
      if (attackerWins && (dstCode & 7) === 4) {
        nextStatus = srcSideBit === 0 ? GameStatus.WHITE_WON : GameStatus.BLACK_WON;
        if (dstCode === 4) this._wKingSq = -1;
        else this._bKingSq = -1;
      }
      let nextCode = srcCode;
      let nextPower = srcPower;
      if (promoType !== null) {
        nextCode = srcSideBit | (promoType === PieceType.ROOK ? 3 : 2);
        nextPower = 0;
      } else {
        promoPending = true;
      }
      codes[sq2] = nextCode;
      powers[sq2] = nextPower;
      const pNext = (sq2 << 4) | EVAL_CODE_TO_PIECE_HASH[nextCode];
      h1 ^= PIECE_HI[pNext];
      h2 ^= PIECE_LO[pNext];
      if (nextPower >= -32 && nextPower <= 31) {
        const powNext = (sq2 << 6) | (nextPower + POWER_OFFSET);
        h1 ^= POWER_HI[powNext];
        h2 ^= POWER_LO[powNext];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, nextPower);
        h2 ^= mix32(sq2 * 71 + 19, nextPower ^ 0x7feb352d);
      }
      if (!this._fastMode) {
        const rows = this._rows;
        frame.dstPiece = rows[y2][x2];
        if (promoType !== null) {
          src.type = promoType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
          src.power = 0;
        }
        src.x = x2;
        src.y = y2;
        src.canCastle = false;
        rows[y1][x1] = null;
        rows[y2][x2] = src;
      }
    } else {
      const newPower = dstPower - 1;
      powers[sq2] = newPower;
      const pDstNew = (sq2 << 4) | dstPieceHash;
      h1 ^= PIECE_HI[pDstNew];
      h2 ^= PIECE_LO[pDstNew];
      if (newPower >= -32 && newPower <= 31) {
        const powNew = (sq2 << 6) | (newPower + POWER_OFFSET);
        h1 ^= POWER_HI[powNew];
        h2 ^= POWER_LO[powNew];
      } else {
        h1 ^= mix32(sq2 * 37 + 3, newPower);
        h2 ^= mix32(sq2 * 71 + 19, newPower ^ 0x7feb352d);
      }
      if (!this._fastMode) {
        const rows = this._rows;
        const dst = rows[y2][x2];
        frame.dstPiece = dst;
        rows[y1][x1] = null;
        dst.power = newPower;
        dst.canCastle = false;
      }
    }
    frame.pushedHist = this._finishTurn(h1, h2, srcSideBit >>> 3, null, nextStatus, true, promoPending);
  }

  makeMoveCoords(
    x1, y1, x2, y2, typeCode, predefinedOutcome = EngineOutcome.NONE, promoType = null
  ) {
    if (typeCode === MOVE_TYPE_CODE.MOVE) {
      this.makeQuietMove(x1, y1, x2, y2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.ATTACK) {
      const attackerWins = predefinedOutcome === EngineOutcome.ALWAYS_WIN
        ? true
        : (predefinedOutcome === EngineOutcome.ALWAYS_LOSE
          ? false
          : resolveAttackerWins(this._rows[y1][x1], this._rows[y2][x2], predefinedOutcome));
      this.makeAttackMove(x1, y1, x2, y2, attackerWins);
      return;
    }
    const ply = this._ply;
    const frame = this._undoStack[ply];
    this._ply = ply + 1;
    const oldH1 = this._h1;
    const oldH2 = this._h2;
    const oldEp = this.enPassant;
    const oldStatus = this.gameStatus;
    frame.moveTypeCode = typeCode;
    frame.h1 = oldH1;
    frame.h2 = oldH2;
    frame.enPassant = oldEp;
    frame.gameStatus = oldStatus;
    frame.stmBit = this._stmBit;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.x1 = x1;
    frame.y1 = y1;
    frame.x2 = x2;
    frame.y2 = y2;
    const fast = this._fastMode;
    let src = null;
    if (!fast) {
      src = this._rows[y1][x1];
      frame.srcPiece = src;
      frame.srcOldType = src.type;
    }
    const sq1Init = y1 * BOARD_WIDTH + x1;
    frame.srcOldPower = this._powers[sq1Init];
    frame.srcOldCanCastle = this._castles[sq1Init] !== 0;
    frame.dstPiece = null;
    frame.auxPiece = null;

    if (typeCode === MOVE_TYPE_CODE.CASTLE) {
      this._makeCastle(frame, src, x1, y1, x2, y2, oldEp, oldStatus, oldH1, oldH2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.SACRIFICE) {
      this._makeSacrifice(frame, src, x1, y1, x2, y2, oldEp, oldStatus, oldH1, oldH2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
      this._makeEnPassant(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, oldH1, oldH2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
      this._makePromotion(ply, frame, src, x1, y1, x2, y2, oldEp, oldStatus, promoType, oldH1, oldH2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
      this._makePromotionAttack(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, promoType, oldH1, oldH2);
      return;
    }
    this._ply = ply;
    throw new Error(`Unsupported move type code: ${typeCode}`);
  }

  _unmakeSpecial() {
    const frame = this._undoStack[--this._ply];
    const code = frame.moveTypeCode;
    if (code === -1) {
      return;
    }
    if (frame.pushedHist) {
      this._histLen--;
    }
    const prevBit = frame.stmBit;
    this._stmBit = prevBit;
    this.sideToMove = prevBit === 1 ? Side.BLACK : Side.WHITE;
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const codes = this._codes;
    const powers = this._powers;
    const castles = this._castles;
    const x1 = frame.x1;
    const y1 = frame.y1;
    const x2 = frame.x2;
    const y2 = frame.y2;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const fast = this._fastMode;
    codes[sq1] = frame.srcOldCode;
    powers[sq1] = frame.srcOldPower;
    castles[sq1] = frame.srcOldCanCastle ? 1 : 0;
    if (frame.srcOldCode === 4) this._wKingSq = sq1;
    else if (frame.srcOldCode === 12) this._bKingSq = sq1;
    if (code === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
      if (frame.dstOldCode === 4) this._wKingSq = sq2;
      else if (frame.dstOldCode === 12) this._bKingSq = sq2;
    }
    if (!fast) {
      const rows = this._rows;
      const src = frame.srcPiece;
      src.type = frame.srcOldType;
      src.power = frame.srcOldPower;
      src.x = x1;
      src.y = y1;
      src.canCastle = frame.srcOldCanCastle;
      rows[y1][x1] = src;
    }

    if (code === MOVE_TYPE_CODE.PROMOTION) {
      codes[sq2] = frame.dstOldCode;
      powers[sq2] = frame.dstOldPower;
      castles[sq2] = frame.dstOldCanCastle ? 1 : 0;
      if (!fast) {
        this._rows[y2][x2] = frame.dstPiece;
      }
      return;
    }
    if (code === MOVE_TYPE_CODE.CASTLE) {
      const sqR = frame.auxY1 * BOARD_WIDTH + frame.auxX1;
      codes[sqR] = 0;
      powers[sqR] = 0;
      castles[sqR] = 0;
      codes[sq2] = frame.dstOldCode;
      powers[sq2] = frame.dstOldPower;
      castles[sq2] = frame.dstOldCanCastle ? 1 : 0;
      if (!fast) {
        const rows = this._rows;
        const rook = frame.dstPiece;
        rows[frame.auxY1][frame.auxX1] = null;
        rook.power = frame.dstOldPower;
        rook.x = x2;
        rook.y = y2;
        rook.canCastle = frame.dstOldCanCastle;
        rows[y2][x2] = rook;
      }
      return;
    }
    if (code === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
      const sqEp = frame.auxY1 * BOARD_WIDTH + frame.auxX1;
      codes[sq2] = 0;
      powers[sq2] = 0;
      castles[sq2] = 0;
      codes[sqEp] = frame.auxOldCode;
      powers[sqEp] = frame.auxOldPower;
      castles[sqEp] = frame.auxOldCanCastle ? 1 : 0;
      if (!fast) {
        const rows = this._rows;
        const ep = frame.auxPiece;
        rows[y2][x2] = null;
        ep.power = frame.auxOldPower;
        ep.x = frame.auxX1;
        ep.y = frame.auxY1;
        ep.canCastle = frame.auxOldCanCastle;
        rows[frame.auxY1][frame.auxX1] = ep;
      }
      return;
    }
    // SACRIFICE, PROMOTION_ATTACK
    codes[sq2] = frame.dstOldCode;
    powers[sq2] = frame.dstOldPower;
    castles[sq2] = frame.dstOldCanCastle ? 1 : 0;
    if (!fast) {
      const dst = frame.dstPiece;
      dst.power = frame.dstOldPower;
      dst.x = x2;
      dst.y = y2;
      dst.canCastle = frame.dstOldCanCastle;
      this._rows[y2][x2] = dst;
    }
  }

  unmakeMove() {
    const code = this._undoStack[this._ply - 1].moveTypeCode;
    if (code === MOVE_TYPE_CODE.MOVE) {
      this.unmakeQuietMove();
      return;
    }
    if (code === MOVE_TYPE_CODE.ATTACK) {
      this.unmakeAttackMove();
      return;
    }
    this._unmakeSpecial();
  }
}
