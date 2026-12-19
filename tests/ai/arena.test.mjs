// jshint esversion: 8

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addTest, assert } from '../test_framework.mjs';
import {
  EXIT_CODES,
  VERDICTS,
  median,
  geometricMean,
  computePairedStats,
  evaluatePerformanceImprovement,
  evaluateStageVerdict,
} from './arena/verdict.mjs';
import { EngineProcess, FORFEIT_REASONS } from './arena/engineProcess.mjs';

function makePairs(specs) {
  const pairs = [];
  for (const { count, candidateScore, whiteWinner, blackWinner } of specs) {
    for (let i = 0; i < count; i++) {
      pairs.push({ candidateScore, whiteWinner, blackWinner });
    }
  }
  return pairs;
}

const GOOD_ARENA_STATS = {
  candidateMedianWallMs: 102,
  baselineMedianWallMs: 100,
  candidateMedianCpuMs: 102,
  baselineMedianCpuMs: 100,
  candidateMedianPeakRssBytes: 102 * 1024 * 1024,
  baselineMedianPeakRssBytes: 100 * 1024 * 1024,
};

const NO_FAILURES = {
  candidatePerfFailures: 0,
  candidateNonTimeoutForfeits: 0,
  candidateTimeouts: 0,
  baselineTimeouts: 0,
};

addTest('median handles odd, even, single, and empty arrays without mutating input', () => {
  const oddInput = [10, 2, 6];
  assert.equals(median(oddInput), 6);
  assert.deepEquals(oddInput, [10, 2, 6]);

  assert.equals(median([1, 2, 3, 4]), 2.5);
  assert.equals(median([42]), 42);
  assert.equals(median([]), 0);
});

addTest('geometricMean computes exact geometric mean of positive ratios', () => {
  const gm1 = geometricMean([0.5, 2.0]);
  assert.equals(Math.abs(gm1 - 1.0) < 1e-9, true);

  const gm2 = geometricMean([0.8, 0.8, 0.8]);
  assert.equals(Math.abs(gm2 - 0.8) < 1e-9, true);
});

