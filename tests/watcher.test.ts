import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { waitForClaim } from '../src/watcher.ts';

void test('waitForClaim ignores pre-claimed items and wakes on new in-progress ticket', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-wait-'));
  try {
    const root = join(tmp, 'docs', 'tickets');
    for (const dir of ['backlog', 'todo', 'in-progress', 'done']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(
      join(root, 'in-progress', 'already-claimed.md'),
      '# Demo — T01: Existing\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    writeFileSync(
      join(root, 'todo', 'target-ticket.md'),
      '# Demo — T02: Target\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );

    const promise = waitForClaim(root, { ignore: ['already-claimed'], timeoutSeconds: 5 });
    setTimeout(() => {
      renameSync(
        join(root, 'todo', 'target-ticket.md'),
        join(root, 'in-progress', 'target-ticket.md'),
      );
    }, 60);

    const claimed = await promise;
    assert.ok(claimed);
    assert.equal(claimed.id, 'target-ticket');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('waitForClaim resolves null on timeout when nothing is claimed', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-wait-to-'));
  try {
    const root = join(tmp, 'docs', 'tickets');
    mkdirSync(join(root, 'in-progress'), { recursive: true });
    const res = await waitForClaim(root, { timeoutSeconds: 0.15 });
    assert.equal(res, null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
