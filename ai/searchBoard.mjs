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
      sideToMove: Side.WHITE,
      halfMoveClock: 0,
      hasRepRisk: false,
      isSearchRep: false,
      pushedHist: false,
      x1: 0,
      y1: 0,
      x2: 0,
      y2: 0,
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
    this.halfMoveClock = 0;
    this._hasRepRisk = false;
    this._rootRepH1 = 0;
    this._rootRepH2 = 0;
    this._isSearchRep = false;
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
          xorRawPieceAt(sq, slot.type, slot.side, slot.power, slot.canCastle);
          rootPieceCount++;
          if (slot.type === PieceType.PAWN) {
            const pIdx = (sq << 4) | (SIDE_HASH[slot.side] << 2);
            rootPawnH1 ^= PIECE_HI[pIdx];
            rootPawnH2 ^= PIECE_LO[pIdx];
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
    this.halfMoveClock = halfMoveClock;
    this._hasRepRisk = rootHasTwofold;
    this._rootRepH1 = rootRepH1;
    this._rootRepH2 = rootRepH2;
    this._isSearchRep = false;
    this._ply = 0;
    this._histLen = 0;
    return true;
  }

  _finishTurn(frame, movingSide, nextEp, nextStatus, resetHalfMove, promoPending) {
    const nextH1 = _hBuf[0] >>> 0;
    const nextH2 = _hBuf[1] >>> 0;
    this._h1 = nextH1;
    this._h2 = nextH2;
    this.enPassant = nextEp;

    if (nextStatus !== GameStatus.IN_PROGRESS || promoPending) {
      this.gameStatus = nextStatus;
      this._isSearchRep = false;
      return;
    }

    const nextSide = movingSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    const nextSideIdx = SIDE_HASH[nextSide];
    const repH1 = (nextH1 ^ SIDE_TO_MOVE_HI[nextSideIdx]) >>> 0;
    const repH2 = (nextH2 ^ SIDE_TO_MOVE_LO[nextSideIdx]) >>> 0;
    const hLen = this._histLen;
    const histH1 = this._histH1;
    const histH2 = this._histH2;

    if (resetHalfMove) {
      histH1[hLen] = repH1;
      histH2[hLen] = repH2;
      this._histCount[hLen] = 1;
      this._histLen = hLen + 1;
      frame.pushedHist = true;
      this.sideToMove = nextSide;
      this.halfMoveClock = 0;
      this._hasRepRisk = false;
      this._isSearchRep = false;
      this.gameStatus = GameStatus.IN_PROGRESS;
      return;
    }

    let prevCount = -1;
    let inSearchCycle = false;
    for (let i = hLen - 1; i >= 0; i--) {
      if (histH1[i] === repH1 && histH2[i] === repH2) {
        prevCount = this._histCount[i];
        inSearchCycle = true;
        break;
      }
    }
    if (prevCount < 0) {
      prevCount = this._lookupRootHistory(repH1, repH2);
    }
    if (!inSearchCycle && repH1 === this._rootRepH1 && repH2 === this._rootRepH2) {
      inSearchCycle = true;
    }

    const nextCount = prevCount + 1;
    histH1[hLen] = repH1;
    histH2[hLen] = repH2;
    this._histCount[hLen] = nextCount < 255 ? nextCount : 255;
    this._histLen = hLen + 1;
    frame.pushedHist = true;

    const nextHalfMove = this.halfMoveClock + 1;
    this.sideToMove = nextSide;
    this.halfMoveClock = nextHalfMove;
    this._hasRepRisk = nextCount >= 2 || this._hasRepRisk;
    this._isSearchRep = inSearchCycle;
    this.gameStatus = (nextCount >= 3 || nextHalfMove >= DRAW_HALFMOVE_LIMIT)
      ? GameStatus.DRAW
      : GameStatus.IN_PROGRESS;
  }

  makeQuietMove(x1, y1, x2, y2) {
    const ply = this._ply;
    const frame = this._undoStack[ply];
    this._ply = ply + 1;

    const oldH1 = this._h1;
    const oldH2 = this._h2;
    const oldEp = this.enPassant;
    const oldStatus = this.gameStatus;
    frame.moveTypeCode = MOVE_TYPE_CODE.MOVE;
    frame.h1 = oldH1;
    frame.h2 = oldH2;
    frame.enPassant = oldEp;
    frame.gameStatus = oldStatus;
    frame.sideToMove = this.sideToMove;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.pushedHist = false;
    frame.x1 = x1;
    frame.y1 = y1;
    frame.x2 = x2;
    frame.y2 = y2;

    const rows = this._rows;
    const src = rows[y1][x1];
    const srcType = src.type;
    const srcSide = src.side;
    const srcPower = src.power;
    const srcCanCastle = src.canCastle;
    frame.srcPiece = src;
    frame.srcOldCanCastle = srcCanCastle;

    _hBuf[0] = oldH1;
    _hBuf[1] = oldH2;
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    xorRawPieceAt(sq1, srcType, srcSide, srcPower, srcCanCastle);
    _hBuf[0] ^= EMPTY_HI[sq1] ^ EMPTY_HI[sq2];
    _hBuf[1] ^= EMPTY_LO[sq1] ^ EMPTY_LO[sq2];

    src.x = x2;
    src.y = y2;
    src.canCastle = false;
    rows[y1][x1] = null;
    rows[y2][x2] = src;
    const codes = this._codes;
    const powers = this._powers;
    codes[sq2] = codes[sq1];
    powers[sq2] = powers[sq1];
    codes[sq1] = 0;
    powers[sq1] = 0;
    xorRawPieceAt(sq2, srcType, srcSide, srcPower, false);

    let nextEp = null;
    let resetHalfMove = false;
    if (srcType === PieceType.PAWN) {
      resetHalfMove = true;
      if (y1 - y2 === 2 || y2 - y1 === 2) {
        nextEp = src;
        xorEnPassant(nextEp);
      }
    }

    this._finishTurn(frame, srcSide, nextEp, oldStatus, resetHalfMove, false);
  }

  unmakeQuietMove() {
    const frame = this._undoStack[--this._ply];
    if (frame.pushedHist) {
      this._histLen--;
    }
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.sideToMove = frame.sideToMove;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const rows = this._rows;
    const x1 = frame.x1;
    const y1 = frame.y1;
    const x2 = frame.x2;
    const y2 = frame.y2;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const src = frame.srcPiece;
    src.x = x1;
    src.y = y1;
    src.canCastle = frame.srcOldCanCastle;
    rows[y1][x1] = src;
    rows[y2][x2] = null;
    const codes = this._codes;
    const powers = this._powers;
    codes[sq1] = codes[sq2];
    powers[sq1] = powers[sq2];
    codes[sq2] = 0;
    powers[sq2] = 0;
  }

  makeAttackMove(x1, y1, x2, y2, attackerWins) {
    const ply = this._ply;
    const frame = this._undoStack[ply];
    this._ply = ply + 1;

    const oldH1 = this._h1;
    const oldH2 = this._h2;
    const oldEp = this.enPassant;
    const oldStatus = this.gameStatus;
    frame.moveTypeCode = MOVE_TYPE_CODE.ATTACK;
    frame.h1 = oldH1;
    frame.h2 = oldH2;
    frame.enPassant = oldEp;
    frame.gameStatus = oldStatus;
    frame.sideToMove = this.sideToMove;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.pushedHist = false;
    frame.x1 = x1;
    frame.y1 = y1;
    frame.x2 = x2;
    frame.y2 = y2;

    const rows = this._rows;
    const src = rows[y1][x1];
    const dst = rows[y2][x2];
    const srcType = src.type;
    const srcSide = src.side;
    const srcPower = src.power;
    const srcCanCastle = src.canCastle;
    const dstType = dst.type;
    const dstSide = dst.side;
    const dstPower = dst.power;
    const dstCanCastle = dst.canCastle;
    frame.srcPiece = src;
    frame.srcOldPower = srcPower;
    frame.srcOldCanCastle = srcCanCastle;
    frame.dstPiece = dst;
    frame.dstOldPower = dstPower;
    frame.dstOldCanCastle = dstCanCastle;

    _hBuf[0] = oldH1;
    _hBuf[1] = oldH2;
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.dstOldCode = codes[sq2];
    xorRawPieceAt(sq1, srcType, srcSide, srcPower, srcCanCastle);
    _hBuf[0] ^= EMPTY_HI[sq1];
    _hBuf[1] ^= EMPTY_LO[sq1];
    xorRawPieceAt(sq2, dstType, dstSide, dstPower, dstCanCastle);
    rows[y1][x1] = null;
    codes[sq1] = 0;
    powers[sq1] = 0;

    let nextStatus = oldStatus;
    if (attackerWins) {
      const newPower = srcPower - 1;
      src.power = newPower;
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y2][x2] = src;
      codes[sq2] = frame.srcOldCode;
      powers[sq2] = newPower;
      xorRawPieceAt(sq2, srcType, srcSide, newPower, false);
      if (dstType === PieceType.KING) {
        nextStatus = srcSide === Side.WHITE ? GameStatus.WHITE_WON : GameStatus.BLACK_WON;
      }
    } else {
      const newPower = dstPower - 1;
      dst.power = newPower;
      dst.canCastle = false;
      powers[sq2] = newPower;
      xorRawPieceAt(sq2, dstType, dstSide, newPower, false);
      if (srcType === PieceType.KING) {
        nextStatus = dstSide === Side.BLACK ? GameStatus.BLACK_WON : GameStatus.WHITE_WON;
      }
    }

    this._finishTurn(frame, srcSide, null, nextStatus, true, false);
  }

  unmakeAttackMove() {
    const frame = this._undoStack[--this._ply];
    if (frame.pushedHist) {
      this._histLen--;
    }
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.sideToMove = frame.sideToMove;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const rows = this._rows;
    const x1 = frame.x1;
    const y1 = frame.y1;
    const x2 = frame.x2;
    const y2 = frame.y2;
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
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const codes = this._codes;
    const powers = this._powers;
    codes[sq1] = frame.srcOldCode;
    powers[sq1] = frame.srcOldPower;
    codes[sq2] = frame.dstOldCode;
    powers[sq2] = frame.dstOldPower;
  }

  _makeCastle(frame, src, x1, y1, x2, y2, oldEp, oldStatus) {
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const rows = this._rows;
    const rook = rows[y2][x2];
    const rookX = (x1 < x2 ? x1 : x2) + 1;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const sqR = y2 * BOARD_WIDTH + rookX;
    frame.dstPiece = rook;
    frame.dstOldPower = rook.power;
    frame.dstOldCanCastle = rook.canCastle;
    frame.auxX1 = rookX;
    frame.auxY1 = y2;

    xorRawPieceAt(sq1, src.type, src.side, src.power, src.canCastle);
    _hBuf[0] ^= EMPTY_HI[sq1] ^ EMPTY_HI[sqR];
    _hBuf[1] ^= EMPTY_LO[sq1] ^ EMPTY_LO[sqR];
    xorRawPieceAt(sq2, rook.type, rook.side, rook.power, rook.canCastle);

    src.x = x2;
    src.y = y2;
    src.canCastle = false;
    rook.x = rookX;
    rook.y = y2;
    rook.canCastle = false;
    rows[y1][x1] = null;
    rows[y2][x2] = src;
    rows[y2][rookX] = rook;
    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.dstOldCode = codes[sq2];
    codes[sq2] = frame.srcOldCode;
    powers[sq2] = src.power;
    codes[sqR] = frame.dstOldCode;
    powers[sqR] = rook.power;
    codes[sq1] = 0;
    powers[sq1] = 0;

    xorRawPieceAt(sq2, src.type, src.side, src.power, false);
    xorRawPieceAt(sqR, rook.type, rook.side, rook.power, false);
    this._finishTurn(frame, src.side, null, oldStatus, false, false);
  }

  _makeSacrifice(frame, src, x1, y1, x2, y2, oldEp, oldStatus) {
    const rows = this._rows;
    const dst = rows[y2][x2];
    if (dst.type === PieceType.KING) {
      frame.moveTypeCode = -1;
      return;
    }
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    frame.dstPiece = dst;
    frame.dstOldPower = dst.power;
    frame.dstOldCanCastle = dst.canCastle;
    const newPower = computeSacrificePower(src.power, dst.power);
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;

    xorRawPieceAt(sq1, src.type, src.side, src.power, src.canCastle);
    _hBuf[0] ^= EMPTY_HI[sq1];
    _hBuf[1] ^= EMPTY_LO[sq1];
    xorRawPieceAt(sq2, dst.type, dst.side, dst.power, dst.canCastle);

    src.power = newPower;
    src.x = x2;
    src.y = y2;
    src.canCastle = false;
    rows[y1][x1] = null;
    rows[y2][x2] = src;
    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.dstOldCode = codes[sq2];
    codes[sq2] = frame.srcOldCode;
    powers[sq2] = newPower;
    codes[sq1] = 0;
    powers[sq1] = 0;
    xorRawPieceAt(sq2, src.type, src.side, newPower, false);
    this._finishTurn(frame, src.side, null, oldStatus, true, false);
  }

  _makeEnPassant(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome) {
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const rows = this._rows;
    const ep = oldEp;
    const ex = ep.x;
    const ey = ep.y;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const sqEp = ey * BOARD_WIDTH + ex;
    frame.auxPiece = ep;
    frame.auxX1 = ex;
    frame.auxY1 = ey;
    frame.auxOldPower = ep.power;
    frame.auxOldCanCastle = ep.canCastle;
    const attackerWins = resolveAttackerWins(src, ep, predefinedOutcome);

    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.auxOldCode = codes[sqEp];
    xorRawPieceAt(sq1, src.type, src.side, src.power, src.canCastle);
    _hBuf[0] ^= EMPTY_HI[sq1];
    _hBuf[1] ^= EMPTY_LO[sq1];
    rows[y1][x1] = null;
    codes[sq1] = 0;
    powers[sq1] = 0;

    if (attackerWins) {
      xorRawPieceAt(sqEp, ep.type, ep.side, ep.power, ep.canCastle);
      _hBuf[0] ^= EMPTY_HI[sqEp] ^ EMPTY_HI[sq2];
      _hBuf[1] ^= EMPTY_LO[sqEp] ^ EMPTY_LO[sq2];
      rows[ey][ex] = null;
      codes[sqEp] = 0;
      powers[sqEp] = 0;

      src.power -= 1;
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y2][x2] = src;
      codes[sq2] = frame.srcOldCode;
      powers[sq2] = src.power;
      xorRawPieceAt(sq2, src.type, src.side, src.power, false);
    } else {
      xorRawPieceAt(sqEp, ep.type, ep.side, ep.power, ep.canCastle);
      ep.power -= 1;
      ep.canCastle = false;
      powers[sqEp] = ep.power;
      xorRawPieceAt(sqEp, ep.type, ep.side, ep.power, false);
    }
    this._finishTurn(frame, src.side, null, oldStatus, true, false);
  }

  _makePromotion(ply, frame, src, x1, y1, x2, y2, oldEp, oldStatus, promoType) {
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const rows = this._rows;
    let nextEp = null;
    if (src.type === PieceType.PAWN && (y1 - y2 === 2 || y2 - y1 === 2)) {
      const epObj = this._epPool[ply];
      epObj.type = src.type;
      epObj.side = src.side;
      epObj.power = src.power;
      epObj.x = x2;
      epObj.y = y2;
      epObj.canCastle = false;
      nextEp = epObj;
    }

    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const dst = rows[y2][x2];
    frame.dstPiece = dst;
    xorRawPieceAt(sq1, src.type, src.side, src.power, src.canCastle);
    _hBuf[0] ^= EMPTY_HI[sq1];
    _hBuf[1] ^= EMPTY_LO[sq1];
    if (dst !== null) {
      xorRawPieceAt(sq2, dst.type, dst.side, dst.power, dst.canCastle);
    } else {
      _hBuf[0] ^= EMPTY_HI[sq2];
      _hBuf[1] ^= EMPTY_LO[sq2];
    }

    let promoPending = false;
    if (promoType !== null) {
      src.type = promoType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
      src.power = 0;
    } else {
      promoPending = true;
    }
    src.x = x2;
    src.y = y2;
    src.canCastle = false;
    rows[y1][x1] = null;
    rows[y2][x2] = src;
    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.dstOldCode = dst !== null ? codes[sq2] : 0;
    frame.dstOldPower = dst !== null ? powers[sq2] : 0;
    codes[sq2] = encodeEvalCode(src.type, src.side);
    powers[sq2] = src.power;
    codes[sq1] = 0;
    powers[sq1] = 0;
    xorRawPieceAt(sq2, src.type, src.side, src.power, false);
    if (nextEp !== null) {
      xorEnPassant(nextEp);
    }
    this._finishTurn(frame, src.side, nextEp, oldStatus, true, promoPending);
  }

  _makePromotionAttack(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, promoType) {
    if (oldEp !== null) {
      xorEnPassant(oldEp);
    }
    const rows = this._rows;
    const dst = rows[y2][x2];
    frame.dstPiece = dst;
    frame.dstOldPower = dst.power;
    frame.dstOldCanCastle = dst.canCastle;
    const attackerWins = resolveAttackerWins(src, dst, predefinedOutcome);
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;

    const codes = this._codes;
    const powers = this._powers;
    frame.srcOldCode = codes[sq1];
    frame.dstOldCode = codes[sq2];
    xorRawPieceAt(sq1, src.type, src.side, src.power, src.canCastle);
    _hBuf[0] ^= EMPTY_HI[sq1];
    _hBuf[1] ^= EMPTY_LO[sq1];
    xorRawPieceAt(sq2, dst.type, dst.side, dst.power, dst.canCastle);
    rows[y1][x1] = null;
    codes[sq1] = 0;
    powers[sq1] = 0;

    let nextStatus = oldStatus;
    let promoPending = false;
    if (attackerWins || dst.type === PieceType.PAWN) {
      if (attackerWins && dst.type === PieceType.KING) {
        nextStatus = src.side === Side.WHITE ? GameStatus.WHITE_WON : GameStatus.BLACK_WON;
      }
      if (promoType !== null) {
        src.type = promoType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
        src.power = 0;
      } else {
        promoPending = true;
      }
      src.x = x2;
      src.y = y2;
      src.canCastle = false;
      rows[y2][x2] = src;
      codes[sq2] = encodeEvalCode(src.type, src.side);
      powers[sq2] = src.power;
      xorRawPieceAt(sq2, src.type, src.side, src.power, false);
    } else {
      dst.power -= 1;
      dst.canCastle = false;
      powers[sq2] = dst.power;
      xorRawPieceAt(sq2, dst.type, dst.side, dst.power, false);
    }
    this._finishTurn(frame, src.side, null, nextStatus, true, promoPending);
  }

  makeMoveCoords(
    x1, y1, x2, y2, typeCode, predefinedOutcome = EngineOutcome.NONE, promoType = null
  ) {
    if (typeCode === MOVE_TYPE_CODE.MOVE) {
      this.makeQuietMove(x1, y1, x2, y2);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.ATTACK) {
      const rows = this._rows;
      const attackerWins = resolveAttackerWins(rows[y1][x1], rows[y2][x2], predefinedOutcome);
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
    frame.sideToMove = this.sideToMove;
    frame.halfMoveClock = this.halfMoveClock;
    frame.hasRepRisk = this._hasRepRisk;
    frame.isSearchRep = this._isSearchRep;
    frame.pushedHist = false;
    frame.x1 = x1;
    frame.y1 = y1;
    frame.x2 = x2;
    frame.y2 = y2;
    const src = this._rows[y1][x1];
    frame.srcPiece = src;
    frame.srcOldType = src.type;
    frame.srcOldPower = src.power;
    frame.srcOldCanCastle = src.canCastle;
    frame.dstPiece = null;
    frame.auxPiece = null;
    _hBuf[0] = oldH1;
    _hBuf[1] = oldH2;

    if (typeCode === MOVE_TYPE_CODE.CASTLE) {
      this._makeCastle(frame, src, x1, y1, x2, y2, oldEp, oldStatus);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.SACRIFICE) {
      this._makeSacrifice(frame, src, x1, y1, x2, y2, oldEp, oldStatus);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
      this._makeEnPassant(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.PROMOTION) {
      this._makePromotion(ply, frame, src, x1, y1, x2, y2, oldEp, oldStatus, promoType);
      return;
    }
    if (typeCode === MOVE_TYPE_CODE.PROMOTION_ATTACK) {
      this._makePromotionAttack(frame, src, x1, y1, x2, y2, oldEp, oldStatus, predefinedOutcome, promoType);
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
    this._h1 = frame.h1;
    this._h2 = frame.h2;
    this.enPassant = frame.enPassant;
    this.gameStatus = frame.gameStatus;
    this.sideToMove = frame.sideToMove;
    this.halfMoveClock = frame.halfMoveClock;
    this._hasRepRisk = frame.hasRepRisk;
    this._isSearchRep = frame.isSearchRep;

    const rows = this._rows;
    const codes = this._codes;
    const powers = this._powers;
    const x1 = frame.x1;
    const y1 = frame.y1;
    const x2 = frame.x2;
    const y2 = frame.y2;
    const sq1 = y1 * BOARD_WIDTH + x1;
    const sq2 = y2 * BOARD_WIDTH + x2;
    const src = frame.srcPiece;
    src.type = frame.srcOldType;
    src.power = frame.srcOldPower;
    src.x = x1;
    src.y = y1;
    src.canCastle = frame.srcOldCanCastle;
    rows[y1][x1] = src;
    codes[sq1] = frame.srcOldCode;
    powers[sq1] = frame.srcOldPower;

    if (code === MOVE_TYPE_CODE.PROMOTION) {
      rows[y2][x2] = frame.dstPiece;
      codes[sq2] = frame.dstOldCode;
      powers[sq2] = frame.dstOldPower;
      return;
    }
    if (code === MOVE_TYPE_CODE.CASTLE) {
      const rook = frame.dstPiece;
      const sqR = frame.auxY1 * BOARD_WIDTH + frame.auxX1;
      rows[frame.auxY1][frame.auxX1] = null;
      codes[sqR] = 0;
      powers[sqR] = 0;
      rook.power = frame.dstOldPower;
      rook.x = x2;
      rook.y = y2;
      rook.canCastle = frame.dstOldCanCastle;
      rows[y2][x2] = rook;
      codes[sq2] = frame.dstOldCode;
      powers[sq2] = frame.dstOldPower;
      return;
    }
    if (code === MOVE_TYPE_CODE.EN_PASSANT_ATTACK) {
      const ep = frame.auxPiece;
      const sqEp = frame.auxY1 * BOARD_WIDTH + frame.auxX1;
      rows[y2][x2] = null;
      codes[sq2] = 0;
      powers[sq2] = 0;
      ep.power = frame.auxOldPower;
      ep.x = frame.auxX1;
      ep.y = frame.auxY1;
      ep.canCastle = frame.auxOldCanCastle;
      rows[frame.auxY1][frame.auxX1] = ep;
      codes[sqEp] = frame.auxOldCode;
      powers[sqEp] = frame.auxOldPower;
      return;
    }
    // SACRIFICE, PROMOTION_ATTACK
    const dst = frame.dstPiece;
    dst.power = frame.dstOldPower;
    dst.x = x2;
    dst.y = y2;
    dst.canCastle = frame.dstOldCanCastle;
    rows[y2][x2] = dst;
    codes[sq2] = frame.dstOldCode;
    powers[sq2] = frame.dstOldPower;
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
