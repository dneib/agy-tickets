import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadProjectConfig } from '../src/config.ts';
import type { DashboardHandle } from '../src/http/http.types.ts';
import { startDashboardServer } from '../src/server.ts';
import type { AntigravityConfig, ProjectConfig } from '../src/types.ts';

export interface MockConversation {
  id: string;
  title: string;
  model: string;
  tags: string[];
  prompt: string;
  runState: 'RUN_STATE_RUNNING' | 'RUN_STATE_IDLE';
  updateTime: string;
  archived: boolean;
  followups: string[];
}

export interface MockAntigravityBackend {
  config: AntigravityConfig;
  conversations: Map<string, MockConversation>;
  createAttempts: { title: string; model: string; tags: string[]; prompt: string }[];
  queueQuotaErrors: (count: number) => void;
  setRunState: (
    conversationId: string,
    state: 'RUN_STATE_RUNNING' | 'RUN_STATE_IDLE',
    updateTime?: string,
  ) => void;
  close: () => Promise<void>;
}

export async function startMockAntigravity(): Promise<MockAntigravityBackend> {
  const conversations = new Map<string, MockConversation>();
  const createAttempts: { title: string; model: string; tags: string[]; prompt: string }[] = [];
  let quotaFailuresLeft = 0;
  let seq = 0;

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const path = req.url ?? '';

      if (path.endsWith('/CreateConversation')) {
        const title = typeof body['title'] === 'string' ? body['title'] : '';
        const model = typeof body['model'] === 'string' ? body['model'] : '';
        const tags = Array.isArray(body['tags'])
          ? body['tags'].filter((t): t is string => typeof t === 'string')
          : [];
        const promptArr = Array.isArray(body['prompt'])
          ? (body['prompt'] as { text?: string }[])
          : [];
        const prompt = typeof promptArr[0]?.text === 'string' ? promptArr[0].text : '';
        createAttempts.push({ title, model, tags, prompt });
        if (quotaFailuresLeft > 0) {
          quotaFailuresLeft--;
          res.writeHead(429, { 'Content-Type': 'application/json' });
          res.end('RESOURCE_EXHAUSTED: quota exceeded');
          return;
        }
        const id = `mock-conv-${String(++seq)}`;
        conversations.set(id, {
          id,
          title,
          model,
          tags,
          prompt,
          runState: 'RUN_STATE_RUNNING',
          updateTime: new Date().toISOString(),
          archived: false,
          followups: [],
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ conversation: { id } }));
        return;
      }

      if (path.endsWith('/GetConversation')) {
        const id = typeof body['conversationId'] === 'string' ? body['conversationId'] : '';
        const conv = conversations.get(id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            state: {
              runState: conv?.runState ?? 'RUN_STATE_IDLE',
              updateTime: conv?.updateTime ?? new Date().toISOString(),
            },
          }),
        );
        return;
      }

      if (path.endsWith('/SendMessage')) {
        const id = typeof body['conversationId'] === 'string' ? body['conversationId'] : '';
        const conv = conversations.get(id);
        const promptArr = Array.isArray(body['prompt'])
          ? (body['prompt'] as { text?: string }[])
          : [];
        if (conv && typeof promptArr[0]?.text === 'string') {
          conv.followups.push(promptArr[0].text);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (path.endsWith('/UpdateConversation')) {
        const id = typeof body['conversationId'] === 'string' ? body['conversationId'] : '';
        const conv = conversations.get(id);
        const annotations = body['annotations'] as { archived?: boolean } | undefined;
        if (conv && annotations?.archived) conv.archived = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id, annotations: { archived: conv?.archived ?? false } }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(typeof addr === 'object' && addr);

  return {
    config: {
      lsAddress: `127.0.0.1:${String(addr.port)}`,
      csrfToken: 'e2e-csrf-token',
      projectId: 'e2e-project',
      model: 'gemini-4-hydrogen-medium',
    },
    conversations,
    createAttempts,
    queueQuotaErrors(count) {
      quotaFailuresLeft += count;
    },
    setRunState(conversationId, state, updateTime) {
      const conv = conversations.get(conversationId);
      if (!conv) return;
      conv.runState = state;
      if (updateTime !== undefined) conv.updateTime = updateTime;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface E2eWorkspace {
  tmpDir: string;
  repoRoot: string;
  ticketsRoot: string;
  specsRoot: string;
  worktreesDir: string;
  config: ProjectConfig;
  mockAg: MockAntigravityBackend;
  dashboard: DashboardHandle;
  writeTicket: (
    status: 'backlog' | 'todo' | 'in-progress' | 'done',
    id: string,
    content: string,
  ) => void;
  writeSpec: (slug: string, content: string) => void;
  commitInWorktree: (ticketId: string, filename: string, content?: string) => string;
  assertBranchAncestor: (ancestorBranch: string, descendantBranch: string) => void;
  cleanup: () => Promise<void>;
}

export async function createE2eWorkspace(
  options: {
    autoSpawn?: boolean;
    offline?: boolean;
    maxConcurrency?: number;
    agentPollIntervalMs?: number;
    hostConfig?: Record<string, unknown>;
  } = {},
): Promise<E2eWorkspace> {
  const tmpDir = mkdtempSync(join(tmpdir(), 'agy-e2e-'));
  const repoRoot = join(tmpDir, 'repo');
  const ticketsRoot = join(repoRoot, 'docs', 'tickets');
  const specsRoot = join(repoRoot, 'docs', 'specs');
  const worktreesDir = join(tmpDir, 'worktrees');

  mkdirSync(specsRoot, { recursive: true });
  for (const status of ['backlog', 'todo', 'in-progress', 'done']) {
    mkdirSync(join(ticketsRoot, status), { recursive: true });
  }

  execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'e2e@example.com'], {
    cwd: repoRoot,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.name', 'E2E Tester'], { cwd: repoRoot, stdio: 'ignore' });
  writeFileSync(join(repoRoot, 'README.md'), '# E2E Repo\n');
  execFileSync('git', ['add', 'README.md'], { cwd: repoRoot, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'chore: initial'], { cwd: repoRoot, stdio: 'ignore' });

  if (options.hostConfig) {
    writeFileSync(
      join(repoRoot, 'agy-tickets.json'),
      `${JSON.stringify(options.hostConfig, null, 2)}\n`,
      'utf8',
    );
    execFileSync('git', ['add', 'agy-tickets.json'], { cwd: repoRoot, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'chore: add agy-tickets.json'], {
      cwd: repoRoot,
      stdio: 'ignore',
    });
  }

  const mockAg = await startMockAntigravity();
  const config = loadProjectConfig({
    cwd: repoRoot,
    explicitRoot: ticketsRoot,
    worktreeDir: worktreesDir,
  });
  if (options.maxConcurrency !== undefined) {
    config.maxConcurrency = options.maxConcurrency;
  }

  const dashboard = await startDashboardServer({
    config,
    port: 0,
    autoSpawn: options.autoSpawn ?? false,
    agentPollIntervalMs: options.agentPollIntervalMs ?? 0,
    antigravity: options.offline ? null : mockAg.config,
  });

  return {
    tmpDir,
    repoRoot,
    ticketsRoot,
    specsRoot,
    worktreesDir,
    config,
    mockAg,
    dashboard,
    writeTicket(status, id, content) {
      writeFileSync(join(ticketsRoot, status, `${id}.md`), content, 'utf8');
    },
    writeSpec(slug, content) {
      writeFileSync(join(specsRoot, `${slug}.md`), content, 'utf8');
    },
    commitInWorktree(ticketId, filename, content = `${ticketId}\n`) {
      const wt = join(worktreesDir, ticketId);
      writeFileSync(join(wt, filename), content, 'utf8');
      execFileSync('git', ['add', filename], { cwd: wt, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', `feat: ${ticketId}`], { cwd: wt, stdio: 'ignore' });
      return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: wt,
        encoding: 'utf8',
      }).trim();
    },
    assertBranchAncestor(ancestorBranch, descendantBranch) {
      execFileSync('git', ['merge-base', '--is-ancestor', ancestorBranch, descendantBranch], {
        cwd: repoRoot,
        stdio: 'ignore',
      });
    },
    async cleanup() {
      await dashboard.close();
      await mockAg.close();
      rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}