addTest('computePairedStats handles degenerate zero-variance all-wins without NaN', () => {
  const pairs = makePairs([
    { count: 50, candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' },
  ]);
  const stats = computePairedStats(pairs);

  assert.equals(stats.games, 100);
  assert.equals(stats.pairs, 50);
  assert.equals(stats.wins, 100);
  assert.equals(stats.losses, 0);
  assert.equals(stats.draws, 0);
  assert.equals(stats.scoreRate, 1.0);
  assert.equals(stats.stdDev, 0);
  assert.equals(stats.stdErr, 0);
  assert.equals(stats.ciLow, 1.0);
  assert.equals(stats.ciHigh, 1.0);
  assert.equals(Number.isNaN(stats.z), false);
  assert.equals(stats.z > 1.96, true);
});

addTest('computePairedStats handles degenerate zero-variance all-draws and all-losses', () => {
  const drawPairs = makePairs([
    { count: 50, candidateScore: 0.5, whiteWinner: 'DRAW', blackWinner: 'DRAW' },
  ]);
  const drawStats = computePairedStats(drawPairs);
  assert.equals(drawStats.wins, 0);
  assert.equals(drawStats.losses, 0);
  assert.equals(drawStats.draws, 100);
  assert.equals(drawStats.scoreRate, 0.5);
  assert.equals(drawStats.ciLow, 0.5);
  assert.equals(drawStats.ciHigh, 0.5);
  assert.equals(drawStats.z, 0);

  const lossPairs = makePairs([
    { count: 50, candidateScore: 0.0, whiteWinner: 'BASELINE', blackWinner: 'BASELINE' },
  ]);
  const lossStats = computePairedStats(lossPairs);
  assert.equals(lossStats.scoreRate, 0);
  assert.equals(lossStats.ciLow, 0);
  assert.equals(lossStats.ciHigh, 0);
  assert.equals(Number.isNaN(lossStats.z), false);
  assert.equals(lossStats.z < -1.96, true);
});

addTest('computePairedStats handles mixed pairs and empty input', () => {
  const pairs = makePairs([
    { count: 30, candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' },
    { count: 20, candidateScore: 0.0, whiteWinner: 'BASELINE', blackWinner: 'BASELINE' },
  ]);
  const stats = computePairedStats(pairs);

  assert.equals(stats.games, 100);
  assert.equals(stats.pairs, 50);
  assert.equals(stats.wins, 60);
  assert.equals(stats.losses, 40);
  assert.equals(stats.draws, 0);
  assert.equals(Math.abs(stats.scoreRate - 0.6) < 1e-12, true);
  assert.equals(stats.stdErr > 0, true);
  assert.equals(stats.ciLow < 0.6, true);
  assert.equals(stats.ciHigh > 0.6, true);
  assert.equals(stats.z > 0, true);

  const emptyStats = computePairedStats([]);
  assert.equals(emptyStats.games, 0);
  assert.equals(emptyStats.pairs, 0);
  assert.equals(emptyStats.scoreRate, 0);
  assert.equals(Number.isNaN(emptyStats.z), false);
});

addTest('evaluatePerformanceImprovement enforces time win, memory win, guardrails, and --no-perf-suite', () => {
  // Time win
  const timeWin = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.88, peakRssRatio: 1.05 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(timeWin.improved, true);
  assert.equals(timeWin.timeWin, true);
  assert.equals(timeWin.memoryWin, false);

  // Fails time win if only wall improves
  const wallOnly = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.95, peakRssRatio: 1.05 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(wallOnly.improved, false);
  assert.equals(wallOnly.timeWin, false);

  // Fails time win if fixed RSS regresses > 1.10
  const rssRegress = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.88, peakRssRatio: 1.12 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(rssRegress.improved, false);

  // Fails time win if live arena wall regresses > 1.05
  const arenaWallRegress = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.88, peakRssRatio: 1.05 },
    arenaPerfStats: { ...GOOD_ARENA_STATS, candidateMedianWallMs: 108 },
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(arenaWallRegress.improved, false);

  // Memory win
  const memWin = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 1.05, cpuRatio: 1.05, peakRssRatio: 0.88 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(memWin.improved, true);
  assert.equals(memWin.memoryWin, true);
  assert.equals(memWin.timeWin, false);

  // Fails memory win if fixed wall regresses > 1.10
  const memWallRegress = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 1.12, cpuRatio: 1.02, peakRssRatio: 0.85 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(memWallRegress.improved, false);

  // --no-perf-suite always yields improved: false
  const disabled = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.5, cpuRatio: 0.5, peakRssRatio: 0.5 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: true,
  });
  assert.equals(disabled.improved, false);
});

