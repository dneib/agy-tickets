import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { createLogger } from '../src/logger.ts';
import { startDashboardServer } from '../src/server.ts';
import type { DashboardSnapshot } from '../src/types.ts';

test('server serves static UI, SSE, backlog create, auto-spawn worktree, live agentState, and logs', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-srv-'));
  const agCalls: { path: string; headers: Record<string, string | string[] | undefined>; body: unknown }[] = [];
  const mockAg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      agCalls.push({ path: req.url ?? '', headers: req.headers, body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if ((req.url ?? '').endsWith('/CreateConversation')) {
        res.end(JSON.stringify({ conversation: { id: 'conv-abc-999' } }));
      } else {
        res.end(JSON.stringify({ state: { runState: 'RUN_STATE_RUNNING' } }));
      }
    });
  });
  await new Promise<void>((resolvePromise) => mockAg.listen(0, '127.0.0.1', () => resolvePromise()));

  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# Demo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, stdio: 'ignore' });

    const ticketsRoot = join(repoDir, 'docs', 'tickets');
    for (const dir of ['backlog', 'todo', 'in-progress', 'done']) {
      mkdirSync(join(ticketsRoot, dir), { recursive: true });
    }
    writeFileSync(
      join(ticketsRoot, 'todo', 'feat-T01-test.md'),
      '# Feature — T01: Server spawn\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );

    let logged = '';
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logged += chunk.toString();
        cb();
      },
    });
    const agAddr = mockAg.address();
    assert.ok(typeof agAddr === 'object' && agAddr);

    const handle = await startDashboardServer({
      ticketsRoot,
      repoRoot: repoDir,
      worktreeRoot: worktreesDir,
      port: 0,
      autoSpawn: true,
      antigravity: {
        lsAddress: `127.0.0.1:${agAddr.port}`,
        csrfToken: 'csrf-secret',
        projectId: 'proj-42',
        model: 'flash',
      },
      logger: createLogger({ stream: logStream }),
    });

    try {
      const htmlRes = await fetch(handle.url);
      assert.equal(htmlRes.status, 200);
      assert.match(await htmlRes.text(), /id="view-backlog"/);
      assert.equal((await fetch(`${handle.url}/styles.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/app.js`)).status, 200);

      const createRes = await fetch(`${handle.url}/api/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Backlog item' }),
      });
      assert.equal(createRes.status, 201);

      const moveRes = await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test', to: 'in-progress' }),
      });
      assert.equal(moveRes.status, 200);
      const moveSnap = (await moveRes.json()) as DashboardSnapshot & {
        spawn?: { ok: boolean; conversationId?: string; branch?: string };
      };
      assert.equal(moveSnap.spawn?.ok, true);
      assert.equal(moveSnap.spawn?.conversationId, 'conv-abc-999');
      assert.equal(moveSnap.spawn?.branch, 'ticket/feat-T01-test');
      assert.equal(existsSync(join(worktreesDir, 'feat-T01-test', '.git')), true);

      const active = moveSnap.tickets.find((t) => t.id === 'feat-T01-test');
      assert.equal(active?.agentState, 'running');

      // Re-spawn reuses conversation without calling CreateConversation again
      const createCallsBefore = agCalls.filter((c) => c.path.endsWith('/CreateConversation')).length;
      assert.equal(createCallsBefore, 1);
      const respawnRes = await fetch(`${handle.url}/api/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test' }),
      });
      assert.equal(respawnRes.status, 200);
      const createCallsAfter = agCalls.filter((c) => c.path.endsWith('/CreateConversation')).length;
      assert.equal(createCallsAfter, 1);

      // Config toggle + model update
      const cfgRes = await fetch(`${handle.url}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSpawn: false, model: 'gemini-4-hydrogen-medium' }),
      });
      assert.equal(cfgRes.status, 200);
      const cfgSnap = (await cfgRes.json()) as DashboardSnapshot;
      assert.equal(cfgSnap.automation.autoSpawn, false);
      assert.equal(cfgSnap.automation.model, 'gemini-4-hydrogen-medium');

      assert.match(logged, /server\.start/);
      assert.match(logged, /ticket\.create/);
      assert.match(logged, /ticket\.move/);
      assert.match(logged, /worktree\.ready/);
      assert.match(logged, /agent\.spawn/);
      assert.match(logged, /config\.update/);
    } finally {
      await handle.close();
    }
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
