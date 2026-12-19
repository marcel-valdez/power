# AI Testing & Benchmarking Framework Design

**Date:** 2026-12-18  
**Scope:** Project 1 of 2 — Integration testing and benchmarking harness for Power's AI player (preceding Project 2: fixing AI bugs and improving the algorithm one feature branch at a time).

---

## 1. Intent & Why

Power's browser AI (`ai/engine.mjs`, `ai/eval.mjs`, `ai/boardHash.mjs`, `ai/cache.mjs`, `ai/engineWorker.mjs`, `ai/engineWorkerClient.mjs`) has roughly 20 identified bugs and algorithmic weaknesses. To fix and improve it rigorously without guessing, we will follow a disciplined one-fix-per-branch workflow:

1. Branch off into a feature branch for a single candidate fix or algorithmic improvement.
2. Verify deterministic correctness via unit tests (`tests/ai/*.test.mjs`).
3. Run an **AI integration test** that pits the candidate engine directly against the baseline (`master`, or a specified prior git ref) in **at least 100 real games** (swapping White and Black equally), run in parallel under identical CPU and memory constraints.
4. Accept the branch only if it either **improves win ratio** over the baseline, or **proves non-inferiority in win ratio while measurably improving performance** (calculation time and/or memory/CPU usage).

Because Power battles are probabilistic — and `master` additionally uses random move shuffling and has an asymmetric Black transposition-cache bug — single games or informal timings are too noisy to trust. This framework provides repeatable, fair, statistically grounded evidence for every change before it merges.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- **True head-to-head integration testing:** Candidate and baseline AIs literally play full Power games against each other (`>= 100` games, auto-expanding in stages `100 → 200 → 400` when needed to resolve gray-zone verdicts), always swapping White and Black equally.
- **Strict resource symmetry:** Both engines run under identical V8 heap limits, per-move wall-clock timeouts, fresh per-game processes, and balanced parallel CPU load so neither side gets a memory or CPU advantage.
- **Dual acceptance criteria:** Pass a candidate when it proves higher strength (score ratio) OR proves formal non-inferiority (`CI_low >= 0.45`) with measurable performance improvement (wall + CPU time, or peak RSS memory).
- **Zero changes to baseline:** Run cleanly against unmodified `master` (or any git ref) without modifying the user's working tree or patching older commits.
- **Preserve fast unit tests:** Keep `npm test` fast while adding unit tests for the testing framework itself and continuing to require unit tests for each AI fix.

### Non-Goals
- Fixing any of the existing AI bugs or modifying files under `ai/` (that is Project 2, gated by this framework).
- Browser / headless-Chromium Web Worker benchmarking (Playwright/Puppeteer) or adding external npm dependencies.
- Running 100+ game matches automatically on every CI push (this is a developer-invoked CLI tool; CI hooks can be added later if desired).
- Building a web dashboard for historical benchmark visualization.

