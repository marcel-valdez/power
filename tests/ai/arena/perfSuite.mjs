// jshint esversion: 8

import { EngineProcess, FORFEIT_REASONS } from './engineProcess.mjs';
import { WARMUP_POSITION, PERF_POSITIONS } from './perfPositions.mjs';
import { median, geometricMean } from './verdict.mjs';
import { Board } from '../../../core/board.mjs';
import { PieceType, Side } from '../../../core/power.common.mjs';
import utils from '../../../core/utils.mjs';

const MIN_TIME_MS = 0.001;
const BYTES_PER_MB = 1024 * 1024;
const SIDES = Object.freeze([Side.WHITE, Side.BLACK]);
const ENGINES = Object.freeze(['baseline', 'candidate']);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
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

function validateCandidateAction(boardJson, action, side) {
  if (action === null || action === undefined) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.NULL_ACTION,
      error: 'Candidate returned null action',
    };
  }
  if (
    typeof action !== 'object' ||
    !isValidCoordinatePair(action.src) ||
    !isValidCoordinatePair(action.dst)
  ) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      error: 'Candidate action must contain integer [x, y] src and dst coordinates',
    };
  }

  const board = Board.fromJson(boardJson);
  const [sx, sy] = action.src;
  const [dx, dy] = action.dst;
  if (
    !board.isWithinBoundaries(sx, sy) ||
    !board.isWithinBoundaries(dx, dy) ||
    (sx === dx && sy === dy)
  ) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      error: `Illegal move coordinates (${sx},${sy}) -> (${dx},${dy})`,
    };
  }

  const srcPiece = board.getPieceAt(sx, sy);
  if (!srcPiece || srcPiece.side !== side) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      error: `No ${side} piece at (${sx},${sy})`,
    };
  }

  let nextBoard;
  try {
    nextBoard = makeMoveQuietly(board, action.src, action.dst);
  } catch (err) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      error: err?.message || String(err),
    };
  }

  if (!nextBoard || nextBoard === board) {
    return {
      ok: false,
      forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      error: `Illegal move (${sx},${sy}) -> (${dx},${dy})`,
    };
  }

  if (nextBoard.pendingPromotion) {
    const requested = action.promotion;
    if (
      requested !== null &&
      requested !== undefined &&
      requested !== PieceType.ROOK &&
      requested !== PieceType.KNIGHT
    ) {
      return {
        ok: false,
        forfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
        error: `Invalid promotion piece type: ${requested}`,
      };
    }
  }

  return { ok: true };
}

function safeRatio(candidateMs, baselineMs) {
  return Math.max(candidateMs, MIN_TIME_MS) / Math.max(baselineMs, MIN_TIME_MS);
}

function mean(values) {
  if (values.length === 0) {
    return null;
  }
  let sum = 0;
  for (const v of values) {
    sum += v;
  }
  return sum / values.length;
}

async function safeStop(proc) {
  if (proc && typeof proc.stop === 'function') {
    await proc.stop();
  }
}

function createPositionBucket() {
  return {
    [Side.WHITE]: {
      baseline: { wall: [], cpu: [] },
      candidate: { wall: [], cpu: [] },
    },
    [Side.BLACK]: {
      baseline: { wall: [], cpu: [] },
      candidate: { wall: [], cpu: [] },
    },
  };
}

/**
 * Runs the fixed-position performance benchmark suite sequentially across trials, sides, and engines.
 */
