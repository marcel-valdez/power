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

const BOARD_HEIGHT = 8;
const BOARD_WIDTH = 5;

const TYPE_CHAR = {
  [PieceType.PAWN]: 'P',
  [PieceType.KNIGHT]: 'N',
  [PieceType.ROOK]: 'R',
  [PieceType.KING]: 'K'
};

const VALID_SIDE = {
  [Side.WHITE]: true,
  [Side.BLACK]: true
};

const sideChar = (side) => (side === Side.WHITE ? 'W' : 'B');

const encodePieceKey = (piece) => {
  if (piece === null) {
    return '.';
  }
  return TYPE_CHAR[piece.type] +
    sideChar(piece.side) +
    piece.power +
    (piece.canCastle ? '1' : '0');
};

const encodeRowKey = (row) => (
  encodePieceKey(row[0]) + ',' +
  encodePieceKey(row[1]) + ',' +
  encodePieceKey(row[2]) + ',' +
  encodePieceKey(row[3]) + ',' +
  encodePieceKey(row[4])
);

const encodeEnPassantKey = (enPassant) => {
  if (enPassant === null) {
    return '-';
  }
  return enPassant.x + ',' + enPassant.y + ',' + sideChar(enPassant.side);
};

const composePositionKey = (rowKeys, enPassant, sideToMove) => (
  rowKeys[0] + '|' +
  rowKeys[1] + '|' +
  rowKeys[2] + '|' +
  rowKeys[3] + '|' +
  rowKeys[4] + '|' +
  rowKeys[5] + '|' +
  rowKeys[6] + '|' +
  rowKeys[7] + '|' +
  encodeEnPassantKey(enPassant) + '|' +
  sideChar(sideToMove)
);

const isValidPieceTuple = (cell) => (
  Array.isArray(cell) &&
  cell.length === 4 &&
  Object.prototype.hasOwnProperty.call(TYPE_CHAR, cell[0]) &&
  Object.prototype.hasOwnProperty.call(VALID_SIDE, cell[1]) &&
  typeof cell[2] === 'number'
);

