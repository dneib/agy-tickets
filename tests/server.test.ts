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
import type { DashboardSnapshot, HandoffEvent, LogEntry } from '../src/types.ts';

test('server serves static UI, live logs, worktree protection, handoff loop, and finalize', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-srv-'));
  let mockRunState = 'RUN_STATE_RUNNING';
  const agCalls: { path: string; body: Record<string, unknown> }[] = [];
  const mockAg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      agCalls.push({ path: req.url ?? '', body });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if ((req.url ?? '').endsWith('/CreateConversation')) {
        res.end(JSON.stringify({ conversation: { id: 'conv-abc-999' } }));
      } else if ((req.url ?? '').endsWith('/GetConversation')) {
        res.end(JSON.stringify({ state: { runState: mockRunState } }));
      } else {
        res.end(JSON.stringify({ id: 'conv-abc-999', annotations: { archived: true } }));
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
    writeFileSync(
      join(ticketsRoot, 'todo', 'feat-T02-idle.md'),
      '# Feature — T02: Idle handoff\n\n- **Spec:** none\n- **Blocked by:** none\n',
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
      agentPollIntervalMs: 50,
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
      const htmlText = await htmlRes.text();
      assert.match(htmlText, /id="view-backlog"/);
      assert.match(htmlText, /id="log-panel"/);
      assert.equal((await fetch(`${handle.url}/styles.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/app.js`)).status, 200);

      // Spawn T01 in worktree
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
      assert.equal(existsSync(join(worktreesDir, 'feat-T01-test', '.git')), true);

      // Moving worktree-backed ticket to done while agent is running warns and keeps it in done/
      const earlyDoneRes = await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test', to: 'done' }),
      });
      assert.equal(earlyDoneRes.status, 200);
      const earlyDoneSnap = (await earlyDoneRes.json()) as DashboardSnapshot & { warning?: string };
      assert.match(earlyDoneSnap.warning ?? '', /still running/i);
      assert.equal(existsSync(join(ticketsRoot, 'done', 'feat-T01-test.md')), true);

      // Explicit /api/handoff wakes concurrent /api/wait-handoff
      const waitPromise = fetch(`${handle.url}/api/wait-handoff?timeout=5`);
      const handoffRes = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test', commit: 'abc1234', summary: 'Implemented T01' }),
      });
      assert.equal(handoffRes.status, 200);
      const waitedRes = await waitPromise;
      assert.equal(waitedRes.status, 200);
      const waitedEvt = (await waitedRes.json()) as HandoffEvent;
      assert.equal(waitedEvt.ticketId, 'feat-T01-test');
      assert.equal(waitedEvt.reason, 'handoff');
      assert.equal(waitedEvt.commit, 'abc1234');

      // /api/finalize archives conversation and prunes the finalized ticket
      const finRes = await fetch(`${handle.url}/api/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test' }),
      });
      assert.equal(finRes.status, 200);
      assert.equal(existsSync(join(ticketsRoot, 'done', 'feat-T01-test.md')), false);
      assert.equal(
        agCalls.some((c) => c.path.endsWith('/UpdateConversation')),
        true,
      );

      // Polling running -> idle emits automatic idle handoff
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'in-progress' }),
      });
      const idleWaitPromise = fetch(`${handle.url}/api/wait-handoff?timeout=5`);
      setTimeout(() => {
        mockRunState = 'RUN_STATE_IDLE';
      }, 80);
      const idleRes = await idleWaitPromise;
      assert.equal(idleRes.status, 200);
      const idleEvt = (await idleRes.json()) as HandoffEvent;
      assert.equal(idleEvt.ticketId, 'feat-T02-idle');
      assert.equal(idleEvt.reason, 'idle');

      // /api/logs exposes structured ring buffer
      const logsRes = await fetch(`${handle.url}/api/logs`);
      assert.equal(logsRes.status, 200);
      const logs = (await logsRes.json()) as LogEntry[];
      assert.equal(logs.some((l) => l.event === 'server.start'), true);
      assert.equal(logs.some((l) => l.event === 'agent.handoff'), true);
      assert.match(logged, /ticket\.finalize/);
    } finally {
      await handle.close();
    }
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