async function runPerfSuite({
  baselineRoot,
  candidateRoot,
  positions = PERF_POSITIONS,
  warmupPosition = WARMUP_POSITION,
  trials = 3,
  maxDepth = 3,
  timeLimitMillis = 30000,
  moveTimeoutMs = 35000,
  maxHeapMb = 512,
  failFastOnCandidateFailure = false,
  createProcess = (opts) => new EngineProcess(opts),
}) {
  const roots = {
    baseline: baselineRoot,
    candidate: candidateRoot,
  };
  const reliability = {
    candidateFailures: [],
    baselineFailures: [],
  };
  const failuresByEngine = {
    baseline: reliability.baselineFailures,
    candidate: reliability.candidateFailures,
  };

  const bucketsByPosId = new Map();
  for (const pos of positions) {
    bucketsByPosId.set(pos.id, createPositionBucket());
  }

  const trialPeakRssByEngineSide = {
    baseline: { [Side.WHITE]: [], [Side.BLACK]: [] },
    candidate: { [Side.WHITE]: [], [Side.BLACK]: [] },
  };
  const heapUsedSamples = {
    baseline: [],
    candidate: [],
  };

  const oomRssBytes = maxHeapMb * BYTES_PER_MB;

  const spawnAndStart = async (engineKey, side) => {
    const proc = createProcess({
      repoRoot: roots[engineKey],
      side,
      maxDepth,
      timeLimitMillis,
      initTimeoutMs: moveTimeoutMs,
      maxHeapMb,
    });
    await proc.start();
    return proc;
  };

  const recordBaselineFailureSubstitution = (bucket, side, forfeitReason, trialPeakState) => {
    bucket[side].baseline.wall.push(moveTimeoutMs);
    bucket[side].baseline.cpu.push(moveTimeoutMs);
    if (forfeitReason === FORFEIT_REASONS.OOM) {
      trialPeakState.peakRss = Math.max(trialPeakState.peakRss, oomRssBytes);
      trialPeakState.hasPeakRss = true;
    }
  };

  suiteLoop:
  for (let trial = 1; trial <= trials; trial++) {
    for (const side of SIDES) {
      for (const engineKey of ENGINES) {
        const failures = failuresByEngine[engineKey];
        const trialPeakState = { peakRss: 0, hasPeakRss: false };
        let proc = null;

        try {
          try {
            proc = await spawnAndStart(engineKey, side);
          } catch (err) {
            const error = err?.message || String(err);
            for (const pos of positions) {
              failures.push({
                positionId: pos.id,
                side,
                trial,
                forfeitReason: FORFEIT_REASONS.CRASH,
                error,
              });
              if (failFastOnCandidateFailure && engineKey === 'candidate') {
                break suiteLoop;
              }
              if (engineKey === 'baseline') {
                recordBaselineFailureSubstitution(
                  bucketsByPosId.get(pos.id),
                  side,
                  FORFEIT_REASONS.CRASH,
                  trialPeakState
                );
              }
            }
            continue;
          }

          const respawn = async () => {
            await safeStop(proc);
            proc = null;
            proc = await spawnAndStart(engineKey, side);
          };

          if (warmupPosition) {
            const warmupRes = await proc.computeMove(warmupPosition.boardJson, { moveTimeoutMs });
            if (!warmupRes || !warmupRes.ok) {
              failures.push({
                positionId: warmupPosition.id,
                side,
                trial,
                forfeitReason: warmupRes?.forfeitReason || FORFEIT_REASONS.CRASH,
                error: warmupRes?.error || 'Warmup move failed',
              });
              if (failFastOnCandidateFailure && engineKey === 'candidate') {
                break suiteLoop;
              }
              if (positions.length > 0) {
                try {
                  await respawn();
                } catch (err) {
                  const error = err?.message || String(err);
                  for (const pos of positions) {
                    failures.push({
                      positionId: pos.id,
                      side,
                      trial,
                      forfeitReason: FORFEIT_REASONS.CRASH,
                      error,
                    });
                    if (failFastOnCandidateFailure && engineKey === 'candidate') {
                      break suiteLoop;
                    }
                    if (engineKey === 'baseline') {
                      recordBaselineFailureSubstitution(
                        bucketsByPosId.get(pos.id),
                        side,
                        FORFEIT_REASONS.CRASH,
                        trialPeakState
                      );
                    }
                  }
                  continue;
                }
              }
            } else if (engineKey === 'candidate') {
              const check = validateCandidateAction(warmupPosition.boardJson, warmupRes.action, side);
              if (!check.ok) {
                failures.push({
                  positionId: warmupPosition.id,
                  side,
                  trial,
                  forfeitReason: check.forfeitReason,
                  error: check.error,
                });
                if (failFastOnCandidateFailure) {
                  break suiteLoop;
                }
              }
            }
          }

          for (let i = 0; i < positions.length; i++) {
            const pos = positions[i];
            const bucket = bucketsByPosId.get(pos.id);
            const res = await proc.computeMove(pos.boardJson, { moveTimeoutMs });

            if (!res || !res.ok) {
              const forfeitReason = res?.forfeitReason || FORFEIT_REASONS.CRASH;
              const error = res?.error || 'Engine move failed';
              failures.push({
                positionId: pos.id,
                side,
                trial,
                forfeitReason,
                error,
              });
              if (failFastOnCandidateFailure && engineKey === 'candidate') {
                break suiteLoop;
              }
              if (engineKey === 'baseline') {
                recordBaselineFailureSubstitution(bucket, side, forfeitReason, trialPeakState);
              }
              if (i < positions.length - 1) {
                try {
                  await respawn();
                } catch (err) {
                  const respawnError = err?.message || String(err);
                  for (let j = i + 1; j < positions.length; j++) {
                    const remPos = positions[j];
                    failures.push({
                      positionId: remPos.id,
                      side,
                      trial,
                      forfeitReason: FORFEIT_REASONS.CRASH,
                      error: respawnError,
                    });
                    if (failFastOnCandidateFailure && engineKey === 'candidate') {
                      break suiteLoop;
                    }
                    if (engineKey === 'baseline') {
                      recordBaselineFailureSubstitution(
                        bucketsByPosId.get(remPos.id),
                        side,
                        FORFEIT_REASONS.CRASH,
                        trialPeakState
                      );
                    }
                  }
                  break;
                }
              }
              continue;
            }

            if (engineKey === 'candidate') {
              const check = validateCandidateAction(pos.boardJson, res.action, side);
              if (!check.ok) {
                failures.push({
                  positionId: pos.id,
                  side,
                  trial,
                  forfeitReason: check.forfeitReason,
                  error: check.error,
                });
                if (failFastOnCandidateFailure) {
                  break suiteLoop;
                }
                continue;
              }
            }

            if (isFiniteNumber(res.wallMs)) {
              bucket[side][engineKey].wall.push(res.wallMs);
            }
            if (isFiniteNumber(res.cpuTotalMs)) {
              bucket[side][engineKey].cpu.push(res.cpuTotalMs);
            }
            if (isFiniteNumber(res.peakRssBytes)) {
              trialPeakState.peakRss = Math.max(trialPeakState.peakRss, res.peakRssBytes);
              trialPeakState.hasPeakRss = true;
            }
            if (isFiniteNumber(res.heapUsedBytes)) {
              heapUsedSamples[engineKey].push(res.heapUsedBytes);
            }
          }
        } finally {
          await safeStop(proc);
          if (trialPeakState.hasPeakRss) {
            trialPeakRssByEngineSide[engineKey][side].push(trialPeakState.peakRss);
          }
        }
      }
    }
  }

  const wallRatios = [];
  const cpuRatios = [];
  const perPosition = [];

  for (const pos of positions) {
    const bucket = bucketsByPosId.get(pos.id);
    const sidesReport = {};

    for (const side of SIDES) {
      const candWallTrials = bucket[side].candidate.wall;
      const baseWallTrials = bucket[side].baseline.wall;
      const candCpuTrials = bucket[side].candidate.cpu;
      const baseCpuTrials = bucket[side].baseline.cpu;

      const hasWall = candWallTrials.length > 0 && baseWallTrials.length > 0;
      const hasCpu = candCpuTrials.length > 0 && baseCpuTrials.length > 0;

      const candidateMedianWallMs = candWallTrials.length > 0 ? median(candWallTrials) : null;
      const baselineMedianWallMs = baseWallTrials.length > 0 ? median(baseWallTrials) : null;
      const candidateMedianCpuMs = candCpuTrials.length > 0 ? median(candCpuTrials) : null;
      const baselineMedianCpuMs = baseCpuTrials.length > 0 ? median(baseCpuTrials) : null;

      const posWallRatio = hasWall ? safeRatio(candidateMedianWallMs, baselineMedianWallMs) : null;
      const posCpuRatio = hasCpu ? safeRatio(candidateMedianCpuMs, baselineMedianCpuMs) : null;

      if (posWallRatio !== null) {
        wallRatios.push(posWallRatio);
      }
      if (posCpuRatio !== null) {
        cpuRatios.push(posCpuRatio);
      }

      sidesReport[side] = {
        candidateMedianWallMs,
        baselineMedianWallMs,
        wallRatio: posWallRatio,
        candidateMedianCpuMs,
        baselineMedianCpuMs,
        cpuRatio: posCpuRatio,
        candidateWallTrials: candWallTrials,
        baselineWallTrials: baseWallTrials,
        candidateCpuTrials: candCpuTrials,
        baselineCpuTrials: baseCpuTrials,
      };
    }

    perPosition.push({
      positionId: pos.id,
      label: pos.label,
      sides: sidesReport,
    });
  }

  const candSideRssList = [];
  const baseSideRssList = [];

  for (const side of SIDES) {
    const candTrialsRss = trialPeakRssByEngineSide.candidate[side];
    const baseTrialsRss = trialPeakRssByEngineSide.baseline[side];
    const candSideRss = candTrialsRss.length > 0 ? median(candTrialsRss) : null;
    const baseSideRss = baseTrialsRss.length > 0 ? median(baseTrialsRss) : null;

    if (candSideRss !== null) {
      candSideRssList.push(candSideRss);
    }
    if (baseSideRss !== null) {
      baseSideRssList.push(baseSideRss);
    }
  }

  const candidatePeakRssBytes = mean(candSideRssList);
  const baselinePeakRssBytes = mean(baseSideRssList);
  const peakRssRatio =
    candidatePeakRssBytes !== null && baselinePeakRssBytes !== null
      ? candidatePeakRssBytes / Math.max(baselinePeakRssBytes, 1)
      : null;

  return {
    reliability,
    wallRatio: wallRatios.length > 0 ? geometricMean(wallRatios) : null,
    cpuRatio: cpuRatios.length > 0 ? geometricMean(cpuRatios) : null,
    peakRssRatio,
    candidatePeakRssBytes,
    baselinePeakRssBytes,
    candidateMedianHeapUsedBytes:
      heapUsedSamples.candidate.length > 0 ? median(heapUsedSamples.candidate) : null,
    baselineMedianHeapUsedBytes:
      heapUsedSamples.baseline.length > 0 ? median(heapUsedSamples.baseline) : null,
    perPosition,
  };
}

export { runPerfSuite };
