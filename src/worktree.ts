import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { SAFE_ID_RE, type ProjectConfig, type WorktreeReview } from './types.ts';

const execFileAsync = promisify(execFile);
const repoLocks = new Map<string, Promise<unknown>>();
const SLOT_NAME_RE = /^slot-\d+$/;

export interface WorktreeInfo {
  path: string;
  branch: string;
  created: boolean;
}

interface GitWorktreeEntry {
  path: string;
  branch?: string;
  detached: boolean;
}

/** Serializes repository-mutating git operations per repoRoot to avoid index.lock races. */
function withRepoLock<T>(repoRoot: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(repoRoot);
  const previous = repoLocks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  repoLocks.set(key, next);
  void next.finally(() => {
    if (repoLocks.get(key) === next) repoLocks.delete(key);
  });
  return next;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd, encoding: 'utf8' });
  return stdout;
}

function formatExecError(err: unknown, fallback: string): string {
  const stderr = (err as { stderr?: Buffer | string } | null)?.stderr;
  return (stderr ? String(stderr).trim() : String(err)) || fallback;
}

async function runShellCommand(cwd: string, command: string): Promise<void> {
  const bin = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-c', command];
  await execFileAsync(bin, args, { cwd, encoding: 'utf8' });
}

async function listGitWorktrees(repoRoot: string): Promise<GitWorktreeEntry[]> {
  try {
    const out = await runGit(repoRoot, ['worktree', 'list', '--porcelain']);
    const entries: GitWorktreeEntry[] = [];
    for (const block of out.trim().split(/\r?\n\r?\n/)) {
      if (!block.trim()) continue;
      let path = '';
      let branch: string | undefined;
      let detached = false;
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('worktree ')) {
          path = resolve(line.slice('worktree '.length).trim());
        } else if (line.startsWith('branch ')) {
          branch = line.slice('branch '.length).trim();
        } else if (line.trim() === 'detached') {
          detached = true;
        }
      }
      if (path) {
        entries.push({ path, ...(branch ? { branch } : {}), detached });
      }
    }
    return entries;
  } catch {
    return [];
  }
}

