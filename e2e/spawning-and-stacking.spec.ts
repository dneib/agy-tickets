import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createE2eWorkspace } from './harness.ts';

test('caller-ordered ids, active-parent continuation, blocked skipping, concurrency cap, and setup hooks', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({
    autoSpawn: false,
    maxConcurrency: 3,
    hostConfig: {
      worktreeSetupCommand: 'printf setup-verified > .setup-ok',
      verifyCommand: 'npm run typecheck && npm test',
    },
  });
  try {
    ws.writeSpec('stack', '# Stacked Feature\n');
    ws.writeTicket(
      'todo',
      'stack-T01-schema',
      '# Stack — T01: Schema\n\n- **Spec:** `docs/specs/stack.md`\n- **Blocked by:** none\n- **Scope:** `src/stack/schema.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'stack-T02-api',
      '# Stack — T02: API\n\n- **Spec:** `docs/specs/stack.md`\n- **Blocked by:** none\n- **Scope:** `src/stack/api.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'stack-T03-shared',
      '# Stack — T03: Shared\n\n- **Spec:** `docs/specs/stack.md`\n- **Blocked by:** none\n- **Scope:** `src/stack/shared.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'stack-T04-blocked',
      '# Stack — T04: Blocked\n\n- **Spec:** `docs/specs/stack.md`\n- **Blocked by:** `external-missing`\n- **Scope:** `src/stack/blocked.ts`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    // 1. Spawn T01 alone first so it becomes an active in-progress parent
    const singleRes = await fetch(`${ws.dashboard.url}/api/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'stack-T01-schema' }),
    });
    expect(singleRes.status).toBe(200);
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="stack-T01-schema"]'),
    ).toBeVisible();

    // Programmatic spawn with autoSpawn=false must not emit a spurious CLAIM event
    const spuriousClaim = await fetch(`${ws.dashboard.url}/api/wait-handoff?timeout=0.3`);
    expect(spuriousClaim.status).toBe(204);

    // Verify worktreeSetupCommand ran and verifyCommand was injected into prompt
    const wt1 = join(ws.worktreesDir, 'stack-T01-schema');
    expect(existsSync(join(wt1, '.setup-ok'))).toBe(true);
    expect(readFileSync(join(wt1, '.setup-ok'), 'utf8')).toBe('setup-verified');
    expect(ws.mockAg.createAttempts[0]?.prompt).toContain('npm run typecheck && npm test');

    // 2. Call spawn-wave with caller-supplied out-of-order + duplicate ids (T03, T02, T03, blocked T04)
    // Should deduplicate, skip blocked T04 (reporting skip reason), and respect caller order T03 -> T02
    const waveRes = await fetch(`${ws.dashboard.url}/api/spawn-wave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxConcurrency: 4,
        ids: ['stack-T03-shared', 'stack-T02-api', 'stack-T03-shared', 'stack-T04-blocked'],
      }),
    });
    expect(waveRes.status).toBe(200);
    const waveData = (await waveRes.json()) as {
      spawned: { ticketId: string }[];
      skipped: { ticketId: string; reason: string }[];
    };
    expect(waveData.spawned.map((s) => s.ticketId)).toEqual(['stack-T03-shared', 'stack-T02-api']);
    expect(
      waveData.skipped.some((s) => s.ticketId === 'stack-T04-blocked' && s.reason === 'blocked'),
    ).toBe(true);

    // Blocked T04 remained in Todo
    await expect(
      page.locator('[data-status-col="todo"] [data-ticket-id="stack-T04-blocked"]'),
    ).toBeVisible();

    // 3. Concurrency cap: 3 active tickets already running -> maxConcurrency=3 spawns 0 and reports concurrency skip
    ws.writeTicket(
      'todo',
      'stack-T05-extra',
      '# Stack — T05: Extra\n\n- **Spec:** `docs/specs/stack.md`\n- **Blocked by:** none\n',
    );
    const cappedRes = await fetch(`${ws.dashboard.url}/api/spawn-wave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxConcurrency: 3, ids: ['stack-T05-extra'] }),
    });
    expect(cappedRes.status).toBe(200);
    const cappedData = (await cappedRes.json()) as {
      spawned: unknown[];
      skipped: { ticketId: string; reason: string }[];
    };
    expect(cappedData.spawned).toEqual([]);
    expect(cappedData.skipped[0]?.ticketId).toBe('stack-T05-extra');
    expect(cappedData.skipped[0]?.reason).toBe('concurrency');
    await expect(
      page.locator('[data-status-col="todo"] [data-ticket-id="stack-T05-extra"]'),
    ).toBeVisible();
  } finally {
    await ws.cleanup();
  }
});

test('total quota exhaustion offers UI retry button and recovers when quota clears', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({
    autoSpawn: false,
    hostConfig: {
      fallbackModels: ['gemini-4-neon-high', 'gemini-4-hydrogen-medium'],
    },
  });
  try {
    ws.writeTicket(
      'todo',
      'quota-T01-retry',
      '# Quota — T01: Retry recovery\n\n- **Spec:** none\n- **Blocked by:** none\n- **Model:** `gemini-4-neon-high`\n',
    );

    // Exhaust both candidate models (2 attempts -> 2 HTTP 429s)
    ws.mockAg.queueQuotaErrors(2);

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    await page.click('[data-ticket-id="quota-T01-retry"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('#drawer-spawn-btn');

    // Error toast appears with "Retry gemini-4-hydrogen-medium" action button
    const toast = page.locator('#toast.error');
    await expect(toast).toContainText('Spawn failed:');
    const retryBtn = toast.locator('button', { hasText: /Retry / });
    await expect(retryBtn).toBeVisible();
    await expect(
      page.locator('[data-status-col="todo"] [data-ticket-id="quota-T01-retry"]'),
    ).toBeVisible();
    await page.click('#drawer-close');

    // Clicking the toast retry button succeeds now that quota errors are drained
    await retryBtn.click();
    await expect(page.locator('#toast')).toContainText('Spawned agent mock-conv-1');
  } finally {
    await ws.cleanup();
  }
});

test('offline mode without Antigravity credentials surfaces clear feedback without crashing', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({ autoSpawn: true, offline: true });
  try {
    ws.writeTicket(
      'todo',
      'offline-T01-check',
      '# Offline — T01: Check\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    await page.click('[data-ticket-id="offline-T01-check"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('#drawer-spawn-btn');

    await expect(page.locator('#toast.error')).toContainText('ANTIGRAVITY_LS_ADDRESS');
  } finally {
    await ws.cleanup();
  }
});

test('spawn wave button spawns non-conflicting tickets and flags scope conflicts on cards', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({ autoSpawn: false, maxConcurrency: 2 });
  try {
    ws.writeTicket(
      'todo',
      'wave-T01-shared',
      '# Wave — T01: Shared\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/shared.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'wave-T02-overlap',
      '# Wave — T02: Overlap\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/shared.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'wave-T03-other',
      '# Wave — T03: Other\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/other.ts`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    await page.click('#spawn-wave-btn');
    await expect(page.locator('#toast')).toContainText('Wave spawned 2 ticket(s)');
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="wave-T01-shared"]'),
    ).toBeVisible();
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="wave-T03-other"]'),
    ).toBeVisible();
    const conflictCard = page.locator(
      '[data-status-col="todo"] [data-ticket-id="wave-T02-overlap"]',
    );
    await expect(conflictCard).toBeVisible();
    await expect(conflictCard.locator('.tag.conflict')).toHaveText('Conflict: T01');
  } finally {
    await ws.cleanup();
  }
});
