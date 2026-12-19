// jshint esversion: 8

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import {
  EngineProcess,
  FORFEIT_REASONS,
} from './arena/engineProcess.mjs';
import {
  canonicalBoardKey,
  playGame,
  playPair,
  FORFEIT_REASONS as REFEREE_FORFEIT_REASONS,
} from './arena/referee.mjs';
import { WARMUP_POSITION, PERF_POSITIONS } from './arena/perfPositions.mjs';
import { runPerfSuite } from './arena/perfSuite.mjs';
import {
  getGitContext,
  createBaselineWorktree,
} from './arena/worktree.mjs';
import {
  parseArenaArgs,
  aggregateArenaPerf,
  runStagedArena,
  formatSummaryReport,
  buildJsonReport,
} from './arena/cli.mjs';
import { Board } from '../../core/board.mjs';
import { GameStatus, MoveType, PieceType, Side } from '../../core/power.common.mjs';
import { genActions } from '../../ai/eval.mjs';
import utils from '../../core/utils.mjs';
import { Rook } from '../../core/rook.mjs';
import { King } from '../../core/king.mjs';
import {
  whtPawn,
  blkPawn,
  whtKnight,
  whtRook,
  blkRook,
  whtKing,
  blkKing,
} from '../power_test_utils.mjs';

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

function makeBoardWithPieces(pieces, extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board({ squares, ...extra });
}

function createStubProcessFactory(handlers, tracker = null) {
  let nextId = 1;
  return (opts) => {
    const id = nextId++;
    const handler = handlers[opts.repoRoot];
    let started = false;
    let stopped = false;
    let moveIndex = 0;

    if (tracker) {
      tracker.created.push({ id, ...opts });
    }

    return {
      async start() {
        started = true;
        if (tracker) {
          tracker.activeCount++;
          tracker.maxActiveCount = Math.max(tracker.maxActiveCount, tracker.activeCount);
          tracker.events.push({ type: 'start', id, side: opts.side, repoRoot: opts.repoRoot });
        }
        if (handler && typeof handler.onStart === 'function') {
          await handler.onStart(opts);
        }
      },
      async computeMove(boardJson, callOpts) {
        if (!started || stopped) {
          throw new Error('Stub process computeMove called when not running');
        }
        const idx = moveIndex++;
        if (typeof handler === 'function') {
          return handler({ boardJson, moveIndex: idx, side: opts.side, callOpts });
        }
        if (handler && typeof handler.computeMove === 'function') {
          return handler.computeMove({ boardJson, moveIndex: idx, side: opts.side, callOpts });
        }
        return {
          ok: true,
          action: null,
          wallMs: 5,
          cpuTotalMs: 4,
          peakRssBytes: 10 * 1024 * 1024,
          peakHeapUsedBytes: 5 * 1024 * 1024,
          cacheHits: 1,
        };
      },
      async stop() {
        if (!stopped) {
          stopped = true;
          if (tracker && started) {
            tracker.activeCount--;
          }
          if (tracker) {
            tracker.stops.push({ id, side: opts.side, repoRoot: opts.repoRoot });
            tracker.events.push({ type: 'stop', id, side: opts.side, repoRoot: opts.repoRoot });
          }
        }
      },
    };
  };
}

function okMove(src, dst, extra = {}) {
  return {
    ok: true,
    action: { src, dst, ...extra },
    wallMs: 12,
    cpuTotalMs: 10,
    peakRssBytes: 32 * 1024 * 1024,
    peakHeapUsedBytes: 16 * 1024 * 1024,
    cacheHits: 3,
  };
}

addTest('referee re-exports FORFEIT_REASONS', () => {
  assert.equals(REFEREE_FORFEIT_REASONS, FORFEIT_REASONS);
});

addTest('canonicalBoardKey distinguishes pieces, power, sideToMove, enPassant, and canCastle', () => {
  // [null, whtPawn] vs [null, whtKnight] vs [null, whtKing]
  const boardPawn = makeBoardWithPieces([whtPawn(1, 6)]);
  const boardKnight = makeBoardWithPieces([whtKnight(1, 6)]);
  const boardKing = makeBoardWithPieces([whtKing(1, 6)]);
  assert.equals(
    canonicalBoardKey(boardPawn, Side.WHITE) !== canonicalBoardKey(boardKnight, Side.WHITE),
    true
  );
  assert.equals(
    canonicalBoardKey(boardKnight, Side.WHITE) !== canonicalBoardKey(boardKing, Side.WHITE),
    true
  );

  // power = 0 vs -1 vs -4 vs +4
  const p0 = canonicalBoardKey(makeBoardWithPieces([whtPawn(0, 6, 0)]), Side.WHITE);
  const pm1 = canonicalBoardKey(makeBoardWithPieces([whtPawn(0, 6, -1)]), Side.WHITE);
  const pm4 = canonicalBoardKey(makeBoardWithPieces([whtPawn(0, 6, -4)]), Side.WHITE);
  const pp4 = canonicalBoardKey(makeBoardWithPieces([whtPawn(0, 6, 4)]), Side.WHITE);
  assert.equals(new Set([p0, pm1, pm4, pp4]).size, 4);

  // sideToMove WHITE vs BLACK
  assert.equals(
    canonicalBoardKey(boardPawn, Side.WHITE) !== canonicalBoardKey(boardPawn, Side.BLACK),
    true
  );

  // enPassant presence / coordinates / side
  const epNone = canonicalBoardKey(boardPawn, Side.WHITE);
  const epA = canonicalBoardKey(
    makeBoardWithPieces([whtPawn(1, 6)], { enPassant: blkPawn(2, 3) }),
    Side.WHITE
  );
  const epB = canonicalBoardKey(
    makeBoardWithPieces([whtPawn(1, 6)], { enPassant: blkPawn(3, 3) }),
    Side.WHITE
  );
  const epC = canonicalBoardKey(
    makeBoardWithPieces([whtPawn(1, 6)], { enPassant: whtPawn(2, 3) }),
    Side.WHITE
  );
  assert.equals(new Set([epNone, epA, epB, epC]).size, 4);

  // canCastle true vs false
  const castleTrue = canonicalBoardKey(
    makeBoardWithPieces([new Rook({ position: [0, 7], side: Side.WHITE, canCastle: true })]),
    Side.WHITE
  );
  const castleFalse = canonicalBoardKey(
    makeBoardWithPieces([new Rook({ position: [0, 7], side: Side.WHITE, canCastle: false })]),
    Side.WHITE
  );
  assert.equals(castleTrue !== castleFalse, true);

  const kingCastleTrue = canonicalBoardKey(
    makeBoardWithPieces([new King({ position: [2, 7], side: Side.WHITE, canCastle: true })]),
    Side.WHITE
  );
  const kingCastleFalse = canonicalBoardKey(
    makeBoardWithPieces([new King({ position: [2, 7], side: Side.WHITE, canCastle: false })]),
    Side.WHITE
  );
  assert.equals(kingCastleTrue !== kingCastleFalse, true);
});

addTest('playGame detects normal win when enemy King dies and records per-engine stats', async () => {
  // Target King has power -60 so win odds = 1 - 2^-61 === 1.0 in float64 (deterministic).
  const initialBoard = makeBoardWithPieces([
    whtKing(2, 7),
    whtRook(0, 5),
    blkKing(0, 0, -60),
  ]);

  const tracker = { created: [], stops: [], events: [], activeCount: 0, maxActiveCount: 0 };
  const createProcess = createStubProcessFactory(
    {
      candidate: ({ moveIndex }) => {
        if (moveIndex === 0) {
          return {
            ok: true,
            action: { src: [0, 5], dst: [0, 0] },
            wallMs: 15,
            cpuTotalMs: 11,
            peakRssBytes: 40 * 1024 * 1024,
            peakHeapUsedBytes: 20 * 1024 * 1024,
            cacheHits: 9,
          };
        }
        return okMove([2, 7], [2, 6]);
      },
      baseline: () => okMove([0, 0], [1, 0]),
    },
    tracker
  );

  const result = await playGame({
    gameId: 'g1',
    pairId: 1,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxDepth: 2,
    timeLimitMillis: 5000,
    moveTimeoutMs: 5000,
    maxHeapMb: 256,
    maxPlies: 20,
    repetitionLimit: 3,
    initialBoard,
    createProcess,
  });

  assert.equals(result.gameId, 'g1');
  assert.equals(result.pairId, 1);
  assert.equals(result.candidateSide, Side.WHITE);
  assert.equals(result.winner, 'CANDIDATE');
  assert.equals(result.terminationReason, GameStatus.WHITE_WON);
  assert.equals(result.plies, 1);
  assert.isNull(result.candidateForfeitReason);
  assert.isNull(result.baselineForfeitReason);
  assert.equals(result.candidateStats.moves, 1);
  assert.deepEquals(result.candidateStats.wallMsList, [15]);
  assert.deepEquals(result.candidateStats.cpuTotalMsList, [11]);
  assert.equals(result.candidateStats.peakRssBytes, 40 * 1024 * 1024);
  assert.equals(result.candidateStats.peakHeapUsedBytes, 20 * 1024 * 1024);
  assert.equals(result.candidateStats.totalCacheHits, 9);
  assert.equals(result.baselineStats.moves, 0);
  assert.equals(tracker.stops.length, 2);
  assert.equals(tracker.activeCount, 0);
});

