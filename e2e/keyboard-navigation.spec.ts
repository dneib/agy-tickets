import { expect, test } from '@playwright/test';
import { createE2eWorkspace } from './harness.ts';

test('keyboard spatial navigation, SSE focus preservation, drawer reading/interventions, and configurable shortcuts', async ({
  page,
}) => {
  const ws = await createE2eWorkspace({ autoSpawn: false });
  try {
    ws.writeSpec('alpha', '# Alpha Spec\n');
    ws.writeSpec('beta', '# Beta Spec\n');
    ws.writeTicket(
      'todo',
      'alpha-T01-one',
      '# Alpha — T01: First task\n\n- **Spec:** `docs/specs/alpha.md`\n- **Blocked by:** none\n- **Scope:** `src/a.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'alpha-T02-two',
      '# Alpha — T02: Second task\n\n- **Spec:** `docs/specs/alpha.md`\n- **Blocked by:** none\n- **Scope:** `src/b.ts`\n',
    );
    ws.writeTicket(
      'in-progress',
      'beta-T01-active',
      '# Beta — T01: Active task\n\n- **Spec:** `docs/specs/beta.md`\n- **Blocked by:** none\n- **Scope:** `src/c.ts`\n',
    );

    await page.goto(ws.dashboard.url);
    await expect(page.locator('#live-label')).toHaveText('Live');

    // 1. Pressing ArrowDown immediately on page load enters the workspace and focuses the first ticket
    const firstCard = page.locator('[data-ticket-id="alpha-T01-one"]');
    const secondCard = page.locator('[data-ticket-id="alpha-T02-two"]');
    const activeCard = page.locator('[data-ticket-id="beta-T01-active"]');

    await page.keyboard.press('ArrowDown');
    await expect(firstCard).toBeFocused();
    await page.keyboard.press('j');
    await expect(secondCard).toBeFocused();
    await page.keyboard.press('k');
    await expect(firstCard).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(secondCard).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(activeCard).toBeFocused();

    // 2. Live SSE update while a card is focused preserves focus on that card
    ws.writeTicket(
      'backlog',
      'sse-focus-probe',
      '# Backlog — SSE focus probe\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    await expect(page.locator('#backlog-count')).toHaveText('1');
    await expect(activeCard).toBeFocused();

    // 3. Global reading shortcuts: '/' filter, Escape clear/blur, 'l' logs
    await page.keyboard.press('/');
    await expect(page.locator('#filter')).toBeFocused();
    await page.keyboard.type('First');
    await expect(activeCard).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('#filter')).toHaveValue('');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-ticket-id="alpha-T01-one"]')).toBeFocused();

    await page.keyboard.press('l');
    await expect(page.locator('#log-panel')).toBeVisible();
    await page.keyboard.press('l');
    await expect(page.locator('#log-panel')).toBeHidden();

    // 4. Drawer reading & intervention shortcuts: Enter open, j/k step, e edit, f follow-up, Esc returns focus
    await firstCard.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#drawer-backdrop')).toHaveAttribute('open', '');
    await expect(page.locator('#drawer-title')).toHaveText('First task');

    await page.keyboard.press('j');
    await expect(page.locator('#drawer-title')).toHaveText('Second task');
    await expect(page.locator('#drawer-title')).toBeFocused();
    // '?' still opens shortcuts dialog while drawer is open
    await page.keyboard.press('?');
    await expect(page.locator('#shortcuts-dialog')).toHaveAttribute('open', '');
    await page.keyboard.press('Escape');
    await expect(page.locator('#shortcuts-dialog')).not.toHaveAttribute('open', '');
    await page.keyboard.press('k');
    await expect(page.locator('#drawer-title')).toHaveText('First task');

    await page.keyboard.press('e');
    await expect(page.locator('#drawer-edit-form')).toBeVisible();
    await page.keyboard.press('e');
    await expect(page.locator('#drawer-edit-form')).toHaveCount(0);

    await page.click('#drawer-spawn-btn');
    await expect(page.locator('#drawer-followup-form')).toBeVisible();
    await page.keyboard.press('f');
    await expect(page.locator('#followup-input')).toBeFocused();
    // Typing shortcut letters inside an input must not trigger drawer shortcuts
    await page.keyboard.type('keep checking');
    await expect(page.locator('#followup-input')).toHaveValue('keep checking');
    await expect(page.locator('#drawer-title')).toHaveText('First task');

    await page.keyboard.press('Escape');
    await expect(page.locator('#drawer-backdrop')).not.toHaveAttribute('open', '');
    await expect(firstCard).toBeFocused();

    // 5. Configurable shortcuts dialog ('?'): customize toggleLogs -> 'g', persists across reload, then reset
    await page.keyboard.press('?');
    await expect(page.locator('#shortcuts-dialog')).toHaveAttribute('open', '');
    await page.click('[data-shortcut-edit="toggleLogs"]');
    await expect(page.locator('[data-shortcut-edit="toggleLogs"]')).toHaveClass(/recording/);
    await page.keyboard.press('g');
    await expect(page.locator('[data-shortcut-edit="toggleLogs"]')).toHaveText('G');
    await page.click('#shortcuts-close');

    await page.reload();
    await expect(page.locator('#live-label')).toHaveText('Live');
    await page.keyboard.press('l');
    await expect(page.locator('#log-panel')).toBeHidden();
    await page.keyboard.press('g');
    await expect(page.locator('#log-panel')).toBeVisible();

    await page.keyboard.press('?');
    await page.click('#shortcuts-reset');
    await expect(page.locator('[data-shortcut-edit="toggleLogs"]')).toHaveText('L');
    await page.click('#shortcuts-close');
  } finally {
    await ws.cleanup();
  }
});
