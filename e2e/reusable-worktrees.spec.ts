import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createE2eWorkspace } from './harness.ts';

test('reuseWorktrees preserves gitignored caches across UI spawn, merge, and abort', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({
    autoSpawn: false,
    maxConcurrency: 2,
    hostConfig: {
      reuseWorktrees: true,
    },
  });

  try {
    // Commit a .gitignore rule so build caches (e.g. target/) are gitignored
    writeFileSync(join(ws.repoRoot, '.gitignore'), 'target/\n', 'utf8');
    execFileSync('git', ['add', '.gitignore'], { cwd: ws.repoRoot, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: ignore target/'], {
      cwd: ws.repoRoot,
      stdio: 'ignore',
    });

    ws.writeTicket(
      'todo',
      'slot-T01-first',
      '# Slots — T01: First\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/first.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'slot-T02-second',
      '# Slots — T02: Second\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/second.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'slot-T03-abort',
      '# Slots — T03: Abort\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/abort.ts`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    // 1. Spawn T01 via UI drawer -> allocates slot-1
    await page.click('[data-ticket-id="slot-T01-first"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('#drawer-spawn-btn');
    await expect(page.locator('#drawer-body')).toContainText('slot-1');

    const slot1 = join(ws.worktreesDir, 'slot-1');
    expect(existsSync(join(slot1, '.git'))).toBe(true);

    // Seed gitignored cache + commit a change in slot-1
    mkdirSync(join(slot1, 'target'), { recursive: true });
    writeFileSync(join(slot1, 'target', 'cached.o'), 'warm-cache-1', 'utf8');
    writeFileSync(join(slot1, 'first.ts'), 'export const first = 1;\n', 'utf8');
    execFileSync('git', ['add', 'first.ts'], { cwd: slot1, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: first'], { cwd: slot1, stdio: 'ignore' });

    // Handoff and merge via UI drawer
    await page.click('#drawer-handoff-btn');
    await expect(page.locator('#drawer-body')).toContainText('Handoff: Ready');
    await page.click('#drawer-merge-btn');
    await expect(page.locator('[data-ticket-id="slot-T01-first"]')).toHaveCount(0);

    // Merged into host repo, while slot-1 and its gitignored cache remain on disk
    expect(existsSync(join(ws.repoRoot, 'first.ts'))).toBe(true);
    expect(existsSync(slot1)).toBe(true);
    expect(readFileSync(join(slot1, 'target', 'cached.o'), 'utf8')).toBe('warm-cache-1');

    // 2. Spawn T02 via UI drawer -> reuses slot-1 with warm cache intact
    await page.click('[data-ticket-id="slot-T02-second"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('#drawer-spawn-btn');
    await expect(page.locator('#drawer-body')).toContainText('slot-1');
    expect(readFileSync(join(slot1, 'target', 'cached.o'), 'utf8')).toBe('warm-cache-1');
    await page.click('#drawer-close');

    // 3. Concurrently spawn T03 -> allocates slot-2
    const spawnRes = await fetch(`${ws.dashboard.url}/api/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'slot-T03-abort' }),
    });
    expect(spawnRes.status).toBe(200);
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="slot-T03-abort"]'),
    ).toBeVisible();

    const slot2 = join(ws.worktreesDir, 'slot-2');
    expect(existsSync(join(slot2, '.git'))).toBe(true);
    mkdirSync(join(slot2, 'target'), { recursive: true });
    writeFileSync(join(slot2, 'target', 'abort-cache.o'), 'warm-cache-2', 'utf8');
    writeFileSync(join(slot2, 'untracked.tmp'), 'remove-me', 'utf8');

    // Abort T03 -> returns to Todo on live board, cleans untracked file, preserves gitignored cache
    const abortRes = await fetch(`${ws.dashboard.url}/api/abort`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'slot-T03-abort' }),
    });
    expect(abortRes.status).toBe(200);
    await expect(
      page.locator('[data-status-col="todo"] [data-ticket-id="slot-T03-abort"]'),
    ).toBeVisible();
    expect(existsSync(slot2)).toBe(true);
    expect(existsSync(join(slot2, 'untracked.tmp'))).toBe(false);
    expect(readFileSync(join(slot2, 'target', 'abort-cache.o'), 'utf8')).toBe('warm-cache-2');
  } finally {
    await ws.cleanup();
  }
});