addTest('playGame handles default ROOK promotion, explicit KNIGHT promotion, and invalid promotion forfeit', async () => {
  // 1. Omitted action.promotion defaults to PieceType.ROOK
  const boardDefault = makeBoardWithPieces([
    whtKing(4, 7),
    whtPawn(0, 1),
    blkKing(4, 0),
  ]);
  let blackObservedSquares = null;
  const resDefault = await playGame({
    gameId: 'promo-default',
    pairId: 1,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 2,
    repetitionLimit: 3,
    initialBoard: boardDefault,
    createProcess: createStubProcessFactory({
      candidate: () => okMove([0, 1], [0, 0]),
      baseline: ({ boardJson }) => {
        blackObservedSquares = boardJson.squares;
        return okMove([4, 0], [3, 0]);
      },
    }),
  });
  assert.equals(resDefault.winner, 'DRAW');
  assert.equals(resDefault.terminationReason, 'DRAW_MAX_PLIES');
  assert.equals(blackObservedSquares[0][0].type, PieceType.ROOK);
  assert.equals(blackObservedSquares[0][0].side, Side.WHITE);

  // 2. Explicit action.promotion: PieceType.KNIGHT promotes to Knight
  const boardKnight = makeBoardWithPieces([
    whtKing(4, 7),
    whtPawn(0, 1),
    blkKing(4, 0),
  ]);
  let blackObservedKnight = null;
  const resKnight = await playGame({
    gameId: 'promo-knight',
    pairId: 2,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 2,
    repetitionLimit: 3,
    initialBoard: boardKnight,
    createProcess: createStubProcessFactory({
      candidate: () => okMove([0, 1], [0, 0], { promotion: PieceType.KNIGHT }),
      baseline: ({ boardJson }) => {
        blackObservedKnight = boardJson.squares;
        return okMove([4, 0], [3, 0]);
      },
    }),
  });
  assert.equals(resKnight.winner, 'DRAW');
  assert.equals(blackObservedKnight[0][0].type, PieceType.KNIGHT);

  // 3. Invalid action.promotion: PieceType.KING forfeits with FORFEIT_ILLEGAL_MOVE
  const boardInvalid = makeBoardWithPieces([
    whtKing(4, 7),
    whtPawn(0, 1),
    blkKing(4, 0),
  ]);
  const resInvalid = await playGame({
    gameId: 'promo-invalid',
    pairId: 3,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 4,
    repetitionLimit: 3,
    initialBoard: boardInvalid,
    createProcess: createStubProcessFactory({
      candidate: () => okMove([0, 1], [0, 0], { promotion: PieceType.KING }),
      baseline: () => okMove([4, 0], [3, 0]),
    }),
  });
  assert.equals(resInvalid.winner, 'BASELINE');
  assert.equals(resInvalid.terminationReason, FORFEIT_REASONS.ILLEGAL_MOVE);
  assert.equals(resInvalid.candidateForfeitReason, FORFEIT_REASONS.ILLEGAL_MOVE);
  assert.isNull(resInvalid.baselineForfeitReason);
});

addTest('playGame detects 3-fold canonical repetition and maxPlies cutoff', async () => {
  // Use Rooks that have already moved (canCastle: false) so initial key repeats after 4 plies.
  const repBoard = makeBoardWithPieces([
    whtKing(4, 7),
    new Rook({ position: [0, 7], side: Side.WHITE, canCastle: false }),
    blkKing(4, 0),
    new Rook({ position: [0, 0], side: Side.BLACK, canCastle: false }),
  ]);

  const repFactory = createStubProcessFactory({
    candidate: ({ moveIndex }) =>
      moveIndex % 2 === 0 ? okMove([0, 7], [0, 6]) : okMove([0, 6], [0, 7]),
    baseline: ({ moveIndex }) =>
      moveIndex % 2 === 0 ? okMove([0, 0], [0, 1]) : okMove([0, 1], [0, 0]),
  });

  const repResult = await playGame({
    gameId: 'rep',
    pairId: 1,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 20,
    repetitionLimit: 3,
    initialBoard: repBoard,
    createProcess: repFactory,
  });
  assert.equals(repResult.winner, 'DRAW');
  assert.equals(repResult.terminationReason, 'DRAW_REPETITION');
  assert.equals(repResult.plies, 8);

  // Max plies cutoff at 4
  const maxPliesResult = await playGame({
    gameId: 'maxplies',
    pairId: 2,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 4,
    repetitionLimit: 3,
    initialBoard: repBoard,
    createProcess: repFactory,
  });
  assert.equals(maxPliesResult.winner, 'DRAW');
  assert.equals(maxPliesResult.terminationReason, 'DRAW_MAX_PLIES');
  assert.equals(maxPliesResult.plies, 4);

  // Stops on core/board.mjs GameStatus.DRAW even when repetitionLimit > 3
  const boardDrawResult = await playGame({
    gameId: 'board-draw',
    pairId: 3,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 20,
    repetitionLimit: 5,
    initialBoard: repBoard,
    createProcess: repFactory,
  });
  assert.equals(boardDrawResult.winner, 'DRAW');
  assert.equals(boardDrawResult.terminationReason, 'DRAW_REPETITION');
  assert.equals(boardDrawResult.plies, 8);
  assert.isNull(boardDrawResult.candidateForfeitReason);
  assert.isNull(boardDrawResult.baselineForfeitReason);

  // Stops on core/board.mjs GameStatus.DRAW via 40-halfmove no-progress clock
  const noProgressBoard = makeBoardWithPieces(
    [
      whtKing(4, 7),
      whtKnight(1, 7),
      blkKing(4, 0),
      blkRook(0, 0),
    ],
    { halfMoveClock: 39, sideToMove: Side.WHITE }
  );
  const noProgressFactory = createStubProcessFactory({
    candidate: () => okMove([1, 7], [1, 6]),
    baseline: () => okMove([0, 0], [0, 1]),
  });
  const noProgressResult = await playGame({
    gameId: 'board-no-progress-draw',
    pairId: 4,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxPlies: 20,
    repetitionLimit: 3,
    initialBoard: noProgressBoard,
    createProcess: noProgressFactory,
  });
  assert.equals(noProgressResult.winner, 'DRAW');
  assert.equals(noProgressResult.terminationReason, 'DRAW_NO_PROGRESS');
  assert.equals(noProgressResult.plies, 1);
  assert.isNull(noProgressResult.candidateForfeitReason);
  assert.isNull(noProgressResult.baselineForfeitReason);
});

addTest('playGame classifies all forfeit reasons and always calls stop() in finally', async () => {
  const board = makeBoardWithPieces([
    whtKing(4, 7),
    whtRook(0, 7),
    blkKing(4, 0),
    blkRook(0, 0),
  ]);

  const cases = [
    {
      name: 'null action',
      candidateResult: { ok: true, action: null, wallMs: 1, cpuTotalMs: 1 },
      expectedReason: FORFEIT_REASONS.NULL_ACTION,
    },
    {
      name: 'src === dst',
      candidateResult: okMove([0, 7], [0, 7]),
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
    },
    {
      name: 'off-board dst',
      candidateResult: okMove([0, 7], [5, 7]),
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
    },
    {
      name: 'opponent piece at src',
      candidateResult: okMove([0, 0], [0, 1]),
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
    },
    {
      name: 'invalid piece geometry via board.makeMove',
      candidateResult: okMove([0, 7], [1, 6]),
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
    },
    {
      name: 'timeout',
      candidateResult: { ok: false, forfeitReason: FORFEIT_REASONS.TIMEOUT, wallMs: 100 },
      expectedReason: FORFEIT_REASONS.TIMEOUT,
    },
    {
      name: 'crash',
      candidateResult: { ok: false, forfeitReason: FORFEIT_REASONS.CRASH, wallMs: 10 },
      expectedReason: FORFEIT_REASONS.CRASH,
    },
    {
      name: 'oom',
      candidateResult: { ok: false, forfeitReason: FORFEIT_REASONS.OOM, wallMs: 10 },
      expectedReason: FORFEIT_REASONS.OOM,
    },
  ];

  for (const tc of cases) {
    const tracker = { created: [], stops: [], events: [], activeCount: 0, maxActiveCount: 0 };
    const res = await playGame({
      gameId: `forfeit-${tc.name}`,
      pairId: 1,
      candidateSide: Side.WHITE,
      baselineRoot: 'baseline',
      candidateRoot: 'candidate',
      maxPlies: 10,
      repetitionLimit: 3,
      initialBoard: board,
      createProcess: createStubProcessFactory(
        {
          candidate: () => tc.candidateResult,
          baseline: () => okMove([0, 0], [0, 1]),
        },
        tracker
      ),
    });

    assert.equals(res.winner, 'BASELINE', `case ${tc.name} winner`);
    assert.equals(res.terminationReason, tc.expectedReason, `case ${tc.name} reason`);
    assert.equals(res.candidateForfeitReason, tc.expectedReason, `case ${tc.name} candidateForfeit`);
    assert.isNull(res.baselineForfeitReason, `case ${tc.name} baselineForfeit`);
    assert.equals(tracker.stops.length, 2, `case ${tc.name} stops both`);
    assert.equals(tracker.activeCount, 0, `case ${tc.name} activeCount`);
  }

  // Also verify stop() runs on both processes even if second start() throws
  const errorTracker = { created: [], stops: [], events: [], activeCount: 0, maxActiveCount: 0 };
  let startThrew = false;
  try {
    await playGame({
      gameId: 'start-throws',
      pairId: 1,
      candidateSide: Side.WHITE,
      baselineRoot: 'baseline',
      candidateRoot: 'candidate',
      initialBoard: board,
      createProcess: createStubProcessFactory(
        {
          candidate: () => okMove([0, 7], [0, 6]),
          baseline: {
            async onStart() {
              throw new Error('baseline init failed');
            },
          },
        },
        errorTracker
      ),
    });
  } catch (err) {
    startThrew = err.message.includes('baseline init failed');
  }
  assert.equals(startThrew, true);
  assert.equals(errorTracker.stops.length, 2);
  assert.equals(errorTracker.activeCount, 0);
});

