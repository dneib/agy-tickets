import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  parseTicketMarkdown,
  serializeBacklogTicket,
  slugifyTitle,
  updateTicketEditableFields,
} from '../src/markdown.ts';

void test('parseTicketMarkdown extracts metadata, braced scopes, and criteria', () => {
  const md = [
    '# Demo Spec — T01: First ticket',
    '',
    '- **Spec:** `docs/specs/demo.md`',
    '- **Blocked by:** `demo-T00-base`, `other`',
    '- **Scope:** `src/{a,b}.ts`, `tests`',
    '- **Implemented in:** `abc12345`',
    '',
    '## Acceptance Criteria',
    '- Criterion `A`',
    '- Criterion B',
  ].join('\n');

  const parsed = parseTicketMarkdown('demo-T01-first', 'todo', md, '2026-12-11T00:00:00.000Z');
  assert.equal(parsed.key, 'T01');
  assert.equal(parsed.title, 'First ticket');
  assert.equal(parsed.epic, 'Demo Spec');
  assert.deepEqual(parsed.blockedBy, ['demo-T00-base', 'other']);
  assert.deepEqual(parsed.scope, ['src/{a,b}.ts', 'tests']);
  assert.equal(parsed.implementedIn, 'abc12345');
  assert.deepEqual(parsed.criteria, ['Criterion A', 'Criterion B']);
});

void test('slugifyTitle and serializeBacklogTicket produce clean backlog files', () => {
  assert.equal(slugifyTitle('  Fix Mute Shortcut! '), 'fix-mute-shortcut');
  assert.match(serializeBacklogTicket('Idea'), /# Backlog — Idea/);
  assert.match(serializeBacklogTicket('Idea'), /- \*\*Spec:\*\* none/);

  const backlogParsed = parseTicketMarkdown(
    'backlog-test-issue',
    'backlog',
    '# Backlog — Verify flow\n\n- **Spec:** none\n',
    '2026-12-11T00:00:00.000Z',
  );
  assert.equal(backlogParsed.key, 'BACKLOG');
  assert.equal(backlogParsed.title, 'Verify flow');
  assert.equal(backlogParsed.epic, 'Backlog');
});

void test('updateTicketEditableFields inserts and updates metadata without clobbering body', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-md-'));
  try {
    const file = join(tmp, 't.md');
    writeFileSync(file, '# Title\n\n- **Spec:** none\n\n## Acceptance Criteria\n- A\n', 'utf8');
    updateTicketEditableFields(file, { model: 'flash' });
    updateTicketEditableFields(file, { model: 'pro' });
    const out = readFileSync(file, 'utf8');
    assert.match(out, /- \*\*Model:\*\* `pro`/);
    assert.match(out, /## Acceptance Criteria/);

    updateTicketEditableFields(file, { model: '' });
    const cleared = readFileSync(file, 'utf8');
    assert.doesNotMatch(cleared, /- \*\*Model:\*\*/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
