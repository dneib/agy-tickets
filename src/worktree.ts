import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { SAFE_ID_RE, type ProjectConfig } from './types.ts';

export interface WorktreeInfo {
  path: string;
  branch: string;
  created: boolean;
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
