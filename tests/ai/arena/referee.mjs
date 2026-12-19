// jshint esversion: 8

import { EngineProcess, FORFEIT_REASONS } from './engineProcess.mjs';
import { Board, DRAW_HALFMOVE_LIMIT } from '../../../core/board.mjs';
import { GameStatus, PieceType, Side } from '../../../core/power.common.mjs';
import utils from '../../../core/utils.mjs';

const PIECE_TYPE_CODES = Object.freeze({
  [PieceType.PAWN]: 'P',
  [PieceType.KNIGHT]: 'N',
  [PieceType.ROOK]: 'R',
  [PieceType.KING]: 'K',
});

/**
 * Produces a canonical string key capturing full board state and side to move.
 */
function canonicalBoardKey(board, sideToMove) {
  const enPassant = board.enPassant
    ? `${board.enPassant.x},${board.enPassant.y},${board.enPassant.side}`
    : '-';

  const rows = board.getRows().map((row) =>
    row
      .map((piece) => {
        if (!piece) {
          return '.';
        }
        const typeCode = PIECE_TYPE_CODES[piece.type] ?? piece.type;
        const castleFlag = piece.canCastle ? 'c' : '';
        return `${typeCode}${piece.side[0]}${piece.power}${castleFlag}`;
      })
      .join(',')
  );

  return `${sideToMove}|${enPassant}|${rows.join('/')}`;
}

function createEngineStats() {
  return {
    moves: 0,
    wallMsList: [],
    cpuTotalMsList: [],
    peakRssBytes: 0,
    peakHeapUsedBytes: 0,
    totalCacheHits: 0,
  };
}

function recordMoveStats(stats, res) {
  stats.moves += 1;
  if (typeof res.wallMs === 'number' && Number.isFinite(res.wallMs)) {
    stats.wallMsList.push(res.wallMs);
  }
  if (typeof res.cpuTotalMs === 'number' && Number.isFinite(res.cpuTotalMs)) {
    stats.cpuTotalMsList.push(res.cpuTotalMs);
  }
  if (typeof res.peakRssBytes === 'number' && Number.isFinite(res.peakRssBytes)) {
    stats.peakRssBytes = Math.max(stats.peakRssBytes, res.peakRssBytes);
  }
  if (typeof res.peakHeapUsedBytes === 'number' && Number.isFinite(res.peakHeapUsedBytes)) {
    stats.peakHeapUsedBytes = Math.max(stats.peakHeapUsedBytes, res.peakHeapUsedBytes);
  }
  if (typeof res.cacheHits === 'number' && Number.isFinite(res.cacheHits)) {
    stats.totalCacheHits += res.cacheHits;
  }
}

function isValidCoordinatePair(coord) {
  return (
    Array.isArray(coord) &&
    coord.length === 2 &&
    Number.isInteger(coord[0]) &&
    Number.isInteger(coord[1])
  );
}

function makeMoveQuietly(board, src, dst) {
  // core/board.mjs and piece validators emit utils.warn/info on illegal moves;
  // silence them transiently without altering global logging configuration.
  const origWarn = utils.warn;
  const origInfo = utils.info;
  utils.warn = () => {};
  utils.info = () => {};
  try {
    return board.makeMove(src, dst);
  } finally {
    utils.warn = origWarn;
    utils.info = origInfo;
  }
}

function applyValidatedMove(board, action, sideToMove) {
  if (action === null || action === undefined) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.NULL_ACTION };
  }
  if (
    typeof action !== 'object' ||
    !isValidCoordinatePair(action.src) ||
    !isValidCoordinatePair(action.dst)
  ) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
  }

  const [sx, sy] = action.src;
  const [dx, dy] = action.dst;
  if (
    !board.isWithinBoundaries(sx, sy) ||
    !board.isWithinBoundaries(dx, dy) ||
    (sx === dx && sy === dy)
  ) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
  }

  const srcPiece = board.getPieceAt(sx, sy);
  if (!srcPiece || srcPiece.side !== sideToMove) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
  }

  let nextBoard;
  try {
    nextBoard = makeMoveQuietly(board, action.src, action.dst);
  } catch (_) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
  }

  if (!nextBoard || nextBoard === board) {
    return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
  }

  if (nextBoard.pendingPromotion) {
    const requested = action.promotion;
    let promotionType;
    if (requested === null || requested === undefined) {
      promotionType = PieceType.ROOK;
    } else if (requested === PieceType.ROOK || requested === PieceType.KNIGHT) {
      promotionType = requested;
    } else {
      return { ok: false, forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE };
    }
    nextBoard = nextBoard.setPromotion(promotionType);
  }

  return { ok: true, nextBoard };
}