### Anti-Goals
- **Resource leakage or asymmetry:** Sharing a V8 heap/process between both engines (causing GC/memory cross-contamination), reusing stale caches across separate games or benchmark trials, or oversubscribing CPU cores.
- **False verdicts from luck, color bias, or GC jitter:** Judging from fewer than 100 games, playing unbalanced colors (which hides or exaggerates `master`'s broken Black cache), gating memory on noisy `heapUsed` instead of stable `rss`, or accepting a crashing/timing-out engine.
- **Hanging runs or dirty git state:** Leaving infinite games running (because `core/board.mjs` has no draw rule) or leaking temporary `git worktree` checkouts after crashes or `Ctrl+C`.

---

## 3. Codebase & Environment Constraints

- **Runtime:** Node.js ESM (`.mjs`), zero new npm dependencies (using Node built-ins: `child_process`, `util.parseArgs`, `perf_hooks`, `os`, `fs`, `path`).
- **Unmodified `master` compatibility:**
  - `master`'s `ai/engine.mjs` exports `Engine({ maxDepth, playingSide, timeLimitMillis })` with `.computeMove(board)` returning `{ score, action, depth }` plus analytics fields (`cacheHits`, `whiteCache.totalSize()`, `blackCache.totalSize()`, `lastDuration()`).
  - `master`'s `ai/engineWorker.mjs` hardcodes `playingSide: Side.BLACK`, so the harness **must load `ai/engine.mjs` directly** rather than `engineWorker.mjs` so baseline plays both White and Black.
  - `master`'s `Engine.computeMove` returns `action = { src, dst, type }` without a chosen promotion piece. To match the live website (`ui/board.mjs`), the referee must default unspecified promotions to `PieceType.ROOK` while honoring `action.promotion` if a future candidate provides it.
  - `master`'s `ai/engine.mjs` emits verbose warnings/info unless `utils.disableLogging()` is called in that process, randomly shuffles moves at every node (1.66–1.90× single-move timing variance), and has a broken per-branch time limit (`Date + number` string concatenation), so **the referee must enforce hard wall-clock move timeouts externally**.
- **No draw rule in `core/board.mjs`:** `GameStatus` only supports `WHITE_WON`, `BLACK_WON`, and `IN_PROGRESS`. The arena referee must detect and terminate drawn games.
- **Existing test discovery (`handle_watched_file.sh`):** `npm test` runs `./tests/**/*test.*js`. Arena runner/library files must **not** match `*test.*js` so `npm test` remains fast; only the framework's fast unit tests (`tests/ai/arena.test.mjs`) should match that glob.

---

## 4. Approaches Considered

### Approach 1: Temporary `git worktree` + Isolated Node Subprocesses *(Chosen)*
- Checks out the baseline git ref into a temporary `git worktree` outside the repo (`os.tmpdir()`) and runs parallel paired games using two isolated Node child processes per game (one for baseline, one for candidate) communicating over Node IPC with `Board.toJson()` / `Board.fromJson()`.
- **Trade-offs:** True OS-level process isolation gives accurate per-engine CPU and RSS memory measurements with zero GC/heap cross-contamination, enforces identical `--max-old-space-size` limits and hard timeouts safely, requires zero new dependencies, and runs unmodified `master` as both colors. Slightly more IPC plumbing than in-process calls, with negligible process-spawn overhead (~40–80 ms vs ~40 s per game).

### Approach 2: Temporary `git worktree` + In-Process `worker_threads` *(Rejected)*
- Runs each game in a single `worker_threads` worker that dynamically imports both worktrees' `ai/engine.mjs`.
- **Why rejected:** Both engines share one OS process and V8 heap/GC, making per-engine memory and CPU comparisons noisy and unreliable — undermining the performance pass criterion. You still must serialize `Board` via `toJson()`/`fromJson()` anyway because the two worktrees load distinct `Board` class graphs.

### Approach 3: Headless Browser Web Worker Arena via Playwright *(Rejected)*
- Bundles both branches and runs games through `ai/engineWorker.mjs` inside headless Chromium.
- **Why rejected:** Adds heavy browser dependencies, slows 100+ game runs drastically, and cannot run unmodified `master` as White because `master`'s `ai/engineWorker.mjs` hardcodes `Side.BLACK`.

---

## 5. Architecture & Detailed Design

*(Items marked **[User requirement]** reflect explicit user decisions; items marked **[Design call]** are calls made here so you can check and override any of them.)*

### 5.1 CLI Interface & Configuration
- **Entrypoint:** `tests/ai/arena.mjs`, exposed via `package.json` as `"test:ai-arena": "node tests/ai/arena.mjs"` **[Design call]**.
- **Options (parsed with built-in `util.parseArgs`):**
  - `--baseline <ref>`: Baseline git ref to play against (default: `master`) **[User requirement; generalized to any ref as Design call]**.
  - `--stages <list>`: Comma-separated cumulative game counts for staged auto-expansion (default: `100,200,400`; every stage must be an even integer and the first stage must be `>= 100`) **[User requirement: at least 100 games with staged `100 → 200 → 400` expansion]**.
  - `--games <N>`: Convenience override for a single fixed stage `[N]` (must be even and `>= 100`) **[Design call]**.
  - `--smoke-games <N>`: Explicit developer debug flag allowing small runs (`< 100` games, even) solely for verifying the harness; always prints `SMOKE ONLY — NO GATE VERDICT` and exits non-zero **[Design call]**.
  - `--concurrency <K>`: Number of parallel games. Default `Math.max(1, os.cpus().length - 1)`, capped at the current stage's delta pairs so we never oversubscribe CPU cores **[User requirement: parallel under identical constraints; `cores - 1` cap is Design call]**.
  - `--max-heap-mb <MB>`: V8 `--max-old-space-size` applied identically to every baseline and candidate subprocess (default: `512`) **[User requirement: identical memory constraints; 512 MB default is Design call]**.
  - `--depth <d>`: Search `maxDepth` passed to engines (default: `3`, matching `ai/engineWorker.mjs`) **[Design call]**.
  - `--time-limit-ms <ms>`: `timeLimitMillis` passed to engines (default: `30000`, matching `Engine` default) **[Design call]**.
  - `--move-timeout-ms <ms>`: Hard wall-clock timeout enforced by the referee per move (default: `--time-limit-ms + 5000`, i.e. `35000`) **[Design call]**.
  - `--max-plies <P>`: Ply limit before declaring a draw (default: `200`, i.e., 100 moves per side) **[Design call]**.
  - `--repetition-limit <R>`: Number of identical canonical positions (board + side to move) before declaring a draw (default: `3`) **[Design call]**.
  - `--perf-improve-pct <pct>`: Minimum relative latency or peak-RSS improvement required for a performance-only pass (default: `10`, i.e. 10%) **[Design call]**.
  - `--perf-trials <T>`: Number of fresh-process trials per `(engine, side)` in the fixed-position suite (default: `3`) **[Design call]**.
  - `--no-perf-suite`: Skips the fixed-position suite and disables `PASS (PERFORMANCE)` (strength-only gate; live arena timing/RSS stats remain informational) **[Design call]**.
  - `--output <path>`: Optional path to write the full machine-readable JSON report **[Design call]**.

### 5.2 Execution Flow
1. **Worktree setup:** Check out `--baseline` into a detached temporary `git worktree` in `os.tmpdir()`. Record baseline SHA, candidate SHA, and dirty working-tree flag. Register cleanup on `finally`, `SIGINT`, and `SIGTERM`.
2. **Fixed-position performance suite (runs first unless `--no-perf-suite`):** **[Design call]** Runs before the multi-minute arena so candidate crashes/OOMs/illegal moves fail fast in seconds and fixed-suite performance results are ready before stage 1 finishes.
3. **Staged head-to-head arena (`100 → 200 → 400` games):** **[User requirement]** Runs pairs in parallel up to stage 1 (`100` games / `50` pairs), evaluates verdict rules on all accumulated pairs; if decisive (`FAIL (RELIABILITY)`, `PASS (STRENGTH)`, `FAIL (REGRESSION)`, or `PASS (PERFORMANCE)`), stops immediately. Otherwise expands to the next stage (playing only the additional pairs: +50 pairs to reach 200, +100 pairs to reach 400). After the final stage, emits `INCONCLUSIVE` if still undecided.
4. **Report & cleanup:** Print human-readable summary, optionally write JSON report, remove temporary worktree, and exit with verdict code.

### 5.3 Isolated Engine Subprocess & Resource Symmetry
- **Fresh subprocess per engine per game** **[Design call]**: Each game spawns two child processes via `child_process.fork(engineHostPath, [], { execArgv: ['--max-old-space-size=' + maxHeapMb] })`, one pointing at the baseline worktree root and one pointing at the candidate repo root, and terminates both when the game ends.
  - Guarantees fresh V8 heaps, zero stale cache carryover across games, clean per-game peak RSS measurement, and mirrors real single-game browser sessions (~50 ms spawn vs ~40 s game).
- **Color swapping & turn-by-turn CPU symmetry** **[User requirement: side-swapping + identical CPU/memory constraints]**:
  - Every match unit is a **color-swapped pair** (Game A: Candidate=White / Baseline=Black; Game B: Candidate=Black / Baseline=White).
  - Within each game, White and Black alternate strictly sequentially — only one engine process per game is computing at any instant. Across the parallel pool, paired games balance White/Black load identically across both engines, and `--concurrency <= cores - 1` prevents CPU throttling.
- **Engine Host Adapter (`engineHost.mjs`):**
  - Uses Node's IPC channel (`process.send` / `process.on('message')`) so stray stdout/stderr cannot corrupt protocol messages.
  - On `init`: dynamically imports `<repoRoot>/core/utils.mjs` (calling `utils.disableLogging()`), `<repoRoot>/core/board.mjs` (`Board`), and `<repoRoot>/ai/engine.mjs`.
  - Instantiation contract **[Design call for forward compatibility]**: if `<repoRoot>/ai/engine.mjs` exports `createEngine({ side, maxDepth, timeLimitMillis })`, call it; otherwise instantiate `new Engine({ maxDepth, playingSide: side, timeLimitMillis })`. Works on unmodified `master` today and lets future branches introduce alternative algorithms (e.g., iterative deepening, MCTS) cleanly.
  - On `computeMove`: reconstructs `Board.fromJson(boardJson)`, snapshots `performance.now()`, `process.cpuUsage()`, and `process.memoryUsage()` before/after `engine.computeMove(board)`, and replies with:
    - `action`, `score`, `depth`
    - `wallMs`, `cpuUserMs`, `cpuSystemMs` (`cpuTotalMs = cpuUserMs + cpuSystemMs`)
    - `heapUsedBytes` (informational), `rssBytes`, plus running `peakHeapUsedBytes` and `peakRssBytes` for the process
    - optional analytics (`cacheHits`, `cacheSize`) if exposed, else `null`
  - Catches exceptions and sends structured error messages to the referee before exiting cleanly.

### 5.4 Neutral Game Referee
- Loads `core/board.mjs` from the candidate working tree as the authoritative rule engine **[Design call: ensures core rule bug fixes in a feature branch are exercised cleanly while keeping `toJson()`/`fromJson()` compatibility with baseline]**.
- **Move execution & forfeit rules:**
  - Sends `board.toJson()` to the active side's engine process and waits up to `--move-timeout-ms`.
  - If the process times out (parent kills it with `SIGKILL`), crashes/exits unexpectedly (including V8 OOM), returns `action === null`, or returns an illegal move (`board.makeMove(src, dst) === board`), that engine immediately **forfeits** the game with a typed termination reason (`FORFEIT_TIMEOUT`, `FORFEIT_CRASH`, `FORFEIT_OOM`, `FORFEIT_NULL_ACTION`, `FORFEIT_ILLEGAL_MOVE`).
  - **Promotion handling:** If `nextBoard.pendingPromotion` is true, applies `action.promotion` when it is `PieceType.ROOK` or `PieceType.KNIGHT`, otherwise defaults to `PieceType.ROOK` (matching `ui/board.mjs`).
- **Draw detection:**
  - Computes a **canonical position key** inside the referee (never calling `ai/boardHash.mjs`, since `master`'s hash has collisions): encodes side-to-move, every square's `{ type, side, power, canCastle }` (full unclamped power), and `enPassant` coordinates.
  - Ends the game as `DRAW_REPETITION` when any canonical key reaches `--repetition-limit` occurrences, or `DRAW_MAX_PLIES` at `--max-plies`.

### 5.5 Fixed-Position Performance Benchmark Suite
- **Why:** During live games, different AIs diverge onto different board states after move 1, skewing raw move-time comparisons. A fixed suite measures exact apples-to-apples speed and memory on identical boards.
- **Process lifecycle & variance control** **[Design call]**:
  - Runs strictly sequentially (1 engine process active at a time) under the exact same `--max-heap-mb` and `--move-timeout-ms` constraints.
  - Curated suite of **10–12 distinct fixed positions** (valid 5×8 boards covering opening, midgame attacks, sacrifices, King threats, promotions, and sparse endgames; selected so `master` completes each position well below the 30 s cap, with at most 1–2 slower endgame positions).
  - For each trial $t \in \{1..T\}$ (default $T = 3$) and each `(engine, side)` pair, spawns a **fresh subprocess** that:
    1. Runs **1 untimed warmup move** on a dedicated warmup position (not in the scored suite) to warm V8 JIT without pre-populating scored cache keys.
    2. Evaluates all 10–12 distinct scored positions once in fixed order (exercising realistic multi-move cache growth/eviction while preventing cross-trial root cache hits).
  - **Aggregation** **[Design call]**:
    - For each `(position, side)`, take the **median** wall time and **median** CPU time across the $T$ trials (crushing `master`'s 1.66–1.90× shuffle jitter).
    - Compute overall suite time ratio as the **geometric mean** of `candidate_median / baseline_median` across all `(position, side)` entries (separately for wall time and CPU time) so no single slow endgame position drowns out the other positions. *(Raw totals and per-position breakdowns are still reported.)*
    - For memory, record each trial process's `peakRssBytes`, take the median across the $T$ trials per side, and compute suite `peakRss` as the mean of White's and Black's median `peakRssBytes`. *(Log `heapUsedBytes` as informational only, because V8 GC timing swings `heapUsed` by ~3.5× across identical runs while `rss` stays within ~1.5%.)*
  - **Failure handling on fixed positions** **[Design call]**:
    - Any Candidate crash, OOM, timeout, null action, or illegal move -> immediate `FAIL (RELIABILITY)`.
    - If Baseline times out or OOMs on a position where Candidate succeeds, substitute Baseline's wall & CPU time for that `(position, side, trial)` with `--move-timeout-ms` (and RSS with `--max-heap-mb`) as a conservative floor, respawn Baseline's process for remaining positions in that trial, and record the baseline failure explicitly in the report.

### 5.6 Statistical Analysis & Pass/Fail Verdict
Let $N$ be cumulative games completed through the current stage ($M = N / 2$ color-swapped pairs). Each game scores `1.0` for Candidate win, `0.5` for Draw, `0.0` for Baseline win.

- **Paired-game score statistics** **[Design call]**:
  - For each pair $i \in \{1..M\}$ (Candidate as White + Candidate as Black), pair score $s_i = (r_{i,W} + r_{i,B}) / 2 \in \{0, 0.25, 0.5, 0.75, 1.0\}$.
  - Mean score rate $\bar{s} = \frac{1}{M}\sum s_i$, sample standard deviation $\sigma$, standard error $SE = \sigma / \sqrt{M}$, two-sided 95% CI $[\bar{s} - 1.96 \cdot SE,\; \bar{s} + 1.96 \cdot SE]$, and $z = (\bar{s} - 0.5) / SE$. *(If $\sigma = 0$, $SE = 0$ and the CI collapses to $[\bar{s}, \bar{s}]$.)*
  - Pairing controls for first-move advantage and asymmetric color bugs (such as `master`'s broken Black cache).
- **Exact "Performance improved" predicate** **[Design call]**:
  Let $r_{\text{req}} = 1 - (\text{perfImprovePct} / 100)$ (default `0.90`, i.e., `>= 10%` reduction). `performanceImproved` is `false` if `--no-perf-suite` is set; otherwise `true` if **either**:
  - **Time win:**
    - Fixed-suite geometric-mean wall-time ratio `<= r_req` **AND** geometric-mean CPU-time ratio `<= r_req`, **AND**
    - Fixed-suite `peakRss` ratio `<= 1.10`, **AND**
    - Live-arena guardrail: candidate median per-move wall time `<= 1.05x` baseline **AND** candidate median per-move CPU time `<= 1.05x` baseline.
  - **Memory win:**
    - Fixed-suite `peakRss` ratio `<= r_req`, **AND**
    - Fixed-suite geometric-mean wall-time ratio `<= 1.10` **AND** CPU-time ratio `<= 1.10`, **AND**
    - Live-arena guardrail: candidate median-of-per-game-peak RSS `<= 1.05x` baseline.
- **Verdict precedence (evaluated after each stage) & exit codes:**
  1. **`FAIL (RELIABILITY)` (exit 1):** Candidate had any crash, OOM, illegal move, null action, or strictly more timeout forfeits than baseline (in fixed suite or arena). Stops immediately.
  2. **`PASS (STRENGTH)` (exit 0):** `CI_low > 0.50` ($z > 1.96$). Stops immediately. *(Strength wins are not blocked by modest latency increases within `--move-timeout-ms` so fixes for broken pruning can land before optimization branches; latency/RSS deltas are prominently reported.)*
  3. **`FAIL (REGRESSION)` (exit 1):** `CI_high < 0.50` ($z < -1.96$). Stops immediately.
  4. **`PASS (PERFORMANCE)` (exit 0):** `CI_low >= 0.45` **[User requirement: strict formal non-inferiority]** AND `performanceImproved === true`. Stops immediately.
  5. **Continue or `INCONCLUSIVE` (exit 2):** If another stage remains in `--stages`, run the additional pairs for the next stage and re-evaluate; after the final stage, exit `2` with `INCONCLUSIVE`.

### 5.7 Unit Test Strategy
- Existing unit tests in `tests/ai/{boardHash,cache,eval,engine}.test.mjs` remain untouched by this project and continue running via `npm test`.
- Add fast deterministic unit tests in `tests/ai/arena.test.mjs` covering:
  - Referee rules: legal moves, promotion defaulting (`ROOK`) vs explicit `action.promotion` (`KNIGHT`), 3-fold repetition draw via canonical key, max-plies draw, and every forfeit mode (`TIMEOUT`, `CRASH`, `ILLEGAL_MOVE`, `NULL_ACTION`).
  - Paired-game statistics, staged expansion decisions (`100 → 200 → 400`), exact time/memory `performanceImproved` boolean matrix, and all 5 verdict outcomes.
  - Engine IPC host lifecycle using tiny mock/stub engines (no slow searches in unit tests; runs in `< 2s`).
- For Project 2 (future AI fixes), each feature branch will add/update targeted unit tests in `tests/ai/*.test.mjs` alongside running `npm run test:ai-arena`.

---

## 6. Left to the Builder

- Internal file breakdown under `tests/ai/arena/` (e.g., `worktree.mjs`, `engineHost.mjs`, `engineProcess.mjs`, `referee.mjs`, `perfSuite.mjs`, `verdict.mjs`) as long as `tests/ai/arena.mjs` is the CLI entrypoint and helper files do not match `*test.*js`.
- Exact selection of the 10–12 fixed benchmark positions + 1 dedicated warmup position (must be valid 5×8 Power boards covering opening, midgame attacks, sacrifices, King threats, promotion, and endgame).
- Terminal progress output format (live stage/pair progress, running W/L/D tally, CI updates, ETA, final summary tables) and exact JSON schema for `--output`.
- Graceful handling of `git` edge cases (detached HEAD, dirty working tree notice, pruning stale worktree metadata on failure).