const convertCorePositionKey = (rawKey) => {
  let parsed;
  try {
    parsed = JSON.parse(rawKey);
  } catch (e) {
    return null;
  }

  if (parsed === null || typeof parsed !== 'object') {
    return null;
  }

  const { s, e, t } = parsed;
  if (!Array.isArray(s) || s.length !== BOARD_HEIGHT) {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(VALID_SIDE, t)) {
    return null;
  }
  if (e !== null) {
    if (!Array.isArray(e) || e.length !== 3 ||
        typeof e[0] !== 'number' || typeof e[1] !== 'number' ||
        !Object.prototype.hasOwnProperty.call(VALID_SIDE, e[2])) {
      return null;
    }
  }

  const rowKeys = new Array(BOARD_HEIGHT);
  for (let y = 0; y < BOARD_HEIGHT; y++) {
    const row = s[y];
    if (!Array.isArray(row) || row.length !== BOARD_WIDTH) {
      return null;
    }
    let rk = '';
    for (let x = 0; x < BOARD_WIDTH; x++) {
      if (x > 0) {
        rk += ',';
      }
      const cell = row[x];
      if (cell === null) {
        rk += '.';
      } else if (isValidPieceTuple(cell)) {
        rk += TYPE_CHAR[cell[0]] +
          sideChar(cell[1]) +
          cell[2] +
          (cell[3] ? '1' : '0');
      } else {
        return null;
      }
    }
    rowKeys[y] = rk;
  }

  const ep = e === null ? null : { x: e[0], y: e[1], side: e[2] };
  return composePositionKey(rowKeys, ep, t);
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

const cloneRowsAndKeysFor = (rows, rowKeys, y1, y2, y3 = -1) => {
  const nextRows = rows.slice();
  const nextRowKeys = rowKeys.slice();
  nextRows[y1] = nextRows[y1].slice();
  if (y2 !== y1) {
    nextRows[y2] = nextRows[y2].slice();
  }
  if (y3 >= 0 && y3 !== y1 && y3 !== y2) {
    nextRows[y3] = nextRows[y3].slice();
  }
  return { nextRows, nextRowKeys };
};

const updateRowKeysFor = (nextRows, nextRowKeys, y1, y2, y3 = -1) => {
  nextRowKeys[y1] = encodeRowKey(nextRows[y1]);
  if (y2 !== y1) {
    nextRowKeys[y2] = encodeRowKey(nextRows[y2]);
  }
  if (y3 >= 0 && y3 !== y1 && y3 !== y2) {
    nextRowKeys[y3] = encodeRowKey(nextRows[y3]);
  }
};

export class SearchBoard {
  constructor(
    rows,
    rowKeys,
    enPassant,
    gameStatus,
    sideToMove,
    halfMoveClock,
    rootHistory,
    historyNode,
    promotion = null
  ) {
    this._rows = rows;
    this._rowKeys = rowKeys;
    this.enPassant = enPassant;
    this.gameStatus = gameStatus;
    this.sideToMove = sideToMove;
    this.halfMoveClock = halfMoveClock;
    this._rootHistory = rootHistory;
    this._historyNode = historyNode;
    this._promotion = promotion;
  }

  get pendingPromotion() {
    return this._promotion !== null;
  }

  get positionHistory() {
    const history = {};
    for (const [key, count] of this._rootHistory.entries()) {
      history[key] = count;
    }
    const chain = [];
    let node = this._historyNode;
    while (node !== null) {
      chain.push(node);
      node = node.prev;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      history[chain[i].key] = chain[i].count;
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

  _lookupCount(key) {
    let node = this._historyNode;
    while (node !== null) {
      if (node.key === key) {
        return node.count;
      }
      node = node.prev;
    }
    return this._rootHistory.get(key) || 0;
  }

  _completeTurn(nextRows, nextRowKeys, enPassant, gameStatus, promotion, movingSide, resetHalfMoveClock) {
    if (gameStatus !== GameStatus.IN_PROGRESS || promotion !== null) {
      return new SearchBoard(
        nextRows,
        nextRowKeys,
        enPassant,
        gameStatus,
        this.sideToMove,
        this.halfMoveClock,
        this._rootHistory,
        this._historyNode,
        promotion
      );
    }

    const nextSide = movingSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    const key = composePositionKey(nextRowKeys, enPassant, nextSide);
    const nextCount = this._lookupCount(key) + 1;
    const nextHistoryNode = { key, count: nextCount, prev: this._historyNode };
    const nextHalfMoveClock = resetHalfMoveClock ? 0 : this.halfMoveClock + 1;
    const nextGameStatus = (nextCount >= 3 || nextHalfMoveClock >= DRAW_HALFMOVE_LIMIT)
      ? GameStatus.DRAW
      : GameStatus.IN_PROGRESS;

    return new SearchBoard(
      nextRows,
      nextRowKeys,
      enPassant,
      nextGameStatus,
      nextSide,
      nextHalfMoveClock,
      this._rootHistory,
      nextHistoryNode,
      null
    );
  }

  setPromotion(pieceType = PieceType.ROOK) {
    const promo = this._promotion;
    const x = promo.x;
    const y = promo.y;
    const promotionSide = promo.side;
    const promotedType = pieceType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
    const promotedPiece = new SearchPiece(promotedType, promotionSide, 0, x, y, false);

    const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y, y);
    nextRows[y][x] = promotedPiece;
    updateRowKeysFor(nextRows, nextRowKeys, y, y);

    return this._completeTurn(
      nextRows,
      nextRowKeys,
      this.enPassant,
      this.gameStatus,
      null,
      promotionSide,
      true
    );
  }

  _applyPromotionOutcome(srcPiece, x1, y1, x2, y2, enPassant, nextStatus, promotionType) {
    const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
    nextRows[y1][x1] = null;
    if (promotionType !== null) {
      const promotedType = promotionType === PieceType.ROOK ? PieceType.ROOK : PieceType.KNIGHT;
      nextRows[y2][x2] = new SearchPiece(promotedType, srcPiece.side, 0, x2, y2, false);
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);
      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
    nextRows[y2][x2] = movedPawn;
    updateRowKeysFor(nextRows, nextRowKeys, y1, y2);
    return this._completeTurn(
      nextRows,
      nextRowKeys,
      enPassant,
      nextStatus,
      movedPawn,
      srcPiece.side,
      true
    );
  }

  applyAction(action, predefinedOutcome = EngineOutcome.NONE, promotionType = null) {
    const { src, dst, type } = action;
    const x1 = src[0];
    const y1 = src[1];
    const x2 = dst[0];
    const y2 = dst[1];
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
      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
      nextRows[y1][x1] = null;
      nextRows[y2][x2] = movedPiece;
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);

      const enPassant =
        srcPiece.type === PieceType.PAWN && Math.abs(y1 - y2) === 2
          ? movedPiece
          : null;
      const resetsHalfMove = srcPiece.type === PieceType.PAWN;
      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
      nextRows[y1][x1] = null;
      nextRows[y2][x2] = movedKing;
      nextRows[y2][rookX] = movedRook;
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);

      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
      nextRows[y1][x1] = null;

      let nextStatus = this.gameStatus;
      if (attackerWins) {
        nextRows[y2][x2] = new SearchPiece(
          srcPiece.type,
          srcPiece.side,
          srcPiece.power - 1,
          x2,
          y2,
          false
        );
        if (defender.type === PieceType.KING) {
          nextStatus = srcPiece.side === Side.WHITE
            ? GameStatus.WHITE_WON
            : GameStatus.BLACK_WON;
        }
      } else {
        nextRows[y2][x2] = new SearchPiece(
          defender.type,
          defender.side,
          defender.power - 1,
          x2,
          y2,
          false
        );
        if (srcPiece.type === PieceType.KING) {
          nextStatus = defender.side === Side.BLACK
            ? GameStatus.BLACK_WON
            : GameStatus.WHITE_WON;
        }
      }
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);

      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
      nextRows[y1][x1] = null;
      nextRows[y2][x2] = sacrificedOnto;
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);

      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(
        this._rows,
        this._rowKeys,
        y1,
        y2,
        ep.y
      );
      nextRows[y1][x1] = null;
      if (attackerWins) {
        nextRows[ep.y][ep.x] = null;
        nextRows[y2][x2] = new SearchPiece(
          srcPiece.type,
          srcPiece.side,
          srcPiece.power - 1,
          x2,
          y2,
          false
        );
      } else {
        nextRows[ep.y][ep.x] = new SearchPiece(
          ep.type,
          ep.side,
          ep.power - 1,
          ep.x,
          ep.y,
          false
        );
      }
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2, ep.y);

      return this._completeTurn(
        nextRows,
        nextRowKeys,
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

      const { nextRows, nextRowKeys } = cloneRowsAndKeysFor(this._rows, this._rowKeys, y1, y2);
      nextRows[y1][x1] = null;
      nextRows[y2][x2] = new SearchPiece(
        defender.type,
        defender.side,
        defender.power - 1,
        x2,
        y2,
        false
      );
      updateRowKeysFor(nextRows, nextRowKeys, y1, y2);
      return this._completeTurn(
        nextRows,
        nextRowKeys,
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
  if (!Object.prototype.hasOwnProperty.call(TYPE_CHAR, piece.type) ||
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
  const rowKeys = new Array(BOARD_HEIGHT);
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
    rowKeys[y] = encodeRowKey(row);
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

  const rootHistory = new Map();
  const rawHistory = board.positionHistory;
  if (rawHistory !== null && rawHistory !== undefined && typeof rawHistory === 'object') {
    const keys = Object.keys(rawHistory);
    for (let i = 0; i < keys.length; i++) {
      const rawKey = keys[i];
      const count = rawHistory[rawKey];
      const compactKey = convertCorePositionKey(rawKey);
      if (compactKey === null || typeof count !== 'number' || !Number.isFinite(count)) {
        return null;
      }
      rootHistory.set(compactKey, (rootHistory.get(compactKey) || 0) + count);
    }
  }

  return new SearchBoard(
    rows,
    rowKeys,
    enPassant,
    gameStatus,
    sideToMove,
    halfMoveClock,
    rootHistory,
    null,
    null
  );
};
