import { expect, test } from '@playwright/test';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { createE2eWorkspace } from './harness.ts';

test('empty states, view/model reload persistence, duplicate backlog slugs, and dependency navigation', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({
    autoSpawn: false,
    hostConfig: { model: 'custom-model-v1' },
  });
  try {
    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');
    await expect(page.locator('#model-select')).toHaveValue('custom-model-v1');

    // 1. Empty states render cleanly across Board, List, and Backlog
    await expect(page.locator('.empty')).toHaveCount(3);
    await page.click('#view-list');
    await expect(page.locator('.empty-board')).toContainText('All caught up');
    await page.click('#view-backlog');
    await expect(page.locator('.empty-board')).toContainText('Backlog is empty');

    // 2. Duplicate backlog titles deduplicate IDs cleanly (backlog-fix-bug, backlog-fix-bug-2)
    await page.fill('#backlog-input', 'Fix bug');
    await page.click('#backlog-form button[type="submit"]');
    await expect(page.locator('[data-ticket-id="backlog-fix-bug"]')).toBeVisible();

    await page.fill('#backlog-input', 'Fix bug');
    await page.click('#backlog-form button[type="submit"]');
    await expect(page.locator('[data-ticket-id="backlog-fix-bug-2"]')).toBeVisible();
    await expect(page.locator('#backlog-count')).toHaveText('2');

    // Promote first item to Todo, and open second backlog item via keyboard Enter
    await page.click('[data-promote-id="backlog-fix-bug"]');
    await expect(page.locator('#backlog-count')).toHaveText('1');
    const secondBacklogMain = page.locator(
      '[data-ticket-id="backlog-fix-bug-2"] .backlog-row-main',
    );
    await secondBacklogMain.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#drawer-backdrop')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('#drawer-backdrop')).not.toHaveAttribute('open', '');

    // 3. Theme switcher (Dark / Light / System), model selector, & view mode persist across reloads
    await page.click('#theme-dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.selectOption('#model-select', 'gemini-4-neon-high');
    await page.click('#view-list');
    await page.reload();
    await expect(page.locator('#live-label')).toHaveText('Live');
    await expect(page.locator('#view-list')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#model-select')).toHaveValue('gemini-4-neon-high');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.click('#theme-light');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.click('#theme-system');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
    await page.click('#view-board');

    // 4. Cross-spec dependency blocking, drawer blocker chip jump, and live unblocking
    ws.writeSpec('core', '# Core Spec\n');
    ws.writeSpec('ui', '# UI Spec\n');
    ws.writeTicket(
      'todo',
      'core-T01-engine',
      '# Core — T01: Engine\n\n- **Spec:** `docs/specs/core.md`\n- **Blocked by:** none\n- **Scope:** `src/engine.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'ui-T01-widget',
      '# UI — T01: Widget\n\n- **Spec:** `docs/specs/ui.md`\n- **Blocked by:** `core-T01-engine`\n- **Scope:** `ui/widget.js`\n',
    );

    const widgetCard = page.locator('[data-ticket-id="ui-T01-widget"]');
    await expect(widgetCard.locator('.tag.blocked')).toHaveText('Blocked');

    // Open blocked ticket drawer and click its blocker chip to navigate to core-T01-engine
    await widgetCard.click();
    await expect(page.locator('#drawer-backdrop')).toHaveClass(/open/);
    await page.click('[data-open-id="core-T01-engine"]');
    await expect(page.locator('#drawer-title')).toHaveText('Engine');

    // Complete core-T01-engine via status picker -> ui-T01-widget unblocks live to Ready
    await page.click('[data-move-to="done"]');
    await page.click('#drawer-close');
    await expect(widgetCard.locator('.tag')).toContainText(['Ready']);

    // 5. Drag-and-drop card from Todo to In Progress column
    await widgetCard.dragTo(page.locator('[data-status-col="in-progress"]'));
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="ui-T01-widget"]'),
    ).toBeVisible();
  } finally {
    await ws.cleanup();
  }
});

test('spec filtering, search, external disk watch auto-spawn, and command palette', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({ autoSpawn: true });
  try {
    ws.writeSpec('alpha', '# Alpha Spec\n');
    ws.writeSpec('beta', '# Beta Spec\n');
    ws.writeTicket(
      'todo',
      'alpha-T01-auth',
      '# Alpha — T01: Auth middleware\n\n- **Spec:** `docs/specs/alpha.md`\n- **Blocked by:** none\n- **Scope:** `src/auth.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'beta-T01-billing',
      '# Beta — T01: Billing webhook\n\n- **Spec:** `docs/specs/beta.md`\n- **Blocked by:** none\n- **Scope:** `src/billing.ts`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    const alphaCard = page.locator('[data-ticket-id="alpha-T01-auth"]');
    const betaCard = page.locator('[data-ticket-id="beta-T01-billing"]');
    await expect(alphaCard).toBeVisible();
    await expect(betaCard).toBeVisible();

    // Spec chip filter + search filter
    await page.click('[data-spec="docs/specs/alpha.md"]');
    await expect(betaCard).toHaveCount(0);
    await page.click('[data-spec="all"]');
    await expect(betaCard).toBeVisible();

    await page.fill('#filter', 'webhook');
    await expect(alphaCard).toHaveCount(0);
    await page.fill('#filter', '');
    await expect(alphaCard).toBeVisible();

    // External disk move (todo -> in-progress) triggers fs.watch, auto-spawns worktree, and updates board via SSE
    renameSync(
      join(ws.ticketsRoot, 'todo', 'alpha-T01-auth.md'),
      join(ws.ticketsRoot, 'in-progress', 'alpha-T01-auth.md'),
    );
    await expect(
      page.locator('[data-status-col="in-progress"] [data-ticket-id="alpha-T01-auth"]'),
    ).toBeVisible();
    await expect.poll(() => existsSync(join(ws.worktreesDir, 'alpha-T01-auth', '.git'))).toBe(true);

    // Command palette Ctrl+K opens ticket drawer directly and exposes combobox active descendant
    await page.keyboard.press('Control+k');
    await expect(page.locator('#cmd-dialog')).toHaveAttribute('open', '');
    await expect(page.locator('#cmd-input')).toHaveAttribute('role', 'combobox');
    await expect(page.locator('#cmd-input')).toHaveAttribute('aria-activedescendant', 'cmd-opt-0');
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#cmd-input')).toHaveAttribute('aria-activedescendant', 'cmd-opt-1');
    await page.fill('#cmd-input', 'Billing webhook');
    await page.keyboard.press('Enter');
    await expect(page.locator('#drawer-title')).toHaveText('Billing webhook');
  } finally {
    await ws.cleanup();
  }
});