async function findWorktreeForBranch(
  repoRoot: string,
  branch: string,
): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`;
  const entries = await listGitWorktrees(repoRoot);
  return entries.find((entry) => entry.branch === ref)?.path;
}

function isSlotPath(worktreePath: string): boolean {
  return SLOT_NAME_RE.test(basename(worktreePath));
}

async function releaseSlot(repoRoot: string, slotPath: string, baseBranch: string): Promise<void> {
  await runGit(slotPath, ['reset', '--hard']);
  await runGit(slotPath, ['clean', '-fd']);
  await runGit(slotPath, ['checkout', '--detach', baseBranch]);
  void repoRoot;
}

/** Returns the current base branch name of the host repository. */
export async function getBaseBranch(repoRoot: string): Promise<string> {
  try {
    const out = (await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    return out && out !== 'HEAD' ? out : 'HEAD';
  } catch {
    return 'HEAD';
  }
}

/** Creates (or reuses) an isolated git worktree on `<branchPrefix><ticketId>`. */
export function ensureTicketWorktree(
  config: ProjectConfig,
  ticketId: string,
  options: { baseRef?: string } = {},
): Promise<WorktreeInfo> {
  if (!SAFE_ID_RE.test(ticketId)) {
    return Promise.reject(new Error(`Invalid ticket id: ${ticketId}`));
  }
  return withRepoLock(config.repoRoot, async () => {
    const branch = `${config.branchPrefix}${ticketId}`;
    const startPoint = options.baseRef || 'HEAD';

    let branchExists = false;
    try {
      await runGit(config.repoRoot, ['rev-parse', '--verify', `refs/heads/${branch}`]);
      branchExists = true;
    } catch {
      branchExists = false;
    }

    if (config.reuseWorktrees) {
      const existingForBranch = await findWorktreeForBranch(config.repoRoot, branch);
      if (existingForBranch && existsSync(join(existingForBranch, '.git'))) {
        return { path: existingForBranch, branch, created: false };
      }

      await mkdir(config.worktreesDir, { recursive: true });
      const entries = await listGitWorktrees(config.repoRoot);
      const entryByPath = new Map(entries.map((entry) => [entry.path, entry]));
      const ticketRefPrefix = `refs/heads/${config.branchPrefix}`;

      let slotIndex = 1;
      let slotPath = '';
      let registeredEntry: GitWorktreeEntry | undefined;
      while (true) {
        const candidate = resolve(join(config.worktreesDir, `slot-${slotIndex}`));
        const entry = entryByPath.get(candidate);
        const busy = Boolean(entry?.branch && entry.branch.startsWith(ticketRefPrefix));
        if (!busy) {
          slotPath = candidate;
          registeredEntry = entry;
          break;
        }
        slotIndex += 1;
      }

      if (registeredEntry && existsSync(join(slotPath, '.git'))) {
        await runGit(slotPath, ['reset', '--hard']);
        await runGit(slotPath, ['clean', '-fd']);
        const checkoutArgs = branchExists
          ? ['checkout', branch]
          : ['checkout', '-b', branch, startPoint];
        await runGit(slotPath, checkoutArgs);
        if (config.worktreeSetupCommand.trim()) {
          await runShellCommand(slotPath, config.worktreeSetupCommand);
        }
        return { path: slotPath, branch, created: false };
      }

      if (existsSync(slotPath)) {
        await rm(slotPath, { recursive: true, force: true });
      }
      const addArgs = branchExists
        ? ['worktree', 'add', slotPath, branch]
        : ['worktree', 'add', '-b', branch, slotPath, startPoint];
      await runGit(config.repoRoot, addArgs);
      if (config.worktreeSetupCommand.trim()) {
        await runShellCommand(slotPath, config.worktreeSetupCommand);
      }
      return { path: slotPath, branch, created: true };
    }

    const worktreePath = join(config.worktreesDir, ticketId);
    if (existsSync(join(worktreePath, '.git'))) {
      return { path: worktreePath, branch, created: false };
    }
    await mkdir(config.worktreesDir, { recursive: true });
    const args = branchExists
      ? ['worktree', 'add', worktreePath, branch]
      : ['worktree', 'add', '-b', branch, worktreePath, startPoint];
    await runGit(config.repoRoot, args);
    if (config.worktreeSetupCommand.trim()) {
      await runShellCommand(worktreePath, config.worktreeSetupCommand);
    }
    return { path: worktreePath, branch, created: true };
  });
}

/** Inspects a ticket worktree for uncommitted files, commits ahead, diff stat, and dry-run mergeability. */
export async function inspectTicketWorktree(
  config: ProjectConfig,
  ticketId: string,
): Promise<WorktreeReview> {
  if (!SAFE_ID_RE.test(ticketId)) {
    throw new Error(`Invalid ticket id: ${ticketId}`);
  }
  const branch = `${config.branchPrefix}${ticketId}`;
  const baseBranch = await getBaseBranch(config.repoRoot);
  const worktree =
    (await findWorktreeForBranch(config.repoRoot, branch)) ?? join(config.worktreesDir, ticketId);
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

  const dirtyOut = await runGit(worktree, ['status', '--porcelain']);
  const dirtyFiles = dirtyOut
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);

  let commits: string[] = [];
  try {
    const logOut = (
      await runGit(config.repoRoot, ['log', '--oneline', `${baseBranch}..${branch}`])
    ).trim();
    commits = logOut ? logOut.split(/\r?\n/) : [];
  } catch {
    commits = [];
  }

  let diffStat = '';
  try {
    diffStat = (
      await runGit(config.repoRoot, ['diff', '--stat', `${baseBranch}...${branch}`])
    ).trim();
  } catch {
    diffStat = '';
  }

  let mergeable = false;
  let mergeError: string | undefined;
  try {
    await runGit(config.repoRoot, ['merge-tree', '--write-tree', baseBranch, branch]);
    mergeable = true;
  } catch (err) {
    const stderr = (err as { stderr?: Buffer | string; stdout?: Buffer | string }).stderr;
    const stdout = (err as { stdout?: Buffer | string }).stdout;
    const msg = `${stdout?.toString() ?? ''}\n${stderr?.toString() ?? ''}`.trim();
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
): Promise<
  { ok: true; commit: string; baseBranch: string; warning?: string } | { ok: false; error: string }
> {
  return withRepoLock(config.repoRoot, async () => {
    const review = await inspectTicketWorktree(config, ticketId);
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

    const hostStatus = (
      await runGit(config.repoRoot, [
        'status',
        '--porcelain',
        '--untracked-files=no',
        '--ignore-submodules=all',
      ])
    ).trim();
    if (hostStatus) {
      const dirtyPreview = hostStatus
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 3)
        .join(', ');
      return {
        ok: false,
        error: `Base repository has uncommitted changes (${dirtyPreview}) — commit or stash before merging`,
      };
    }

    try {
      await runGit(review.worktree, ['rebase', review.baseBranch]);
    } catch (err) {
      try {
        await runGit(review.worktree, ['rebase', '--abort']);
      } catch {
        // Ignore when no rebase state was created
      }
      return {
        ok: false,
        error: formatExecError(err, 'git rebase failed'),
      };
    }

    let commit: string;
    try {
      await runGit(config.repoRoot, ['merge', '--ff-only', review.branch]);
      commit = (await runGit(config.repoRoot, ['rev-parse', '--short', 'HEAD'])).trim();
    } catch (err) {
      return {
        ok: false,
        error: formatExecError(err, 'git merge --ff-only failed'),
      };
    }

    const warnings: string[] = [];
    if (config.reuseWorktrees && isSlotPath(review.worktree)) {
      try {
        await releaseSlot(config.repoRoot, review.worktree, review.baseBranch);
      } catch (err) {
        warnings.push(`slot release: ${formatExecError(err, 'failed')}`);
      }
    } else {
      try {
        await runGit(config.repoRoot, ['worktree', 'remove', '--force', review.worktree]);
      } catch (err) {
        warnings.push(`worktree remove: ${formatExecError(err, 'failed')}`);
      }
    }
    try {
      await runGit(config.repoRoot, ['branch', '-d', review.branch]);
    } catch (err) {
      warnings.push(`branch delete: ${formatExecError(err, 'failed')}`);
    }
    return {
      ok: true,
      commit,
      baseBranch: review.baseBranch,
      ...(warnings.length > 0 ? { warning: warnings.join('; ') } : {}),
    };
  });
}

/** Force-removes (or releases, when reuseWorktrees is enabled) a ticket worktree and deletes its branch. */
export function cleanupTicketWorktree(
  config: ProjectConfig,
  ticketId: string,
): Promise<{ removedWorktree: boolean; removedBranch: boolean; warning?: string }> {
  if (!SAFE_ID_RE.test(ticketId)) {
    return Promise.reject(new Error(`Invalid ticket id: ${ticketId}`));
  }
  return withRepoLock(config.repoRoot, async () => {
    const branch = `${config.branchPrefix}${ticketId}`;
    const baseBranch = await getBaseBranch(config.repoRoot);
    const worktreePath =
      (await findWorktreeForBranch(config.repoRoot, branch)) ?? join(config.worktreesDir, ticketId);
    const warnings: string[] = [];
    let removedWorktree = false;
    let removedBranch = false;

    if (existsSync(worktreePath)) {
      if (config.reuseWorktrees && isSlotPath(worktreePath)) {
        try {
          await releaseSlot(config.repoRoot, worktreePath, baseBranch);
          removedWorktree = true;
        } catch (err) {
          warnings.push(`slot release: ${formatExecError(err, 'failed')}`);
        }
      } else {
        try {
          await runGit(config.repoRoot, ['worktree', 'remove', '--force', worktreePath]);
          removedWorktree = true;
        } catch (err) {
          warnings.push(`worktree remove: ${formatExecError(err, 'failed')}`);
        }
      }
    }

    let branchExists = false;
    try {
      await runGit(config.repoRoot, ['rev-parse', '--verify', `refs/heads/${branch}`]);
      branchExists = true;
    } catch {
      branchExists = false;
    }
    if (branchExists) {
      try {
        await runGit(config.repoRoot, ['branch', '-D', branch]);
        removedBranch = true;
      } catch (err) {
        warnings.push(`branch delete: ${formatExecError(err, 'failed')}`);
      }
    }

    return {
      removedWorktree,
      removedBranch,
      ...(warnings.length > 0 ? { warning: warnings.join('; ') } : {}),
    };
  });
}