addTest('playPair runs whiteGame and blackGame sequentially and computes candidateScore', async () => {
  const tracker = { created: [], stops: [], events: [], activeCount: 0, maxActiveCount: 0 };

  const createProcess = createStubProcessFactory(
    {
      candidate: ({ side, moveIndex }) => {
        if (side === Side.WHITE) {
          // whiteGame: Candidate plays White, moves knight (1,7)->(1,5)
          return okMove([1, 7], [1, 5]);
        }
        // blackGame: Candidate plays Black, toggles knight (1,0)<->(1,2)
        return moveIndex % 2 === 0 ? okMove([1, 0], [1, 2]) : okMove([1, 2], [1, 0]);
      },
      baseline: ({ side, moveIndex }) => {
        if (side === Side.BLACK) {
          // whiteGame: Baseline plays Black and forfeits with null action -> CANDIDATE wins!
          return { ok: true, action: null, wallMs: 1, cpuTotalMs: 1 };
        }
        // blackGame: Baseline plays White, toggles knight (1,7)<->(1,5)
        return moveIndex % 2 === 0 ? okMove([1, 7], [1, 5]) : okMove([1, 5], [1, 7]);
      },
    },
    tracker
  );

  const pair = await playPair({
    pairId: 7,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    maxDepth: 2,
    timeLimitMillis: 5000,
    moveTimeoutMs: 5000,
    maxHeapMb: 256,
    maxPlies: 20,
    repetitionLimit: 3,
    createProcess,
  });

  assert.equals(pair.pairId, 7);
  assert.equals(pair.whiteGame.candidateSide, Side.WHITE);
  assert.equals(pair.blackGame.candidateSide, Side.BLACK);
  assert.equals(pair.whiteWinner, 'CANDIDATE');
  assert.equals(pair.whiteGame.baselineForfeitReason, FORFEIT_REASONS.NULL_ACTION);
  assert.isNull(pair.whiteGame.candidateForfeitReason);
  assert.equals(pair.blackWinner, 'DRAW');
  assert.equals(pair.blackGame.terminationReason, 'DRAW_REPETITION');
  assert.equals(pair.candidateScore, 0.75);

  // Sequential execution: max 2 active processes at any time (1 candidate + 1 baseline for one game)
  assert.equals(tracker.maxActiveCount, 2);
  assert.equals(tracker.activeCount, 0);
  // First 4 events must be whiteGame (2 starts, 2 stops) before blackGame starts
  assert.equals(tracker.events.length, 8);
  assert.equals(tracker.events[2].type, 'stop');
  assert.equals(tracker.events[3].type, 'stop');
  assert.equals(tracker.events[4].type, 'start');
  assert.equals(tracker.events[5].type, 'start');
});

function withQuietUtils(fn) {
  const origWarn = utils.warn;
  const origInfo = utils.info;
  utils.warn = () => {};
  utils.info = () => {};
  try {
    return fn();
  } finally {
    utils.warn = origWarn;
    utils.info = origInfo;
  }
}

function getAllPieces(board) {
  return board.getRows().flat(2).filter((p) => p !== null);
}

addTest('perfPositions provides 12 distinct valid scored positions and 1 distinct warmup position', () => {
  assert.equals(Array.isArray(PERF_POSITIONS), true);
  assert.equals(PERF_POSITIONS.length, 12);

  const allEntries = [WARMUP_POSITION, ...PERF_POSITIONS];
  const ids = new Set();
  const canonicalKeys = new Set();

  for (const entry of allEntries) {
    assert.equals(typeof entry.id, 'string');
    assert.equals(entry.id.length > 0, true);
    assert.equals(ids.has(entry.id), false, `duplicate id: ${entry.id}`);
    ids.add(entry.id);

    assert.equals(typeof entry.label, 'string');
    assert.equals(entry.label.length > 0, true);
    assert.equals(typeof entry.boardJson, 'object');

    const board = Board.fromJson(entry.boardJson);
    const rows = board.getRows();
    assert.equals(rows.length, 8, `${entry.id} rows`);
    for (const row of rows) {
      assert.equals(row.length, 5, `${entry.id} cols`);
    }
    assert.equals(board.gameStatus, GameStatus.IN_PROGRESS, `${entry.id} IN_PROGRESS`);

    const pieces = getAllPieces(board);
    const whiteKings = pieces.filter((p) => p.type === PieceType.KING && p.side === Side.WHITE);
    const blackKings = pieces.filter((p) => p.type === PieceType.KING && p.side === Side.BLACK);
    assert.equals(whiteKings.length, 1, `${entry.id} white king count`);
    assert.equals(blackKings.length, 1, `${entry.id} black king count`);

    const key = canonicalBoardKey(board, Side.WHITE);
    assert.equals(canonicalKeys.has(key), false, `duplicate board state: ${entry.id}`);
    canonicalKeys.add(key);

    const whiteActions = withQuietUtils(() => genActions(board, Side.WHITE));
    const blackActions = withQuietUtils(() => genActions(board, Side.BLACK));
    assert.equals(whiteActions.length > 0, true, `${entry.id} white legal actions`);
    assert.equals(blackActions.length > 0, true, `${entry.id} black legal actions`);
  }

  // Spot-check key benchmark characteristics across the 12 scored positions.
  const enPassantBoard = Board.fromJson(PERF_POSITIONS[2].boardJson);
  assert.equals(enPassantBoard.enPassant !== null, true, 'pos 3 has enPassant');
  const epActions = withQuietUtils(() => [
    ...genActions(enPassantBoard, Side.WHITE),
    ...genActions(enPassantBoard, Side.BLACK),
  ]);
  assert.equals(
    epActions.some((a) => a.type === MoveType.EN_PASSANT_ATTACK),
    true,
    'pos 3 exposes EN_PASSANT_ATTACK'
  );

  const knightBoard = Board.fromJson(PERF_POSITIONS[3].boardJson);
  const knightActions = withQuietUtils(() => [
    ...genActions(knightBoard, Side.WHITE),
    ...genActions(knightBoard, Side.BLACK),
  ]);
  assert.equals(
    knightActions.some((a) => a.type === MoveType.SACRIFICE),
    true,
    'pos 4 exposes sacrifice move'
  );

  const castleBoard = Board.fromJson(PERF_POSITIONS[4].boardJson);
  const castleActions = withQuietUtils(() => [
    ...genActions(castleBoard, Side.WHITE),
    ...genActions(castleBoard, Side.BLACK),
  ]);
  assert.equals(
    castleActions.some((a) => a.type === MoveType.CASTLE),
    true,
    'pos 5 exposes CASTLE'
  );

  const powerPieces = getAllPieces(Board.fromJson(PERF_POSITIONS[5].boardJson));
  assert.equals(powerPieces.some((p) => p.power === -1), true, 'pos 6 has power -1');
  assert.equals(powerPieces.some((p) => p.power === -2), true, 'pos 6 has power -2');
  assert.equals(powerPieces.some((p) => p.power === 1), true, 'pos 6 has power +1');

  const promoBoard = Board.fromJson(PERF_POSITIONS[8].boardJson);
  const whitePromo = withQuietUtils(() => genActions(promoBoard, Side.WHITE));
  const blackPromo = withQuietUtils(() => genActions(promoBoard, Side.BLACK));
  assert.equals(
    whitePromo.some((a) => a.type === MoveType.PROMOTION || a.type === MoveType.PROMOTION_ATTACK),
    true,
    'pos 9 white promotion'
  );
  assert.equals(
    blackPromo.some((a) => a.type === MoveType.PROMOTION || a.type === MoveType.PROMOTION_ATTACK),
    true,
    'pos 9 black promotion'
  );

  assert.equals(getAllPieces(Board.fromJson(PERF_POSITIONS[9].boardJson)).length, 11, 'pos 10 count');
  assert.equals(getAllPieces(Board.fromJson(PERF_POSITIONS[10].boardJson)).length, 8, 'pos 11 count');
  assert.equals(getAllPieces(Board.fromJson(PERF_POSITIONS[11].boardJson)).length, 5, 'pos 12 count');
});

function makeValidMoveFor(boardJson, side) {
  const board = Board.fromJson(boardJson);
  const actions = withQuietUtils(() => genActions(board, side));
  return { src: actions[0].src, dst: actions[0].dst };
}

