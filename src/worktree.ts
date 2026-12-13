import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SAFE_ID_RE, type ProjectConfig, type WorktreeReview } from './types.ts';

export interface WorktreeInfo {
  path: string;
  branch: string;
  created: boolean;
}

/** Returns the current base branch name of the host repository. */
export function getBaseBranch(repoRoot: string): string {
  try {
    const out = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out && out !== 'HEAD' ? out : 'HEAD';
  } catch {
    return 'HEAD';
  }
}

/** Creates (or reuses) an isolated git worktree on `<branchPrefix><ticketId>`. */
export function ensureTicketWorktree(config: ProjectConfig, ticketId: string): WorktreeInfo {
  if (!SAFE_ID_RE.test(ticketId)) {
    throw new Error(`Invalid ticket id: ${ticketId}`);
  }
  const branch = `${config.branchPrefix}${ticketId}`;
  const worktreePath = join(config.worktreesDir, ticketId);
  if (existsSync(join(worktreePath, '.git'))) {
    return { path: worktreePath, branch, created: false };
  }
  mkdirSync(config.worktreesDir, { recursive: true });
  let branchExists = false;
  try {
    execFileSync('git', ['rev-parse', '--verify', `refs/heads/${branch}`], {
      cwd: config.repoRoot,
      stdio: 'ignore',
    });
    branchExists = true;
  } catch {
    branchExists = false;
  }
  const args = branchExists
    ? ['worktree', 'add', worktreePath, branch]
    : ['worktree', 'add', '-b', branch, worktreePath, 'HEAD'];
  execFileSync('git', args, { cwd: config.repoRoot, stdio: 'pipe' });
  return { path: worktreePath, branch, created: true };
}

/** Inspects a ticket worktree for uncommitted files, commits ahead, diff stat, and dry-run mergeability. */
export function inspectTicketWorktree(config: ProjectConfig, ticketId: string): WorktreeReview {
  if (!SAFE_ID_RE.test(ticketId)) {
    throw new Error(`Invalid ticket id: ${ticketId}`);
  }
  const branch = `${config.branchPrefix}${ticketId}`;
  const baseBranch = getBaseBranch(config.repoRoot);
  const worktree = join(config.worktreesDir, ticketId);
  const exists = existsSync(join(worktree, '.git'));
  if (!exists) {
    return {
      ticketId,
      branch,
      baseBranch,
      worktree,
      exists: false,
      clean: true,
      dirtyFiles: [],
      aheadCount: 0,
      commits: [],
      diffStat: '',
      mergeable: false,
      mergeError: 'Worktree does not exist on disk',
    };
  }

  const dirtyOut = execFileSync('git', ['status', '--porcelain'], {
    cwd: worktree,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const dirtyFiles = dirtyOut
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);

  let commits: string[] = [];
  try {
    const logOut = execFileSync('git', ['log', '--oneline', `${baseBranch}..${branch}`], {
      cwd: config.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    commits = logOut ? logOut.split(/\r?\n/) : [];
  } catch {
    commits = [];
  }

  let diffStat = '';
  try {
    diffStat = execFileSync('git', ['diff', '--stat', `${baseBranch}...${branch}`], {
      cwd: config.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    diffStat = '';
  }

  let mergeable = false;
  let mergeError: string | undefined;
  try {
    execFileSync('git', ['merge-tree', '--write-tree', baseBranch, branch], {
      cwd: config.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    mergeable = true;
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string; stdout?: Buffer | string }).stderr;
    const stdout = (err as { stdout?: Buffer | string }).stdout;
    const msg = `${stdout ?? ''}\n${stderr ?? ''}`.trim();
    mergeError = msg.split(/\r?\n/).slice(0, 3).join(' | ') || 'Merge conflict detected';
  }

  return {
    ticketId,
    branch,
    baseBranch,
    worktree,
    exists: true,
    clean: dirtyFiles.length === 0,
    dirtyFiles,
    aheadCount: commits.length,
    commits,
    diffStat,
    mergeable,
    ...(mergeError ? { mergeError } : {}),
  };
}

/** Merges a clean, conflict-free ticket branch into the base branch and cleans up worktree + branch. */
export function mergeAndCleanupWorktree(
  config: ProjectConfig,
  ticketId: string,
):
  | { ok: true; commit: string; baseBranch: string; warning?: string }
  | { ok: false; error: string } {
  const review = inspectTicketWorktree(config, ticketId);
  if (!review.exists) return { ok: false, error: 'Worktree not found' };
  if (!review.clean) {
    return {
      ok: false,
      error: `Worktree has ${review.dirtyFiles.length} uncommitted change(s)`,
    };
  }
  if (review.aheadCount === 0) {
    return { ok: false, error: `No commits ahead of ${review.baseBranch}` };
  }
  if (!review.mergeable) {
    return { ok: false, error: review.mergeError || 'Merge conflict detected' };
  }

  const hostStatus = execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], {
    cwd: config.repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (hostStatus) {
    return {
      ok: false,
      error: 'Base repository has uncommitted changes — commit or stash before merging',
    };
  }

  let commit: string;
  try {
    execFileSync('git', ['merge', '--no-edit', review.branch], {
      cwd: config.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: config.repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (err) {
    try {
      execFileSync('git', ['merge', '--abort'], { cwd: config.repoRoot, stdio: 'ignore' });
    } catch {
      // Ignore when no merge state was created
    }
    const stderr = (err as { stderr?: Buffer | string }).stderr;
    return {
      ok: false,
      error: (stderr ? String(stderr).trim() : String(err)) || 'git merge failed',
    };
  }

  const warnings: string[] = [];
  try {
    execFileSync('git', ['worktree', 'remove', '--force', review.worktree], {
      cwd: config.repoRoot,
      stdio: 'pipe',
    });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string }).stderr;
    warnings.push(`worktree remove: ${(stderr ? String(stderr).trim() : String(err)) || 'failed'}`);
  }
  try {
    execFileSync('git', ['branch', '-d', review.branch], {
      cwd: config.repoRoot,
      stdio: 'pipe',
    });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string }).stderr;
    warnings.push(`branch delete: ${(stderr ? String(stderr).trim() : String(err)) || 'failed'}`);
  }
  return {
    ok: true,
    commit,
    baseBranch: review.baseBranch,
    ...(warnings.length > 0 ? { warning: warnings.join('; ') } : {}),
  };
}
