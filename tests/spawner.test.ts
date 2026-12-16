import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProjectConfig } from '../src/config.ts';
import type { AntigravityConfig } from '../src/types.ts';

void test('spawn-stacked respects caller-supplied ids with zero extra RPCs and falls back deterministically', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-stacked-'));
  let created = 0;
  const titles: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      if ((req.url ?? '').endsWith('/CreateConversation')) {
        titles.push(typeof body['title'] === 'string' ? body['title'] : '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ conversation: { id: `worker-${String(++created)}` } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const repoRoot = join(tmp, 'repo');
    const ticketsRoot = join(repoRoot, 'docs', 'tickets');
    const worktreesDir = join(tmp, 'worktrees');
    mkdirSync(repoRoot, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoRoot, stdio: 'ignore' });
    writeFileSync(join(repoRoot, 'README.md'), '# Test\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'initial'], { cwd: repoRoot, stdio: 'ignore' });
    for (const status of ['backlog', 'todo', 'in-progress', 'done']) {
      mkdirSync(join(ticketsRoot, status), { recursive: true });
    }
    writeFileSync(
      join(ticketsRoot, 'todo', 'feat-T01-schema.md'),
      '# Feature - T01: Schema\n\n- **Spec:** `docs/specs/feature.md`\n- **Blocked by:** none\n- **Scope:** `src/feature`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'feat-T02-api.md'),
      '# Feature - T02: API\n\n- **Spec:** `docs/specs/feature.md`\n- **Blocked by:** none\n- **Scope:** `src/feature/api.ts`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'feat-T03-shared.md'),
      '# Feature - T03: Shared\n\n- **Spec:** `docs/specs/feature.md`\n- **Blocked by:** none\n- **Scope:** `src/feature/types.ts`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'auto-T02-ui.md'),
      '# Auto - T02: UI\n\n- **Spec:** `docs/specs/auto.md`\n- **Blocked by:** none\n- **Scope:** `src/auto/ui.ts`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'auto-T01-core.md'),
      '# Auto - T01: Core\n\n- **Spec:** `docs/specs/auto.md`\n- **Blocked by:** none\n- **Scope:** `src/auto/core.ts`\n',
    );
    const address = server.address();
    assert.ok(typeof address === 'object' && address);
    const ag: AntigravityConfig = {
      lsAddress: `127.0.0.1:${address.port}`,
      csrfToken: 'csrf',
      model: 'gemini-4-hydrogen-medium',
    };
    const config = loadProjectConfig({
      cwd: repoRoot,
      explicitRoot: ticketsRoot,
      worktreeDir: worktreesDir,
    });
    const { startDashboardServer } = await import('../src/server.ts');
    const dashboard = await startDashboardServer({
      config,
      port: 0,
      antigravity: ag,
      agentPollIntervalMs: 0,
    });
    try {
      const res1 = await fetch(`${dashboard.url}/api/spawn-stacked`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          maxConcurrency: 3,
          ids: ['feat-T01-schema', 'feat-T03-shared', 'feat-T02-api'],
        }),
      });
      const data1 = (await res1.json()) as {
        spawned: { ok: boolean; ticketId: string; stackedOn?: string }[];
      };
      assert.equal(res1.status, 200);
      assert.deepEqual(
        data1.spawned.map((x) => x.ticketId),
        ['feat-T01-schema', 'feat-T03-shared', 'feat-T02-api'],
      );
      assert.equal(data1.spawned[0]?.stackedOn, undefined);
      assert.equal(data1.spawned[1]?.stackedOn, 'ticket/feat-T01-schema');
      assert.equal(data1.spawned[2]?.stackedOn, 'ticket/feat-T03-shared');
      assert.equal(titles.length, 3);
      execFileSync(
        'git',
        ['merge-base', '--is-ancestor', 'ticket/feat-T01-schema', 'ticket/feat-T03-shared'],
        { cwd: repoRoot, stdio: 'ignore' },
      );
      execFileSync(
        'git',
        ['merge-base', '--is-ancestor', 'ticket/feat-T03-shared', 'ticket/feat-T02-api'],
        { cwd: repoRoot, stdio: 'ignore' },
      );
      const res2 = await fetch(`${dashboard.url}/api/spawn-stacked`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxConcurrency: 10, category: 'auto' }),
      });
      const data2 = (await res2.json()) as {
        spawned: { ok: boolean; ticketId: string; stackedOn?: string }[];
      };
      assert.equal(res2.status, 200);
      assert.deepEqual(
        data2.spawned.map((x) => x.ticketId),
        ['auto-T01-core', 'auto-T02-ui'],
      );
      assert.equal(data2.spawned[1]?.stackedOn, 'ticket/auto-T01-core');
      assert.equal(titles.length, 5);
    } finally {
      await dashboard.close();
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
