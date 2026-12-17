import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { AntigravityConfig, ProjectConfig } from './types.ts';

interface RawHostConfig {
  ticketsDir?: string;
  specsDir?: string;
  worktreesDir?: string;
  branchPrefix?: string;
  model?: string;
  maxConcurrency?: number;
  fallbackModels?: string[];
  staleMinutes?: number;
  worktreeSetupCommand?: string;
  reuseWorktrees?: boolean;
  autoRefill?: boolean;
  archiveOnMerge?: boolean;
  verifyCommand?: string;
}

/** Finds host repo root via git toplevel or by walking up for agy-tickets.json / docs/tickets. */
export function resolveRepoRoot(cwd: string = process.cwd()): string {
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (out) return resolve(out);
  } catch {
    // Fall back to directory walk when outside a git repo
  }
  let dir = resolve(cwd);
  while (true) {
    if (
      existsSync(join(dir, 'agy-tickets.json')) ||
      existsSync(join(dir, '.agy-tickets.json')) ||
      existsSync(join(dir, 'docs', 'tickets'))
    ) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) return resolve(cwd);
    dir = parent;
  }
}

function readHostConfigFile(repoRoot: string): RawHostConfig {
  for (const name of ['agy-tickets.json', '.agy-tickets.json']) {
    const fullPath = join(repoRoot, name);
    if (!existsSync(fullPath)) continue;
    try {
      return JSON.parse(readFileSync(fullPath, 'utf8')) as RawHostConfig;
    } catch {
      return {};
    }
  }
  return {};
}

function nearestExistingDir(targetPath: string): string {
  let dir = resolve(targetPath);
  while (!existsSync(dir)) {
    const parent = dirname(dir);
    if (parent === dir) return dir;
    dir = parent;
  }
  return dir;
}

/** Loads resolved project paths and automation defaults for a repository. */
export function loadProjectConfig(
  options: { cwd?: string; explicitRoot?: string; worktreeDir?: string; model?: string } = {},
): ProjectConfig {
  const cwd = options.cwd ?? process.cwd();
  const explicitTicketsRoot = options.explicitRoot ? resolve(cwd, options.explicitRoot) : undefined;
  const repoRoot = explicitTicketsRoot
    ? resolveRepoRoot(nearestExistingDir(explicitTicketsRoot))
    : resolveRepoRoot(cwd);
  const projectName = basename(repoRoot) || 'Project';
  const raw = readHostConfigFile(repoRoot);

  const ticketsRoot =
    explicitTicketsRoot ?? resolve(repoRoot, raw.ticketsDir ?? join('docs', 'tickets'));
  const specsRoot = resolve(repoRoot, raw.specsDir ?? join('docs', 'specs'));
  const worktreesDir = options.worktreeDir
    ? resolve(options.worktreeDir)
    : resolve(repoRoot, raw.worktreesDir ?? join('..', `${projectName}-worktrees`));

  return {
    repoRoot,
    projectName,
    ticketsRoot,
    specsRoot,
    worktreesDir,
    branchPrefix: raw.branchPrefix ?? 'ticket/',
    model:
      options.model ??
      raw.model ??
      process.env['ANTIGRAVITY_TICKET_MODEL'] ??
      'gemini-4-hydrogen-medium',
    maxConcurrency:
      typeof raw.maxConcurrency === 'number' && raw.maxConcurrency > 0 ? raw.maxConcurrency : 2,
    fallbackModels:
      Array.isArray(raw.fallbackModels) && raw.fallbackModels.length > 0
        ? raw.fallbackModels.map((m) => String(m).trim()).filter(Boolean)
        : ['gemini-4-hydrogen-medium', 'flash'],
    staleMinutes:
      typeof raw.staleMinutes === 'number' && raw.staleMinutes > 0 ? raw.staleMinutes : 10,
    worktreeSetupCommand: raw.worktreeSetupCommand ?? '',
    reuseWorktrees: raw.reuseWorktrees === true,
    autoRefill: raw.autoRefill === true,
    archiveOnMerge: raw.archiveOnMerge !== false,
    verifyCommand: raw.verifyCommand ?? '',
  };
}

/** Reads documented Antigravity Language Server credentials from environment variables. */
export function resolveAntigravityConfig(
  overrides?: Partial<AntigravityConfig> | null,
  fallbackModel = 'gemini-4-hydrogen-medium',
): AntigravityConfig | null {
  if (overrides === null) return null;
  const lsAddress = overrides?.lsAddress ?? process.env['ANTIGRAVITY_LS_ADDRESS'] ?? '';
  const csrfToken = overrides?.csrfToken ?? process.env['ANTIGRAVITY_CSRF_TOKEN'] ?? '';
  if (!lsAddress || !csrfToken) return null;
  const projectId = overrides?.projectId ?? process.env['ANTIGRAVITY_PROJECT_ID'] ?? '';
  const model = overrides?.model ?? process.env['ANTIGRAVITY_TICKET_MODEL'] ?? fallbackModel;
  return {
    lsAddress,
    csrfToken,
    ...(projectId ? { projectId } : {}),
    model,
  };
}
