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

const BOARD_HEIGHT = 8;
const BOARD_WIDTH = 5;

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