addTest('runPerfSuite runs sequentially with warmup excluded, computes trial medians, geo-mean ratios, and peakRssRatio', async () => {
  const posA = PERF_POSITIONS[0];
  const posB = PERF_POSITIONS[1];
  const warmup = WARMUP_POSITION;

  const tracker = { created: [], stops: [], events: [], activeCount: 0, maxActiveCount: 0 };
  const callsByProcess = new Map();
  const spawnCountByKey = new Map();

  // Metrics keyed by [engine][side][posId] -> array of 3 trials (with huge outlier on trial 3).
  const metrics = {
    baseline: {
      [Side.WHITE]: {
        [posA.id]: [
          { wallMs: 100, cpuTotalMs: 80, peakRssBytes: 100, heapUsedBytes: 50 },
          { wallMs: 100, cpuTotalMs: 80, peakRssBytes: 100, heapUsedBytes: 60 },
          { wallMs: 9000, cpuTotalMs: 8000, peakRssBytes: 900, heapUsedBytes: 900 },
        ],
        [posB.id]: [
          { wallMs: 200, cpuTotalMs: 160, peakRssBytes: 100, heapUsedBytes: 70 },
          { wallMs: 200, cpuTotalMs: 160, peakRssBytes: 100, heapUsedBytes: 80 },
          { wallMs: 9000, cpuTotalMs: 8000, peakRssBytes: 900, heapUsedBytes: 900 },
        ],
      },
      [Side.BLACK]: {
        [posA.id]: [
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 200, heapUsedBytes: 50 },
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 200, heapUsedBytes: 50 },
          { wallMs: 9000, cpuTotalMs: 8000, peakRssBytes: 900, heapUsedBytes: 50 },
        ],
        [posB.id]: [
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 200, heapUsedBytes: 50 },
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 200, heapUsedBytes: 50 },
          { wallMs: 9000, cpuTotalMs: 8000, peakRssBytes: 900, heapUsedBytes: 50 },
        ],
      },
    },
    candidate: {
      [Side.WHITE]: {
        [posA.id]: [
          { wallMs: 50, cpuTotalMs: 40, peakRssBytes: 80, heapUsedBytes: 30 },
          { wallMs: 50, cpuTotalMs: 40, peakRssBytes: 80, heapUsedBytes: 40 },
          { wallMs: 7000, cpuTotalMs: 6000, peakRssBytes: 700, heapUsedBytes: 700 },
        ],
        [posB.id]: [
          { wallMs: 200, cpuTotalMs: 160, peakRssBytes: 80, heapUsedBytes: 50 },
          { wallMs: 200, cpuTotalMs: 160, peakRssBytes: 80, heapUsedBytes: 60 },
          { wallMs: 7000, cpuTotalMs: 6000, peakRssBytes: 700, heapUsedBytes: 700 },
        ],
      },
      [Side.BLACK]: {
        [posA.id]: [
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 120, heapUsedBytes: 30 },
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 120, heapUsedBytes: 30 },
          { wallMs: 7000, cpuTotalMs: 6000, peakRssBytes: 700, heapUsedBytes: 30 },
        ],
        [posB.id]: [
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 120, heapUsedBytes: 30 },
          { wallMs: 100, cpuTotalMs: 100, peakRssBytes: 120, heapUsedBytes: 30 },
          { wallMs: 7000, cpuTotalMs: 6000, peakRssBytes: 700, heapUsedBytes: 30 },
        ],
      },
    },
  };

  let nextId = 1;
  const createProcess = (opts) => {
    const id = nextId++;
    const key = `${opts.repoRoot}:${opts.side}`;
    const trialIdx = spawnCountByKey.get(key) || 0;
    spawnCountByKey.set(key, trialIdx + 1);
    const seenPositions = [];
    callsByProcess.set(id, { key, trialIdx, seenPositions });
    tracker.created.push({ id, ...opts });

    return {
      async start() {
        tracker.activeCount++;
        tracker.maxActiveCount = Math.max(tracker.maxActiveCount, tracker.activeCount);
        tracker.events.push({ type: 'start', id, side: opts.side, repoRoot: opts.repoRoot });
      },
      async computeMove(boardJson) {
        const match = [warmup, posA, posB].find(
          (p) => canonicalBoardKey(Board.fromJson(p.boardJson), Side.WHITE) ===
            canonicalBoardKey(Board.fromJson(boardJson), Side.WHITE)
        );
        seenPositions.push(match.id);
        const action = makeValidMoveFor(boardJson, opts.side);

        if (match.id === warmup.id) {
          return {
            ok: true,
            action,
            wallMs: 99999,
            cpuTotalMs: 99999,
            peakRssBytes: 50,
            heapUsedBytes: 99999,
          };
        }

        const sample = metrics[opts.repoRoot][opts.side][match.id][trialIdx];
        return { ok: true, action, ...sample };
      },
      async stop() {
        tracker.activeCount--;
        tracker.stops.push({ id });
        tracker.events.push({ type: 'stop', id, side: opts.side, repoRoot: opts.repoRoot });
      },
    };
  };

  const result = await runPerfSuite({
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    positions: [posA, posB],
    warmupPosition: warmup,
    trials: 3,
    maxDepth: 2,
    timeLimitMillis: 5000,
    moveTimeoutMs: 5000,
    maxHeapMb: 128,
    createProcess,
  });

  // Fresh process per (engine, side, trial): 2 * 2 * 3 = 12, strictly sequential.
  assert.equals(tracker.created.length, 12);
  assert.equals(tracker.stops.length, 12);
  assert.equals(tracker.maxActiveCount, 1);
  assert.equals(tracker.activeCount, 0);

  for (const procLog of callsByProcess.values()) {
    assert.deepEquals(procLog.seenPositions, [warmup.id, posA.id, posB.id]);
  }

  assert.deepEquals(result.reliability.candidateFailures, []);
  assert.deepEquals(result.reliability.baselineFailures, []);

  // Ratios per (position, side): (0.5, 1.0, 1.0, 1.0) -> geometricMean = 0.5^(1/4)
  const expectedTimeRatio = Math.pow(0.5, 0.25);
  assert.equals(Math.abs(result.wallRatio - expectedTimeRatio) < 1e-9, true);
  assert.equals(Math.abs(result.cpuRatio - expectedTimeRatio) < 1e-9, true);

  // peakRssRatio: candidatePeakRssBytes (100) / baselinePeakRssBytes (150) = 2/3
  assert.equals(result.candidatePeakRssBytes, 100);
  assert.equals(result.baselinePeakRssBytes, 150);
  assert.equals(Math.abs(result.peakRssRatio - (100 / 150)) < 1e-9, true);

  // Baseline heapUsedBytes samples (12 total): [50,50,50,50,50,50,50,60,70,80,900,900] -> median 50
  assert.equals(result.baselineMedianHeapUsedBytes, 50);
  // Candidate heapUsedBytes samples (12 total): [30,30,30,30,30,30,30,40,50,60,700,700] -> median 30
  assert.equals(result.candidateMedianHeapUsedBytes, 30);

  assert.equals(result.perPosition.length, 2);
});

addTest('runPerfSuite guards zero-millisecond divisions when computing ratios', async () => {
  const pos = PERF_POSITIONS[0];
  const createProcess = (opts) => ({
    async start() {},
    async computeMove(boardJson) {
      return {
        ok: true,
        action: makeValidMoveFor(boardJson, opts.side),
        wallMs: 0,
        cpuTotalMs: 0,
        peakRssBytes: 1000,
        heapUsedBytes: 500,
      };
    },
    async stop() {},
  });

  const result = await runPerfSuite({
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    positions: [pos],
    warmupPosition: WARMUP_POSITION,
    trials: 1,
    moveTimeoutMs: 5000,
    maxHeapMb: 64,
    createProcess,
  });

  assert.equals(result.wallRatio, 1);
  assert.equals(result.cpuRatio, 1);
  assert.equals(result.peakRssRatio, 1);
  assert.equals(Number.isFinite(result.wallRatio), true);
  assert.equals(Number.isFinite(result.cpuRatio), true);
});