addTest('evaluatePerformanceImprovement handles missing inputs and zero/non-positive baselines without NaN', () => {
  const missingPerf = evaluatePerformanceImprovement({
    perfSuiteResult: null,
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(missingPerf.improved, false);
  assert.equals(Number.isNaN(missingPerf.arenaWallRatio), false);

  const missingArena = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.88, peakRssRatio: 0.85 },
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(missingArena.improved, false);
  assert.isNull(missingArena.arenaWallRatio);
  assert.isNull(missingArena.arenaCpuRatio);
  assert.isNull(missingArena.arenaPeakRssRatio);

  const zeroRss = evaluatePerformanceImprovement({
    perfSuiteResult: { wallRatio: 1.0, cpuRatio: 1.0, peakRssRatio: 0.85 },
    arenaPerfStats: {
      candidateMedianWallMs: 0,
      baselineMedianWallMs: 0,
      candidateMedianCpuMs: 0,
      baselineMedianCpuMs: 0,
      candidateMedianPeakRssBytes: 100,
      baselineMedianPeakRssBytes: 0,
    },
    perfImprovePct: 10,
    noPerfSuite: false,
  });
  assert.equals(zeroRss.improved, false);
  assert.equals(zeroRss.memoryWin, false);
  assert.equals(Number.isNaN(zeroRss.arenaWallRatio), false);
  assert.equals(Number.isNaN(zeroRss.arenaCpuRatio), false);
  assert.isNull(zeroRss.arenaPeakRssRatio);
});

addTest('evaluateStageVerdict returns FAIL_RELIABILITY first even with 1.0 score', () => {
  const winningPairs = makePairs([
    { count: 50, candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' },
  ]);

  const perfFail = evaluateStageVerdict({
    pairs: winningPairs,
    reliability: { ...NO_FAILURES, candidatePerfFailures: 1 },
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: true,
  });
  assert.equals(perfFail.verdict, VERDICTS.FAIL_RELIABILITY);
  assert.equals(perfFail.exitCode, EXIT_CODES.FAIL);
  assert.equals(perfFail.shouldContinue, false);

  const forfeitFail = evaluateStageVerdict({
    pairs: winningPairs,
    reliability: { ...NO_FAILURES, candidateNonTimeoutForfeits: 1 },
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: true,
  });
  assert.equals(forfeitFail.verdict, VERDICTS.FAIL_RELIABILITY);
  assert.equals(forfeitFail.exitCode, EXIT_CODES.FAIL);
  assert.equals(forfeitFail.shouldContinue, false);

  const timeoutFail = evaluateStageVerdict({
    pairs: winningPairs,
    reliability: { ...NO_FAILURES, candidateTimeouts: 2, baselineTimeouts: 1 },
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: true,
  });
  assert.equals(timeoutFail.verdict, VERDICTS.FAIL_RELIABILITY);
  assert.equals(timeoutFail.exitCode, EXIT_CODES.FAIL);
  assert.equals(timeoutFail.shouldContinue, false);
});

addTest('evaluateStageVerdict handles PASS_STRENGTH, FAIL_REGRESSION, PASS_PERFORMANCE, and INCONCLUSIVE', () => {
  // PASS (STRENGTH): CI_low > 0.50
  const strongPairs = makePairs([
    { count: 40, candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' },
    { count: 10, candidateScore: 0.5, whiteWinner: 'DRAW', blackWinner: 'DRAW' },
  ]);
  const strengthResult = evaluateStageVerdict({
    pairs: strongPairs,
    reliability: NO_FAILURES,
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: true,
  });
  assert.equals(strengthResult.verdict, VERDICTS.PASS_STRENGTH);
  assert.equals(strengthResult.exitCode, EXIT_CODES.PASS);
  assert.equals(strengthResult.shouldContinue, false);

  // FAIL (REGRESSION): CI_high < 0.50
  const weakPairs = makePairs([
    { count: 40, candidateScore: 0.0, whiteWinner: 'BASELINE', blackWinner: 'BASELINE' },
    { count: 10, candidateScore: 0.5, whiteWinner: 'DRAW', blackWinner: 'DRAW' },
  ]);
  const regressionResult = evaluateStageVerdict({
    pairs: weakPairs,
    reliability: { ...NO_FAILURES, candidateTimeouts: 1, baselineTimeouts: 1 },
    perfSuiteResult: { wallRatio: 0.5, cpuRatio: 0.5, peakRssRatio: 0.5 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
    hasNextStage: true,
  });
  assert.equals(regressionResult.verdict, VERDICTS.FAIL_REGRESSION);
  assert.equals(regressionResult.exitCode, EXIT_CODES.FAIL);
  assert.equals(regressionResult.shouldContinue, false);

  // PASS (PERFORMANCE): CI_low >= 0.45 and performanceImproved === true
  const drawPairs = makePairs([
    { count: 50, candidateScore: 0.5, whiteWinner: 'DRAW', blackWinner: 'DRAW' },
  ]);
  const perfPassResult = evaluateStageVerdict({
    pairs: drawPairs,
    reliability: NO_FAILURES,
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.85, peakRssRatio: 1.0 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
    hasNextStage: true,
  });
  assert.equals(perfPassResult.verdict, VERDICTS.PASS_PERFORMANCE);
  assert.equals(perfPassResult.exitCode, EXIT_CODES.PASS);
  assert.equals(perfPassResult.shouldContinue, false);

  // Gray zone (CI_low ~ 0.407, CI_high ~ 0.593) -> INCONCLUSIVE
  const grayPairs = makePairs([
    { count: 11, candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' },
    { count: 11, candidateScore: 0.0, whiteWinner: 'BASELINE', blackWinner: 'BASELINE' },
    { count: 28, candidateScore: 0.5, whiteWinner: 'DRAW', blackWinner: 'DRAW' },
  ]);
  const grayContinue = evaluateStageVerdict({
    pairs: grayPairs,
    reliability: NO_FAILURES,
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.85, peakRssRatio: 1.0 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
    hasNextStage: true,
  });
  assert.equals(grayContinue.stats.ciLow < 0.45, true);
  assert.equals(grayContinue.stats.ciHigh > 0.50, true);
  assert.equals(grayContinue.verdict, VERDICTS.INCONCLUSIVE);
  assert.equals(grayContinue.shouldContinue, true);

  const grayFinal = evaluateStageVerdict({
    pairs: grayPairs,
    reliability: NO_FAILURES,
    perfSuiteResult: { wallRatio: 0.85, cpuRatio: 0.85, peakRssRatio: 1.0 },
    arenaPerfStats: GOOD_ARENA_STATS,
    perfImprovePct: 10,
    noPerfSuite: false,
    hasNextStage: false,
  });
  assert.equals(grayFinal.verdict, VERDICTS.INCONCLUSIVE);
  assert.equals(grayFinal.exitCode, EXIT_CODES.INCONCLUSIVE);
  assert.equals(grayFinal.shouldContinue, false);
});

function createMockRepo({ engineSource, utilsSource, boardSource }) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'power-arena-test-'));
  fs.mkdirSync(path.join(repoRoot, 'core'), { recursive: true });
  fs.mkdirSync(path.join(repoRoot, 'ai'), { recursive: true });

  const defaultUtils = [
    'let disabled = false;',
    'export function wasLoggingDisabled() { return disabled; }',
    'export default {',
    '  disableLogging() { disabled = true; },',
    '};',
  ].join('\n');

  const defaultBoard = [
    'export function Board(state) { this.state = state; }',
    'Board.fromJson = (json) => new Board(json);',
  ].join('\n');

  fs.writeFileSync(path.join(repoRoot, 'core', 'utils.mjs'), utilsSource || defaultUtils);
  fs.writeFileSync(path.join(repoRoot, 'core', 'board.mjs'), boardSource || defaultBoard);
  fs.writeFileSync(path.join(repoRoot, 'ai', 'engine.mjs'), engineSource);

  return {
    repoRoot,
    cleanup() {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    },
  };
}

addTest('FORFEIT_REASONS exposes frozen canonical forfeit constants', () => {
  assert.equals(Object.isFrozen(FORFEIT_REASONS), true);
  assert.deepEquals(FORFEIT_REASONS, {
    TIMEOUT: 'FORFEIT_TIMEOUT',
    CRASH: 'FORFEIT_CRASH',
    OOM: 'FORFEIT_OOM',
    NULL_ACTION: 'FORFEIT_NULL_ACTION',
    ILLEGAL_MOVE: 'FORFEIT_ILLEGAL_MOVE',
  });
});

addTest('EngineProcess falls back to Engine constructor, passes maxHeapMb, silences logs, and collects metrics', async () => {
  const repo = createMockRepo({
    engineSource: [
      'import { wasLoggingDisabled } from "../core/utils.mjs";',
      'export function Engine({ maxDepth, playingSide, timeLimitMillis }) {',
      '  this.cacheHits = 7;',
      '  this.whiteCache = { totalSize: () => 11 };',
      '  this.blackCache = { totalSize: () => 13 };',
      '  this.computeMove = (board) => {',
      '    console.log("NOISY_STDOUT_SHOULD_NOT_LEAK");',
      '    console.error("NOISY_STDERR_SHOULD_NOT_LEAK");',
      '    const start = performance.now();',
      '    while (performance.now() - start < 5) {}',
      '    return {',
      '      score: 1.5,',
      '      depth: maxDepth,',
      '      action: {',
      '        type: "MOVE",',
      '        side: playingSide,',
      '        timeLimitMillis,',
      '        execArgv: process.execArgv,',
      '        loggingDisabled: wasLoggingDisabled(),',
      '        turn: board.state.turn,',
      '      },',
      '    };',
      '  };',
      '}',
    ].join('\n'),
  });

  const proc = new EngineProcess({
    repoRoot: repo.repoRoot,
    side: 'WHITE',
    maxDepth: 2,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await proc.start();
    const first = await proc.computeMove({ turn: 1 }, { moveTimeoutMs: 2000 });
    assert.equals(first.ok, true);
    assert.equals(first.action.type, 'MOVE');
    assert.equals(first.action.side, 'WHITE');
    assert.equals(first.action.timeLimitMillis, 5000);
    assert.equals(first.action.turn, 1);
    assert.equals(first.action.loggingDisabled, true);
    assert.equals(first.action.execArgv.includes('--max-old-space-size=64'), true);
    assert.equals(first.score, 1.5);
    assert.equals(first.depth, 2);
    assert.equals(first.wallMs > 0, true);
    assert.equals(first.cpuTotalMs > 0, true);
    assert.equals(first.rssBytes > 0, true);
    assert.equals(first.peakRssBytes >= first.rssBytes, true);
    assert.equals(first.heapUsedBytes > 0, true);
    assert.equals(first.peakHeapUsedBytes >= first.heapUsedBytes, true);
    assert.equals(first.cacheHits, 7);
    assert.equals(first.cacheSize, 24);

    const second = await proc.computeMove({ turn: 2 }, { moveTimeoutMs: 2000 });
    assert.equals(second.ok, true);
    assert.equals(second.action.turn, 2);
    assert.equals(second.peakRssBytes >= first.peakRssBytes, true);
    assert.equals(second.peakHeapUsedBytes >= first.peakHeapUsedBytes, true);
  } finally {
    await proc.stop();
    repo.cleanup();
  }
});

addTest('EngineProcess prefers createEngine hook over Engine constructor and handles absent caches', async () => {
  const repo = createMockRepo({
    engineSource: [
      'export function Engine() {',
      '  throw new Error("Engine constructor should not be called when createEngine exists");',
      '}',
      'export function createEngine({ side, maxDepth, timeLimitMillis }) {',
      '  return {',
      '    computeMove() {',
      '      return {',
      '        score: 0.25,',
      '        depth: maxDepth,',
      '        action: { usedFactory: true, side, maxDepth, timeLimitMillis },',
      '      };',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const proc = new EngineProcess({
    repoRoot: repo.repoRoot,
    side: 'BLACK',
    maxDepth: 4,
    timeLimitMillis: 1234,
    maxHeapMb: 64,
  });

  try {
    await proc.start();
    const res = await proc.computeMove({}, { moveTimeoutMs: 2000 });
    assert.equals(res.ok, true);
    assert.equals(res.action.usedFactory, true);
    assert.equals(res.action.side, 'BLACK');
    assert.equals(res.action.maxDepth, 4);
    assert.equals(res.action.timeLimitMillis, 1234);
    assert.isNull(res.cacheHits);
    assert.isNull(res.cacheSize);
  } finally {
    await proc.stop();
    repo.cleanup();
  }
});

addTest('EngineProcess enforces hard move timeout with SIGKILL and returns FORFEIT_TIMEOUT', async () => {
  const repo = createMockRepo({
    engineSource: [
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      while (true) {}',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const proc = new EngineProcess({
    repoRoot: repo.repoRoot,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await proc.start();
    const start = performance.now();
    const res = await proc.computeMove({}, { moveTimeoutMs: 120 });
    const elapsed = performance.now() - start;

    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.TIMEOUT);
    assert.equals(elapsed < 1000, true);
    assert.equals(res.wallMs >= 100, true);
    assert.equals(typeof res.error, 'string');
  } finally {
    await proc.stop();
    repo.cleanup();
  }
});

addTest('EngineProcess classifies synchronous throw and unexpected exit as FORFEIT_CRASH', async () => {
  const throwRepo = createMockRepo({
    engineSource: [
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      throw new Error("intentional engine boom");',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const throwProc = new EngineProcess({
    repoRoot: throwRepo.repoRoot,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await throwProc.start();
    const res = await throwProc.computeMove({}, { moveTimeoutMs: 2000 });
    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(res.error.includes('intentional engine boom'), true);
    assert.equals(res.wallMs >= 0, true);
  } finally {
    await throwProc.stop();
    throwRepo.cleanup();
  }

  const exitRepo = createMockRepo({
    engineSource: [
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      process.exit(2);',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const exitProc = new EngineProcess({
    repoRoot: exitRepo.repoRoot,
    side: 'BLACK',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await exitProc.start();
    const res = await exitProc.computeMove({}, { moveTimeoutMs: 2000 });
    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(res.wallMs >= 0, true);
  } finally {
    await exitProc.stop();
    exitRepo.cleanup();
  }
});

addTest('EngineProcess classifies V8 OOM stderr signature with non-zero exit as FORFEIT_OOM', async () => {
  const repo = createMockRepo({
    engineSource: [
      'import fs from "node:fs";',
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      fs.writeSync(2, "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\\n");',
      '      process.exit(134);',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const proc = new EngineProcess({
    repoRoot: repo.repoRoot,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 32,
  });

  try {
    await proc.start();
    const res = await proc.computeMove({}, { moveTimeoutMs: 2000 });
    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.OOM);
    assert.equals(res.wallMs >= 0, true);
    assert.equals(res.error.includes('JavaScript heap out of memory'), true);
  } finally {
    await proc.stop();
    repo.cleanup();
  }
});

function createMockHost(hostSource) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'power-arena-host-'));
  const hostPath = path.join(dir, 'mockHost.mjs');
  fs.writeFileSync(hostPath, hostSource);
  return {
    dir,
    hostPath,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

addTest('EngineProcess ignores buffered move IPC message emitted after timeout SIGKILL begins', async () => {
  const host = createMockHost([
    'let keepAlive = null;',
    'process.on("message", (msg) => {',
    '  if (msg.type === "init") {',
    '    process.send({ type: "ready" });',
    '  } else if (msg.type === "computeMove") {',
    '    keepAlive = setInterval(() => {}, 1000);',
    '  } else if (msg.type === "shutdown") {',
    '    if (keepAlive) clearInterval(keepAlive);',
    '    process.exit(0);',
    '  }',
    '});',
  ].join('\n'));

  const proc = new EngineProcess({
    repoRoot: host.dir,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
    hostPath: host.hostPath,
  });

  try {
    await proc.start();
    const child = proc.child;
    const origKill = child.kill.bind(child);
    let injected = false;
    child.kill = (sig) => {
      if (!injected && sig === 'SIGKILL') {
        injected = true;
        child.emit('message', {
          type: 'move',
          requestId: 1,
          action: { type: 'MOVE' },
          score: 1,
          depth: 1,
          wallMs: 1,
          cpuUserMs: 1,
          cpuSystemMs: 0,
          cpuTotalMs: 1,
          heapUsedBytes: 1,
          rssBytes: 1,
          peakHeapUsedBytes: 1,
          peakRssBytes: 1,
          cacheHits: null,
          cacheSize: null,
        });
      }
      return origKill(sig);
    };

    const res = await proc.computeMove({}, { moveTimeoutMs: 50 });
    assert.equals(injected, true);
    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.TIMEOUT);
  } finally {
    await proc.stop();
    host.cleanup();
  }
});

addTest('EngineProcess keeps reported FORFEIT_CRASH when move timeout elapses during error close wait', async () => {
  const host = createMockHost([
    'let keepAlive = null;',
    'process.on("message", (msg) => {',
    '  if (msg.type === "init") {',
    '    process.send({ type: "ready" });',
    '  } else if (msg.type === "computeMove") {',
    '    keepAlive = setInterval(() => {}, 1000);',
    '    process.send({ type: "error", requestId: msg.requestId, message: "late engine boom" });',
    '  } else if (msg.type === "shutdown") {',
    '    if (keepAlive) clearInterval(keepAlive);',
    '    process.exit(0);',
    '  }',
    '});',
  ].join('\n'));

  const proc = new EngineProcess({
    repoRoot: host.dir,
    side: 'BLACK',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
    hostPath: host.hostPath,
  });

  try {
    await proc.start();
    const res = await proc.computeMove({}, { moveTimeoutMs: 50 });
    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(res.error.includes('late engine boom'), true);
  } finally {
    await proc.stop();
    host.cleanup();
  }
});
