import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readSpecDocument, TicketStore } from '../src/store.ts';
import { SAFE_ID_RE } from '../src/types.ts';

void test('TicketStore tracks backlog, active-cycle percentDone, auto-prune, and spec security', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-store-'));
  try {
    const root = join(tmp, 'docs', 'tickets');
    const specs = join(tmp, 'docs', 'specs');
    mkdirSync(specs, { recursive: true });
    writeFileSync(join(specs, 'demo.md'), '# Demo Spec\n');
    for (const dir of ['backlog', 'todo', 'in-progress', 'done']) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    writeFileSync(join(root, 'done', '.gitkeep'), '');

    writeFileSync(
      join(root, 'todo', 'demo-T01-first.md'),
      '# Demo — T01: First\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** none\n',
    );
    writeFileSync(
      join(root, 'todo', 'demo-T02-second.md'),
      '# Demo — T02: Second\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** demo-T01-first\n',
    );

    const store = new TicketStore(root, 'demo');
    const idea = store.createBacklog('Future idea');
    assert.ok(idea);
    assert.equal(idea.id, 'backlog-future-idea');

    const snap1 = store.scan();
    assert.equal(snap1.total, 3);
    assert.equal(snap1.counts.backlog, 1);
    assert.equal(snap1.counts.ready, 1);
    assert.equal(snap1.counts.blocked, 1);
    assert.equal(snap1.percentDone, 0);

    // Move T01 to done -> active cycle becomes 50% (backlog ignored in percentDone)
    const move1 = store.move('demo-T01-first', 'done');
    assert.deepEqual(move1, { movedFrom: 'todo', pruned: [] });
    const snap2 = store.scan();
    assert.equal(snap2.percentDone, 50);
    assert.equal(snap2.counts.blocked, 0);
    assert.equal(snap2.counts.ready, 1);

    // Move T02 to done -> auto-prunes demo-T01 & demo-T02 while keeping .gitkeep & backlog
    const move2 = store.move('demo-T02-second', 'done');
    assert.equal(move2?.movedFrom, 'todo');
    assert.deepEqual(move2?.pruned, ['demo-T01-first', 'demo-T02-second']);
    assert.equal(existsSync(join(root, 'done', '.gitkeep')), true);
    assert.equal(store.scan().total, 1);

    // Backlog sibling protects done blocker from explicit pruneCompleted
    writeFileSync(
      join(root, 'done', 'active-T01.md'),
      '# Active — T01: Done\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** none\n',
    );
    writeFileSync(
      join(root, 'backlog', 'active-T02.md'),
      '# Active — T02: Later\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** active-T01\n',
    );
    assert.deepEqual(store.pruneCompleted(), []);

    // Cross-spec dependency protects completed blocker in done/ even after upstream spec finishes
    writeFileSync(
      join(root, 'todo', 'upstream-T01-core.md'),
      '# Upstream — T01: Core\n\n- **Spec:** `docs/specs/upstream.md`\n- **Blocked by:** none\n',
    );
    writeFileSync(
      join(root, 'todo', 'downstream-T01-ui.md'),
      '# Downstream — T01: UI\n\n- **Spec:** `docs/specs/downstream.md`\n- **Blocked by:** upstream-T01-core\n',
    );
    const crossMove = store.move('upstream-T01-core', 'done');
    assert.deepEqual(crossMove, { movedFrom: 'todo', pruned: [] });
    assert.deepEqual(store.pruneCompleted(), []);
    const crossSnap = store.scan();
    const downstream = crossSnap.tickets.find((t) => t.id === 'downstream-T01-ui');
    assert.equal(downstream?.blocked, false);

    // Completing the downstream ticket allows both specs' completed tickets to prune
    const finishDownstream = store.move('downstream-T01-ui', 'done');
    assert.deepEqual(finishDownstream?.pruned, ['downstream-T01-ui', 'upstream-T01-core']);

    // Runtime state persists execution bindings and automation settings without mutating markdown
    store.updateAutomationState({ autoSpawn: true, model: 'gemini-4-neon-high' });
    assert.deepEqual(store.getAutomationState(), {
      autoSpawn: true,
      model: 'gemini-4-neon-high',
    });
    store.updateTicketRuntime('backlog-future-idea', {
      branch: 'ticket/backlog-future-idea',
      conversationId: 'conv-rt-1',
      handoff: 'ready',
    });
    const rtScan = store.scan().tickets.find((t) => t.id === 'backlog-future-idea');
    assert.equal(rtScan?.branch, 'ticket/backlog-future-idea');
    assert.equal(rtScan?.conversationId, 'conv-rt-1');
    assert.equal(rtScan?.handoff, 'ready');

    // Path traversal, symlink escape, and SAFE_ID_RE checks
    assert.equal(readSpecDocument(tmp, specs, 'docs/specs/demo.md'), '# Demo Spec\n');
    assert.equal(readSpecDocument(tmp, specs, '../package.json'), null);
    writeFileSync(join(tmp, 'secret.md'), '# Secret Outside Specs\n');
    symlinkSync(join(tmp, 'secret.md'), join(specs, 'escape.md'));
    assert.equal(readSpecDocument(tmp, specs, 'docs/specs/escape.md'), null);

    assert.equal(SAFE_ID_RE.test('demo-T01-first'), true);
    assert.equal(SAFE_ID_RE.test('..'), false);
    assert.equal(SAFE_ID_RE.test('a..b'), false);
    assert.equal(SAFE_ID_RE.test('-flag'), false);
    assert.equal(SAFE_ID_RE.test('.hidden'), false);
    assert.equal(store.move('..', 'done'), null);
    assert.equal(store.move('-flag', 'done'), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
