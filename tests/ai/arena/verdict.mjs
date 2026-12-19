// jshint esversion: 8

const Z_95 = 1.96;
const CROSS_DIM_CAP = 1.10;
const ARENA_GUARDRAIL_CAP = 1.05;
const NON_INFERIORITY_FLOOR = 0.45;
const MIN_ARENA_DENOM_MS = 0.001;

const EXIT_CODES = Object.freeze({
  PASS: 0,
  FAIL: 1,
  INCONCLUSIVE: 2,
});

const VERDICTS = Object.freeze({
  FAIL_RELIABILITY: 'FAIL (RELIABILITY)',
  PASS_STRENGTH: 'PASS (STRENGTH)',
  FAIL_REGRESSION: 'FAIL (REGRESSION)',
  PASS_PERFORMANCE: 'PASS (PERFORMANCE)',
  INCONCLUSIVE: 'INCONCLUSIVE',
});

function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}

function toFiniteOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function safeArenaRatio(candidateVal, baselineVal, requirePositiveBaseline = false) {
  if (!Number.isFinite(candidateVal) || !Number.isFinite(baselineVal)) {
    return null;
  }
  if (requirePositiveBaseline && baselineVal <= 0) {
    return null;
  }
  return candidateVal / Math.max(baselineVal, MIN_ARENA_DENOM_MS);
}

/**
 * Computes the median of a numeric array without mutating the input.
 * @param {number[]} values
 * @returns {number}
 */
function median(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Computes the geometric mean of positive ratios.
 * @param {number[]} ratios
 * @returns {number}
 */
function geometricMean(ratios) {
  if (!Array.isArray(ratios) || ratios.length === 0) {
    return 0;
  }
  let logSum = 0;
  for (const ratio of ratios) {
    logSum += Math.log(Math.max(ratio, 1e-12));
  }
  return Math.exp(logSum / ratios.length);
}

/**
 * Computes paired-game score statistics and 95% confidence interval.
 * @param {Array<{ candidateScore: number, whiteWinner: string, blackWinner: string }>} pairs
 */
function computePairedStats(pairs) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    return {
      games: 0,
      pairs: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      scoreRate: 0,
      stdDev: 0,
      stdErr: 0,
      ciLow: 0,
      ciHigh: 0,
      z: 0,
    };
  }

  let wins = 0;
  let losses = 0;
  let draws = 0;
  let scoreSum = 0;

  for (const pair of pairs) {
    scoreSum += pair.candidateScore;
    for (const winner of [pair.whiteWinner, pair.blackWinner]) {
      if (winner === 'CANDIDATE') wins++;
      else if (winner === 'BASELINE') losses++;
      else if (winner === 'DRAW') draws++;
    }
  }

  const pairCount = pairs.length;
  const mean = scoreSum / pairCount;

  let sumSq = 0;
  for (const pair of pairs) {
    const diff = pair.candidateScore - mean;
    sumSq += diff * diff;
  }

  const stdDev = pairCount > 1 ? Math.sqrt(sumSq / (pairCount - 1)) : 0;
  const stdErr = stdDev / Math.sqrt(pairCount);

  let ciLow;
  let ciHigh;
  let z;
  if (stdErr === 0) {
    // Degenerate zero-variance case: avoid 0/0 NaN and collapse CI to [mean, mean].
    ciLow = clamp01(mean);
    ciHigh = clamp01(mean);
    z = mean > 0.5 ? Infinity : (mean < 0.5 ? -Infinity : 0);
  } else {
    ciLow = clamp01(mean - Z_95 * stdErr);
    ciHigh = clamp01(mean + Z_95 * stdErr);
    z = (mean - 0.5) / stdErr;
  }

  return {
    games: pairCount * 2,
    pairs: pairCount,
    wins,
    losses,
    draws,
    scoreRate: mean,
    stdDev,
    stdErr,
    ciLow,
    ciHigh,
    z,
  };
}

/**
 * Evaluates whether Candidate meets the time or memory performance-improvement gate.
 */