addTest('runPerfSuite substitutes moveTimeoutMs (and maxHeapMb on OOM) for Baseline failures and respawns', async () => {
  const pos1 = PERF_POSITIONS[0];
  const pos2 = PERF_POSITIONS[1];
  const maxHeapMb = 64;
  const moveTimeoutMs = 500;
  const expectedOomRss = maxHeapMb * 1024 * 1024;

  const spawnCounts = new Map();
  const seenByEngineSide = new Map();

  const createProcess = (opts) => {
    const key = `${opts.repoRoot}:${opts.side}`;
    const spawnIdx = spawnCounts.get(key) || 0;
    spawnCounts.set(key, spawnIdx + 1);
    const seen = seenByEngineSide.get(key) || [];
    seenByEngineSide.set(key, seen);

    return {
      async start() {},
      async computeMove(boardJson) {
        const match = [WARMUP_POSITION, pos1, pos2].find(
          (p) => canonicalBoardKey(Board.fromJson(p.boardJson), Side.WHITE) ===
            canonicalBoardKey(Board.fromJson(boardJson), Side.WHITE)
        );
        seen.push(match.id);
        const action = makeValidMoveFor(boardJson, opts.side);

        if (opts.repoRoot === 'baseline' && match.id === pos1.id && spawnIdx === 0) {
          if (opts.side === Side.WHITE) {
            return {
              ok: false,
              forfeitReason: FORFEIT_REASONS.TIMEOUT,
              error: 'baseline timeout on pos1',
              wallMs: moveTimeoutMs,
            };
          }
          return {
            ok: false,
            forfeitReason: FORFEIT_REASONS.OOM,
            error: 'baseline oom on pos1',
            wallMs: 250,
          };
        }

        return {
          ok: true,
          action,
          wallMs: 100,
          cpuTotalMs: 100,
          peakRssBytes: 10 * 1024 * 1024,
          heapUsedBytes: 5 * 1024 * 1024,
        };
      },
      async stop() {},
    };
  };

  const result = await runPerfSuite({
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    positions: [pos1, pos2],
    warmupPosition: WARMUP_POSITION,
    trials: 1,
    moveTimeoutMs,
    maxHeapMb,
    createProcess,
  });

  // Both Baseline sides respawned after failing on pos1 so pos2 still ran.
  assert.equals(spawnCounts.get(`baseline:${Side.WHITE}`), 2);
  assert.equals(spawnCounts.get(`baseline:${Side.BLACK}`), 2);
  assert.deepEquals(seenByEngineSide.get(`baseline:${Side.WHITE}`), [
    WARMUP_POSITION.id,
    pos1.id,
    pos2.id,
  ]);
  assert.deepEquals(seenByEngineSide.get(`baseline:${Side.BLACK}`), [
    WARMUP_POSITION.id,
    pos1.id,
    pos2.id,
  ]);

  assert.deepEquals(result.reliability.candidateFailures, []);
  assert.equals(result.reliability.baselineFailures.length, 2);
  assert.deepEquals(
    result.reliability.baselineFailures.map((f) => ({
      positionId: f.positionId,
      side: f.side,
      trial: f.trial,
      forfeitReason: f.forfeitReason,
    })),
    [
      { positionId: pos1.id, side: Side.WHITE, trial: 1, forfeitReason: FORFEIT_REASONS.TIMEOUT },
      { positionId: pos1.id, side: Side.BLACK, trial: 1, forfeitReason: FORFEIT_REASONS.OOM },
    ]
  );

  // pos1 substituted with moveTimeoutMs=500 -> cand/base = 100/500 = 0.2; pos2 = 100/100 = 1.0
  // geoMean([0.2, 1.0, 0.2, 1.0]) = sqrt(0.2)
  const expectedTimeRatio = Math.sqrt(0.2);
  assert.equals(Math.abs(result.wallRatio - expectedTimeRatio) < 1e-9, true);
  assert.equals(Math.abs(result.cpuRatio - expectedTimeRatio) < 1e-9, true);

  // WHITE RSS: cand 10MB, base 10MB (timeout does not substitute maxHeapMb)
  // BLACK RSS: cand 10MB, base 64MB (OOM substitutes maxHeapMb)
  // peakRssRatio = mean(cand)=10MB / mean(base)=37MB
  const expectedRssRatio = (10 * 1024 * 1024) / (((10 * 1024 * 1024) + expectedOomRss) / 2);
  assert.equals(Math.abs(result.peakRssRatio - expectedRssRatio) < 1e-9, true);
});

addTest('runPerfSuite records Candidate crash, timeout, null action, and illegal move without substitution', async () => {
  const pos1 = PERF_POSITIONS[0]; // start
  const pos2 = PERF_POSITIONS[8]; // promotion race (has white pawn promotion)

  const cases = [
    {
      name: 'crash',
      failPosId: pos1.id,
      reply: () => ({ ok: false, forfeitReason: FORFEIT_REASONS.CRASH, error: 'boom' }),
      expectedReason: FORFEIT_REASONS.CRASH,
      expectRespawn: true,
    },
    {
      name: 'timeout',
      failPosId: pos1.id,
      reply: () => ({ ok: false, forfeitReason: FORFEIT_REASONS.TIMEOUT, error: 'slow' }),
      expectedReason: FORFEIT_REASONS.TIMEOUT,
      expectRespawn: true,
    },
    {
      name: 'null action',
      failPosId: pos1.id,
      reply: () => ({ ok: true, action: null, wallMs: 5, cpuTotalMs: 5, peakRssBytes: 100, heapUsedBytes: 50 }),
      expectedReason: FORFEIT_REASONS.NULL_ACTION,
      expectRespawn: false,
    },
    {
      name: 'illegal move',
      failPosId: pos1.id,
      reply: () => ({
        ok: true,
        action: { src: [0, 7], dst: [1, 6] },
        wallMs: 5,
        cpuTotalMs: 5,
        peakRssBytes: 100,
        heapUsedBytes: 50,
      }),
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      expectRespawn: false,
    },
    {
      name: 'illegal promotion',
      failPosId: pos2.id,
      reply: (boardJson) => {
        const promo = withQuietUtils(() =>
          genActions(Board.fromJson(boardJson), Side.WHITE)
        ).find((a) => a.type === MoveType.PROMOTION || a.type === MoveType.PROMOTION_ATTACK);
        return {
          ok: true,
          action: { src: promo.src, dst: promo.dst, promotion: PieceType.KING },
          wallMs: 5,
          cpuTotalMs: 5,
          peakRssBytes: 100,
          heapUsedBytes: 50,
        };
      },
      expectedReason: FORFEIT_REASONS.ILLEGAL_MOVE,
      expectRespawn: false,
    },
  ];

  for (const tc of cases) {
    const tracker = { activeCount: 0, maxActiveCount: 0 };
    const spawnCounts = new Map();

    const createProcess = (opts) => {
      const key = `${opts.repoRoot}:${opts.side}`;
      const spawnIdx = spawnCounts.get(key) || 0;
      spawnCounts.set(key, spawnIdx + 1);

      return {
        async start() {
          tracker.activeCount++;
          tracker.maxActiveCount = Math.max(tracker.maxActiveCount, tracker.activeCount);
        },
        async computeMove(boardJson) {
          const match = [WARMUP_POSITION, pos1, pos2].find(
            (p) => canonicalBoardKey(Board.fromJson(p.boardJson), Side.WHITE) ===
              canonicalBoardKey(Board.fromJson(boardJson), Side.WHITE)
          );
          if (opts.repoRoot === 'candidate' && opts.side === Side.WHITE && match.id === tc.failPosId) {
            return tc.reply(boardJson);
          }
          return {
            ok: true,
            action: makeValidMoveFor(boardJson, opts.side),
            wallMs: 100,
            cpuTotalMs: 100,
            peakRssBytes: 1000,
            heapUsedBytes: 500,
          };
        },
        async stop() {
          tracker.activeCount--;
        },
      };
    };

    const result = await runPerfSuite({
      baselineRoot: 'baseline',
      candidateRoot: 'candidate',
      positions: [pos1, pos2],
      warmupPosition: WARMUP_POSITION,
      trials: 1,
      moveTimeoutMs: 9999,
      maxHeapMb: 64,
      createProcess,
    });

    assert.equals(tracker.activeCount, 0, `${tc.name} activeCount`);
    assert.equals(tracker.maxActiveCount, 1, `${tc.name} maxActiveCount`);
    assert.equals(result.reliability.baselineFailures.length, 0, `${tc.name} baselineFailures`);
    assert.equals(result.reliability.candidateFailures.length, 1, `${tc.name} candidateFailures`);
    const failure = result.reliability.candidateFailures[0];
    assert.equals(failure.positionId, tc.failPosId, `${tc.name} positionId`);
    assert.equals(failure.side, Side.WHITE, `${tc.name} side`);
    assert.equals(failure.trial, 1, `${tc.name} trial`);
    assert.equals(failure.forfeitReason, tc.expectedReason, `${tc.name} reason`);
    assert.equals(typeof failure.error, 'string', `${tc.name} error string`);

    // Failing position must NOT be substituted (remaining 3 valid (pos, side) pairs all have ratio 1.0).
    assert.equals(result.wallRatio, 1, `${tc.name} wallRatio excludes failure`);
    assert.equals(result.cpuRatio, 1, `${tc.name} cpuRatio excludes failure`);
    assert.equals(
      spawnCounts.get(`candidate:${Side.WHITE}`),
      tc.expectRespawn ? 2 : 1,
      `${tc.name} respawn count`
    );
  }
});

// ---------------------------------------------------------------------------
// Task 5: worktree, CLI argument parsing, aggregation, staged runner, reports
// ---------------------------------------------------------------------------

const TEST_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeStubGame({
  gameId,
  pairId,
  candidateSide,
  winner,
  candidateWall = [],
  baselineWall = [],
  candidateCpu = [],
  baselineCpu = [],
  candidatePeakRssBytes = 0,
  baselinePeakRssBytes = 0,
  candidateForfeitReason = null,
  baselineForfeitReason = null,
}) {
  return {
    gameId,
    pairId,
    candidateSide,
    winner,
    terminationReason: candidateForfeitReason || baselineForfeitReason || 'DRAW_MAX_PLIES',
    plies: 10,
    candidateForfeitReason,
    baselineForfeitReason,
    candidateStats: {
      moves: candidateWall.length,
      wallMsList: candidateWall,
      cpuTotalMsList: candidateCpu,
      peakRssBytes: candidatePeakRssBytes,
      peakHeapUsedBytes: 0,
      totalCacheHits: 0,
    },
    baselineStats: {
      moves: baselineWall.length,
      wallMsList: baselineWall,
      cpuTotalMsList: baselineCpu,
      peakRssBytes: baselinePeakRssBytes,
      peakHeapUsedBytes: 0,
      totalCacheHits: 0,
    },
  };
}

function makeStubPair(pairId, { whiteWinner, blackWinner, candidateScore, candidatePeakRssBytes = 100 * 1024 * 1024, baselinePeakRssBytes = 100 * 1024 * 1024 }) {
  return {
    pairId,
    whiteWinner,
    blackWinner,
    candidateScore,
    whiteGame: makeStubGame({
      gameId: `${pairId}-W`,
      pairId,
      candidateSide: Side.WHITE,
      winner: whiteWinner,
      candidateWall: [100],
      baselineWall: [100],
      candidateCpu: [100],
      baselineCpu: [100],
      candidatePeakRssBytes,
      baselinePeakRssBytes,
    }),
    blackGame: makeStubGame({
      gameId: `${pairId}-B`,
      pairId,
      candidateSide: Side.BLACK,
      winner: blackWinner,
      candidateWall: [100],
      baselineWall: [100],
      candidateCpu: [100],
      baselineCpu: [100],
      candidatePeakRssBytes,
      baselinePeakRssBytes,
    }),
  };
}

