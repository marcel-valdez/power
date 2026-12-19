# AI Testing & Benchmarking Framework Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a zero-dependency Node.js integration testing and benchmarking CLI that pits the current branch's Power AI against a baseline git ref (default `master`) in staged parallel color-swapped matches (`100 → 200 → 400` games) and a multi-trial fixed-position performance suite under identical CPU and memory constraints.

**Architecture:** A temporary detached `git worktree` isolates the unmodified baseline ref while a bounded parallel orchestrator runs color-swapped game pairs via a neutral referee. Every engine plays inside a fresh isolated Node IPC subprocess (`child_process.fork`) constrained by identical `--max-old-space-size` and external hard move timeouts, yielding clean per-engine wall/CPU/RSS telemetry fed into paired-game statistics and a 5-outcome verdict gate.

**Tech Stack:** Node.js ESM (`.mjs`, Node v26+, built-ins only: `child_process`, `util.parseArgs`, `perf_hooks`, `os`, `fs`, `path`), existing `tests/test_framework.mjs`, and `core/board.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-18-ai-testing-framework-design.md`

---

## Global Constraints

- Pure Node.js ESM (`.mjs`), zero new npm dependencies.
- Unmodified `master` compatibility: load `<repoRoot>/ai/engine.mjs` directly (never `engineWorker.mjs`), call `<repoRoot>/core/utils.mjs`'s `disableLogging()` inside child processes, support optional `createEngine({ side, maxDepth, timeLimitMillis })` with fallback to `new Engine({ maxDepth, playingSide: side, timeLimitMillis })`, and default unspecified promotions to `PieceType.ROOK`.
- Helper modules under `tests/ai/arena/` and CLI `tests/ai/arena.mjs` MUST NOT match `./tests/**/*test.*js` (so `npm test` stays fast); only `tests/ai/arena.test.mjs` matches that glob and must complete in `< 2s` using mock engines.
- Resource symmetry: fresh subprocess per engine per game with identical `--max-old-space-size=<maxHeapMb>`, sequential turns within a game, color-swapped pairs, `--concurrency` default `Math.max(1, os.cpus().length - 1)`.
- Staged execution: default `--stages 100,200,400` (minimum first stage `>= 100`, all even); `--smoke-games <N>` prints `SMOKE ONLY — NO GATE VERDICT` and exits non-zero.
- Verdict precedence & exit codes: `FAIL (RELIABILITY)` (`1`) > `PASS (STRENGTH)` (`0`, `CI_low > 0.50`) > `FAIL (REGRESSION)` (`1`, `CI_high < 0.50`) > `PASS (PERFORMANCE)` (`0`, `CI_low >= 0.45` and `performanceImproved === true`) > next stage or `INCONCLUSIVE` (`2`).
- Memory gating uses `peakRssBytes` (`heapUsedBytes` is informational only); time improvement requires both wall and CPU geometric-mean ratios `<= 1 - perfImprovePct/100` (default `0.90`), cross-dimension `<= 1.10`, and live-arena guardrail `<= 1.05`.
- Never modify files under `ai/` or `core/` in this plan.

## Review Focus

