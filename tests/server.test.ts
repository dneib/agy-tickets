import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { createLogger } from '../src/logger.ts';
import { startDashboardServer } from '../src/server.ts';
import type { DashboardSnapshot, HandoffEvent, LogEntry } from '../src/types.ts';

void test('server reports an unavailable Antigravity backend cleanly when moving a ticket', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-srv-offline-'));
  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    const ticketsRoot = join(repoDir, 'docs', 'tickets');
    mkdirSync(join(ticketsRoot, 'todo'), { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# Demo\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(
      join(ticketsRoot, 'todo', 'offline-T01-test.md'),
      '# Offline — T01: Test\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );

    const handle = await startDashboardServer({
      ticketsRoot,
      repoRoot: repoDir,
      worktreeRoot: worktreesDir,
      port: 0,
      autoSpawn: true,
      antigravity: null,
    });
    try {
      const moveRes = await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'offline-T01-test', to: 'in-progress' }),
      });
      assert.equal(moveRes.status, 200);
      const moveSnap = (await moveRes.json()) as DashboardSnapshot & {
        spawn?: { ok: boolean; error?: string };
      };
      assert.equal(moveSnap.automation.antigravityReady, false);
      assert.equal(moveSnap.spawn?.ok, false);
      assert.match(moveSnap.spawn?.error ?? '', /ConversationService env/);
      assert.equal(existsSync(join(ticketsRoot, 'in-progress', 'offline-T01-test.md')), true);
      assert.equal(existsSync(join(worktreesDir, 'offline-T01-test', '.git')), false);
    } finally {
      await handle.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
void test('server serves static UI, live logs, worktree protection, offline isolated spawn, handoff loop, and finalize', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-srv-'));
  let mockRunState = 'RUN_STATE_RUNNING';
  let mockUpdateTime = '';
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
        res.end(
          JSON.stringify({
            state: {
              runState: mockRunState,
              ...(mockUpdateTime ? { updateTime: mockUpdateTime } : {}),
            },
          }),
        );
      } else {
        res.end(JSON.stringify({ id: 'conv-abc-999', annotations: { archived: true } }));
      }
    });
  });
  await new Promise<void>((resolvePromise) =>
    mockAg.listen(0, '127.0.0.1', () => resolvePromise()),
  );

  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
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
      assert.equal((await fetch(`${handle.url}/app/app.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/drawer/drawer.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/drawer/drawer.html`)).status, 200);
      assert.equal((await fetch(`${handle.url}/palette/palette.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/palette/palette.html`)).status, 200);
      assert.equal((await fetch(`${handle.url}/ui-helpers/ui-helpers.css`)).status, 200);
      assert.equal((await fetch(`${handle.url}/ui-helpers/ui-helpers.html`)).status, 200);
      assert.equal((await fetch(`${handle.url}/views/board/board.html`)).status, 200);
      assert.equal((await fetch(`${handle.url}/views/board/board.css`)).status, 200);
      const appRes = await fetch(`${handle.url}/app/app.js`);
      assert.equal(appRes.status, 200);
      assert.match(appRes.headers.get('content-type') ?? '', /text\/javascript/);
      const appBody = await appRes.text();
      assert.match(appBody, /function render/);
      assert.doesNotMatch(appBody, /: HTMLElement/);

      // Spawn T01 in worktree
      const moveRes = await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T01-test', to: 'in-progress' }),
      });
      assert.equal(moveRes.status, 200);
      const moveSnap = (await moveRes.json()) as DashboardSnapshot & {
        spawn?: { ok: boolean; conversationId?: string; branch?: string; worktree?: string };
      };
      assert.equal(moveSnap.spawn?.ok, true);
      assert.equal(moveSnap.spawn?.conversationId, 'conv-abc-999');
      assert.equal(moveSnap.spawn?.branch, 'ticket/feat-T01-test');
      assert.equal(moveSnap.spawn?.worktree, join(worktreesDir, 'feat-T01-test'));
      assert.equal(existsSync(join(worktreesDir, 'feat-T01-test', '.git')), true);
      const createCall = agCalls.find((call) => call.path.endsWith('/CreateConversation'));
      assert.ok(createCall);
      assert.equal(createCall.body['projectId'], 'proj-42');
      assert.equal(createCall.body['model'], 'gemini-4-hydrogen-medium');
      assert.deepEqual(createCall.body['tags'], ['ticket', 'feat-T01-test']);
      const prompt = (createCall.body['prompt'] as { text: string }[])[0]?.text;
      assert.match(prompt ?? '', /Work exclusively inside git worktree/);
      assert.ok(prompt?.includes(join(worktreesDir, 'feat-T01-test')));
      assert.ok(prompt?.includes('ticket/feat-T01-test'));
      const pinCall = agCalls.find(
        (call) =>
          call.path.endsWith('/UpdateConversation') &&
          (call.body['annotations'] as { pinned?: boolean } | undefined)?.pinned === true,
      );
      assert.ok(pinCall, 'expected spawned worker conversation to be pinned');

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
        body: JSON.stringify({
          id: 'feat-T01-test',
          commit: 'abc1234',
          force: true,
          summary: 'Implemented T01',
        }),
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
        agCalls.some(
          (c) =>
            c.path.endsWith('/UpdateConversation') &&
            (c.body['annotations'] as { archived?: boolean; pinned?: boolean } | undefined)
              ?.archived === true &&
            (c.body['annotations'] as { archived?: boolean; pinned?: boolean } | undefined)
              ?.pinned === false,
        ),
        true,
      );

      // Polling running -> idle stays observational and does NOT auto-complete or wake wait-handoff
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'in-progress' }),
      });
      await fetch(`${handle.url}/api/tickets`);
      mockRunState = 'RUN_STATE_IDLE';
      const noIdleHandoff = await fetch(`${handle.url}/api/wait-handoff?timeout=0.25`);
      assert.equal(noIdleHandoff.status, 204);
      assert.equal(existsSync(join(ticketsRoot, 'in-progress', 'feat-T02-idle.md')), true);
      const t02Snap = (await (
        await fetch(`${handle.url}/api/tickets`)
      ).json()) as DashboardSnapshot;
      const t02 = t02Snap.tickets.find((t) => t.id === 'feat-T02-idle');
      assert.equal(t02?.agentState, 'idle');

      // Moving un-handed-off idle ticket to done warns that /api/handoff has not been called
      const idleDoneRes = await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'done' }),
      });
      const idleDoneSnap = (await idleDoneRes.json()) as DashboardSnapshot & { warning?: string };
      assert.match(idleDoneSnap.warning ?? '', /not called \/api\/handoff yet/i);
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'in-progress' }),
      });

      // Explicit blocked handoff keeps ticket in-progress and wakes wait-handoff with reason=blocked
      const blockedWait = fetch(`${handle.url}/api/wait-handoff?timeout=5`);
      const blockedRes = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'feat-T02-idle',
          status: 'blocked',
          summary: 'Waiting on API key',
        }),
      });
      assert.equal(blockedRes.status, 200);
      assert.equal(existsSync(join(ticketsRoot, 'in-progress', 'feat-T02-idle.md')), true);
      const blockedEvt = (await (await blockedWait).json()) as HandoffEvent;
      assert.equal(blockedEvt.ticketId, 'feat-T02-idle');
      assert.equal(blockedEvt.reason, 'blocked');

      // Explicit ready handoff moves ticket to done and wakes wait-handoff with reason=handoff
      const readyWait = fetch(`${handle.url}/api/wait-handoff?timeout=5`);
      const readyRes = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'feat-T02-idle',
          commit: 'def5678',
          force: true,
          summary: 'Completed after background tasks',
        }),
      });
      assert.equal(readyRes.status, 200);
      assert.equal(existsSync(join(ticketsRoot, 'done', 'feat-T02-idle.md')), true);
      const readyEvt = (await (await readyWait).json()) as HandoffEvent;
      assert.equal(readyEvt.ticketId, 'feat-T02-idle');
      assert.equal(readyEvt.reason, 'handoff');
      assert.equal(readyEvt.commit, 'def5678');

      // Toggling autoSpawn=false makes wait-handoff wake on local ticket claims
      await fetch(`${handle.url}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSpawn: false }),
      });
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'todo' }),
      });
      const claimWait = fetch(`${handle.url}/api/wait-handoff?timeout=2`);
      const callsBeforeClaim = agCalls.length;
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'in-progress' }),
      });
      const claimEvt = (await (await claimWait).json()) as HandoffEvent;
      assert.equal(claimEvt.ticketId, 'feat-T02-idle');
      assert.equal(claimEvt.reason, 'claim');
      assert.equal(agCalls.length, callsBeforeClaim);

      // Re-enabling autoSpawn=true resumes spawning and suppresses claim events
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'todo' }),
      });
      await fetch(`${handle.url}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoSpawn: true }),
      });
      await fetch(`${handle.url}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T02-idle', to: 'in-progress' }),
      });
      const noClaimRes = await fetch(`${handle.url}/api/wait-handoff?timeout=0.2`);
      assert.equal(noClaimRes.status, 204);

      // CLI --status, --handoff, and --finalize work cleanly against a running server
      const repoCwd = resolve(import.meta.dirname, '..');
      const { stdout: statusOut } = await execFileAsync(
        'node',
        ['src/cli.ts', '--status', '--port', String(handle.port)],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(statusOut, /RUNNING .*autoSpawn=true/);

      const { stdout: handoffCliOut } = await execFileAsync(
        'node',
        [
          'src/cli.ts',
          '--handoff',
          'feat-T02-idle',
          '--port',
          String(handle.port),
          '--commit',
          'cli999',
          '--force',
          '--summary',
          'CLI handoff',
        ],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(handoffCliOut, /HANDOFF_SENT feat-T02-idle status=ready commit=cli999/);

      const { stdout: finalizeCliOut } = await execFileAsync(
        'node',
        ['src/cli.ts', '--finalize', 'feat-T02-idle', '--port', String(handle.port)],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(finalizeCliOut, /FINALIZED feat-T02-idle/);

      // /api/logs exposes structured ring buffer
      const logsRes = await fetch(`${handle.url}/api/logs`);
      assert.equal(logsRes.status, 200);
      const logs = (await logsRes.json()) as LogEntry[];
      assert.equal(
        logs.some((l) => l.event === 'agent.state'),
        true,
      );
      assert.equal(
        logs.some((l) => l.event === 'ticket.claim'),
        true,
      );
      assert.equal(
        logs.some((l) => l.event === 'server.start'),
        true,
      );
      assert.equal(
        logs.some((l) => l.event === 'agent.handoff'),
        true,
      );
      assert.match(logged, /ticket\.finalize/);

      // Cross-port loopback Origin header is blocked on state-changing POST requests
      const badOriginRes = await fetch(`${handle.url}/api/config`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://127.0.0.1:59999',
        },
        body: JSON.stringify({ autoSpawn: false }),
      });
      assert.equal(badOriginRes.status, 403);
      assert.match(await badOriginRes.text(), /Cross-port origin blocked/);

      // Moving a ticket file into in-progress/ on disk auto-spawns a worker when autoSpawn=true
      writeFileSync(
        join(ticketsRoot, 'todo', 'feat-T03-fs.md'),
        '# Feature — T03: Disk move spawn\n\n- **Spec:** none\n- **Blocked by:** none\n',
      );
      renameSync(
        join(ticketsRoot, 'todo', 'feat-T03-fs.md'),
        join(ticketsRoot, 'in-progress', 'feat-T03-fs.md'),
      );
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
      assert.equal(existsSync(join(worktreesDir, 'feat-T03-fs', '.git')), true);

      // /api/followup rejects missing message with 400 and delivers valid message to conversation
      const missingTicketFollowup = await fetch(`${handle.url}/api/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'no-such-ticket', message: 'Ping' }),
      });
      assert.equal(missingTicketFollowup.status, 404);

      writeFileSync(
        join(ticketsRoot, 'todo', 'feat-T04-noconv.md'),
        [
          '# Feature — T04: No conversation',
          '',
          '- **Spec:** none',
          '- **Blocked by:** none',
          '',
        ].join('\n'),
      );
      const noConvFollowup = await fetch(`${handle.url}/api/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T04-noconv', message: 'Ping' }),
      });
      assert.equal(noConvFollowup.status, 409);

      const badFollowup = await fetch(`${handle.url}/api/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T03-fs', message: '   ' }),
      });
      assert.equal(badFollowup.status, 400);

      const goodFollowup = await fetch(`${handle.url}/api/followup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T03-fs', message: 'Check edge cases' }),
      });
      assert.equal(goodFollowup.status, 200);
      assert.deepEqual(await goodFollowup.json(), { ok: true, conversationId: 'conv-abc-999' });

      // Duplicate handoffs are deduplicated and finalized tickets clear queued events & reject re-merge/handoff
      writeFileSync(
        join(ticketsRoot, 'todo', 'feat-T06-sibling.md'),
        '# Feature — T06: Sibling\n\n- **Spec:** `docs/specs/dedupe.md`\n- **Blocked by:** none\n',
      );
      writeFileSync(
        join(ticketsRoot, 'in-progress', 'feat-T05-dedupe.md'),
        '# Feature — T05: Dedupe handoff\n\n- **Spec:** `docs/specs/dedupe.md`\n- **Blocked by:** none\n',
      );
      for (const summary of ['First handoff', 'Second handoff']) {
        const res = await fetch(`${handle.url}/api/handoff`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'feat-T05-dedupe', commit: 'abc1234', summary }),
        });
        assert.equal(res.status, 200);
      }
      const fin = await fetch(`${handle.url}/api/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T05-dedupe', archive: false }),
      });
      assert.equal(fin.status, 200);

      // Wait queue should have been cleared by finalize (no stale handoff returned)
      const waitAfterFinalize = await fetch(`${handle.url}/api/wait-handoff?timeout=0.05`);
      assert.equal(waitAfterFinalize.status, 204);

      // Re-merging or re-handing off an already-merged ticket returns 409 with clear message
      const reMerge = await fetch(`${handle.url}/api/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T05-dedupe', archive: false }),
      });
      assert.equal(reMerge.status, 409);
      assert.match(((await reMerge.json()) as { error: string }).error, /already merged/i);

      const reHandoff = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'feat-T05-dedupe', commit: 'abc1234' }),
      });
      assert.equal(reHandoff.status, 409);
      assert.match(((await reHandoff.json()) as { error: string }).error, /already merged/i);

      const mergedReview = (await (
        await fetch(`${handle.url}/api/review?id=feat-T05-dedupe`)
      ).json()) as { exists: boolean; mergeError?: string };
      assert.equal(mergedReview.exists, false);
      assert.match(mergedReview.mergeError ?? '', /already merged/i);
    } finally {
      await handle.close();
    }
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('HandoffBus broadcasts to all waiters with seq cursor, and merge supports refill + archiveOnMerge=false', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-srv-bus-'));
  let convSeq = 0;
  const updateCalls: Record<string, unknown>[] = [];
  const mockAg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if ((req.url ?? '').endsWith('/CreateConversation')) {
        res.end(JSON.stringify({ conversation: { id: `conv-${++convSeq}` } }));
      } else if ((req.url ?? '').endsWith('/UpdateConversation')) {
        updateCalls.push(body);
        res.end(JSON.stringify({ id: body['conversationId'] }));
      } else {
        res.end(JSON.stringify({ state: { runState: 'RUN_STATE_RUNNING' } }));
      }
    });
  });
  await new Promise<void>((resolvePromise) =>
    mockAg.listen(0, '127.0.0.1', () => resolvePromise()),
  );

  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    const ticketsRoot = join(repoDir, 'docs', 'tickets');
    for (const dir of ['backlog', 'todo', 'in-progress', 'done']) {
      mkdirSync(join(ticketsRoot, dir), { recursive: true });
    }
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# Bus\n');
    writeFileSync(
      join(repoDir, 'agy-tickets.json'),
      JSON.stringify({ archiveOnMerge: false, autoRefill: false }),
    );
    execFileSync('git', ['add', 'README.md', 'agy-tickets.json'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, stdio: 'ignore' });

    writeFileSync(
      join(ticketsRoot, 'todo', 'bus-T01-first.md'),
      '# Bus — T01: First\n\n- **Spec:** `docs/specs/bus.md`\n- **Blocked by:** none\n- **Scope:** `a.txt`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'bus-T02-next.md'),
      '# Bus — T02: Next\n\n- **Spec:** `docs/specs/bus.md`\n- **Blocked by:** `bus-T01-first`\n- **Scope:** `b.txt`\n',
    );

    const addr = mockAg.address();
    assert.ok(addr && typeof addr === 'object');
    const handle = await startDashboardServer({
      ticketsRoot,
      repoRoot: repoDir,
      worktreeRoot: worktreesDir,
      port: 0,
      autoSpawn: false,
      antigravity: {
        lsAddress: `127.0.0.1:${addr.port}`,
        csrfToken: 'tok',
        projectId: 'proj',
      },
    });
    try {
      const spawnRes = await fetch(`${handle.url}/api/spawn`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'bus-T01-first' }),
      });
      assert.equal(spawnRes.status, 200);

      // Commit work inside worktree so merge succeeds
      const wtPath = join(worktreesDir, 'bus-T01-first');
      writeFileSync(join(wtPath, 'a.txt'), 'done\n');
      execFileSync('git', ['add', 'a.txt'], { cwd: wtPath, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'feat: add a'], { cwd: wtPath, stdio: 'ignore' });

      // 1. Two concurrent waiters both receive the same handoff broadcast with matching seq
      const w1 = fetch(`${handle.url}/api/wait-handoff?timeout=2`);
      const w2 = fetch(`${handle.url}/api/wait-handoff?timeout=2`);
      await new Promise((r) => setTimeout(r, 40));
      const hoRes = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'bus-T01-first', commit: 'HEAD', summary: 'Ready' }),
      });
      assert.equal(hoRes.status, 200);
      const [r1, r2] = await Promise.all([w1, w2]);
      const [ev1, ev2] = (await Promise.all([r1.json(), r2.json()])) as [
        HandoffEvent,
        HandoffEvent,
      ];
      assert.equal(ev1.ticketId, 'bus-T01-first');
      assert.equal(ev2.ticketId, 'bus-T01-first');
      assert.ok(typeof ev1.seq === 'number' && ev1.seq > 0);
      assert.equal(ev1.seq, ev2.seq);

      // Polling with ?since=<seq> ignores already-seen events
      const afterCursor = await fetch(
        `${handle.url}/api/wait-handoff?timeout=0.05&since=${ev1.seq}`,
      );
      assert.equal(afterCursor.status, 204);

      // 2. Merge with refill=true wakes a live waiter with reason=merged, unpins without archiving, and spawns T02
      const mergeWaiter = fetch(`${handle.url}/api/wait-handoff?timeout=2`);
      await new Promise((r) => setTimeout(r, 40));
      const mergeRes = await fetch(`${handle.url}/api/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'bus-T01-first', refill: true }),
      });
      assert.equal(mergeRes.status, 200);
      const mergeJson = (await mergeRes.json()) as {
        merged: { ok: boolean; commit?: string };
        refilled?: { ticketId: string }[];
      };
      assert.equal(mergeJson.merged.ok, true);
      assert.deepEqual(
        mergeJson.refilled?.map((r) => r.ticketId),
        ['bus-T02-next'],
      );

      const mergedEvent = (await (await mergeWaiter).json()) as HandoffEvent;
      assert.equal(mergedEvent.ticketId, 'bus-T01-first');
      assert.equal(mergedEvent.reason, 'merged');

      // Notify-only merged event did NOT pollute offline queue or ?since=<seq> history
      const postMergeWait = await fetch(`${handle.url}/api/wait-handoff?timeout=0.05`);
      assert.equal(postMergeWait.status, 204);
      const postMergeCursorWait = await fetch(
        `${handle.url}/api/wait-handoff?timeout=0.05&since=${ev1.seq}`,
      );
      assert.equal(postMergeCursorWait.status, 204);

      // archiveOnMerge: false -> unpinned (pinned: false), never archived (archived: true)
      const conv1Updates = updateCalls.filter((u) => u['conversationId'] === 'conv-1');
      assert.equal(
        conv1Updates.some(
          (u) => (u['annotations'] as Record<string, unknown> | undefined)?.['archived'] === true,
        ),
        false,
      );
      assert.equal(
        conv1Updates.some(
          (u) => (u['annotations'] as Record<string, unknown> | undefined)?.['pinned'] === false,
        ),
        true,
      );

      // 3. Aborting bus-T02-next with archiveOnMerge=false unpins conv-2 without archiving
      const abortRes = await fetch(`${handle.url}/api/abort`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'bus-T02-next' }),
      });
      assert.equal(abortRes.status, 200);
      const conv2Updates = updateCalls.filter((u) => u['conversationId'] === 'conv-2');
      assert.equal(
        conv2Updates.some(
          (u) => (u['annotations'] as Record<string, unknown> | undefined)?.['archived'] === true,
        ),
        false,
      );
      assert.equal(
        conv2Updates.some(
          (u) => (u['annotations'] as Record<string, unknown> | undefined)?.['pinned'] === false,
        ),
        true,
      );

      // 4. Concurrent merges serialize cleanly without git index.lock conflicts
      writeFileSync(
        join(ticketsRoot, 'todo', 'par-T01-one.md'),
        '# Par — T01: One\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `p1.txt`\n',
      );
      writeFileSync(
        join(ticketsRoot, 'todo', 'par-T02-two.md'),
        '# Par — T02: Two\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `p2.txt`\n',
      );
      for (const [tid, file] of [
        ['par-T01-one', 'p1.txt'],
        ['par-T02-two', 'p2.txt'],
      ] as const) {
        const sr = await fetch(`${handle.url}/api/spawn`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: tid }),
        });
        assert.equal(sr.status, 200);
        const pwt = join(worktreesDir, tid);
        writeFileSync(join(pwt, file), `${tid}\n`);
        execFileSync('git', ['add', file], { cwd: pwt, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', `feat: add ${file}`], { cwd: pwt, stdio: 'ignore' });
      }
      const [m1, m2] = await Promise.all([
        fetch(`${handle.url}/api/merge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'par-T01-one' }),
        }),
        fetch(`${handle.url}/api/merge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'par-T02-two' }),
        }),
      ]);
      assert.equal(m1.status, 200);
      assert.equal(m2.status, 200);
      assert.equal(existsSync(join(repoDir, 'p1.txt')), true);
      assert.equal(existsSync(join(repoDir, 'p2.txt')), true);

      // DNS rebinding guard blocks non-loopback and cross-port Host headers on GET endpoints
      const sendRawGet = (path: string, hostHeader: string): Promise<number> =>
        new Promise((resolvePromise, rejectPromise) => {
          const req = httpRequest(
            {
              host: '127.0.0.1',
              port: handle.port,
              path,
              method: 'GET',
              headers: { Host: hostHeader },
            },
            (res) => {
              res.resume();
              res.on('end', () => resolvePromise(res.statusCode ?? 0));
            },
          );
          req.on('error', rejectPromise);
          req.end();
        });
      assert.equal(await sendRawGet('/api/tickets', `attacker.example:${handle.port}`), 403);
      assert.equal(await sendRawGet('/', `attacker.example:${handle.port}`), 403);
      assert.equal(await sendRawGet('/api/tickets', '127.0.0.1:9999'), 403);
      assert.equal(await sendRawGet('/api/tickets', `localhost:${handle.port}`), 200);
    } finally {
      await handle.close();
    }
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