addTest('parseArenaArgs returns expected defaults for cpuCount 8', () => {
  const cfg = parseArenaArgs([], { cpuCount: 8 });
  assert.equals(cfg.baseline, 'master');
  assert.deepEquals(cfg.stages, [100, 200, 400]);
  assert.equals(cfg.concurrency, 7);
  assert.equals(cfg.maxHeapMb, 512);
  assert.equals(cfg.depth, 3);
  assert.equals(cfg.timeLimitMillis, 30000);
  assert.equals(cfg.moveTimeoutMs, 35000);
  assert.equals(cfg.maxPlies, 200);
  assert.equals(cfg.repetitionLimit, 3);
  assert.equals(cfg.perfImprovePct, 10);
  assert.equals(cfg.perfTrials, 3);
  assert.equals(cfg.noPerfSuite, false);
  assert.equals(cfg.isSmoke, false);
  assert.isNull(cfg.output);
});

addTest('parseArenaArgs validates games, stages, concurrency, and max-heap-mb', () => {
  assert.throws(() => parseArenaArgs(['--games', '50'], { cpuCount: 8 }), '--games 50 must fail');
  assert.throws(() => parseArenaArgs(['--games', '101'], { cpuCount: 8 }), '--games 101 must fail');
  assert.throws(() => parseArenaArgs(['--stages', '50,100'], { cpuCount: 8 }), '--stages 50,100 must fail');
  assert.throws(() => parseArenaArgs(['--stages', '200,100'], { cpuCount: 8 }), '--stages 200,100 must fail');
  assert.throws(() => parseArenaArgs(['--stages', '100,100'], { cpuCount: 8 }), '--stages 100,100 must fail');
  assert.throws(() => parseArenaArgs(['--stages', '100,101'], { cpuCount: 8 }), '--stages 100,101 must fail');
  assert.throws(() => parseArenaArgs(['--concurrency', '0'], { cpuCount: 8 }), '--concurrency 0 must fail');
  assert.throws(() => parseArenaArgs(['--concurrency', '-2'], { cpuCount: 8 }), '--concurrency -2 must fail');
  assert.throws(() => parseArenaArgs(['--max-heap-mb', '0'], { cpuCount: 8 }), '--max-heap-mb 0 must fail');
  assert.throws(() => parseArenaArgs(['--max-heap-mb', '-64'], { cpuCount: 8 }), '--max-heap-mb -64 must fail');
  assert.throws(() => parseArenaArgs(['--games', '100', '--stages', '100,200'], { cpuCount: 8 }), 'mutually exclusive flags must fail');
  assert.throws(() => parseArenaArgs(['--smoke-games', '3'], { cpuCount: 8 }), 'odd smoke games must fail');
});

addTest('parseArenaArgs supports --smoke-games with capped concurrency', () => {
  const cfg = parseArenaArgs(['--smoke-games', '4'], { cpuCount: 8 });
  assert.deepEquals(cfg.stages, [4]);
  assert.equals(cfg.isSmoke, true);
  assert.equals(cfg.concurrency <= 2, true);
  assert.equals(cfg.concurrency >= 1, true);

  const cfgHighConc = parseArenaArgs(['--smoke-games', '4', '--concurrency', '6'], { cpuCount: 8 });
  assert.equals(cfgHighConc.concurrency <= 2, true);
});

addTest('parseArenaArgs defaults --move-timeout-ms to timeLimitMillis + 5000 and allows override', () => {
  const derived = parseArenaArgs(['--time-limit-ms', '60000'], { cpuCount: 8 });
  assert.equals(derived.timeLimitMillis, 60000);
  assert.equals(derived.moveTimeoutMs, 65000);

  const overridden = parseArenaArgs(['--time-limit-ms', '60000', '--move-timeout-ms', '70000'], { cpuCount: 8 });
  assert.equals(overridden.timeLimitMillis, 60000);
  assert.equals(overridden.moveTimeoutMs, 70000);
});

addTest('aggregateArenaPerf computes medians and separates timeouts from non-timeout forfeits', () => {
  const empty = aggregateArenaPerf([]);
  assert.equals(empty.candidateMedianWallMs, 0);
  assert.equals(empty.baselineMedianWallMs, 0);
  assert.equals(empty.candidateMedianCpuMs, 0);
  assert.equals(empty.baselineMedianCpuMs, 0);
  assert.equals(empty.candidateMedianPeakRssBytes, 0);
  assert.equals(empty.baselineMedianPeakRssBytes, 0);
  assert.equals(empty.candidateTimeouts, 0);
  assert.equals(empty.baselineTimeouts, 0);
  assert.equals(empty.candidateNonTimeoutForfeits, 0);
  assert.equals(empty.baselineNonTimeoutForfeits, 0);

  const games = [
    makeStubGame({
      gameId: 'g1',
      pairId: 'p1',
      candidateSide: Side.WHITE,
      winner: 'CANDIDATE',
      candidateWall: [10, 30],
      baselineWall: [20, 40],
      candidateCpu: [5, 15],
      baselineCpu: [10, 20],
      candidatePeakRssBytes: 100,
      baselinePeakRssBytes: 200,
    }),
    makeStubGame({
      gameId: 'g2',
      pairId: 'p1',
      candidateSide: Side.BLACK,
      winner: 'BASELINE',
      candidateWall: [50],
      baselineWall: [60],
      candidateCpu: [25],
      baselineCpu: [30],
      candidatePeakRssBytes: 300,
      baselinePeakRssBytes: 400,
      candidateForfeitReason: FORFEIT_REASONS.TIMEOUT,
    }),
    makeStubGame({
      gameId: 'g3',
      pairId: 'p2',
      candidateSide: Side.WHITE,
      winner: 'BASELINE',
      candidateForfeitReason: FORFEIT_REASONS.CRASH,
    }),
    makeStubGame({
      gameId: 'g4',
      pairId: 'p2',
      candidateSide: Side.BLACK,
      winner: 'CANDIDATE',
      baselineForfeitReason: FORFEIT_REASONS.TIMEOUT,
    }),
    makeStubGame({
      gameId: 'g5',
      pairId: 'p3',
      candidateSide: Side.WHITE,
      winner: 'CANDIDATE',
      baselineForfeitReason: FORFEIT_REASONS.ILLEGAL_MOVE,
    }),
  ];

  const agg = aggregateArenaPerf(games);
  assert.equals(agg.candidateMedianWallMs, 30);
  assert.equals(agg.baselineMedianWallMs, 40);
  assert.equals(agg.candidateMedianCpuMs, 15);
  assert.equals(agg.baselineMedianCpuMs, 20);
  assert.equals(agg.candidateMedianPeakRssBytes, 200);
  assert.equals(agg.baselineMedianPeakRssBytes, 300);
  assert.equals(agg.candidateTimeouts, 1);
  assert.equals(agg.baselineTimeouts, 1);
  assert.equals(agg.candidateNonTimeoutForfeits, 1);
  assert.equals(agg.baselineNonTimeoutForfeits, 1);
});

addTest('runStagedArena stops at stage 1 on PASS_STRENGTH', async () => {
  const seenPairIds = [];
  const config = parseArenaArgs([], { cpuCount: 8 });
  const result = await runStagedArena({
    config,
    baselineRoot: '/baseline',
    candidateRoot: '/candidate',
    perfSuiteResult: null,
    playPairFn: async ({ pairId }) => {
      seenPairIds.push(pairId);
      return makeStubPair(pairId, {
        whiteWinner: 'CANDIDATE',
        blackWinner: 'CANDIDATE',
        candidateScore: 1.0,
      });
    },
  });

  assert.equals(result.verdictResult.verdict, VERDICTS.PASS_STRENGTH);
  assert.equals(result.verdictResult.exitCode, EXIT_CODES.PASS);
  assert.deepEquals(result.stagesCompleted, [100]);
  assert.equals(seenPairIds.length, 50);
  assert.equals(result.pairs.length, 50);
  assert.equals(result.games.length, 100);
});