function resolveInitialBoard(initialBoard) {
  if (!initialBoard) {
    return new Board();
  }
  if (typeof initialBoard.getRows === 'function') {
    return initialBoard;
  }
  return Board.fromJson(initialBoard);
}

function oppositeSide(side) {
  return side === Side.WHITE ? Side.BLACK : Side.WHITE;
}

function winnerFromGameStatus(gameStatus, candidateSide) {
  const winningSide = gameStatus === GameStatus.WHITE_WON ? Side.WHITE : Side.BLACK;
  return winningSide === candidateSide ? 'CANDIDATE' : 'BASELINE';
}

function winnerToCandidatePoints(winner) {
  if (winner === 'CANDIDATE') return 1;
  if (winner === 'DRAW') return 0.5;
  return 0;
}

async function safeStop(proc) {
  if (proc && typeof proc.stop === 'function') {
    await proc.stop();
  }
}

/**
 * Runs a single two-process game under a neutral Board referee.
 */
async function playGame({
  gameId,
  pairId,
  candidateSide,
  baselineRoot,
  candidateRoot,
  maxDepth = 3,
  timeLimitMillis = 30000,
  moveTimeoutMs = 35000,
  maxHeapMb = 512,
  maxPlies = 200,
  repetitionLimit = 3,
  initialBoard = null,
  createProcess = (opts) => new EngineProcess(opts),
}) {
  if (candidateSide !== Side.WHITE && candidateSide !== Side.BLACK) {
    throw new Error(`Invalid candidateSide: ${candidateSide}`);
  }

  const baselineSide = oppositeSide(candidateSide);
  const candidateStats = createEngineStats();
  const baselineStats = createEngineStats();

  const buildResult = ({
    winner,
    terminationReason,
    plies,
    candidateForfeitReason = null,
    baselineForfeitReason = null,
  }) => ({
    gameId,
    pairId,
    candidateSide,
    winner,
    terminationReason,
    plies,
    candidateForfeitReason,
    baselineForfeitReason,
    candidateStats,
    baselineStats,
  });

  let board = resolveInitialBoard(initialBoard);
  if (board.gameStatus === GameStatus.WHITE_WON || board.gameStatus === GameStatus.BLACK_WON) {
    return buildResult({
      winner: winnerFromGameStatus(board.gameStatus, candidateSide),
      terminationReason: board.gameStatus,
      plies: 0,
    });
  }

  const candidateProc = createProcess({
    repoRoot: candidateRoot,
    side: candidateSide,
    maxDepth,
    timeLimitMillis,
    initTimeoutMs: moveTimeoutMs,
    maxHeapMb,
  });
  const baselineProc = createProcess({
    repoRoot: baselineRoot,
    side: baselineSide,
    maxDepth,
    timeLimitMillis,
    initTimeoutMs: moveTimeoutMs,
    maxHeapMb,
  });

  try {
    await candidateProc.start();
    await baselineProc.start();

    let sideToMove = Side.WHITE;
    let plies = 0;
    const positionCounts = new Map();
    positionCounts.set(canonicalBoardKey(board, sideToMove), 1);

    while (plies < maxPlies) {
      const isCandidateTurn = sideToMove === candidateSide;
      const activeProc = isCandidateTurn ? candidateProc : baselineProc;
      const activeStats = isCandidateTurn ? candidateStats : baselineStats;

      const forfeit = (reason) =>
        buildResult({
          winner: isCandidateTurn ? 'BASELINE' : 'CANDIDATE',
          terminationReason: reason,
          plies,
          candidateForfeitReason: isCandidateTurn ? reason : null,
          baselineForfeitReason: isCandidateTurn ? null : reason,
        });

      const res = await activeProc.computeMove(board.toJson(), { moveTimeoutMs });
      if (!res || !res.ok) {
        return forfeit(res?.forfeitReason || FORFEIT_REASONS.CRASH);
      }

      recordMoveStats(activeStats, res);

      const moveResult = applyValidatedMove(board, res.action, sideToMove);
      if (!moveResult.ok) {
        return forfeit(moveResult.forfeitReason);
      }

      board = moveResult.nextBoard;
      plies += 1;

      if (board.gameStatus === GameStatus.WHITE_WON || board.gameStatus === GameStatus.BLACK_WON) {
        return buildResult({
          winner: winnerFromGameStatus(board.gameStatus, candidateSide),
          terminationReason: board.gameStatus,
          plies,
        });
      }

      if (GameStatus.DRAW && board.gameStatus === GameStatus.DRAW) {
        const isRepetitionDraw = Object.values(board.positionHistory || {})
          .some((count) => count >= repetitionLimit);
        const isNoProgressDraw =
          !isRepetitionDraw &&
          typeof board.halfMoveClock === 'number' &&
          board.halfMoveClock >= (DRAW_HALFMOVE_LIMIT || 40);
        return buildResult({
          winner: 'DRAW',
          terminationReason: isNoProgressDraw ? 'DRAW_NO_PROGRESS' : 'DRAW_REPETITION',
          plies,
        });
      }

      const nextSide = oppositeSide(sideToMove);
      const posKey = canonicalBoardKey(board, nextSide);
      const seenCount = (positionCounts.get(posKey) || 0) + 1;
      positionCounts.set(posKey, seenCount);

      if (seenCount >= repetitionLimit) {
        return buildResult({
          winner: 'DRAW',
          terminationReason: 'DRAW_REPETITION',
          plies,
        });
      }

      if (plies >= maxPlies) {
        return buildResult({
          winner: 'DRAW',
          terminationReason: 'DRAW_MAX_PLIES',
          plies,
        });
      }

      sideToMove = nextSide;
    }

    return buildResult({
      winner: 'DRAW',
      terminationReason: 'DRAW_MAX_PLIES',
      plies,
    });
  } finally {
    await Promise.allSettled([safeStop(candidateProc), safeStop(baselineProc)]);
  }
}

