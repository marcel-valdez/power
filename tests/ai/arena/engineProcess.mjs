// jshint esversion: 8

import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const DEFAULT_HOST_PATH = fileURLToPath(new URL('./engineHost.mjs', import.meta.url));
const DEFAULT_MAX_HEAP_MB = 512;
const MAX_STDERR_BYTES = 16 * 1024;
const SHUTDOWN_KILL_MS = 200;
const ERROR_CLOSE_WAIT_MS = 200;
const TIMEOUT_CLOSE_WAIT_MS = 200;

const OOM_SIGNATURE_RE =
  /JavaScript heap out of memory|Allocation failed - JavaScript heap out of memory|ERR_WORKER_OUT_OF_MEMORY/i;

const FORFEIT_REASONS = Object.freeze({
  TIMEOUT: 'FORFEIT_TIMEOUT',
  CRASH: 'FORFEIT_CRASH',
  OOM: 'FORFEIT_OOM',
  NULL_ACTION: 'FORFEIT_NULL_ACTION',
  ILLEGAL_MOVE: 'FORFEIT_ILLEGAL_MOVE',
});

function isOomMessage(stderrText, errorText) {
  return OOM_SIGNATURE_RE.test(stderrText || '') || OOM_SIGNATURE_RE.test(errorText || '');
}

function formatFailureMessage(primaryMessage, stderrText) {
  const trimmedStderr = (stderrText || '').trim();
  if (!primaryMessage) {
    return trimmedStderr || 'Engine process failed';
  }
  if (!trimmedStderr || primaryMessage.includes(trimmedStderr)) {
    return primaryMessage;
  }
  return `${primaryMessage}\nstderr:\n${trimmedStderr}`;
}

const activeEngineProcesses = new Set();

/**
 * Force-kills every currently tracked live EngineProcess child process.
 */
function killAllActiveEngineProcesses() {
  for (const child of activeEngineProcesses) {
    try {
      child.kill('SIGKILL');
    } catch (_) {
      // Child already exited.
    }
  }
}

class EngineProcess {
  constructor({
    repoRoot,
    side,
    maxDepth = 3,
    timeLimitMillis = 30000,
    initTimeoutMs,
    maxHeapMb = DEFAULT_MAX_HEAP_MB,
    hostPath = DEFAULT_HOST_PATH,
  }) {
    this.repoRoot = repoRoot;
    this.side = side;
    this.maxDepth = maxDepth;
    this.timeLimitMillis = timeLimitMillis;
    this.initTimeoutMs = initTimeoutMs ?? (this.timeLimitMillis + 5000);
    this.maxHeapMb = maxHeapMb;
    this.hostPath = hostPath;

    this.child = null;
    this.closePromise = null;
    this.exited = false;
    this.exitInfo = null;
    this.stderrBuffer = '';
    this.lastError = null;
    this.nextRequestId = 0;
  }

  _killHard(target = this.child) {
    if (!target) {
      return;
    }
    try {
      target.kill('SIGKILL');
    } catch (_) {
      // Child already exited.
    }
  }

  _classifyFailure(errorText) {
    if (isOomMessage(this.stderrBuffer, errorText)) {
      return FORFEIT_REASONS.OOM;
    }
    return FORFEIT_REASONS.CRASH;
  }