addTest('runStagedArena expands 100->200->400 incrementally without re-running pairs and caps concurrency', async () => {
  const seenPairIds = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const config = parseArenaArgs(['--concurrency', '4'], { cpuCount: 8 });

  // Gray-zone pattern repeated per 50-pair block so CI stays wide enough to straddle 0.45..0.50:
  // In 100 games (50 pairs): 15 wins (1.0), 15 losses (0.0), 20 draws (0.5) => mean 0.5,
  // stdDev ~ 0.391, stdErr ~ 0.055 => CI ~ [0.39, 0.61].
  // Wait: at 200 pairs, stdErr ~ 0.0276 => CI ~ [0.446, 0.554], still < 0.45 so it stays INCONCLUSIVE!
  const isWin = (idx) => idx % 50 < 15;
  const isLoss = (idx) => idx % 50 >= 15 && idx % 50 < 30;

  let callIndex = 0;
  const result = await runStagedArena({
    config,
    baselineRoot: '/baseline',
    candidateRoot: '/candidate',
    perfSuiteResult: {
      reliability: { candidateFailures: [], baselineFailures: [] },
      wallRatio: 0.85,
      cpuRatio: 0.85,
      peakRssRatio: 1.0,
    },
    playPairFn: async ({ pairId }) => {
      const idx = callIndex++;
      seenPairIds.push(pairId);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight--;

      if (isWin(idx)) {
        return makeStubPair(pairId, {
          whiteWinner: 'CANDIDATE',
          blackWinner: 'CANDIDATE',
          candidateScore: 1.0,
        });
      }
      if (isLoss(idx)) {
        return makeStubPair(pairId, {
          whiteWinner: 'BASELINE',
          blackWinner: 'BASELINE',
          candidateScore: 0.0,
        });
      }
      return makeStubPair(pairId, {
        whiteWinner: 'DRAW',
        blackWinner: 'DRAW',
        candidateScore: 0.5,
      });
    },
  });

  // Confirm stage progression ran all three stages incrementally (50 + 50 + 100 = 200 unique pairs)
  assert.deepEquals(result.stagesCompleted, [100, 200, 400]);
  assert.equals(seenPairIds.length, 200);
  assert.equals(new Set(seenPairIds).size, 200);
  assert.equals(result.pairs.length, 200);
  assert.equals(result.games.length, 400);
  assert.equals(maxInFlight <= 4, true);
  assert.equals(maxInFlight > 1, true);
  assert.equals(result.verdictResult.verdict, VERDICTS.INCONCLUSIVE);
  assert.equals(result.verdictResult.exitCode, EXIT_CODES.INCONCLUSIVE);
});

addTest('createBaselineWorktree creates, cleans up idempotently, and leaves no temp dirs on invalid ref', () => {
  const gitCtx = getGitContext(TEST_REPO_ROOT, 'HEAD');
  assert.equals(gitCtx.baselineRef, 'HEAD');
  assert.equals(/^[0-9a-f]{40}$/.test(gitCtx.baselineSha), true);
  assert.equals(/^[0-9a-f]{40}$/.test(gitCtx.candidateSha), true);
  assert.equals(typeof gitCtx.candidateDirty, 'boolean');

  const wt = createBaselineWorktree(TEST_REPO_ROOT, 'HEAD');
  const wtPath = wt.worktreePath;
  try {
    assert.equals(wt.baselineSha, gitCtx.baselineSha);
    assert.equals(fs.existsSync(path.join(wtPath, 'ai', 'engine.mjs')), true);
    const listDuring = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: TEST_REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equals(listDuring.includes(wtPath), true);
  } finally {
    wt.cleanup();
    // Verify idempotency
    wt.cleanup();
  }

  assert.equals(fs.existsSync(wtPath), false);
  const listAfter = execFileSync('git', ['worktree', 'list', '--porcelain'], {
    cwd: TEST_REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equals(listAfter.includes(wtPath), false);

  const beforeTemps = new Set(
    fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('power-ai-baseline-'))
  );
  assert.throws(
    () => createBaselineWorktree(TEST_REPO_ROOT, 'refs/heads/does-not-exist-ai-arena-xyz'),
    'invalid git ref must throw'
  );
  const afterTemps = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('power-ai-baseline-'));
  const leaked = afterTemps.filter((name) => !beforeTemps.has(name));
  assert.deepEquals(leaked, []);
});

addTest('formatSummaryReport and buildJsonReport mark smoke runs and handle null perf/arena stats', () => {
  const gitContext = {
    baselineRef: 'HEAD',
    baselineSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    candidateSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    candidateDirty: true,
  };
  const config = parseArenaArgs(['--smoke-games', '2', '--no-perf-suite'], { cpuCount: 8 });
  const verdictResult = evaluateStageVerdict({
    pairs: [makeStubPair('pair-1', { whiteWinner: 'CANDIDATE', blackWinner: 'DRAW', candidateScore: 0.75 })],
    reliability: {
      candidatePerfFailures: 0,
      candidateNonTimeoutForfeits: 0,
      candidateTimeouts: 0,
      baselineTimeouts: 0,
    },
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: false,
  });

  const smokeSummary = formatSummaryReport({
    gitContext,
    config,
    perfSuiteResult: null,
    arenaPerfStats: null,
    verdictResult,
    stagesCompleted: [2],
    isSmoke: true,
  });
  assert.equals(smokeSummary.includes('SMOKE ONLY — NO GATE VERDICT'), true);

  const smokeJson = buildJsonReport({
    gitContext,
    config,
    perfSuiteResult: null,
    arenaPerfStats: null,
    verdictResult,
    stagesCompleted: [2],
    games: [],
    isSmoke: true,
  });
  assert.equals(smokeJson.isSmoke, true);
  assert.equals(smokeJson.exitCode, EXIT_CODES.INCONCLUSIVE);
  assert.equals(smokeJson.verdict, 'SMOKE ONLY — NO GATE VERDICT');
  assert.equals(typeof JSON.stringify(smokeJson), 'string');
});

// ---------------------------------------------------------------------------
// Final review fix-wave regression tests
// ---------------------------------------------------------------------------

addTest('killAllActiveEngineProcesses force-kills tracked active child processes', async () => {
  const host = createMockHost([
    'process.on("message", (msg) => {',
    '  if (msg.type === "init") {',
    '    process.send({ type: "ready" });',
    '  }',
    '});',
  ].join('\n'));

  const engineProcessUrl = new URL('./arena/engineProcess.mjs', import.meta.url).href;
  const script = [
    `import { EngineProcess, killAllActiveEngineProcesses } from ${JSON.stringify(engineProcessUrl)};`,
    `const proc = new EngineProcess({`,
    `  repoRoot: ${JSON.stringify(host.dir)},`,
    `  side: 'WHITE',`,
    `  maxDepth: 1,`,
    `  timeLimitMillis: 5000,`,
    `  maxHeapMb: 64,`,
    `  hostPath: ${JSON.stringify(host.hostPath)},`,
    `});`,
    `await proc.start();`,
    `if (proc.exited) throw new Error('expected child to be alive before killAll');`,
    `const closePromise = proc.closePromise;`,
    `const t0 = performance.now();`,
    `killAllActiveEngineProcesses();`,
    `const exit = await closePromise;`,
    `const elapsed = performance.now() - t0;`,
    `await proc.stop();`,
    `console.log(JSON.stringify({ exited: proc.exited, signal: exit.signal, elapsed }));`,
  ].join('\n');

  try {
    const stdout = await new Promise((resolve, reject) => {
      execFile(process.execPath, ['--input-type=module', '-e', script], (err, out, stderr) => {
        if (err) {
          reject(new Error(`${err.message}\n${stderr}`));
          return;
        }
        resolve(out);
      });
    });

    const result = JSON.parse(stdout.trim());
    assert.equals(result.exited, true);
    assert.equals(result.signal, 'SIGKILL');
    assert.equals(result.elapsed < 500, true);
  } finally {
    host.cleanup();
  }
});