/**
 * Plays a color-swapped pair of games sequentially and computes the paired score.
 */
async function playPair({
  pairId,
  baselineRoot,
  candidateRoot,
  maxDepth = 3,
  timeLimitMillis = 30000,
  moveTimeoutMs = 35000,
  maxHeapMb = 512,
  maxPlies = 200,
  repetitionLimit = 3,
  initialBoard = null,
  createProcess = (opts) => new EngineProcess(opts),
}) {
  const sharedOpts = {
    pairId,
    baselineRoot,
    candidateRoot,
    maxDepth,
    timeLimitMillis,
    moveTimeoutMs,
    maxHeapMb,
    maxPlies,
    repetitionLimit,
    initialBoard,
    createProcess,
  };

  const whiteGame = await playGame({
    ...sharedOpts,
    gameId: `${pairId}-W`,
    candidateSide: Side.WHITE,
  });

  const blackGame = await playGame({
    ...sharedOpts,
    gameId: `${pairId}-B`,
    candidateSide: Side.BLACK,
  });

  const whiteWinner = whiteGame.winner;
  const blackWinner = blackGame.winner;
  const candidateScore =
    (winnerToCandidatePoints(whiteWinner) + winnerToCandidatePoints(blackWinner)) / 2;

  return {
    pairId,
    whiteGame,
    blackGame,
    whiteWinner,
    blackWinner,
    candidateScore,
  };
}

export { FORFEIT_REASONS, canonicalBoardKey, playGame, playPair };
