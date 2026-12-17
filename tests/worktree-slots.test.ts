import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, it } from 'node:test';
import type { ProjectConfig } from '../src/types.ts';
import {
  cleanupTicketWorktree,
  ensureTicketWorktree,
  inspectTicketWorktree,
  mergeAndCleanupWorktree,
} from '../src/worktree.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function createTempRepo(): { root: string; config: ProjectConfig; cleanup: () => void } {
  const base = mkdtempSync(join(tmpdir(), 'agy-slots-'));
  const repoRoot = join(base, 'repo');
  const worktreesDir = join(base, 'worktrees');
  mkdirSync(repoRoot, { recursive: true });

  git(repoRoot, ['init', '-b', 'main']);
  git(repoRoot, ['config', 'user.email', 'test@example.com']);
  git(repoRoot, ['config', 'user.name', 'Test User']);

  writeFileSync(join(repoRoot, '.gitignore'), 'target/\n', 'utf8');
  writeFileSync(join(repoRoot, 'README.md'), '# temp repo\n', 'utf8');
  git(repoRoot, ['add', '.']);
  git(repoRoot, ['commit', '-m', 'init']);

  const config: ProjectConfig = {
    repoRoot,
    projectName: 'repo',
    ticketsRoot: join(repoRoot, 'docs', 'tickets'),
    specsRoot: join(repoRoot, 'docs', 'specs'),
    worktreesDir,
    branchPrefix: 'ticket/',
    model: 'gemini-4-hydrogen-medium',
    maxConcurrency: 2,
    fallbackModels: ['gemini-4-hydrogen-medium'],
    staleMinutes: 10,
    worktreeSetupCommand: '',
    reuseWorktrees: true,
    autoRefill: false,
    archiveOnMerge: true,
    verifyCommand: '',
  };

  return {
    root: base,
    config,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

void describe('reusable worktree slots (reuseWorktrees: true)', () => {
  void it('preserves gitignored caches across merge, abort, and stacked spawns', async () => {
    const { config, cleanup } = createTempRepo();
    try {
      // 1. First ticket creates slot-1
      const wt1 = await ensureTicketWorktree(config, 't-1');
      assert.equal(basename(wt1.path), 'slot-1');
      assert.equal(wt1.branch, 'ticket/t-1');
      assert.equal(wt1.created, true);

      // Seed a gitignored build cache + commit a real change
      mkdirSync(join(wt1.path, 'target'), { recursive: true });
      writeFileSync(join(wt1.path, 'target', 'cached.o'), 'warm-cache-1', 'utf8');
      writeFileSync(join(wt1.path, 'feature1.txt'), 'hello\n', 'utf8');
      git(wt1.path, ['add', 'feature1.txt']);
      git(wt1.path, ['commit', '-m', 'feat: t-1']);

      const review1 = await inspectTicketWorktree(config, 't-1');
      assert.equal(review1.exists, true);
      assert.equal(review1.clean, true);
      assert.equal(review1.aheadCount, 1);
      assert.equal(review1.mergeable, true);

      // 2. Merge releases slot-1 without deleting it or its gitignored cache
      const merged = await mergeAndCleanupWorktree(config, 't-1');
      assert.equal(merged.ok, true);
      assert.equal(existsSync(wt1.path), true);
      assert.equal(readFileSync(join(wt1.path, 'target', 'cached.o'), 'utf8'), 'warm-cache-1');

      // 3. Second ticket reuses slot-1 with the warm cache still present
      const wt2 = await ensureTicketWorktree(config, 't-2');
      assert.equal(wt2.path, wt1.path);
      assert.equal(wt2.created, false);
      assert.equal(readFileSync(join(wt2.path, 'target', 'cached.o'), 'utf8'), 'warm-cache-1');

      // 4. Concurrent third ticket allocates slot-2
      const wt3 = await ensureTicketWorktree(config, 't-3');
      assert.equal(basename(wt3.path), 'slot-2');
      assert.equal(wt3.created, true);

      // Seed gitignored cache + untracked file in slot-2, then abort
      mkdirSync(join(wt3.path, 'target'), { recursive: true });
      writeFileSync(join(wt3.path, 'target', 'abort-cache.o'), 'warm-cache-2', 'utf8');
      writeFileSync(join(wt3.path, 'untracked.tmp'), 'remove-me', 'utf8');

      const aborted = await cleanupTicketWorktree(config, 't-3');
      assert.equal(aborted.removedWorktree, true);
      assert.equal(aborted.removedBranch, true);
      assert.equal(existsSync(wt3.path), true);
      assert.equal(existsSync(join(wt3.path, 'untracked.tmp')), false);
      assert.equal(readFileSync(join(wt3.path, 'target', 'abort-cache.o'), 'utf8'), 'warm-cache-2');

      // 5. Stacked fourth ticket reuses slot-2 branching from ticket/t-2
      const wt4 = await ensureTicketWorktree(config, 't-4', { baseRef: 'ticket/t-2' });
      assert.equal(wt4.path, wt3.path);
      assert.equal(wt4.created, false);
      assert.equal(readFileSync(join(wt4.path, 'target', 'abort-cache.o'), 'utf8'), 'warm-cache-2');
    } finally {
      cleanup();
    }
  });
});