addTest('EngineProcess surfaces unserializable BigInt and circular actions as immediate FORFEIT_CRASH', async () => {
  const bigIntRepo = createMockRepo({
    engineSource: [
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      return { score: 0, depth: 1, action: { bad: 1n } };',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const bigIntProc = new EngineProcess({
    repoRoot: bigIntRepo.repoRoot,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await bigIntProc.start();
    const start = performance.now();
    const res = await bigIntProc.computeMove({}, { moveTimeoutMs: 5000 });
    const elapsed = performance.now() - start;

    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(elapsed < 500, true);
    assert.equals(/bigint/i.test(res.error), true);
  } finally {
    await bigIntProc.stop();
    bigIntRepo.cleanup();
  }

  const circularRepo = createMockRepo({
    engineSource: [
      'export function createEngine() {',
      '  return {',
      '    computeMove() {',
      '      const action = {};',
      '      action.self = action;',
      '      return { score: 0, depth: 1, action };',
      '    },',
      '  };',
      '}',
    ].join('\n'),
  });

  const circularProc = new EngineProcess({
    repoRoot: circularRepo.repoRoot,
    side: 'BLACK',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
  });

  try {
    await circularProc.start();
    const start = performance.now();
    const res = await circularProc.computeMove({}, { moveTimeoutMs: 5000 });
    const elapsed = performance.now() - start;

    assert.equals(res.ok, false);
    assert.equals(res.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(elapsed < 500, true);
    assert.equals(/circular/i.test(res.error), true);
  } finally {
    await circularProc.stop();
    circularRepo.cleanup();
  }
});

addTest('EngineProcess.computeMove settles immediately as FORFEIT_CRASH when disconnected or child.send throws', async () => {
  const host = createMockHost([
    'process.on("message", (msg) => {',
    '  if (msg.type === "init") {',
    '    process.send({ type: "ready" });',
    '  } else if (msg.type === "shutdown") {',
    '    process.exit(0);',
    '  }',
    '});',
  ].join('\n'));

  const disconnectedProc = new EngineProcess({
    repoRoot: host.dir,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
    hostPath: host.hostPath,
  });

  const throwingProc = new EngineProcess({
    repoRoot: host.dir,
    side: 'BLACK',
    maxDepth: 1,
    timeLimitMillis: 5000,
    maxHeapMb: 64,
    hostPath: host.hostPath,
  });

  try {
    await disconnectedProc.start();
    disconnectedProc.child.disconnect();
    const t0 = performance.now();
    const discRes = await disconnectedProc.computeMove({}, { moveTimeoutMs: 5000 });
    assert.equals(discRes.ok, false);
    assert.equals(discRes.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(performance.now() - t0 < 500, true);
    assert.equals(/disconnect/i.test(discRes.error), true);

    await throwingProc.start();
    throwingProc.child.send = () => {
      throw new TypeError('sync send failure');
    };
    const t1 = performance.now();
    const throwRes = await throwingProc.computeMove({}, { moveTimeoutMs: 5000 });
    assert.equals(throwRes.ok, false);
    assert.equals(throwRes.forfeitReason, FORFEIT_REASONS.CRASH);
    assert.equals(performance.now() - t1 < 500, true);
    assert.equals(throwRes.error.includes('sync send failure'), true);
  } finally {
    await Promise.allSettled([disconnectedProc.stop(), throwingProc.stop()]);
    host.cleanup();
  }
});

addTest('EngineProcess.start rejects with timeout error and kills child when init hangs', async () => {
  const host = createMockHost([
    'process.on("message", () => {',
    '  // Intentionally never reply ready.',
    '});',
  ].join('\n'));

  const proc = new EngineProcess({
    repoRoot: host.dir,
    side: 'WHITE',
    maxDepth: 1,
    timeLimitMillis: 5000,
    initTimeoutMs: 120,
    maxHeapMb: 64,
    hostPath: host.hostPath,
  });

  try {
    const start = performance.now();
    let caught = null;
    try {
      await proc.start();
    } catch (err) {
      caught = err;
    }
    const elapsed = performance.now() - start;

    assert.equals(caught !== null, true);
    assert.equals(/init timed out after 120 ms/i.test(caught.message), true);
    assert.equals(elapsed < 1000, true);
    assert.equals(proc.exited, true);
    assert.equals(proc.exitInfo?.signal, 'SIGKILL');
  } finally {
    await proc.stop();
    host.cleanup();
  }
});

addTest('runPerfSuite failFastOnCandidateFailure stops immediately after first candidate failure and passes initTimeoutMs', async () => {
  const pos1 = PERF_POSITIONS[0];
  const pos2 = PERF_POSITIONS[1];
  const seenCalls = [];
  const initTimeouts = [];
  const tracker = { activeCount: 0, maxActiveCount: 0, stops: 0 };

  const createProcess = (opts) => {
    initTimeouts.push(opts.initTimeoutMs);
    return {
      async start() {
        tracker.activeCount++;
        tracker.maxActiveCount = Math.max(tracker.maxActiveCount, tracker.activeCount);
      },
      async computeMove(boardJson) {
        const match = [WARMUP_POSITION, pos1, pos2].find(
          (p) => canonicalBoardKey(Board.fromJson(p.boardJson), Side.WHITE) ===
            canonicalBoardKey(Board.fromJson(boardJson), Side.WHITE)
        );
        seenCalls.push(`${opts.repoRoot}:${opts.side}:${match.id}`);
        if (opts.repoRoot === 'candidate' && opts.side === Side.WHITE && match.id === pos1.id) {
          return {
            ok: false,
            forfeitReason: FORFEIT_REASONS.TIMEOUT,
            error: 'candidate hung',
            wallMs: 777,
          };
        }
        return {
          ok: true,
          action: makeValidMoveFor(boardJson, opts.side),
          wallMs: 50,
          cpuTotalMs: 50,
          peakRssBytes: 1000,
          heapUsedBytes: 500,
        };
      },
      async stop() {
        tracker.activeCount--;
        tracker.stops++;
      },
    };
  };

  const result = await runPerfSuite({
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    positions: [pos1, pos2],
    warmupPosition: WARMUP_POSITION,
    trials: 3,
    moveTimeoutMs: 777,
    maxHeapMb: 64,
    failFastOnCandidateFailure: true,
    createProcess,
  });

  assert.equals(result.reliability.candidateFailures.length, 1);
  assert.equals(result.reliability.candidateFailures[0].positionId, pos1.id);
  assert.equals(result.reliability.candidateFailures[0].forfeitReason, FORFEIT_REASONS.TIMEOUT);
  assert.equals(tracker.activeCount, 0);
  assert.equals(tracker.stops, 2);
  assert.deepEquals(initTimeouts, [777, 777]);
  assert.deepEquals(seenCalls, [
    `baseline:${Side.WHITE}:${WARMUP_POSITION.id}`,
    `baseline:${Side.WHITE}:${pos1.id}`,
    `baseline:${Side.WHITE}:${pos2.id}`,
    `candidate:${Side.WHITE}:${WARMUP_POSITION.id}`,
    `candidate:${Side.WHITE}:${pos1.id}`,
  ]);

  const refereeInitTimeouts = [];
  const board = makeBoardWithPieces([
    whtKing(2, 7),
    whtRook(0, 5),
    blkKing(0, 0, -60),
  ]);
  await playGame({
    gameId: 'init-timeout-check',
    pairId: 1,
    candidateSide: Side.WHITE,
    baselineRoot: 'baseline',
    candidateRoot: 'candidate',
    moveTimeoutMs: 888,
    initialBoard: board,
    createProcess: (opts) => {
      refereeInitTimeouts.push(opts.initTimeoutMs);
      return createStubProcessFactory({
        candidate: () => okMove([0, 5], [0, 0]),
        baseline: () => okMove([0, 0], [1, 0]),
      })(opts);
    },
  });
  assert.deepEquals(refereeInitTimeouts, [888, 888]);
});

addTest('parseArenaArgs supports --perf-depth, --perf-time-limit-ms, and derived perfMoveTimeoutMs', () => {
  const defaults = parseArenaArgs([], { cpuCount: 8 });
  assert.equals(defaults.perfDepth, defaults.depth);
  assert.equals(defaults.perfDepth, 3);
  assert.equals(defaults.perfTimeLimitMillis, defaults.timeLimitMillis);
  assert.equals(defaults.perfTimeLimitMillis, 30000);
  assert.equals(defaults.perfMoveTimeoutMs, Math.max(defaults.moveTimeoutMs, defaults.perfTimeLimitMillis + 5000));
  assert.equals(defaults.perfMoveTimeoutMs, 35000);

  const overrides = parseArenaArgs(
    ['--depth', '10', '--time-limit-ms', '250', '--perf-depth', '3', '--perf-time-limit-ms', '30000'],
    { cpuCount: 8 }
  );
  assert.equals(overrides.depth, 10);
  assert.equals(overrides.timeLimitMillis, 250);
  assert.equals(overrides.moveTimeoutMs, 5250);
  assert.equals(overrides.perfDepth, 3);
  assert.equals(overrides.perfTimeLimitMillis, 30000);
  assert.equals(overrides.perfMoveTimeoutMs, 35000);

  const largerTimeout = parseArenaArgs(
    ['--move-timeout-ms', '40000', '--perf-time-limit-ms', '30000'],
    { cpuCount: 8 }
  );
  assert.equals(largerTimeout.perfMoveTimeoutMs, 40000);

  assert.throws(() => parseArenaArgs(['--perf-depth', '0'], { cpuCount: 8 }), '--perf-depth 0 must fail');
  assert.throws(() => parseArenaArgs(['--perf-depth', '-1'], { cpuCount: 8 }), '--perf-depth -1 must fail');
  assert.throws(() => parseArenaArgs(['--perf-depth', 'abc'], { cpuCount: 8 }), '--perf-depth abc must fail');
  assert.throws(() => parseArenaArgs(['--perf-time-limit-ms', '0'], { cpuCount: 8 }), '--perf-time-limit-ms 0 must fail');
  assert.throws(() => parseArenaArgs(['--perf-time-limit-ms', '1.5'], { cpuCount: 8 }), '--perf-time-limit-ms 1.5 must fail');
});

addTest('formatSummaryReport includes perfDepth and perfTimeLimitMs only when they differ from match config', () => {
  const verdictResult = evaluateStageVerdict({
    pairs: [makeStubPair('pair-1', { whiteWinner: 'CANDIDATE', blackWinner: 'DRAW', candidateScore: 0.75 })],
    reliability: {
      candidatePerfFailures: 0,
      candidateNonTimeoutForfeits: 0,
      candidateTimeouts: 0,
      baselineTimeouts: 0,
    },
    perfSuiteResult: null,
    arenaPerfStats: null,
    perfImprovePct: 10,
    noPerfSuite: true,
    hasNextStage: false,
  });

  const sameConfig = parseArenaArgs(['--smoke-games', '2', '--depth', '3', '--time-limit-ms', '30000'], { cpuCount: 8 });
  const sameSummary = formatSummaryReport({
    config: sameConfig,
    perfSuiteResult: null,
    arenaPerfStats: null,
    verdictResult,
    stagesCompleted: [2],
    isSmoke: true,
  });
  const sameConfigLine = sameSummary.split('\n').find((line) => line.startsWith('Config:'));
  assert.equals(Boolean(sameConfigLine), true);
  assert.equals(sameConfigLine.includes('perfDepth='), false);
  assert.equals(sameConfigLine.includes('perfTimeLimitMs='), false);

  const diffConfig = parseArenaArgs(
    ['--smoke-games', '2', '--depth', '10', '--time-limit-ms', '250', '--perf-depth', '3', '--perf-time-limit-ms', '30000'],
    { cpuCount: 8 }
  );
  const diffSummary = formatSummaryReport({
    config: diffConfig,
    perfSuiteResult: null,
    arenaPerfStats: null,
    verdictResult,
    stagesCompleted: [2],
    isSmoke: true,
  });
  const diffConfigLine = diffSummary.split('\n').find((line) => line.startsWith('Config:'));
  assert.equals(Boolean(diffConfigLine), true);
  assert.equals(diffConfigLine.includes('perfDepth=3'), true);
  assert.equals(diffConfigLine.includes('perfTimeLimitMs=30000'), true);
});
