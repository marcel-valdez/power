// jshint esversion: 8

import os from 'node:os';
import { parseArgs } from 'node:util';
import {
  EXIT_CODES,
  VERDICTS,
  median,
  evaluateStageVerdict,
} from './verdict.mjs';
import { playPair, FORFEIT_REASONS } from './referee.mjs';

const BYTES_PER_MB = 1024 * 1024;
const SMOKE_BANNER = 'SMOKE ONLY — NO GATE VERDICT';
const MIN_GATE_GAMES = 100;
const DEFAULT_STAGES = Object.freeze([100, 200, 400]);

function parsePositiveInt(raw, flagName) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new Error(`${flagName} must be a positive integer, got "${raw}"`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${flagName} must be a positive integer, got "${raw}"`);
  }
  return value;
}

function parseEvenGamesCount(raw, flagName, minGames) {
  const value = parsePositiveInt(raw, flagName);
  if (value < minGames) {
    throw new Error(`${flagName} must be >= ${minGames}, got ${value}`);
  }
  if (value % 2 !== 0) {
    throw new Error(`${flagName} must be even, got ${value}`);
  }
  return value;
}

function parseStages(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('--stages must be a comma-separated list of even game counts');
  }
  const parts = raw.split(',').map((part) => part.trim());
  const stages = parts.map((part) => {
    const value = parsePositiveInt(part, '--stages');
    if (value % 2 !== 0) {
      throw new Error(`--stages entries must be even, got ${value}`);
    }
    return value;
  });

  if (stages[0] < MIN_GATE_GAMES) {
    throw new Error(`--stages first stage must be >= ${MIN_GATE_GAMES}, got ${stages[0]}`);
  }
  for (let i = 1; i < stages.length; i++) {
    if (stages[i] <= stages[i - 1]) {
      throw new Error(`--stages must be strictly increasing, got "${raw}"`);
    }
  }
  return stages;
}

function parsePerfImprovePct(raw) {
  const value = Number(raw);
  if (typeof raw !== 'string' || !raw.trim() || !Number.isFinite(value) || value <= 0 || value >= 100) {
    throw new Error(`--perf-improve-pct must be a number between 0 and 100 (exclusive), got "${raw}"`);
  }
  return value;
}

/**
 * Parses and validates CLI arguments for the AI arena runner.
 * @param {string[]} argv
 * @param {{ cpuCount?: number }} [options]
 */
function parseArenaArgs(argv = [], { cpuCount = os.cpus().length } = {}) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      baseline: { type: 'string' },
      games: { type: 'string' },
      stages: { type: 'string' },
      'smoke-games': { type: 'string' },
      concurrency: { type: 'string' },
      'max-heap-mb': { type: 'string' },
      depth: { type: 'string' },
      'time-limit-ms': { type: 'string' },
      'move-timeout-ms': { type: 'string' },
      'max-plies': { type: 'string' },
      'repetition-limit': { type: 'string' },
      'perf-improve-pct': { type: 'string' },
      'perf-trials': { type: 'string' },
      'perf-depth': { type: 'string' },
      'perf-time-limit-ms': { type: 'string' },
      'no-perf-suite': { type: 'boolean', default: false },
      output: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const modeFlags = [
    values.games !== undefined ? '--games' : null,
    values.stages !== undefined ? '--stages' : null,
    values['smoke-games'] !== undefined ? '--smoke-games' : null,
  ].filter(Boolean);

  if (modeFlags.length > 1) {
    throw new Error(`Flags ${modeFlags.join(', ')} are mutually exclusive`);
  }

  const baseline = values.baseline !== undefined ? values.baseline : 'master';
  if (!baseline.trim()) {
    throw new Error('--baseline must be a non-empty git ref');
  }

  let stages = [...DEFAULT_STAGES];
  let isSmoke = false;
  if (values.games !== undefined) {
    stages = [parseEvenGamesCount(values.games, '--games', MIN_GATE_GAMES)];
  } else if (values.stages !== undefined) {
    stages = parseStages(values.stages);
  } else if (values['smoke-games'] !== undefined) {
    stages = [parseEvenGamesCount(values['smoke-games'], '--smoke-games', 2)];
    isSmoke = true;
  }

  const safeCpuCount = Number.isInteger(cpuCount) && cpuCount >= 1 ? cpuCount : 1;
  let concurrency = values.concurrency !== undefined
    ? parsePositiveInt(values.concurrency, '--concurrency')
    : Math.max(1, safeCpuCount - 1);

  if (isSmoke) {
    concurrency = Math.min(concurrency, 2);
  }

  const output = values.output !== undefined ? values.output : null;
  if (output !== null && !output.trim()) {
    throw new Error('--output must be a non-empty file path');
  }

  const timeLimitMillis = values['time-limit-ms'] !== undefined
    ? parsePositiveInt(values['time-limit-ms'], '--time-limit-ms')
    : 30000;
  const moveTimeoutMs = values['move-timeout-ms'] !== undefined
    ? parsePositiveInt(values['move-timeout-ms'], '--move-timeout-ms')
    : timeLimitMillis + 5000;
  const depth = values.depth !== undefined
    ? parsePositiveInt(values.depth, '--depth')
    : 3;
  const perfDepth = values['perf-depth'] !== undefined
    ? parsePositiveInt(values['perf-depth'], '--perf-depth')
    : depth;
  const perfTimeLimitMillis = values['perf-time-limit-ms'] !== undefined
    ? parsePositiveInt(values['perf-time-limit-ms'], '--perf-time-limit-ms')
    : timeLimitMillis;
  const perfMoveTimeoutMs = Math.max(moveTimeoutMs, perfTimeLimitMillis + 5000);

  return {
    baseline,
    stages,
    concurrency,
    maxHeapMb: values['max-heap-mb'] !== undefined
      ? parsePositiveInt(values['max-heap-mb'], '--max-heap-mb')
      : 512,
    depth,
    timeLimitMillis,
    moveTimeoutMs,
    perfDepth,
    perfTimeLimitMillis,
    perfMoveTimeoutMs,
    maxPlies: values['max-plies'] !== undefined
      ? parsePositiveInt(values['max-plies'], '--max-plies')
      : 200,
    repetitionLimit: values['repetition-limit'] !== undefined
      ? parsePositiveInt(values['repetition-limit'], '--repetition-limit')
      : 3,
    perfImprovePct: values['perf-improve-pct'] !== undefined
      ? parsePerfImprovePct(values['perf-improve-pct'])
      : 10,
    perfTrials: values['perf-trials'] !== undefined
      ? parsePositiveInt(values['perf-trials'], '--perf-trials')
      : 3,
    noPerfSuite: Boolean(values['no-perf-suite']),
    isSmoke,
    output,
    help: Boolean(values.help),
  };
}

function appendNumericValues(target, list) {
  if (!Array.isArray(list)) {
    return;
  }
  for (const val of list) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      target.push(val);
    }
  }
}

/**
 * Aggregates per-move latency, per-game peak RSS, and forfeit counts across games.
 */
function aggregateArenaPerf(games = []) {
  const candidateWallMs = [];
  const baselineWallMs = [];
  const candidateCpuMs = [];
  const baselineCpuMs = [];
  const candidatePeakRss = [];
  const baselinePeakRss = [];

  let candidateTimeouts = 0;
  let baselineTimeouts = 0;
  let candidateNonTimeoutForfeits = 0;
  let baselineNonTimeoutForfeits = 0;

  for (const game of games || []) {
    if (!game) continue;

    appendNumericValues(candidateWallMs, game.candidateStats?.wallMsList);
    appendNumericValues(baselineWallMs, game.baselineStats?.wallMsList);
    appendNumericValues(candidateCpuMs, game.candidateStats?.cpuTotalMsList);
    appendNumericValues(baselineCpuMs, game.baselineStats?.cpuTotalMsList);

    const candRss = game.candidateStats?.peakRssBytes;
    if (typeof candRss === 'number' && Number.isFinite(candRss) && candRss > 0) {
      candidatePeakRss.push(candRss);
    }
    const baseRss = game.baselineStats?.peakRssBytes;
    if (typeof baseRss === 'number' && Number.isFinite(baseRss) && baseRss > 0) {
      baselinePeakRss.push(baseRss);
    }

    if (game.candidateForfeitReason === FORFEIT_REASONS.TIMEOUT) {
      candidateTimeouts += 1;
    } else if (game.candidateForfeitReason) {
      candidateNonTimeoutForfeits += 1;
    }

    if (game.baselineForfeitReason === FORFEIT_REASONS.TIMEOUT) {
      baselineTimeouts += 1;
    } else if (game.baselineForfeitReason) {
      baselineNonTimeoutForfeits += 1;
    }
  }

  return {
    candidateMedianWallMs: median(candidateWallMs),
    baselineMedianWallMs: median(baselineWallMs),
    candidateMedianCpuMs: median(candidateCpuMs),
    baselineMedianCpuMs: median(baselineCpuMs),
    candidateMedianPeakRssBytes: median(candidatePeakRss),
    baselineMedianPeakRssBytes: median(baselinePeakRss),
    candidateTimeouts,
    baselineTimeouts,
    candidateNonTimeoutForfeits,
    baselineNonTimeoutForfeits,
  };
}

/**
 * Runs color-swapped pair stages incrementally, stopping once verdictResult.shouldContinue is false.
 */
async function runStagedArena({
  config,
  baselineRoot,
  candidateRoot,
  perfSuiteResult = null,
  playPairFn = playPair,
  onProgress = null,
}) {
  const pairs = [];
  const games = [];
  const stagesCompleted = [];
  let verdictResult = null;

  for (let stageIdx = 0; stageIdx < config.stages.length; stageIdx++) {
    const targetGames = config.stages[stageIdx];
    const targetPairs = targetGames / 2;
    const basePairCount = pairs.length;
    const deltaPairs = targetPairs - basePairCount;

    if (deltaPairs > 0) {
      const stagePairs = new Array(deltaPairs);
      const workerCount = Math.min(config.concurrency, deltaPairs);
      let cursor = 0;
      let completedInStage = 0;
      let aborted = false;

      const worker = async () => {
        while (!aborted) {
          const localIdx = cursor++;
          if (localIdx >= deltaPairs) {
            return;
          }
          const pairNumber = basePairCount + localIdx + 1;
          const pairId = `pair-${pairNumber}`;
          let pair;
          try {
            pair = await playPairFn({
              pairId,
              baselineRoot,
              candidateRoot,
              maxDepth: config.depth,
              timeLimitMillis: config.timeLimitMillis,
              moveTimeoutMs: config.moveTimeoutMs,
              maxHeapMb: config.maxHeapMb,
              maxPlies: config.maxPlies,
              repetitionLimit: config.repetitionLimit,
            });
          } catch (err) {
            aborted = true;
            throw err;
          }
          stagePairs[localIdx] = pair;
          completedInStage += 1;
          if (typeof onProgress === 'function') {
            onProgress({
              stageGames: targetGames,
              stageIndex: stageIdx,
              completedPairsInStage: completedInStage,
              totalDeltaPairs: deltaPairs,
              totalCompletedPairs: basePairCount + completedInStage,
              pair,
            });
          }
        }
      };

      const workers = [];
      for (let i = 0; i < workerCount; i++) {
        workers.push(worker());
      }
      const outcomes = await Promise.allSettled(workers);
      const failed = outcomes.find((outcome) => outcome.status === 'rejected');
      if (failed) {
        throw failed.reason;
      }

      for (const pair of stagePairs) {
        pairs.push(pair);
        if (pair?.whiteGame) games.push(pair.whiteGame);
        if (pair?.blackGame) games.push(pair.blackGame);
      }
    }

    stagesCompleted.push(targetGames);

    const arenaPerfStats = aggregateArenaPerf(games);
    const reliability = {
      candidatePerfFailures: perfSuiteResult?.reliability?.candidateFailures?.length || 0,
      candidateNonTimeoutForfeits: arenaPerfStats.candidateNonTimeoutForfeits,
      candidateTimeouts: arenaPerfStats.candidateTimeouts,
      baselineTimeouts: arenaPerfStats.baselineTimeouts,
    };

    const hasNextStage = stageIdx < config.stages.length - 1;
    verdictResult = evaluateStageVerdict({
      pairs,
      reliability,
      perfSuiteResult,
      arenaPerfStats,
      perfImprovePct: config.perfImprovePct,
      noPerfSuite: config.noPerfSuite,
      hasNextStage,
    });

    if (!verdictResult.shouldContinue) {
      break;
    }
  }

  return {
    verdictResult,
    games,
    pairs,
    stagesCompleted,
  };
}

function formatRatio(ratio) {
  return typeof ratio === 'number' && Number.isFinite(ratio) ? `${ratio.toFixed(3)}x` : 'n/a';
}

function formatMb(bytes) {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
    ? `${(bytes / BYTES_PER_MB).toFixed(1)} MB`
    : 'n/a';
}

function formatMs(ms) {
  return typeof ms === 'number' && Number.isFinite(ms) ? `${ms.toFixed(2)} ms` : 'n/a';
}

/**
 * Formats a human-readable summary report for terminal output.
 */
function formatSummaryReport({
  gitContext,
  config,
  perfSuiteResult,
  arenaPerfStats,
  verdictResult,
  stagesCompleted,
  isSmoke,
}) {
  const lines = [];
  lines.push('=== Power AI Arena Report ===');
  if (isSmoke) {
    lines.push(SMOKE_BANNER);
  }

  if (gitContext) {
    const dirtySuffix = gitContext.candidateDirty ? ' (dirty)' : '';
    lines.push(`Baseline: ${gitContext.baselineRef} (${gitContext.baselineSha.slice(0, 12)})`);
    lines.push(`Candidate: HEAD (${gitContext.candidateSha.slice(0, 12)})${dirtySuffix}`);
  }

  if (config) {
    const perfSuffix = (
      (config.perfDepth !== undefined && config.perfDepth !== config.depth) ||
      (config.perfTimeLimitMillis !== undefined && config.perfTimeLimitMillis !== config.timeLimitMillis)
    )
      ? ` perfDepth=${config.perfDepth} perfTimeLimitMs=${config.perfTimeLimitMillis}`
      : '';
    lines.push(
      `Config: stages=[${config.stages.join(', ')}] depth=${config.depth} ` +
      `timeLimitMs=${config.timeLimitMillis} moveTimeoutMs=${config.moveTimeoutMs} ` +
      `maxHeapMb=${config.maxHeapMb} concurrency=${config.concurrency} ` +
      `maxPlies=${config.maxPlies} repetitionLimit=${config.repetitionLimit}${perfSuffix}`
    );
  }

  const stageText = Array.isArray(stagesCompleted) && stagesCompleted.length > 0
    ? stagesCompleted.join(' -> ')
    : 'none';
  lines.push(`Stages completed: ${stageText}`);

  if (perfSuiteResult) {
    lines.push(
      `Perf suite: wallRatio=${formatRatio(perfSuiteResult.wallRatio)} ` +
      `cpuRatio=${formatRatio(perfSuiteResult.cpuRatio)} ` +
      `peakRssRatio=${formatRatio(perfSuiteResult.peakRssRatio)} ` +
      `candRss=${formatMb(perfSuiteResult.candidatePeakRssBytes)} ` +
      `baseRss=${formatMb(perfSuiteResult.baselinePeakRssBytes)} ` +
      `candFailures=${perfSuiteResult.reliability?.candidateFailures?.length || 0}`
    );
  } else if (config?.noPerfSuite) {
    lines.push('Perf suite: skipped (--no-perf-suite)');
  } else {
    lines.push('Perf suite: not run');
  }

  const stats = verdictResult?.stats;
  if (stats && stats.games > 0) {
    lines.push(
      `Arena score: ${stats.games} games (${stats.pairs} pairs) ` +
      `W/L/D=${stats.wins}/${stats.losses}/${stats.draws} ` +
      `scoreRate=${stats.scoreRate.toFixed(4)} ` +
      `CI95=[${stats.ciLow.toFixed(4)}, ${stats.ciHigh.toFixed(4)}] ` +
      `z=${Number.isFinite(stats.z) ? stats.z.toFixed(3) : String(stats.z)}`
    );
  } else {
    lines.push('Arena score: no games played');
  }

  if (arenaPerfStats) {
    lines.push(
      `Arena perf: wall=${formatMs(arenaPerfStats.candidateMedianWallMs)} vs ${formatMs(arenaPerfStats.baselineMedianWallMs)} ` +
      `cpu=${formatMs(arenaPerfStats.candidateMedianCpuMs)} vs ${formatMs(arenaPerfStats.baselineMedianCpuMs)} ` +
      `peakRss=${formatMb(arenaPerfStats.candidateMedianPeakRssBytes)} vs ${formatMb(arenaPerfStats.baselineMedianPeakRssBytes)}`
    );
    lines.push(
      `Forfeits: candTimeouts=${arenaPerfStats.candidateTimeouts} baseTimeouts=${arenaPerfStats.baselineTimeouts} ` +
      `candNonTimeout=${arenaPerfStats.candidateNonTimeoutForfeits} baseNonTimeout=${arenaPerfStats.baselineNonTimeoutForfeits}`
    );
  }

  const displayVerdict = isSmoke
    ? SMOKE_BANNER
    : `${verdictResult?.verdict || VERDICTS.INCONCLUSIVE} (exit ${verdictResult?.exitCode ?? EXIT_CODES.INCONCLUSIVE})`;
  lines.push(`Verdict: ${displayVerdict}`);

  if (Array.isArray(verdictResult?.reasons) && verdictResult.reasons.length > 0) {
    lines.push('Reasons:');
    for (const reason of verdictResult.reasons) {
      lines.push(`  - ${reason}`);
    }
  }

  return lines.join('\n');
}

/**
 * Builds a structured JSON report suitable for persisting via --output.
 */
function buildJsonReport({
  gitContext,
  config,
  perfSuiteResult,
  arenaPerfStats,
  verdictResult,
  stagesCompleted,
  games,
  isSmoke,
}) {
  return {
    timestamp: new Date().toISOString(),
    isSmoke: Boolean(isSmoke),
    verdict: isSmoke ? SMOKE_BANNER : verdictResult.verdict,
    exitCode: isSmoke ? EXIT_CODES.INCONCLUSIVE : verdictResult.exitCode,
    git: gitContext,
    config,
    stagesCompleted,
    perfSuite: perfSuiteResult,
    arenaPerfStats,
    stats: verdictResult.stats,
    perfEvaluation: verdictResult.perf,
    reasons: verdictResult.reasons,
    games,
  };
}

export {
  SMOKE_BANNER,
  parseArenaArgs,
  aggregateArenaPerf,
  runStagedArena,
  formatSummaryReport,
  buildJsonReport,
};