function evaluatePerformanceImprovement({
  perfSuiteResult,
  arenaPerfStats,
  perfImprovePct = 10,
  noPerfSuite = false,
}) {
  const wallRatio = toFiniteOrNull(perfSuiteResult?.wallRatio);
  const cpuRatio = toFiniteOrNull(perfSuiteResult?.cpuRatio);
  const peakRssRatio = toFiniteOrNull(perfSuiteResult?.peakRssRatio);

  const arenaWallRatio = safeArenaRatio(
    arenaPerfStats?.candidateMedianWallMs,
    arenaPerfStats?.baselineMedianWallMs
  );
  const arenaCpuRatio = safeArenaRatio(
    arenaPerfStats?.candidateMedianCpuMs,
    arenaPerfStats?.baselineMedianCpuMs
  );
  const arenaPeakRssRatio = safeArenaRatio(
    arenaPerfStats?.candidateMedianPeakRssBytes,
    arenaPerfStats?.baselineMedianPeakRssBytes,
    true
  );

  const base = {
    improved: false,
    timeWin: false,
    memoryWin: false,
    wallRatio,
    cpuRatio,
    peakRssRatio,
    arenaWallRatio,
    arenaCpuRatio,
    arenaPeakRssRatio,
  };

  if (noPerfSuite) {
    return { ...base, reason: 'Performance suite disabled (--no-perf-suite)' };
  }

  if (wallRatio === null || cpuRatio === null || peakRssRatio === null) {
    return { ...base, reason: 'Missing fixed-suite performance metrics' };
  }

  const rReq = 1 - perfImprovePct / 100;

  const timeWin =
    wallRatio <= rReq &&
    cpuRatio <= rReq &&
    peakRssRatio <= CROSS_DIM_CAP &&
    arenaWallRatio !== null &&
    arenaWallRatio <= ARENA_GUARDRAIL_CAP &&
    arenaCpuRatio !== null &&
    arenaCpuRatio <= ARENA_GUARDRAIL_CAP;

  const memoryWin =
    peakRssRatio <= rReq &&
    wallRatio <= CROSS_DIM_CAP &&
    cpuRatio <= CROSS_DIM_CAP &&
    arenaPeakRssRatio !== null &&
    arenaPeakRssRatio <= ARENA_GUARDRAIL_CAP;

  const improved = timeWin || memoryWin;
  let reason;
  if (timeWin && memoryWin) {
    reason = 'Time and memory performance targets met';
  } else if (timeWin) {
    reason = 'Time performance target met within memory and arena guardrails';
  } else if (memoryWin) {
    reason = 'Memory performance target met within time and arena guardrails';
  } else if (arenaWallRatio === null || arenaCpuRatio === null || arenaPeakRssRatio === null) {
    reason = 'Performance gate not met (missing or non-positive live arena metrics)';
  } else {
    reason = 'Performance improvement thresholds not met';
  }

  return {
    ...base,
    improved,
    reason,
    timeWin,
    memoryWin,
  };
}

/**
 * Applies the verdict precedence rules after a stage completes.
 */
function evaluateStageVerdict({
  pairs,
  reliability,
  perfSuiteResult,
  arenaPerfStats,
  perfImprovePct = 10,
  noPerfSuite = false,
  hasNextStage = false,
}) {
  const stats = computePairedStats(pairs);
  const perf = evaluatePerformanceImprovement({
    perfSuiteResult,
    arenaPerfStats,
    perfImprovePct,
    noPerfSuite,
  });

  const rel = reliability || {};
  const candidatePerfFailures = Number(rel.candidatePerfFailures || 0);
  const candidateNonTimeoutForfeits = Number(rel.candidateNonTimeoutForfeits || 0);
  const candidateTimeouts = Number(rel.candidateTimeouts || 0);
  const baselineTimeouts = Number(rel.baselineTimeouts || 0);

  const reasons = [];

  if (candidatePerfFailures > 0) {
    reasons.push(`Candidate had ${candidatePerfFailures} fixed-suite failure(s)`);
  }
  if (candidateNonTimeoutForfeits > 0) {
    reasons.push(`Candidate had ${candidateNonTimeoutForfeits} non-timeout arena forfeit(s)`);
  }
  if (candidateTimeouts > baselineTimeouts) {
    reasons.push(`Candidate timeouts (${candidateTimeouts}) exceeded baseline (${baselineTimeouts})`);
  }

  if (reasons.length > 0) {
    return {
      verdict: VERDICTS.FAIL_RELIABILITY,
      exitCode: EXIT_CODES.FAIL,
      shouldContinue: false,
      stats,
      perf,
      reasons,
    };
  }

  if (stats.ciLow > 0.50) {
    reasons.push(`95% CI lower bound (${stats.ciLow.toFixed(4)}) > 0.50`);
    return {
      verdict: VERDICTS.PASS_STRENGTH,
      exitCode: EXIT_CODES.PASS,
      shouldContinue: false,
      stats,
      perf,
      reasons,
    };
  }

  if (stats.ciHigh < 0.50) {
    reasons.push(`95% CI upper bound (${stats.ciHigh.toFixed(4)}) < 0.50`);
    return {
      verdict: VERDICTS.FAIL_REGRESSION,
      exitCode: EXIT_CODES.FAIL,
      shouldContinue: false,
      stats,
      perf,
      reasons,
    };
  }

  if (stats.ciLow >= NON_INFERIORITY_FLOOR && perf.improved) {
    reasons.push(`Non-inferiority CI lower bound (${stats.ciLow.toFixed(4)}) >= ${NON_INFERIORITY_FLOOR}`);
    reasons.push(perf.reason);
    return {
      verdict: VERDICTS.PASS_PERFORMANCE,
      exitCode: EXIT_CODES.PASS,
      shouldContinue: false,
      stats,
      perf,
      reasons,
    };
  }

  reasons.push(`95% CI [${stats.ciLow.toFixed(4)}, ${stats.ciHigh.toFixed(4)}] spans inconclusive region`);
  if (!perf.improved) {
    reasons.push(perf.reason);
  }

  return {
    verdict: VERDICTS.INCONCLUSIVE,
    exitCode: EXIT_CODES.INCONCLUSIVE,
    shouldContinue: Boolean(hasNextStage),
    stats,
    perf,
    reasons,
  };
}

export {
  EXIT_CODES,
  VERDICTS,
  median,
  geometricMean,
  computePairedStats,
  evaluatePerformanceImprovement,
  evaluateStageVerdict,
};
