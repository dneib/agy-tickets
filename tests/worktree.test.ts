import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProjectConfig } from '../src/config.ts';
import { ensureTicketWorktree, mergeAndCleanupWorktree } from '../src/worktree.ts';

void test('ensureTicketWorktree creates and idempotently reuses isolated ticket worktrees', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-wt-'));
  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# Test\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, stdio: 'ignore' });

    const config = loadProjectConfig({ cwd: repoDir, worktreeDir: worktreesDir });
    const first = await ensureTicketWorktree(config, 'feat-T01-demo');
    assert.equal(first.created, true);
    assert.equal(first.branch, 'ticket/feat-T01-demo');
    assert.equal(existsSync(join(first.path, '.git')), true);

    const branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: first.path,
      encoding: 'utf8',
    }).trim();
    assert.equal(branch, 'ticket/feat-T01-demo');

    writeFileSync(join(first.path, 'base.txt'), 'stack base\n');
    execFileSync('git', ['add', 'base.txt'], { cwd: first.path, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: stack base'], { cwd: first.path, stdio: 'ignore' });
    const stacked = await ensureTicketWorktree(config, 'feat-T02-stacked', {
      baseRef: first.branch,
    });
    assert.doesNotThrow(() =>
      execFileSync('git', ['merge-base', '--is-ancestor', first.branch, stacked.branch], {
        cwd: repoDir,
        stdio: 'ignore',
      }),
    );
    const second = await ensureTicketWorktree(config, 'feat-T01-demo');
    assert.equal(second.created, false);
    assert.equal(second.path, first.path);

    // Dirty host repository blocks merge cleanly without touching branch or worktree
    writeFileSync(join(first.path, 'feature.txt'), 'new feature\n');
    execFileSync('git', ['add', 'feature.txt'], { cwd: first.path, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: add feature'], {
      cwd: first.path,
      stdio: 'ignore',
    });

    writeFileSync(join(repoDir, 'README.md'), '# Uncommitted host edit\n');
    const dirtyHostRes = await mergeAndCleanupWorktree(config, 'feat-T01-demo');
    assert.equal(dirtyHostRes.ok, false);
    if (!dirtyHostRes.ok) {
      assert.match(dirtyHostRes.error, /Base repository has uncommitted changes/);
    }
    assert.equal(existsSync(join(first.path, '.git')), true);

    // worktreeSetupCommand runs inside newly created worktrees
    config.worktreeSetupCommand = 'printf setup-done > .setup-ok';
    const setupWt = await ensureTicketWorktree(config, 'feat-T02-setup');
    assert.equal(setupWt.created, true);
    assert.equal(existsSync(join(setupWt.path, '.setup-ok')), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
