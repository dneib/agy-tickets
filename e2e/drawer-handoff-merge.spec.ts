import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createE2eWorkspace } from './harness.ts';

test('drawer editing, spec preview, stale agent escalation, followups, and manual prune', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({
    autoSpawn: true,
    agentPollIntervalMs: 50,
    hostConfig: {
      staleMinutes: 1,
    },
  });
  try {
    ws.writeSpec('payments', '# Payments Spec\n\nSupports idempotent checkout.\n');
    ws.writeTicket(
      'todo',
      'pay-T01-checkout',
      '# Payments — T01: Checkout\n\n- **Spec:** `docs/specs/payments.md`\n- **Blocked by:** none\n- **Scope:** `src/pay.ts`\n\n## Acceptance Criteria\n- Initial AC\n',
    );
    ws.writeTicket(
      'done',
      'standalone-T01-old',
      '# Standalone — T01: Old\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    // 1. Prune done button is visible for standalone completed ticket and prunes it on click
    const pruneBtn = page.locator('#prune-done');
    await expect(pruneBtn).toHaveText('Prune done (1)');
    await pruneBtn.click();
    await expect(page.locator('[data-ticket-id="standalone-T01-old"]')).toHaveCount(0);
    await expect(pruneBtn).toBeHidden();

    // 2. Open drawer, inspect spec preview, and edit title + acceptance criteria inline
    await page.click('[data-ticket-id="pay-T01-checkout"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await expect(page.locator('#spec-preview')).toContainText('Supports idempotent checkout.');

    await page.click('#drawer-edit-btn');
    await page.fill('#edit-title', 'Idempotent Checkout');
    // Live SSE broadcast while editing preserves unsaved form value and focus
    ws.writeTicket(
      'backlog',
      'sse-probe-edit',
      '# Backlog — SSE probe edit\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    await expect(page.locator('#backlog-count')).toHaveText('1');
    await expect(page.locator('#edit-title')).toHaveValue('Idempotent Checkout');
    await expect(page.locator('#edit-title')).toBeFocused();
    await page.fill('#edit-criteria', 'Handles retries safely\nWrites audit log');
    await page.click('#drawer-edit-form button[type="submit"]');
    await expect(page.locator('#drawer-title')).toHaveText('Idempotent Checkout');

    // 3. Spawn worker agent and verify "Agent: Working" -> "Agent: Idle" + stale escalation
    await page.click('#drawer-spawn-btn');
    await expect(page.locator('#drawer-followup-form')).toBeVisible();
    const convId = [...ws.mockAg.conversations.keys()][0];
    expect(convId).toBeDefined();
    await expect(page.locator('#drawer-body')).toContainText('Agent: Working');

    // Backdate updateTime by 5 minutes so staleMinutes=1 triggers stale escalation
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    ws.mockAg.setRunState(convId!, 'RUN_STATE_IDLE', fiveMinAgo);
    await expect(page.locator('#drawer-body')).toContainText(/Agent: Idle \d+m/);

    // 4. Send follow-up instruction from drawer after SSE broadcast and review load settle
    await expect(page.locator('#review-box')).toContainText('Clean');
    await page.fill('#followup-input', 'Please add an edge-case unit test');
    // Live SSE broadcast while typing follow-up preserves input value and focus
    ws.writeTicket(
      'backlog',
      'sse-probe-followup',
      '# Backlog — SSE probe followup\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    await expect(page.locator('#backlog-count')).toHaveText('2');
    await expect(page.locator('#followup-input')).toHaveValue('Please add an edge-case unit test');
    await expect(page.locator('#followup-input')).toBeFocused();
    await page.click('#drawer-followup-form button[type="submit"]');
    await expect(page.locator('#toast')).toContainText('Sent follow-up');
    expect(ws.mockAg.conversations.get(convId!)?.followups).toEqual([
      'Please add an edge-case unit test',
    ]);

    // 5. Moving a running/un-handed-off ticket to Done shows a warning toast
    ws.mockAg.setRunState(convId!, 'RUN_STATE_RUNNING');
    await page.click('[data-move-to="done"]');
    await expect(page.locator('#toast.error')).toContainText('still running');
    await page.click('[data-move-to="in-progress"]');

    // 6. Commit, handoff, merge, and verify logs panel
    ws.commitInWorktree('pay-T01-checkout', 'pay.ts', 'export const ok = true;\n');
    await page.click('#drawer-handoff-btn');
    await expect(page.locator('#drawer-body')).toContainText('Handoff: Ready');
    await page.click('#drawer-merge-btn');
    await expect(page.locator('[data-ticket-id="pay-T01-checkout"]')).toHaveCount(0);
    expect(ws.mockAg.conversations.get(convId!)?.archived).toBe(true);

    await page.click('#logs-btn');
    await expect(page.locator('#log-panel')).toBeVisible();
    await expect(page.locator('#log-entries')).toContainText('ticket.merge');
  } finally {
    await ws.cleanup();
  }
});

test('dirty worktree, merge conflict, and dirty host repository guards block unsafe merges', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({ autoSpawn: false });
  try {
    ws.writeTicket(
      'todo',
      'conflict-T01-first',
      '# Conflict — T01: First\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `README.md`\n',
    );
    ws.writeTicket(
      'todo',
      'conflict-T02-second',
      '# Conflict — T02: Second\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `README.md`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    // Spawn both tickets independently from HEAD
    for (const id of ['conflict-T01-first', 'conflict-T02-second']) {
      await fetch(`${ws.dashboard.url}/api/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
    }

    // 1. Dirty worktree blocks non-forced handoff with HTTP 409
    const wt1 = join(ws.worktreesDir, 'conflict-T01-first');
    writeFileSync(join(wt1, 'README.md'), '# First Branch Version\n', 'utf8');
    const dirtyRes = await fetch(`${ws.dashboard.url}/api/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'conflict-T01-first' }),
    });
    expect(dirtyRes.status).toBe(409);

    // Commit conflicting edits to README.md on both branches
    execFileSync('git', ['add', 'README.md'], { cwd: wt1, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: first readme'], { cwd: wt1, stdio: 'ignore' });
    ws.commitInWorktree('conflict-T02-second', 'README.md', '# Second Conflicting Version\n');

    // 2. Uncommitted change in host repo blocks merge of T01 cleanly
    writeFileSync(join(ws.repoRoot, 'README.md'), '# Uncommitted Host Edit\n', 'utf8');
    await page.click('[data-ticket-id="conflict-T01-first"]');
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('#drawer-merge-btn');
    await expect(page.locator('#toast.error')).toContainText(
      'Base repository has uncommitted changes',
    );

    // Restore host README.md -> T01 merges cleanly
    execFileSync('git', ['checkout', '--', 'README.md'], { cwd: ws.repoRoot, stdio: 'ignore' });
    await page.click('#drawer-merge-btn');
    await expect(page.locator('[data-ticket-id="conflict-T01-first"]')).toHaveCount(0);

    // 3. Open T02 drawer -> Diff & Merge Readiness shows "Conflict" and blocks merge
    await page.click('[data-ticket-id="conflict-T02-second"]');
    await expect(page.locator('#review-box')).toContainText('Conflict');
    await page.click('#drawer-merge-btn');
    await expect(page.locator('#toast.error')).toContainText(/Merge blocked:.*README.md/);
  } finally {
    await ws.cleanup();
  }
});