- **Degenerate zero-variance match outcomes** (e.g., 100/100 wins or 100/100 draws where `stdDev === 0`): `computePairedStats` must not produce `NaN` via `0 / 0`, and `evaluateStageVerdict` must cleanly return `PASS (STRENGTH)`, `FAIL (REGRESSION)`, or `INCONCLUSIVE` — pinned in Task 1.
- **Hung, crashing, or OOM engine subprocesses** (such as `master`'s broken `Date + ms` branch timer): `EngineProcess` must kill hung processes with `SIGKILL` after `--move-timeout-ms`, classify `FORFEIT_TIMEOUT` / `FORFEIT_OOM` / `FORFEIT_CRASH`, and leave zero orphan processes — pinned in Task 2.
- **Null actions, illegal moves, invalid promotions, and infinite shuffle loops**: `playGame` must forfeit on `null`/illegal/invalid-promotion moves, default omitted promotions to `PieceType.ROOK`, honor `KNIGHT`, and terminate draws via canonical 3-fold repetition (independent of `ai/boardHash.mjs`) and `--max-plies` — pinned in Task 3.
- **Baseline timeout/OOM during fixed-position suite vs. Candidate failure**: `runPerfSuite` must substitute `--move-timeout-ms` / `--max-heap-mb` as conservative floors for a failed Baseline position and respawn Baseline's process so remaining positions finish, while immediately recording any Candidate failure as a reliability failure — pinned in Task 4.
- **Invalid CLI arguments, odd or `< 100` game counts, and invalid git refs / cleanup on failure**: `parseArenaArgs` must reject odd or `< 100` `--games`/`--stages`, enforce non-zero exit for `--smoke-games`, and `createBaselineWorktree` must remove temporary worktree directories cleanly on error or exit — pinned in Task 5.

---

## File Map

- Create: `tests/ai/arena/verdict.mjs` — paired-game statistics, geometric-mean/median helpers, exact performance gate, and 5-outcome verdict engine
- Create: `tests/ai/arena/engineHost.mjs` — isolated child-process IPC host loading `<repoRoot>/ai/engine.mjs`
- Create: `tests/ai/arena/engineProcess.mjs` — parent subprocess manager enforcing heap limits, hard timeouts, and crash/OOM classification
- Create: `tests/ai/arena/referee.mjs` — canonical position key, single-game referee, draw/forfeit enforcement, and color-swapped pair runner
- Create: `tests/ai/arena/perfPositions.mjs` — dedicated warmup board + 12 curated 5×8 benchmark positions
- Create: `tests/ai/arena/perfSuite.mjs` — sequential multi-trial fixed-position performance runner with baseline cap substitution
- Create: `tests/ai/arena/worktree.mjs` — detached temporary `git worktree` manager and git metadata collector
- Create: `tests/ai/arena/cli.mjs` — CLI arg parser, live-arena perf aggregator, bounded parallel staged orchestrator, and terminal/JSON formatters
- Create: `tests/ai/arena.mjs` — executable CLI entrypoint
- Create: `tests/ai/arena.test.mjs` — fast (<2s) unit tests using `tests/test_framework.mjs` and mock engines
- Modify: `package.json` — add `"test:ai-arena": "node tests/ai/arena.mjs"` script

---

### Task 1: Paired-Game Statistics, Performance Gate & Verdict Engine

**Files:**
- Create: `tests/ai/arena/verdict.mjs`
- Create: `tests/ai/arena.test.mjs`

**Interfaces:**
- Consumes: none (pure math and decision logic)
- Produces:
  - `EXIT_CODES = Object.freeze({ PASS: 0, FAIL: 1, INCONCLUSIVE: 2 })`
  - `VERDICTS = Object.freeze({ FAIL_RELIABILITY: 'FAIL (RELIABILITY)', PASS_STRENGTH: 'PASS (STRENGTH)', FAIL_REGRESSION: 'FAIL (REGRESSION)', PASS_PERFORMANCE: 'PASS (PERFORMANCE)', INCONCLUSIVE: 'INCONCLUSIVE' })`
  - `median(values: number[]) -> number`
  - `geometricMean(ratios: number[]) -> number`
  - `computePairedStats(pairs: Array<{ candidateScore: number, whiteWinner: 'CANDIDATE'|'BASELINE'|'DRAW', blackWinner: 'CANDIDATE'|'BASELINE'|'DRAW' }>) -> { games, pairs, wins, losses, draws, scoreRate, stdDev, stdErr, ciLow, ciHigh, z }`
  - `evaluatePerformanceImprovement({ perfSuiteResult, arenaPerfStats, perfImprovePct, noPerfSuite }) -> { improved, reason, timeWin, memoryWin, wallRatio, cpuRatio, peakRssRatio, arenaWallRatio, arenaCpuRatio, arenaPeakRssRatio }` where `arenaPerfStats` has `{ candidateMedianWallMs, baselineMedianWallMs, candidateMedianCpuMs, baselineMedianCpuMs, candidateMedianPeakRssBytes, baselineMedianPeakRssBytes }`
  - `evaluateStageVerdict({ pairs, reliability, perfSuiteResult, arenaPerfStats, perfImprovePct, noPerfSuite, hasNextStage }) -> { verdict, exitCode, shouldContinue, stats, perf, reasons }` where `reliability` has `{ candidatePerfFailures, candidateNonTimeoutForfeits, candidateTimeouts, baselineTimeouts }`

- [ ] **Step 1: Write failing unit tests in `tests/ai/arena.test.mjs` covering statistics, degenerate zero-variance pairs, the performance boolean matrix, and all 5 verdict outcomes**

Include tests for:
- `median([10, 2, 6]) === 6`, `median([1, 2, 3, 4]) === 2.5`, and `geometricMean([0.5, 2.0])` within `1e-9` of `1.0`.
- `computePairedStats` on 50 pairs of `{ candidateScore: 1.0, whiteWinner: 'CANDIDATE', blackWinner: 'CANDIDATE' }` (degenerate `stdDev === 0`): `scoreRate === 1.0`, `stdErr === 0`, `ciLow === 1.0`, `ciHigh === 1.0`, `Number.isNaN(z) === false`, `z > 1.96`.
- `computePairedStats` on 50 identical draw pairs (`candidateScore: 0.5`): `ciLow === 0.5`, `ciHigh === 0.5`, `z === 0`.
- `computePairedStats` on mixed pairs (e.g., 30 pairs at `1.0` and 20 pairs at `0.0`): `scoreRate === 0.6`, `stdErr > 0`, `ciLow < 0.6`, `ciHigh > 0.6`.
- `evaluatePerformanceImprovement`:
  - Time win: `wallRatio: 0.85, cpuRatio: 0.88, peakRssRatio: 1.05`, arena wall/cpu ratios `1.02` -> `improved === true, timeWin === true`.
  - Fails time win if only wall improves (`wallRatio: 0.85, cpuRatio: 0.95`) -> `improved === false`.
  - Fails time win if fixed RSS regresses (`peakRssRatio: 1.12`) -> `improved === false`.
  - Fails time win if live arena wall regresses (`arenaWallRatio: 1.08`) -> `improved === false`.
  - Memory win: `peakRssRatio: 0.88, wallRatio: 1.05, cpuRatio: 1.05`, arena peak RSS ratio `1.02` -> `improved === true, memoryWin === true`.
  - `--no-perf-suite`: `noPerfSuite: true` always yields `improved === false`.
- `evaluateStageVerdict` precedence and staging:
  - Candidate reliability failure (crash/illegal/null/more timeouts than baseline) -> `VERDICTS.FAIL_RELIABILITY`, `exitCode: 1`, `shouldContinue: false` even when score is `1.0`.
  - `CI_low > 0.50` -> `VERDICTS.PASS_STRENGTH`, `exitCode: 0`, `shouldContinue: false`.
  - `CI_high < 0.50` -> `VERDICTS.FAIL_REGRESSION`, `exitCode: 1`, `shouldContinue: false`.
  - `CI_low >= 0.45` with `performanceImproved === true` -> `VERDICTS.PASS_PERFORMANCE`, `exitCode: 0`, `shouldContinue: false`.
  - Gray zone (`CI_low = 0.41, CI_high = 0.59`) with `hasNextStage: true` -> `VERDICTS.INCONCLUSIVE`, `shouldContinue: true`; with `hasNextStage: false` -> `VERDICTS.INCONCLUSIVE`, `exitCode: 2`, `shouldContinue: false`.

- [ ] **Step 2: Run `node tests/ai/arena.test.mjs` to verify it fails**

Run: `node tests/ai/arena.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./arena/verdict.mjs`.

- [ ] **Step 3: Implement `tests/ai/arena/verdict.mjs`**

Implement the exact exported constants and functions matching Spec Section 5.6:
- Sample standard deviation over $M$ pairs (`M > 1 ? Math.sqrt(sumSq / (M - 1)) : 0`), `stdErr = stdDev / Math.sqrt(M)`, two-sided 95% CI using `Z_95 = 1.96`, clamping `ciLow` to `[0, 1]` and `ciHigh` to `[0, 1]` (or keeping `[mean - 1.96*se, mean + 1.96*se]` — clamp only to `[0, 1]` and handle `stdErr === 0` by setting `z = mean > 0.5 ? Infinity : (mean < 0.5 ? -Infinity : 0)`).
- Exact reliability check: `candidateFailures > 0 || candidateNonTimeoutForfeits > 0 || candidateTimeouts > baselineTimeouts`.
- Exact `r_req = 1 - perfImprovePct / 100`, `CROSS_DIM_CAP = 1.10`, `ARENA_GUARDRAIL_CAP = 1.05`.

- [ ] **Step 4: Run `node tests/ai/arena.test.mjs` to verify all Task 1 tests pass**

Run: `node tests/ai/arena.test.mjs`
Expected: `PASSED: N/N` with zero warnings and exit code 0.

- [ ] **Step 5: Commit**

```bash
git add tests/ai/arena/verdict.mjs tests/ai/arena.test.mjs
git commit -m "feat(ai-arena): add paired-game statistics and verdict engine"
```

---

### Task 2: Isolated Engine IPC Host & Process Wrapper

**Files:**
- Create: `tests/ai/arena/engineHost.mjs`
- Create: `tests/ai/arena/engineProcess.mjs`
- Modify: `tests/ai/arena.test.mjs`

**Interfaces:**
- Consumes: none (loads target `<repoRoot>/core/utils.mjs`, `<repoRoot>/core/board.mjs`, `<repoRoot>/ai/engine.mjs` via `pathToFileURL` in the forked child)
- Produces:
  - `tests/ai/arena/engineHost.mjs`: forked IPC script handling `{ type: 'init', repoRoot, side, maxDepth, timeLimitMillis }`, `{ type: 'computeMove', requestId, boardJson }`, `{ type: 'shutdown' }`
  - `tests/ai/arena/engineProcess.mjs`:
    - `FORFEIT_REASONS = Object.freeze({ TIMEOUT: 'FORFEIT_TIMEOUT', CRASH: 'FORFEIT_CRASH', OOM: 'FORFEIT_OOM', NULL_ACTION: 'FORFEIT_NULL_ACTION', ILLEGAL_MOVE: 'FORFEIT_ILLEGAL_MOVE' })`
    - `class EngineProcess`:
      - `constructor({ repoRoot, side, maxDepth, timeLimitMillis, maxHeapMb, hostPath })`
      - `async start() -> void`
      - `async computeMove(boardJson, { moveTimeoutMs }) -> { ok: true, action, score, depth, wallMs, cpuUserMs, cpuSystemMs, cpuTotalMs, heapUsedBytes, rssBytes, peakHeapUsedBytes, peakRssBytes, cacheHits, cacheSize } | { ok: false, forfeitReason, error, wallMs }`
      - `async stop() -> void`

- [ ] **Step 1: Add failing unit tests for `EngineProcess` + `engineHost.mjs` to `tests/ai/arena.test.mjs`**

Create tiny temporary mock repo fixtures in `os.tmpdir()` (cleaned up in `finally`) implementing minimal `core/utils.mjs`, `core/board.mjs`, and `ai/engine.mjs`, testing:
- Normal `Engine` constructor fallback: returns `{ ok: true, action, wallMs, cpuTotalMs, rssBytes, peakRssBytes, heapUsedBytes, peakHeapUsedBytes, cacheHits, cacheSize }` with positive timing/RSS values and silenced stdout/stderr logs.
- Optional `createEngine({ side, maxDepth, timeLimitMillis })` hook is preferred over `new Engine(...)` when exported.
- Hard timeout: mock engine busy-loops; `computeMove(..., { moveTimeoutMs: 120 })` kills the child with `SIGKILL` and resolves `{ ok: false, forfeitReason: FORFEIT_REASONS.TIMEOUT }` within `< 1000 ms`.
- Synchronous throw / unexpected process exit: resolves `{ ok: false, forfeitReason: FORFEIT_REASONS.CRASH }`.
- OOM detection: mock engine exits with stderr containing `JavaScript heap out of memory` (or allocates past a tiny `--max-heap-mb` like `16` MB, or writes V8 OOM signature to stderr before exiting non-zero) -> resolves `{ ok: false, forfeitReason: FORFEIT_REASONS.OOM }`.

- [ ] **Step 2: Run `node tests/ai/arena.test.mjs` to verify the new tests fail**

Run: `node tests/ai/arena.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./arena/engineProcess.mjs`.

- [ ] **Step 3: Implement `tests/ai/arena/engineHost.mjs` and `tests/ai/arena/engineProcess.mjs`**

Key details:
- `engineHost.mjs`:
  - Import `<repoRoot>/core/utils.mjs` via `pathToFileURL`, call `utils.disableLogging()` if present.
  - Import `<repoRoot>/core/board.mjs` (`Board`) and `<repoRoot>/ai/engine.mjs` (`Engine`, `createEngine`).
  - Track `peakHeapUsedBytes` and `peakRssBytes` across moves in the process.
  - Before `engine.computeMove(board)`, snapshot `performance.now()` and `process.cpuUsage()`. After `computeMove`, compute `wallMs`, `cpuUserMs = cpuDelta.user / 1000`, `cpuSystemMs = cpuDelta.system / 1000`, `cpuTotalMs = cpuUserMs + cpuSystemMs`, and read `process.memoryUsage()`.
  - Safely read optional analytics: `cacheHits = typeof engine.cacheHits === 'number' ? engine.cacheHits : null`, `cacheSize = (engine.whiteCache?.totalSize?.() ?? 0) + (engine.blackCache?.totalSize?.() ?? 0)` (or `null` if neither cache object exists).
  - Wrap `init` and `computeMove` in `try/catch` and send `{ type: 'error', requestId, message: err?.stack || String(err) }` before exiting on fatal errors.
- `engineProcess.mjs`:
  - Spawn `child_process.fork(hostPath, [], { execArgv: ['--max-old-space-size=' + maxHeapMb], stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })`. Buffer stderr (capped at ~16 KB) so OOM signatures (`JavaScript heap out of memory` / `Allocation failed - JavaScript heap out of memory` / `ERR_WORKER_OUT_OF_MEMORY`) classify as `FORFEIT_REASONS.OOM` instead of generic `FORFEIT_REASONS.CRASH`.
  - Enforce `moveTimeoutMs` with `setTimeout` calling `child.kill('SIGKILL')`, always clearing timers and listeners on completion or exit.
  - `stop()` sends `{ type: 'shutdown' }` with a short fallback `SIGKILL` timer (~200 ms) so no child process ever lingers.

- [ ] **Step 4: Run `node tests/ai/arena.test.mjs` to verify all Task 1–2 tests pass**

Run: `node tests/ai/arena.test.mjs`
Expected: `PASSED: N/N` in `< 2s`, zero leaked child processes or warnings.

- [ ] **Step 5: Commit**

```bash
git add tests/ai/arena/engineHost.mjs tests/ai/arena/engineProcess.mjs tests/ai/arena.test.mjs
git commit -m "feat(ai-arena): add isolated IPC engine host and subprocess wrapper"
```

---

### Task 3: Neutral Game Referee & Color-Swapped Pair Runner

**Files:**
- Create: `tests/ai/arena/referee.mjs`
- Modify: `tests/ai/arena.test.mjs`

**Interfaces:**
- Consumes: `EngineProcess`, `FORFEIT_REASONS` from `./engineProcess.mjs`; `Board` from `../../../core/board.mjs`; `GameStatus`, `PieceType`, `Side` from `../../../core/power.common.mjs`
- Produces:
  - `canonicalBoardKey(board, sideToMove) -> string`
  - `async playGame({ gameId, pairId, candidateSide, baselineRoot, candidateRoot, maxDepth, timeLimitMillis, moveTimeoutMs, maxHeapMb, maxPlies, repetitionLimit, initialBoard, createProcess }) -> { gameId, pairId, candidateSide, winner: 'CANDIDATE'|'BASELINE'|'DRAW', terminationReason, plies, candidateForfeitReason, baselineForfeitReason, candidateStats, baselineStats }`
  - `async playPair({ pairId, baselineRoot, candidateRoot, maxDepth, timeLimitMillis, moveTimeoutMs, maxHeapMb, maxPlies, repetitionLimit, createProcess }) -> { pairId, whiteGame, blackGame, whiteWinner, blackWinner, candidateScore }`

- [ ] **Step 1: Add failing unit tests for `canonicalBoardKey`, `playGame`, and `playPair` to `tests/ai/arena.test.mjs`**

Use an injected `createProcess` stub (in-memory fake implementing `start()`, `computeMove()`, `stop()`) so all referee tests are deterministic and run in milliseconds:
- `canonicalBoardKey` distinguishes:
  - `[null, whtPawn]` vs `[null, whtKnight]` (unlike buggy `ai/boardHash.mjs`)
  - `power = 0` vs `power = -1` vs `power = -4` vs `power = +4`
  - `sideToMove` (`WHITE` vs `BLACK`)
  - `enPassant` presence/coordinates
  - `canCastle` (`true` vs `false`)
- `playGame` termination & rules:
  - Normal win when enemy King dies -> `winner: 'CANDIDATE'` (or `'BASELINE'`), `terminationReason: 'WHITE_WON' | 'BLACK_WON'`.
  - Promotion with omitted `action.promotion` defaults to `PieceType.ROOK`; explicit `action.promotion: PieceType.KNIGHT` promotes to `Knight`; invalid `action.promotion: PieceType.KING` triggers `FORFEIT_ILLEGAL_MOVE`.
  - 3-fold canonical repetition (`repetitionLimit: 3`, two engines moving rooks back and forth) -> `winner: 'DRAW'`, `terminationReason: 'DRAW_REPETITION'`.
  - Max-plies cutoff (`maxPlies: 4`) -> `winner: 'DRAW'`, `terminationReason: 'DRAW_MAX_PLIES'`.
  - Forfeits: `action: null` -> `FORFEIT_NULL_ACTION`; illegal move (`src === dst` or off-board or opponent's piece) -> `FORFEIT_ILLEGAL_MOVE`; subprocess `{ ok: false, forfeitReason: FORFEIT_REASONS.TIMEOUT }` -> `FORFEIT_TIMEOUT`; `{ ok: false, forfeitReason: FORFEIT_REASONS.CRASH }` -> `FORFEIT_CRASH`; `{ ok: false, forfeitReason: FORFEIT_REASONS.OOM }` -> `FORFEIT_OOM`. Always calls `stop()` on both processes in `finally`.
- `playPair` runs `whiteGame` (`candidateSide: Side.WHITE`) and `blackGame` (`candidateSide: Side.BLACK`) sequentially — so `K` concurrent pairs in `runStagedArena` run at most `K` active engine processes simultaneously — and computes `candidateScore = (rW + rB) / 2` (e.g., 1 win + 1 draw -> `0.75`).

- [ ] **Step 2: Run `node tests/ai/arena.test.mjs` to verify the new tests fail**

Run: `node tests/ai/arena.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./arena/referee.mjs`.

- [ ] **Step 3: Implement `tests/ai/arena/referee.mjs`**

Key details:
- `canonicalBoardKey(board, sideToMove)`: serialize `sideToMove`, `board.enPassant ? `${board.enPassant.x},${board.enPassant.y},${board.enPassant.side}` : '-'`, and every cell as `.` or `${p.type[0]}${p.side[0]}${p.power}${p.canCastle ? 'c' : ''}` across all rows.
- Record the initial position key (`counts.set(key, 1)`) before ply 1; after each move, increment count for the new `(board, nextSide)` key and declare `DRAW_REPETITION` if `count >= repetitionLimit`.
- Validate `action` before calling `board.makeMove`: verify `action != null`, `Array.isArray(action.src)`, `Array.isArray(action.dst)`, source square has a piece belonging to `sideToMove`, and `src[0] !== dst[0] || src[1] !== dst[1]` (catching `board.makeMove` throws as `FORFEIT_ILLEGAL_MOVE`). If `nextBoard === board`, forfeit with `FORFEIT_ILLEGAL_MOVE`.
- Handle `nextBoard.pendingPromotion`: if `action.promotion == null`, use `PieceType.ROOK`; else if `action.promotion === PieceType.ROOK || action.promotion === PieceType.KNIGHT`, use `action.promotion`; else forfeit with `FORFEIT_ILLEGAL_MOVE`.
- Track per-engine stats in each game: `moves`, `wallMsList`, `cpuTotalMsList`, `peakRssBytes`, `peakHeapUsedBytes`, `totalCacheHits`.

- [ ] **Step 4: Run `node tests/ai/arena.test.mjs` to verify all Task 1–3 tests pass**

Run: `node tests/ai/arena.test.mjs`
Expected: `PASSED: N/N`, exit code 0.

- [ ] **Step 5: Commit**

```bash
git add tests/ai/arena/referee.mjs tests/ai/arena.test.mjs
git commit -m "feat(ai-arena): add neutral game referee and color-swapped pair runner"
```

---

### Task 4: Fixed-Position Performance Benchmark Suite

**Files:**
- Create: `tests/ai/arena/perfPositions.mjs`
- Create: `tests/ai/arena/perfSuite.mjs`
- Modify: `tests/ai/arena.test.mjs`

**Interfaces:**
- Consumes: `EngineProcess`, `FORFEIT_REASONS` from `./engineProcess.mjs`; `median`, `geometricMean` from `./verdict.mjs`; `Board` from `../../../core/board.mjs`; `Side` from `../../../core/power.common.mjs`
- Produces:
  - `tests/ai/arena/perfPositions.mjs`: `WARMUP_POSITION` (`{ id, label, boardJson }`), `PERF_POSITIONS` (array of 12 `{ id, label, boardJson }` entries — all valid 5×8 `Board.toJson()` boards)
  - `tests/ai/arena/perfSuite.mjs`:
    - `async runPerfSuite({ baselineRoot, candidateRoot, positions, warmupPosition, trials, maxDepth, timeLimitMillis, moveTimeoutMs, maxHeapMb, createProcess }) -> { reliability: { candidateFailures: Array<{ positionId, side, trial, forfeitReason, error }>, baselineFailures: Array<{ positionId, side, trial, forfeitReason, error }> }, wallRatio, cpuRatio, peakRssRatio, candidatePeakRssBytes, baselinePeakRssBytes, candidateMedianHeapUsedBytes, baselineMedianHeapUsedBytes, perPosition }`

- [ ] **Step 1: Add failing unit tests for `perfPositions.mjs` and `runPerfSuite` to `tests/ai/arena.test.mjs`**

Test with stub `createProcess`:
- Every board in `PERF_POSITIONS` (length 12) and `WARMUP_POSITION` deserializes via `Board.fromJson`, has 8 rows × 5 cols, has `GameStatus.IN_PROGRESS`, contains both Kings, and `WARMUP_POSITION` differs from every scored position.
- `runPerfSuite` with `trials: 3` and 2 test positions:
  - Spawns fresh process per `(engine, side, trial)` (total `2 * 2 * 3 = 12` spawns), runs `warmupPosition` first (excluded from timing), then each scored position once in order.
  - Computes per-`(position, side)` trial median (verifying an outlier trial is ignored) and geometric mean across `(position, side)` ratios (`wallRatio`, `cpuRatio`), plus `peakRssRatio` (median across trials per side, mean across White & Black).
  - Baseline timeout/OOM on position 1 of trial 1: substitutes `moveTimeoutMs` for Baseline's wall & CPU time (and `maxHeapMb * 1024 * 1024` for RSS on OOM), respawns Baseline's process so position 2 still runs, and records the entry in `reliability.baselineFailures`.
  - Candidate failure (crash, timeout, null action, or illegal move) on any position: records entry in `reliability.candidateFailures` (never substituted).

- [ ] **Step 2: Run `node tests/ai/arena.test.mjs` to verify the new tests fail**

Run: `node tests/ai/arena.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./arena/perfPositions.mjs`.

- [ ] **Step 3: Implement `tests/ai/arena/perfPositions.mjs` and `tests/ai/arena/perfSuite.mjs`**

Key details:
- `perfPositions.mjs`: Build 1 dedicated warmup board (e.g. starting board after 1 white pawn push) and 12 distinct valid 5×8 `Board` snapshots serialized via `.toJson()` covering:
  1. Starting position
  2. Early opening after pawn pushes
  3. Asymmetric midgame with pawn tensions & en passant available
  4. Midgame Knight leap & sacrifice setup
  5. Midgame Rook open file & castling still available
  6. Midgame weakened pieces (`power: -1`, `-2`) + buffed piece (`power: +1`)
  7. Tactical King threat (weakened Black King under attack)
  8. Tactical King threat (weakened White King under attack)
  9. Pawn promotion race (pawns 1 square from back rank)
  10. Balanced 11-piece midgame-to-endgame transition (above `<= 10` depth bump)
  11. 8-piece endgame (exercises `<= 10` depth tier)
  12. 5-piece sparse endgame (exercises `<= 5` depth tier)
- `perfSuite.mjs`:
  - Run strictly sequentially (never parallel) to eliminate OS scheduling noise.
  - Validate returned candidate actions via `Board.fromJson(pos.boardJson).makeMove(action.src, action.dst)` so illegal moves / `null` actions on fixed positions are also caught as `candidateFailures`.
  - Guard against zero-millisecond divisions using `Math.max(ms, 0.001)` when computing ratios.

- [ ] **Step 4: Run `node tests/ai/arena.test.mjs` to verify all Task 1–4 tests pass**

Run: `node tests/ai/arena.test.mjs`
Expected: `PASSED: N/N`, exit code 0.

- [ ] **Step 5: Commit**

```bash
git add tests/ai/arena/perfPositions.mjs tests/ai/arena/perfSuite.mjs tests/ai/arena.test.mjs
git commit -m "feat(ai-arena): add multi-trial fixed-position performance suite"
```

---

### Task 5: Baseline Worktree Manager, Staged Orchestrator, CLI & Integration Smoke Check

**Files:**
- Create: `tests/ai/arena/worktree.mjs`
- Create: `tests/ai/arena/cli.mjs`
- Create: `tests/ai/arena.mjs`
- Modify: `package.json`
- Modify: `tests/ai/arena.test.mjs`

**Interfaces:**
- Consumes: `evaluateStageVerdict`, `EXIT_CODES`, `VERDICTS`, `median` from `./verdict.mjs`; `playPair`, `FORFEIT_REASONS` from `./referee.mjs`; `runPerfSuite` from `./perfSuite.mjs`; `WARMUP_POSITION`, `PERF_POSITIONS` from `./perfPositions.mjs`
- Produces:
  - `tests/ai/arena/worktree.mjs`:
    - `getGitContext(repoRoot, baselineRef) -> { baselineRef, baselineSha, candidateSha, candidateDirty }`
    - `createBaselineWorktree(repoRoot, baselineRef) -> { worktreePath, baselineSha, cleanup }`
  - `tests/ai/arena/cli.mjs`:
    - `parseArenaArgs(argv, { cpuCount }) -> config`
    - `aggregateArenaPerf(games) -> { candidateMedianWallMs, baselineMedianWallMs, candidateMedianCpuMs, baselineMedianCpuMs, candidateMedianPeakRssBytes, baselineMedianPeakRssBytes, candidateTimeouts, baselineTimeouts, candidateNonTimeoutForfeits, baselineNonTimeoutForfeits }`
    - `async runStagedArena({ config, baselineRoot, candidateRoot, perfSuiteResult, playPairFn, onProgress }) -> { verdictResult, games, pairs, stagesCompleted }`
    - `formatSummaryReport({ gitContext, config, perfSuiteResult, arenaPerfStats, verdictResult, stagesCompleted, isSmoke }) -> string`
    - `buildJsonReport({ gitContext, config, perfSuiteResult, arenaPerfStats, verdictResult, stagesCompleted, games, isSmoke }) -> object`
  - `tests/ai/arena.mjs`: executable CLI entrypoint (`#!/usr/bin/env node`) wired to `package.json`'s `"test:ai-arena": "node tests/ai/arena.mjs"`

- [ ] **Step 1: Add failing unit tests for `parseArenaArgs`, `aggregateArenaPerf`, `runStagedArena`, and `createBaselineWorktree` to `tests/ai/arena.test.mjs`**

Test:
- `parseArenaArgs([], { cpuCount: 8 })` defaults: `baseline: 'master'`, `stages: [100, 200, 400]`, `concurrency: 7`, `maxHeapMb: 512`, `depth: 3`, `timeLimitMillis: 30000`, `moveTimeoutMs: 35000`, `maxPlies: 200`, `repetitionLimit: 3`, `perfImprovePct: 10`, `perfTrials: 3`, `noPerfSuite: false`, `isSmoke: false`.
- `parseArenaArgs` rejects `--games 50` (must be `>= 100`), `--games 101` (must be even), `--stages 50,100` (first stage `< 100`), `--stages 200,100` (must be strictly increasing), and non-positive `--concurrency`/`--max-heap-mb`.
- `parseArenaArgs(['--smoke-games', '4'], { cpuCount: 8 })` succeeds with `stages: [4]`, `isSmoke: true`, `concurrency <= 2`.
- `runStagedArena` with stub `playPairFn`:
  - Stops at stage 1 (`100` games / `50` pairs) when Candidate clearly beats Baseline (`PASS (STRENGTH)`).
  - Expands `100 → 200 → 400` when perf improved and stage 1/2 are in gray zone, invoking `playPairFn` only for the incremental delta pairs (50 + 50 + 100 = 200 total pairs), never re-running earlier pairs.
  - Respects `--concurrency` cap (verifies max in-flight `playPairFn` count never exceeds `config.concurrency`).
- `createBaselineWorktree`: creates a temporary worktree for `HEAD`, verifies `ai/engine.mjs` exists inside `worktreePath`, calls `cleanup()`, verifies directory is deleted and no longer listed in `git worktree list`; also verifies invalid git ref throws cleanly without leaving leftover temp directories.

- [ ] **Step 2: Run `node tests/ai/arena.test.mjs` to verify the new tests fail**

Run: `node tests/ai/arena.test.mjs`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `./arena/cli.mjs` / `./arena/worktree.mjs`.

- [ ] **Step 3: Implement `tests/ai/arena/worktree.mjs`, `tests/ai/arena/cli.mjs`, `tests/ai/arena.mjs`, and add `"test:ai-arena"` to `package.json`**

Key details:
- `worktree.mjs`: Use `child_process.execFileSync('git', ...)` (no shell interpolation). Create temp dir via `fs.mkdtempSync(path.join(os.tmpdir(), 'power-ai-baseline-'))`, run `git worktree add --detach <worktreePath> <baselineRef>`. `cleanup()` is idempotent: removes via `git worktree remove --force <worktreePath>`, falls back to `fs.rmSync(worktreePath, { recursive: true, force: true })` + `git worktree prune`.
- `cli.mjs`: Parse flags with Node's built-in `util.parseArgs` (`strict: true`). Cap concurrency per stage at `Math.min(config.concurrency, deltaPairs)`. In `runStagedArena`, run a simple worker-queue over `deltaPairs` calling `playPairFn` concurrently up to the cap; after each stage, call `aggregateArenaPerf(allGames)` and `evaluateStageVerdict(...)` — stop as soon as `!verdictResult.shouldContinue`.
- `arena.mjs`: Wire `SIGINT` and `SIGTERM` handlers calling `worktree.cleanup()` before exiting non-zero. Run `runPerfSuite` first (unless `--no-perf-suite`); if `perfSuiteResult.reliability.candidateFailures.length > 0`, fail fast immediately with `FAIL (RELIABILITY)` (exit `1`) without spending minutes on the arena! If `config.isSmoke`, print `SMOKE ONLY — NO GATE VERDICT` and exit `2` regardless of match result. Write JSON report if `--output` is set.

- [ ] **Step 4: Run unit tests, `npm test` compatibility check, and live end-to-end smoke run**

1. Run: `node tests/ai/arena.test.mjs`
   Expected: `PASSED: N/N` in `< 2s`, exit code 0.
2. Verify no helper files match `*test.*js`:
   Run: `ls tests/ai/arena* tests/ai/arena/*`
   Expected: Only `tests/ai/arena.test.mjs` matches `*test.*js`.
3. Run end-to-end smoke check against `HEAD` (verifying real `git worktree` + real `master` `Engine` IPC subprocesses + referee + cleanup):
   Run: `node tests/ai/arena.mjs --baseline HEAD --smoke-games 2 --depth 1 --max-plies 20 --no-perf-suite`
   Expected: Completes 2 real color-swapped games, prints `SMOKE ONLY — NO GATE VERDICT`, exits `2`, and `git worktree list` shows no leftover temp worktrees.

- [ ] **Step 5: Commit**

```bash
git add tests/ai/arena/worktree.mjs tests/ai/arena/cli.mjs tests/ai/arena.mjs tests/ai/arena.test.mjs package.json
git commit -m "feat(ai-arena): add baseline worktree manager, staged orchestrator, and CLI"
```
