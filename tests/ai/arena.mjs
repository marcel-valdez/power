#!/usr/bin/env node
// jshint esversion: 8

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT_CODES, evaluateStageVerdict } from './arena/verdict.mjs';
import { killAllActiveEngineProcesses } from './arena/engineProcess.mjs';
import { runPerfSuite } from './arena/perfSuite.mjs';
import { WARMUP_POSITION, PERF_POSITIONS } from './arena/perfPositions.mjs';
import { getGitContext, createBaselineWorktree } from './arena/worktree.mjs';
import {
  SMOKE_BANNER,
  parseArenaArgs,
  aggregateArenaPerf,
  runStagedArena,
  formatSummaryReport,
  buildJsonReport,
} from './arena/cli.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function printUsage() {
  console.log([
    'Usage: node tests/ai/arena.mjs [options]',
    '',
    'Options:',
    '  --baseline <ref>          Baseline git ref (default: master)',
    '  --games <n>               Single stage game count (even, >= 100)',
    '  --stages <a,b,c>          Comma-separated increasing even game counts (first >= 100)',
    '  --smoke-games <n>         Smoke-only run (even, >= 2, concurrency <= 2, exits 2)',
    '  --concurrency <n>         Max concurrent pairs (default: cpuCount - 1)',
    '  --max-heap-mb <n>         V8 max old space size per engine process (default: 512)',
    '  --depth <n>               Search maxDepth (default: 3)',
    '  --time-limit-ms <n>       Engine soft move time limit ms (default: 30000)',
    '  --move-timeout-ms <n>     Hard per-move IPC timeout ms (default: time-limit-ms + 5000)',
    '  --max-plies <n>           Draw cutoff ply limit (default: 200)',
    '  --repetition-limit <n>    Canonical repetition draw count (default: 3)',
    '  --perf-improve-pct <pct>  Required perf improvement percent (default: 10)',
    '  --perf-trials <n>         Fixed-suite trials per side/engine (default: 3)',
    '  --perf-depth <n>          Fixed-suite search maxDepth (default: --depth)',
    '  --perf-time-limit-ms <n>  Fixed-suite soft move time limit ms (default: --time-limit-ms)',
    '  --no-perf-suite           Skip fixed-position performance suite',
    '  --output <path>           Write full JSON report to file',
    '  -h, --help                Show this help message',
  ].join('\n'));
}

function writeJsonReport(outputPath, report) {
  const resolved = path.resolve(outputPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
}

async function main() {
  let config;
  try {
    config = parseArenaArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = EXIT_CODES.FAIL;
    return;
  }

  if (config.help) {
    printUsage();
    process.exitCode = EXIT_CODES.PASS;
    return;
  }

  let gitContext;
  let worktree;
  try {
    gitContext = getGitContext(REPO_ROOT, config.baseline);
    worktree = createBaselineWorktree(REPO_ROOT, config.baseline);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exitCode = EXIT_CODES.FAIL;
    return;
  }

  let shuttingDown = false;
  const handleSignal = (signal, exitCode) => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.error(`\nReceived ${signal}; cleaning up baseline worktree...`);
    killAllActiveEngineProcesses();
    worktree.cleanup();
    process.exit(exitCode);
  };
  const onSigInt = () => handleSignal('SIGINT', 130);
  const onSigTerm = () => handleSignal('SIGTERM', 143);
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  try {
    let perfSuiteResult = null;

    if (!config.noPerfSuite) {
      console.log(`Running fixed-position performance suite (${config.perfTrials} trial(s), depth=${config.perfDepth}, timeLimitMs=${config.perfTimeLimitMillis})...`);
      perfSuiteResult = await runPerfSuite({
        baselineRoot: worktree.worktreePath,
        candidateRoot: REPO_ROOT,
        positions: PERF_POSITIONS,
        warmupPosition: WARMUP_POSITION,
        trials: config.perfTrials,
        maxDepth: config.perfDepth,
        timeLimitMillis: config.perfTimeLimitMillis,
        moveTimeoutMs: config.perfMoveTimeoutMs,
        maxHeapMb: config.maxHeapMb,
        failFastOnCandidateFailure: true,
      });

      const candidatePerfFailures = perfSuiteResult.reliability.candidateFailures.length;
      if (candidatePerfFailures > 0) {
        const verdictResult = evaluateStageVerdict({
          pairs: [],
          reliability: {
            candidatePerfFailures,
            candidateNonTimeoutForfeits: 0,
            candidateTimeouts: 0,
            baselineTimeouts: 0,
          },
          perfSuiteResult,
          arenaPerfStats: null,
          perfImprovePct: config.perfImprovePct,
          noPerfSuite: config.noPerfSuite,
          hasNextStage: false,
        });

        console.log(formatSummaryReport({
          gitContext,
          config,
          perfSuiteResult,
          arenaPerfStats: null,
          verdictResult,
          stagesCompleted: [],
          isSmoke: false,
        }));

        if (config.output) {
          writeJsonReport(config.output, buildJsonReport({
            gitContext,
            config,
            perfSuiteResult,
            arenaPerfStats: null,
            verdictResult,
            stagesCompleted: [],
            games: [],
            isSmoke: false,
          }));
        }

        process.exitCode = EXIT_CODES.FAIL;
        return;
      }
    }

    if (config.isSmoke) {
      console.log(SMOKE_BANNER);
    }
    console.log(
      `Running staged arena: stages=[${config.stages.join(', ')}] depth=${config.depth} ` +
      `concurrency=${config.concurrency} maxPlies=${config.maxPlies}...`
    );

    const { verdictResult, games, stagesCompleted } = await runStagedArena({
      config,
      baselineRoot: worktree.worktreePath,
      candidateRoot: REPO_ROOT,
      perfSuiteResult,
      onProgress: ({ stageGames, completedPairsInStage, totalDeltaPairs, pair }) => {
        console.log(
          `[stage ${stageGames}] pair ${completedPairsInStage}/${totalDeltaPairs} (${pair.pairId}): ` +
          `W=${pair.whiteWinner} B=${pair.blackWinner} score=${pair.candidateScore}`
        );
      },
    });

    const arenaPerfStats = aggregateArenaPerf(games);

    console.log(formatSummaryReport({
      gitContext,
      config,
      perfSuiteResult,
      arenaPerfStats,
      verdictResult,
      stagesCompleted,
      isSmoke: config.isSmoke,
    }));

    if (config.output) {
      writeJsonReport(config.output, buildJsonReport({
        gitContext,
        config,
        perfSuiteResult,
        arenaPerfStats,
        verdictResult,
        stagesCompleted,
        games,
        isSmoke: config.isSmoke,
      }));
    }

    process.exitCode = config.isSmoke ? EXIT_CODES.INCONCLUSIVE : verdictResult.exitCode;
  } catch (err) {
    console.error(`Error: ${err?.message || String(err)}`);
    process.exitCode = EXIT_CODES.FAIL;
  } finally {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    worktree.cleanup();
  }
}

await main();
