import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { loadProjectConfig } from '../src/config.ts';
import { scopesOverlap, updateTicketEditableFields } from '../src/markdown.ts';
import { handleMcpRequest } from '../src/mcp.ts';
import { spawnTicketAgent, startDashboardServer } from '../src/server.ts';
import { TicketStore } from '../src/store.ts';
import type { DashboardSnapshot, MetricsSummary, WorktreeReview } from '../src/types.ts';
import { ensureTicketWorktree, inspectTicketWorktree } from '../src/worktree.ts';

const execFileAsync = promisify(execFile);

void test('scopesOverlap and updateTicketEditableFields handle paths, globs, and markdown', () => {
  assert.equal(scopesOverlap(['src/app/board.ts'], ['./src/app/board.ts']), true);
  assert.equal(scopesOverlap(['src/app/*'], ['src/app/menu.ts']), true);
  assert.equal(scopesOverlap(['src/app'], ['src/app/sub/file.ts']), true);
  assert.equal(scopesOverlap(['src/app/a.ts'], ['src/app/b.ts']), false);

  const tmp = mkdtempSync(join(tmpdir(), 'agy-md-'));
  try {
    const file = join(tmp, 'feat-T01-edit.md');
    writeFileSync(
      file,
      [
        '# Epic — T01: Old title',
        '',
        '- **Spec:** none',
        '- **Blocked by:** none',
        '- **Scope:** `src/a.ts`',
        '',
        '## Acceptance Criteria',
        '- Old item',
        '',
      ].join('\n'),
    );
    updateTicketEditableFields(file, {
      title: 'New title',
      model: 'gemini-4-neon-high',
      scope: ['src/a.ts', 'src/b.ts'],
      blockedBy: ['feat-T00-init'],
      criteria: ['First check', 'Second check'],
    });
    const store = new TicketStore(tmp);
    // Move into folder to parse
    mkdirSync(join(tmp, 'todo'), { recursive: true });
    writeFileSync(join(tmp, 'todo', 'feat-T01-edit.md'), readFileSync(file, 'utf8'));
    const parsed = store.scan().tickets.find((t) => t.id === 'feat-T01-edit');
    assert.equal(parsed?.title, 'New title');
    assert.equal(parsed?.model, 'gemini-4-neon-high');
    assert.deepEqual(parsed?.scope, ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(parsed?.blockedBy, ['feat-T00-init']);
    assert.deepEqual(parsed?.criteria, ['First check', 'Second check']);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('worktree review, dirty handoff guard, merge, spawn-wave, quota fallback, metrics, MCP, and CLI', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-feat-'));
  let quotaFailuresLeft = 1;
  const spawnedModels: string[] = [];
  const mockAg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      if ((req.url ?? '').endsWith('/CreateConversation')) {
        const model = typeof body['model'] === 'string' ? body['model'] : '';
        spawnedModels.push(model);
        if (quotaFailuresLeft > 0) {
          quotaFailuresLeft--;
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end('RESOURCE_EXHAUSTED: quota exceeded');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ conversation: { id: `conv-${spawnedModels.length}` } }));
      } else if ((req.url ?? '').endsWith('/GetConversation')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            state: { runState: 'RUN_STATE_IDLE', updateTime: '2026-01-01T00:00:00Z' },
          }),
        );
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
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
      join(ticketsRoot, 'todo', 'wave-T01-alpha.md'),
      '# Wave — T01: Alpha\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/alpha.ts`\n- **Model:** `gemini-4-neon-high`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'wave-T02-conflict.md'),
      '# Wave — T02: Conflict\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/alpha.ts`\n',
    );
    writeFileSync(
      join(ticketsRoot, 'todo', 'wave-T03-beta.md'),
      '# Wave — T03: Beta\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/beta.ts`\n',
    );

    const agAddr = mockAg.address();
    assert.ok(typeof agAddr === 'object' && agAddr);
    const config = loadProjectConfig({
      cwd: repoDir,
      explicitRoot: ticketsRoot,
      worktreeDir: worktreesDir,
    });
    config.maxConcurrency = 2;
    config.fallbackModels = ['gemini-4-hydrogen-medium'];

    const handle = await startDashboardServer({
      config,
      port: 0,
      autoSpawn: true,
      agentPollIntervalMs: 0,
      antigravity: {
        lsAddress: `127.0.0.1:${agAddr.port}`,
        csrfToken: 'csrf',
        projectId: 'proj',
      },
    });

    try {
      // Spawn wave: picks T01 (triggers quota fallback to gemini-4-hydrogen-medium) and T03, skips conflicting T02
      const waveRes = await fetch(`${handle.url}/api/spawn-wave`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(waveRes.status, 200);
      const waveData = (await waveRes.json()) as DashboardSnapshot & {
        spawned: { ok: boolean; ticketId: string; model?: string }[];
        skipped: { ticketId: string; reason: string; detail?: string }[];
      };
      assert.deepEqual(
        waveData.spawned.map((s) => s.ticketId),
        ['wave-T01-alpha', 'wave-T03-beta'],
      );
      assert.deepEqual(waveData.skipped, [
        {
          ticketId: 'wave-T02-conflict',
          reason: 'conflict',
          detail: 'scope overlaps wave-T01-alpha',
        },
      ]);
      assert.deepEqual(spawnedModels, [
        'gemini-4-neon-high',
        'gemini-4-hydrogen-medium',
        'gemini-4-hydrogen-medium',
      ]);
      const conflictCard = waveData.tickets.find((t) => t.id === 'wave-T02-conflict');
      assert.deepEqual(conflictCard?.conflictsWith, ['T01']);

      // Direct exported spawner calls resolve credentials from the environment when no override is passed.
      writeFileSync(
        join(ticketsRoot, 'todo', 'direct-T01-env.md'),
        '# Direct — T01: Environment fallback\n\n- **Spec:** none\n- **Blocked by:** none\n',
      );
      const originalLs = process.env['ANTIGRAVITY_LS_ADDRESS'];
      const originalCsrf = process.env['ANTIGRAVITY_CSRF_TOKEN'];
      const originalProject = process.env['ANTIGRAVITY_PROJECT_ID'];
      process.env['ANTIGRAVITY_LS_ADDRESS'] = `127.0.0.1:${agAddr.port}`;
      process.env['ANTIGRAVITY_CSRF_TOKEN'] = 'csrf';
      process.env['ANTIGRAVITY_PROJECT_ID'] = 'proj';
      try {
        const direct = await spawnTicketAgent({
          config,
          store: new TicketStore(config.ticketsRoot, config.projectName),
          ticketId: 'direct-T01-env',
        });
        assert.equal(direct.ok, true);
        assert.equal(direct.conversationId, 'conv-4');
      } finally {
        if (originalLs === undefined) delete process.env['ANTIGRAVITY_LS_ADDRESS'];
        else process.env['ANTIGRAVITY_LS_ADDRESS'] = originalLs;
        if (originalCsrf === undefined) delete process.env['ANTIGRAVITY_CSRF_TOKEN'];
        else process.env['ANTIGRAVITY_CSRF_TOKEN'] = originalCsrf;
        if (originalProject === undefined) delete process.env['ANTIGRAVITY_PROJECT_ID'];
        else process.env['ANTIGRAVITY_PROJECT_ID'] = originalProject;
      }

      // Dirty worktree blocks /api/handoff with HTTP 409 unless force=true or committed
      const wtAlpha = join(worktreesDir, 'wave-T01-alpha');
      writeFileSync(join(wtAlpha, 'alpha.txt'), 'uncommitted\n');
      const dirtyHandoff = await fetch(`${handle.url}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'wave-T01-alpha' }),
      });
      assert.equal(dirtyHandoff.status, 409);
      const dirtyBody = (await dirtyHandoff.json()) as { error: string; review?: WorktreeReview };
      assert.equal(dirtyBody.review?.clean, false);
      assert.deepEqual(dirtyBody.review?.dirtyFiles, ['?? alpha.txt']);

      // Commit in worktree, then review & merge via CLI
      execFileSync('git', ['add', 'alpha.txt'], { cwd: wtAlpha, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'feat: add alpha'], { cwd: wtAlpha, stdio: 'ignore' });
      const review = await inspectTicketWorktree(config, 'wave-T01-alpha');
      assert.equal(review.clean, true);
      assert.equal(review.aheadCount, 1);
      assert.equal(review.mergeable, true);

      const repoCwd = resolve(import.meta.dirname, '..');
      const { stdout: reviewOut } = await execFileAsync(
        'node',
        ['src/cli.ts', '--review', 'wave-T01-alpha', '--port', String(handle.port)],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(reviewOut, /REVIEW wave-T01-alpha clean=true ahead=1 mergeable=true/);

      const { stdout: mergeOut } = await execFileAsync(
        'node',
        ['src/cli.ts', '--merge', 'wave-T01-alpha', '--port', String(handle.port)],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(mergeOut, /MERGED wave-T01-alpha/);
      assert.equal(existsSync(join(repoDir, 'alpha.txt')), true);
      assert.equal(existsSync(wtAlpha), false);

      // Metrics endpoint + CLI --metrics + --doctor
      const metricsRes = await fetch(`${handle.url}/api/metrics`);
      const metrics = (await metricsRes.json()) as MetricsSummary;
      assert.ok(metrics.totalEvents >= 3);

      const { stdout: doctorOut } = await execFileAsync(
        'node',
        ['src/cli.ts', '--doctor', '--port', String(handle.port)],
        { cwd: repoCwd, encoding: 'utf8' },
      );
      assert.match(doctorOut, /mergeTree=true/);
      assert.match(doctorOut, /serverRunning=true/);

      // MCP initialize, tools/list, and tools/call
      const mcpInit = await handleMcpRequest(
        { jsonrpc: '2.0', id: 1, method: 'initialize' },
        { config, port: handle.port },
      );
      assert.ok(mcpInit);
      assert.equal(
        (mcpInit['result'] as { protocolVersion: string }).protocolVersion,
        '2024-11-05',
      );
      const mcpTools = await handleMcpRequest(
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { config, port: handle.port },
      );
      assert.ok(mcpTools);
      assert.equal((mcpTools['result'] as { tools: unknown[] }).tools.length, 11);
      const mcpList = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'list_tickets', arguments: {} },
        },
        { config, port: handle.port },
      );
      assert.ok(mcpList);
      assert.equal((mcpList['result'] as { isError?: boolean }).isError, undefined);

      // Multi-waiter broadcast: two concurrent /api/wait-handoff listeners both wake on abort
      const wait1 = fetch(`${handle.url}/api/wait-handoff?timeout=3`).then((r) => r.json());
      const wait2 = fetch(`${handle.url}/api/wait-handoff?timeout=3`).then((r) => r.json());
      await new Promise((r) => setTimeout(r, 30));

      // Cleanup wave-T03-beta worktree before tmp removal
      await ensureTicketWorktree(config, 'wave-T03-beta');
      const wtReview = (await (
        await fetch(`${handle.url}/api/review?id=wave-T03-beta`)
      ).json()) as WorktreeReview;
      assert.equal(wtReview.exists, true);

      // Repo-scoped server discovery resolves running daemon without --port
      const { stdout: autoStatusOut } = await execFileAsync(
        'node',
        [join(repoCwd, 'src', 'cli.ts'), '--status'],
        { cwd: repoDir, encoding: 'utf8' },
      );
      assert.match(autoStatusOut, new RegExp(`RUNNING url=http://127\\.0\\.0\\.1:${handle.port}`));

      // MCP send_followup delivers a message to an active worker conversation
      const mcpFollowup = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'send_followup',
            arguments: { id: 'wave-T03-beta', message: 'Please run npm test before handoff.' },
          },
        },
        { config, port: handle.port },
      );
      assert.ok(mcpFollowup);
      assert.equal((mcpFollowup['result'] as { isError?: boolean }).isError, undefined);

      // CLI --abort archives conversation, removes worktree/branch, clears runtime state, and returns ticket to todo
      const { stdout: abortOut } = await execFileAsync(
        'node',
        [join(repoCwd, 'src', 'cli.ts'), '--abort', 'wave-T03-beta', '--port', String(handle.port)],
        { cwd: repoDir, encoding: 'utf8' },
      );
      assert.match(abortOut, /ABORTED wave-T03-beta worktreeRemoved=true branchRemoved=true/);
      assert.equal(existsSync(join(worktreesDir, 'wave-T03-beta')), false);
      assert.equal(existsSync(join(ticketsRoot, 'todo', 'wave-T03-beta.md')), true);

      const [evt1, evt2] = (await Promise.all([wait1, wait2])) as {
        ticketId: string;
        reason: string;
        seq?: number;
      }[];
      assert.equal(evt1?.ticketId, 'wave-T03-beta');
      assert.equal(evt1?.reason, 'aborted');
      assert.equal(evt2?.ticketId, 'wave-T03-beta');
      assert.equal(evt2?.reason, 'aborted');
      assert.equal(evt1?.seq, evt2?.seq);

      const { stdout: logsOut } = await execFileAsync(
        'node',
        [join(repoCwd, 'src', 'cli.ts'), '--logs', '--tail', '5', '--port', String(handle.port)],
        { cwd: repoDir, encoding: 'utf8' },
      );
      assert.match(logsOut, /ticket\.abort/);
    } finally {
      await handle.close();
    }
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});