  async start({ initTimeoutMs } = {}) {
    if (this.child && !this.exited) {
      return;
    }

    const effectiveInitTimeoutMs = initTimeoutMs ?? this.initTimeoutMs;

    this.stderrBuffer = '';
    this.exited = false;
    this.exitInfo = null;
    this.lastError = null;

    const child = fork(this.hostPath, [], {
      execArgv: [`--max-old-space-size=${this.maxHeapMb}`],
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    this.child = child;
    activeEngineProcesses.add(child);

    child.stdout?.resume();
    child.stderr?.on('data', (chunk) => {
      this.stderrBuffer += chunk.toString('utf8');
      if (this.stderrBuffer.length > MAX_STDERR_BYTES) {
        this.stderrBuffer = this.stderrBuffer.slice(-MAX_STDERR_BYTES);
      }
    });

    this.closePromise = new Promise((resolve) => {
      let finished = false;
      let exitFallbackTimer = null;

      const finish = (code, signal) => {
        if (finished) return;
        finished = true;
        if (exitFallbackTimer !== null) {
          clearTimeout(exitFallbackTimer);
          exitFallbackTimer = null;
        }
        activeEngineProcesses.delete(child);
        this.exited = true;
        this.exitInfo = { code, signal };
        resolve({ code, signal });
      };

      child.once('exit', (code, signal) => {
        activeEngineProcesses.delete(child);
        // On Node 26, calling child.disconnect() before SIGKILL can drop 'close'
        // after 'exit'; fall back after a short grace window so stop() never hangs.
        if (!finished && exitFallbackTimer === null) {
          exitFallbackTimer = setTimeout(() => finish(code, signal), ERROR_CLOSE_WAIT_MS);
        }
      });

      child.once('close', finish);
    });

    await new Promise((resolve, reject) => {
      let settled = false;
      let pendingError = null;
      let initTimeoutTimer = null;
      let forceRejectTimer = null;

      const cleanup = () => {
        if (initTimeoutTimer !== null) {
          clearTimeout(initTimeoutTimer);
          initTimeoutTimer = null;
        }
        if (forceRejectTimer !== null) {
          clearTimeout(forceRejectTimer);
          forceRejectTimer = null;
        }
        child.removeListener('message', onMessage);
        child.removeListener('error', onChildError);
        child.removeListener('close', onClose);
      };

      const settleResolve = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const settleReject = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const onMessage = (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'ready') {
          settleResolve();
        } else if (msg.type === 'error') {
          pendingError = msg.message || 'Engine initialization failed';
          this.lastError = pendingError;
          if (initTimeoutTimer !== null) {
            clearTimeout(initTimeoutTimer);
            initTimeoutTimer = null;
          }
          if (forceRejectTimer === null) {
            forceRejectTimer = setTimeout(() => {
              this._killHard(child);
              settleReject(new Error(formatFailureMessage(pendingError, this.stderrBuffer)));
            }, ERROR_CLOSE_WAIT_MS);
          }
        }
      };

      const onChildError = (err) => {
        pendingError = err?.stack || String(err);
        this.lastError = pendingError;
      };

      const onClose = (code, signal) => {
        const reason = pendingError || `Engine failed during init (code=${code}, signal=${signal})`;
        settleReject(new Error(formatFailureMessage(reason, this.stderrBuffer)));
      };

      child.on('message', onMessage);
      child.on('error', onChildError);
      child.once('close', onClose);

      if (
        typeof effectiveInitTimeoutMs === 'number' &&
        Number.isFinite(effectiveInitTimeoutMs) &&
        effectiveInitTimeoutMs > 0
      ) {
        initTimeoutTimer = setTimeout(() => {
          if (settled || forceRejectTimer !== null) return;
          const msg = `Engine init timed out after ${effectiveInitTimeoutMs} ms`;
          this.lastError = msg;
          this._killHard(child);
          settleReject(new Error(formatFailureMessage(msg, this.stderrBuffer)));
        }, effectiveInitTimeoutMs);
      }

      if (!child.connected) {
        const msg = 'Engine IPC channel is disconnected during init';
        this.lastError = msg;
        this._killHard(child);
        settleReject(new Error(formatFailureMessage(msg, this.stderrBuffer)));
        return;
      }

      try {
        child.send(
          {
            type: 'init',
            repoRoot: this.repoRoot,
            side: this.side,
            maxDepth: this.maxDepth,
            timeLimitMillis: this.timeLimitMillis,
          },
          (err) => {
            if (err && !settled) {
              pendingError = pendingError || err.message || String(err);
              this.lastError = pendingError;
            }
          }
        );
      } catch (err) {
        const msg = err?.message || String(err);
        this.lastError = msg;
        this._killHard(child);
        settleReject(new Error(formatFailureMessage(msg, this.stderrBuffer)));
      }
    }).catch(async (err) => {
      await this.stop();
      throw err;
    });
  }

  async computeMove(boardJson, { moveTimeoutMs } = {}) {
    const wallStart = performance.now();
    const child = this.child;

    if (!child || this.exited) {
      const errorText = formatFailureMessage(
        this.lastError || 'Engine process is not running',
        this.stderrBuffer
      );
      return {
        ok: false,
        forfeitReason: this._classifyFailure(errorText),
        error: errorText,
        wallMs: performance.now() - wallStart,
      };
    }

    const requestId = ++this.nextRequestId;

    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let pendingError = null;
      let timeoutTimer = null;
      let forceSettleTimer = null;

      const cleanup = () => {
        if (timeoutTimer !== null) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        if (forceSettleTimer !== null) {
          clearTimeout(forceSettleTimer);
          forceSettleTimer = null;
        }
        child.removeListener('message', onMessage);
        child.removeListener('error', onChildError);
        child.removeListener('close', onClose);
      };

      const settle = (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const onMessage = (msg) => {
        if (timedOut || !msg || typeof msg !== 'object') return;
        if (msg.type === 'error' && (msg.requestId === requestId || msg.requestId === null)) {
          pendingError = msg.message || 'Engine error';
          this.lastError = pendingError;
          if (timeoutTimer !== null) {
            clearTimeout(timeoutTimer);
            timeoutTimer = null;
          }
          if (forceSettleTimer === null) {
            forceSettleTimer = setTimeout(() => {
              this._killHard(child);
              const errorText = formatFailureMessage(pendingError, this.stderrBuffer);
              settle({
                ok: false,
                forfeitReason: this._classifyFailure(errorText),
                error: errorText,
                wallMs: performance.now() - wallStart,
              });
            }, ERROR_CLOSE_WAIT_MS);
          }
          return;
        }

        if (msg.requestId !== requestId) return;

        if (msg.type === 'move') {
          settle({
            ok: true,
            action: msg.action,
            score: msg.score,
            depth: msg.depth,
            wallMs: msg.wallMs,
            cpuUserMs: msg.cpuUserMs,
            cpuSystemMs: msg.cpuSystemMs,
            cpuTotalMs: msg.cpuTotalMs,
            heapUsedBytes: msg.heapUsedBytes,
            rssBytes: msg.rssBytes,
            peakHeapUsedBytes: msg.peakHeapUsedBytes,
            peakRssBytes: msg.peakRssBytes,
            cacheHits: msg.cacheHits,
            cacheSize: msg.cacheSize,
          });
        }
      };

      const onChildError = (err) => {
        pendingError = err?.stack || String(err);
        this.lastError = pendingError;
      };

      const onClose = (code, signal) => {
        const wallMs = performance.now() - wallStart;
        if (timedOut) {
          settle({
            ok: false,
            forfeitReason: FORFEIT_REASONS.TIMEOUT,
            error: `Move timed out after ${moveTimeoutMs} ms`,
            wallMs,
          });
          return;
        }

        const primaryError =
          pendingError || `Engine exited unexpectedly (code=${code}, signal=${signal})`;
        const errorText = formatFailureMessage(primaryError, this.stderrBuffer);
        settle({
          ok: false,
          forfeitReason: this._classifyFailure(errorText),
          error: errorText,
          wallMs,
        });
      };

      child.on('message', onMessage);
      child.on('error', onChildError);
      child.once('close', onClose);

      if (typeof moveTimeoutMs === 'number' && Number.isFinite(moveTimeoutMs) && moveTimeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (settled || forceSettleTimer !== null) return;
          timedOut = true;
          this._killHard(child);
          forceSettleTimer = setTimeout(() => {
            settle({
              ok: false,
              forfeitReason: FORFEIT_REASONS.TIMEOUT,
              error: `Move timed out after ${moveTimeoutMs} ms`,
              wallMs: performance.now() - wallStart,
            });
          }, TIMEOUT_CLOSE_WAIT_MS);
        }, moveTimeoutMs);
      }

      const failImmediately = (err) => {
        if (settled) return;
        pendingError = pendingError || err?.stack || err?.message || String(err);
        this.lastError = pendingError;
        if (timeoutTimer !== null) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
        this._killHard(child);
        const errorText = formatFailureMessage(pendingError, this.stderrBuffer);
        settle({
          ok: false,
          forfeitReason: this._classifyFailure(errorText),
          error: errorText,
          wallMs: performance.now() - wallStart,
        });
      };

      if (!child.connected) {
        failImmediately(new Error('Engine IPC channel is disconnected'));
        return;
      }

      try {
        child.send({ type: 'computeMove', requestId, boardJson }, (err) => {
          if (err && !settled) {
            pendingError = pendingError || err.message || String(err);
            this.lastError = pendingError;
          }
        });
      } catch (err) {
        failImmediately(err);
      }
    });
  }

  async stop() {
    const child = this.child;
    if (!child) {
      if (this.closePromise) {
        await this.closePromise;
      }
      return;
    }
    this.child = null;

    if (this.exited) {
      await this.closePromise;
      return;
    }

    let killTimer = null;
    try {
      if (child.connected) {
        try {
          child.send({ type: 'shutdown' }, () => {});
        } catch (_) {
          // Channel may have closed between check and send.
        }
      }
      killTimer = setTimeout(() => {
        this._killHard(child);
      }, SHUTDOWN_KILL_MS);
      await this.closePromise;
    } finally {
      if (killTimer !== null) {
        clearTimeout(killTimer);
      }
    }
  }
}

export { FORFEIT_REASONS, EngineProcess, killAllActiveEngineProcesses };
