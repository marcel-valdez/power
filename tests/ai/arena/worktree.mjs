// jshint esversion: 8

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function execGit(repoRoot, args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveCommitSha(repoRoot, ref) {
  if (typeof ref !== 'string' || !ref.trim() || ref.startsWith('-')) {
    throw new Error(`Invalid git baseline ref: ${String(ref)}`);
  }

  try {
    return execGit(repoRoot, ['rev-parse', '--verify', `${ref}^{commit}`]).trim();
  } catch (err) {
    const detail = err?.stderr ? String(err.stderr).trim() : (err?.message || String(err));
    throw new Error(`Failed to resolve git ref "${ref}": ${detail}`);
  }
}

/**
 * Collects git metadata for the baseline ref and current candidate HEAD.
 * @param {string} repoRoot
 * @param {string} baselineRef
 */
function getGitContext(repoRoot, baselineRef) {
  const baselineSha = resolveCommitSha(repoRoot, baselineRef);
  const candidateSha = resolveCommitSha(repoRoot, 'HEAD');
  const candidateDirty = execGit(repoRoot, ['status', '--porcelain']).trim().length > 0;

  return {
    baselineRef,
    baselineSha,
    candidateSha,
    candidateDirty,
  };
}

/**
 * Creates a detached temporary git worktree checked out at baselineRef.
 * @param {string} repoRoot
 * @param {string} baselineRef
 */
function createBaselineWorktree(repoRoot, baselineRef) {
  const baselineSha = resolveCommitSha(repoRoot, baselineRef);
  const worktreePath = fs.mkdtempSync(path.join(os.tmpdir(), 'power-ai-baseline-'));

  let cleaned = false;
  const forceRemoveFallback = () => {
    fs.rmSync(worktreePath, { recursive: true, force: true });
    try {
      execGit(repoRoot, ['worktree', 'prune']);
    } catch (_) {
      // Best-effort prune during fallback cleanup.
    }
  };

  const cleanup = () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    try {
      execGit(repoRoot, ['worktree', 'remove', '--force', worktreePath]);
    } catch (_) {
      forceRemoveFallback();
      return;
    }
    if (fs.existsSync(worktreePath)) {
      forceRemoveFallback();
    }
  };

  try {
    execGit(repoRoot, ['worktree', 'add', '--detach', worktreePath, baselineSha]);
  } catch (err) {
    cleanup();
    const detail = err?.stderr ? String(err.stderr).trim() : (err?.message || String(err));
    throw new Error(`Failed to create baseline worktree for "${baselineRef}": ${detail}`);
  }

  return {
    worktreePath,
    baselineSha,
    cleanup,
  };
}

export { getGitContext, createBaselineWorktree };
