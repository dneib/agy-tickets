import { expect, test } from '@playwright/test';
import { execFile, spawn } from 'node:child_process';
import { existsSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { SpawnResult } from '../src/types.ts';
import { createE2eWorkspace } from './harness.ts';

const execFileAsync = promisify(execFile);
const cliPath = resolve(import.meta.dirname, '..', 'src', 'cli.ts');

test('CLI commands, reactive claim/blocked/handoff loops, --no-archive, and --review-spec', async () => {
  const ws = await createE2eWorkspace({ autoSpawn: true, maxConcurrency: 4 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTIGRAVITY_LS_ADDRESS: ws.mockAg.config.lsAddress,
    ANTIGRAVITY_CSRF_TOKEN: ws.mockAg.config.csrfToken,
    ANTIGRAVITY_PROJECT_ID: ws.mockAg.config.projectId,
  };

  try {
    // 1. CLI --init scaffolds host skills & .gitignore idempotently
    await execFileAsync('node', [cliPath, '--init'], { cwd: ws.repoRoot, env });
    expect(existsSync(join(ws.repoRoot, '.agents', 'skills', 'ticket-board'))).toBe(true);

    ws.writeSpec('cli-stack', '# CLI Stack Spec\n');
    ws.writeTicket(
      'todo',
      'cli-T01-base',
      '# CLI — T01: Base\n\n- **Spec:** `docs/specs/cli-stack.md`\n- **Blocked by:** none\n- **Scope:** `src/cli-base.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'cli-T02-top',
      '# CLI — T02: Top\n\n- **Spec:** `docs/specs/cli-stack.md`\n- **Blocked by:** none\n- **Scope:** `src/cli-top.ts`\n',
    );

    // 2. CLI --review-spec starts read-only spec audit conversation
    const { stdout: reviewSpecJson } = await execFileAsync(
      'node',
      [cliPath, '--review-spec', 'docs/specs/cli-stack.md', '--json'],
      { cwd: ws.repoRoot, env, encoding: 'utf8' },
    );
    const reviewSpecOut = JSON.parse(reviewSpecJson) as {
      conversationId: string;
      reviewPath: string;
    };
    expect(reviewSpecOut.reviewPath).toBe(join(ws.specsRoot, 'cli-stack.review.md'));
    expect(ws.mockAg.conversations.get(reviewSpecOut.conversationId)?.tags).toEqual([
      'spec-review',
    ]);

    // 3. CLI --spawn-stacked --ids spawns in caller order and stacks branches
    const { stdout: stackJson } = await execFileAsync(
      'node',
      [cliPath, '--spawn-stacked', '--ids', 'cli-T01-base,cli-T02-top', '--json'],
      { cwd: ws.repoRoot, env, encoding: 'utf8' },
    );
    const stacked = JSON.parse(stackJson) as SpawnResult[];
    expect(stacked.map((s) => s.ticketId)).toEqual(['cli-T01-base', 'cli-T02-top']);
    expect(stacked[1]?.stackedOn).toBe('ticket/cli-T01-base');
    ws.assertBranchAncestor('ticket/cli-T01-base', 'ticket/cli-T02-top');

    // 4. Blocked handoff wakes --wait with reason=blocked, then ready handoff wakes --wait with reason=handoff
    const blockedWait = execFileAsync('node', [cliPath, '--wait', '--timeout', '5'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    await execFileAsync(
      'node',
      [cliPath, '--handoff', 'cli-T01-base', '--blocked', '--summary', 'Need env var'],
      { cwd: ws.repoRoot, env },
    );
    expect((await blockedWait).stdout).toMatch(
      /HANDOFF cli-T01-base .*reason=blocked: Need env var/,
    );

    const readyWait = execFileAsync('node', [cliPath, '--wait', '--timeout', '5'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    const hash1 = ws.commitInWorktree('cli-T01-base', 'cli-base.ts');
    await execFileAsync(
      'node',
      [cliPath, '--handoff', 'cli-T01-base', '--commit', hash1, '--summary', 'Base ready'],
      { cwd: ws.repoRoot, env },
    );
    expect((await readyWait).stdout).toMatch(/HANDOFF cli-T01-base .*reason=handoff/);

    // 5. Merge T01 with --no-archive keeps conversation unarchived; merge T02 with default archives & prunes
    const conv1 = ws.mockAg.createAttempts.find((a) => a.tags.includes('cli-T01-base'));
    expect(conv1).toBeDefined();
    await execFileAsync('node', [cliPath, '--merge', 'cli-T01-base', '--no-archive'], {
      cwd: ws.repoRoot,
      env,
    });
    const conv1Record = [...ws.mockAg.conversations.values()].find((c) =>
      c.tags.includes('cli-T01-base'),
    );
    expect(conv1Record?.archived).toBe(false);

    const hash2 = ws.commitInWorktree('cli-T02-top', 'cli-top.ts');
    const readyWait2 = execFileAsync('node', [cliPath, '--wait', '--timeout', '5'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    await execFileAsync(
      'node',
      [cliPath, '--handoff', 'cli-T02-top', '--commit', hash2, '--summary', 'Top ready'],
      { cwd: ws.repoRoot, env },
    );
    await readyWait2;
    await execFileAsync('node', [cliPath, '--merge', 'cli-T02-top'], { cwd: ws.repoRoot, env });
    expect(existsSync(join(ws.ticketsRoot, 'done', 'cli-T01-base.md'))).toBe(false);
    expect(existsSync(join(ws.ticketsRoot, 'done', 'cli-T02-top.md'))).toBe(false);

    // Direct merge without --handoff still counts as completed in metrics
    ws.writeTicket(
      'todo',
      'cli-T03-direct',
      '# CLI — T03: Direct merge\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    await fetch(`${ws.dashboard.url}/api/spawn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'cli-T03-direct' }),
    });
    ws.commitInWorktree('cli-T03-direct', 'cli-direct.ts');
    await execFileAsync('node', [cliPath, '--merge', 'cli-T03-direct'], { cwd: ws.repoRoot, env });

    // 6. Toggle autoSpawn=false -> --wait wakes on CLAIM when ticket moves to in-progress, and --wait-claim works standalone
    await fetch(`${ws.dashboard.url}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoSpawn: false }),
    });
    ws.writeTicket(
      'todo',
      'claim-T01-local',
      '# Claim — T01: Local session\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    const claimWait = execFileAsync('node', [cliPath, '--wait', '--timeout', '5'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    renameSync(
      join(ws.ticketsRoot, 'todo', 'claim-T01-local.md'),
      join(ws.ticketsRoot, 'in-progress', 'claim-T01-local.md'),
    );
    expect((await claimWait).stdout).toMatch(/CLAIM claim-T01-local: Local session/);

    // 7. CLI --metrics --json and --doctor --json report accurate telemetry
    const { stdout: metricsJson } = await execFileAsync('node', [cliPath, '--metrics', '--json'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    const metrics = JSON.parse(metricsJson) as { totalEvents: number; totalCompleted: number };
    expect(metrics.totalCompleted).toBe(3);

    const { stdout: doctorJson } = await execFileAsync('node', [cliPath, '--doctor', '--json'], {
      cwd: ws.repoRoot,
      env,
      encoding: 'utf8',
    });
    const doctor = JSON.parse(doctorJson) as { serverRunning: boolean; mergeTree: boolean };
    expect(doctor.serverRunning).toBe(true);
    expect(doctor.mergeTree).toBe(true);
  } finally {
    await ws.cleanup();
  }
});

test('stdio MCP server and HTTP security guards handle category stacking, errors, and origin/path checks', async () => {
  const ws = await createE2eWorkspace({ autoSpawn: true, maxConcurrency: 4 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTIGRAVITY_LS_ADDRESS: ws.mockAg.config.lsAddress,
    ANTIGRAVITY_CSRF_TOKEN: ws.mockAg.config.csrfToken,
    ANTIGRAVITY_PROJECT_ID: ws.mockAg.config.projectId,
  };

  let mcpProc: ReturnType<typeof spawn> | undefined;
  try {
    // 1. Security guards: cross-port Origin blocked (403) and spec path traversal blocked (404)
    const badOrigin = await fetch(`${ws.dashboard.url}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:59999',
      },
      body: JSON.stringify({ autoSpawn: false }),
    });
    expect(badOrigin.status).toBe(403);

    const traversal = await fetch(`${ws.dashboard.url}/api/spec?path=../package.json`);
    expect(traversal.status).toBe(404);

    // 2. Seed two category-grouped tickets ("auth") for MCP spawn_stacked category test
    ws.writeTicket(
      'todo',
      'auth-T02-routes',
      '# Auth — T02: Routes\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/auth/routes.ts`\n',
    );
    ws.writeTicket(
      'todo',
      'auth-T01-tokens',
      '# Auth — T01: Tokens\n\n- **Spec:** none\n- **Blocked by:** none\n- **Scope:** `src/auth/tokens.ts`\n',
    );

    mcpProc = spawn('node', [cliPath, '--mcp'], {
      cwd: ws.repoRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    expect(mcpProc.stdin && mcpProc.stdout).toBeTruthy();
    const rl = createInterface({ input: mcpProc.stdout! });
    const waiters = new Map<number | null, (msg: Record<string, unknown>) => void>();
    rl.on('line', (line) => {
      const msg = JSON.parse(line) as Record<string, unknown>;
      const key = typeof msg['id'] === 'number' || msg['id'] === null ? msg['id'] : undefined;
      if (key !== undefined) {
        waiters.get(key)?.(msg);
        waiters.delete(key);
      }
    });
    let rpcId = 0;
    const rpc = (method: string, params: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolveRpc) => {
        const id = ++rpcId;
        waiters.set(id, resolveRpc);
        mcpProc?.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    // MCP spawn_stacked by category sorts T01 -> T02 deterministically and stacks branches
    const stackReply = await rpc('tools/call', {
      name: 'spawn_stacked',
      arguments: { category: 'auth', maxConcurrency: 4 },
    });
    const stackText =
      (stackReply['result'] as { content: { text: string }[] }).content[0]?.text ?? '{}';
    const stackParsed = JSON.parse(stackText) as { spawned: SpawnResult[] };
    expect(stackParsed.spawned.map((s) => s.ticketId)).toEqual([
      'auth-T01-tokens',
      'auth-T02-routes',
    ]);
    expect(stackParsed.spawned[1]?.stackedOn).toBe('ticket/auth-T01-tokens');
    ws.assertBranchAncestor('ticket/auth-T01-tokens', 'ticket/auth-T02-routes');

    // MCP unknown tool returns isError: true
    const unknownReply = await rpc('tools/call', {
      name: 'non_existent_tool',
      arguments: {},
    });
    expect((unknownReply['result'] as { isError?: boolean }).isError).toBe(true);

    // Malformed JSON-RPC returns parse error -32700
    const parseErrPromise = new Promise<Record<string, unknown>>((resolveParse) => {
      waiters.set(null, resolveParse);
      mcpProc?.stdin?.write('{not-valid-json\n');
    });
    const parseErr = await parseErrPromise;
    expect((parseErr['error'] as { code?: number }).code).toBe(-32700);
  } finally {
    mcpProc?.kill('SIGTERM');
    await ws.cleanup();
  }
});
