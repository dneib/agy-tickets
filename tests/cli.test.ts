import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { initHostProject } from '../src/cli/init.ts';
import { stopRunningServer } from '../src/cli/server.handler.ts';

const execFileAsync = promisify(execFile);
const repoCwd = resolve(import.meta.dirname, '..');

void test('initHostProject links spec-review and preserves a host override', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-init-'));
  try {
    const linkedRepo = join(tmp, 'linked');
    mkdirSync(linkedRepo, { recursive: true });
    initHostProject(
      linkedRepo,
      join(linkedRepo, 'docs', 'tickets'),
      join(linkedRepo, 'docs', 'specs'),
    );
    const linkedSkill = join(linkedRepo, '.agents', 'skills', 'spec-review');
    assert.equal(lstatSync(linkedSkill).isSymbolicLink(), true);

    const overrideRepo = join(tmp, 'override');
    const overrideSkill = join(overrideRepo, '.agents', 'skills', 'spec-review');
    mkdirSync(overrideSkill, { recursive: true });
    writeFileSync(join(overrideSkill, 'SKILL.md'), '# Host override\n');
    initHostProject(
      overrideRepo,
      join(overrideRepo, 'docs', 'tickets'),
      join(overrideRepo, 'docs', 'specs'),
    );
    assert.equal(lstatSync(overrideSkill).isSymbolicLink(), false);
    assert.equal(readFileSync(join(overrideSkill, 'SKILL.md'), 'utf8'), '# Host override\n');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--review-spec fails cleanly when the spec file does not exist', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-missing-'));
  try {
    await assert.rejects(
      execFileAsync('node', ['src/cli.ts', '--review-spec', 'docs/specs/missing.md'], {
        cwd: repoCwd,
        encoding: 'utf8',
        env: { ...process.env, PWD: tmp },
      }),
      (error: unknown) => {
        const err = error as { code?: number; stderr?: string };
        assert.equal(err.code, 1);
        assert.match(err.stderr ?? '', /SPEC_REVIEW_ERROR spec file not found:/);
        return true;
      },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--review-spec derives paths, builds a read-only prompt, and formats JSON/plain output', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-review-'));
  const requests: { body: Record<string, unknown>; url?: string }[] = [];
  const pinRequests: { body: Record<string, unknown>; url?: string }[] = [];
  const mockAg = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      if (req.url === '/product.v1.ConversationService/UpdateConversation') {
        pinRequests.push({ url: req.url, body: parsed });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      requests.push({ url: req.url, body: parsed });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ conversation: { id: `conv-${requests.length}` } }));
    });
  });
  await new Promise<void>((resolvePromise) =>
    mockAg.listen(0, '127.0.0.1', () => resolvePromise()),
  );

  try {
    const repoDir = join(tmp, 'repo');
    mkdirSync(join(repoDir, 'docs', 'specs'), { recursive: true });
    const specPath = join(repoDir, 'docs', 'specs', 'foo.md');
    const reviewPath = join(repoDir, 'docs', 'specs', 'foo.review.md');
    writeFileSync(specPath, '# Foo\n');
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

    const agAddr = mockAg.address();
    assert.ok(typeof agAddr === 'object' && agAddr);
    const env = {
      ...process.env,
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${agAddr.port}`,
      ANTIGRAVITY_CSRF_TOKEN: 'csrf',
      ANTIGRAVITY_PROJECT_ID: 'project',
    };

    const { stdout: plainOut } = await execFileAsync(
      'node',
      [
        join(repoCwd, 'src', 'cli.ts'),
        '--review-spec',
        'docs/specs/foo.md',
        '--model',
        'gemini-test',
      ],
      { cwd: repoDir, encoding: 'utf8', env },
    );
    assert.match(plainOut, /SPEC_REVIEW_SPAWNED conversation=conv-1/);
    assert.match(plainOut, new RegExp(`out=${reviewPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

    const { stdout: jsonOut } = await execFileAsync(
      'node',
      [join(repoCwd, 'src', 'cli.ts'), '--review-spec', 'docs/specs/foo.md', '--json'],
      { cwd: repoDir, encoding: 'utf8', env },
    );
    assert.deepEqual(JSON.parse(jsonOut), {
      conversationId: 'conv-2',
      specPath,
      reviewPath,
    });

    assert.equal(requests.length, 2);
    assert.equal(pinRequests.length, 2);
    assert.deepEqual(pinRequests[0]?.body, {
      conversationId: 'conv-1',
      annotations: { pinned: true, archived: false },
    });
    const request = requests[0];
    assert.ok(request);
    assert.equal(request.url, '/product.v1.ConversationService/CreateConversation');
    assert.equal(request.body['model'], 'gemini-test');
    assert.deepEqual(request.body['tags'], ['spec-review']);
    const prompt = (request.body['prompt'] as { text: string }[])[0]?.text;
    assert.ok(prompt);
    assert.match(prompt, /Follow \.agents\/skills\/spec-review\/SKILL\.md/);
    assert.match(prompt, /read-only/);
    assert.ok(prompt.includes(specPath));
    assert.ok(prompt.includes(reviewPath));
    assert.match(prompt, /Do not edit application code or overwrite the spec/);
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--review-spec reports an exhausted mocked Antigravity quota without a live session', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-quota-'));
  const mockAg = createServer((_req, res) => {
    res.writeHead(429, { 'Content-Type': 'text/plain' });
    res.end('RESOURCE_EXHAUSTED: quota exceeded');
  });
  await new Promise<void>((resolvePromise) =>
    mockAg.listen(0, '127.0.0.1', () => resolvePromise()),
  );

  try {
    const repoDir = join(tmp, 'repo');
    mkdirSync(join(repoDir, 'docs', 'specs'), { recursive: true });
    writeFileSync(join(repoDir, 'docs', 'specs', 'foo.md'), '# Foo\n');
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

    const agAddr = mockAg.address();
    assert.ok(typeof agAddr === 'object' && agAddr);
    await assert.rejects(
      execFileAsync(
        'node',
        [join(repoCwd, 'src', 'cli.ts'), '--review-spec', 'docs/specs/foo.md'],
        {
          cwd: repoDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${agAddr.port}`,
            ANTIGRAVITY_CSRF_TOKEN: 'csrf',
          },
        },
      ),
      (error: unknown) => {
        const err = error as { code?: number; stderr?: string };
        assert.equal(err.code, 1);
        assert.match(
          err.stderr ?? '',
          /SPEC_REVIEW_ERROR CreateConversation HTTP 429: RESOURCE_EXHAUSTED/,
        );
        return true;
      },
    );
  } finally {
    await new Promise<void>((resolvePromise) => mockAg.close(() => resolvePromise()));
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--review-spec reports missing Antigravity credentials without contacting a backend', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-no-credentials-'));
  try {
    const repoDir = join(tmp, 'repo');
    mkdirSync(join(repoDir, 'docs', 'specs'), { recursive: true });
    writeFileSync(join(repoDir, 'docs', 'specs', 'foo.md'), '# Foo\n');
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

    const env = { ...process.env };
    delete env['ANTIGRAVITY_LS_ADDRESS'];
    delete env['ANTIGRAVITY_CSRF_TOKEN'];
    delete env['ANTIGRAVITY_PROJECT_ID'];
    await assert.rejects(
      execFileAsync(
        'node',
        [join(repoCwd, 'src', 'cli.ts'), '--review-spec', 'docs/specs/foo.md'],
        { cwd: repoDir, encoding: 'utf8', env },
      ),
      (error: unknown) => {
        const err = error as { code?: number; stderr?: string };
        assert.equal(err.code, 1);
        assert.match(err.stderr ?? '', /SPEC_REVIEW_ERROR Antigravity credentials unavailable/);
        return true;
      },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('CLI rejects missing flag values and non-positive numeric flags with usage text', async () => {
  for (const badArgs of [
    ['src/cli.ts', '--port', 'abc'],
    ['src/cli.ts', '--timeout', '0'],
    ['src/cli.ts', '--merge'],
    ['src/cli.ts', '--move', 'sample-T01'],
    ['src/cli.ts', '--move', 'sample-T01', 'invalid-status'],
    ['src/cli.ts', '--review-spec', '--json'],
  ]) {
    await assert.rejects(
      execFileAsync('node', badArgs, { cwd: repoCwd, encoding: 'utf8' }),
      (error: unknown) => {
        const err = error as { code?: number; stderr?: string };
        assert.equal(err.code, 1);
        assert.match(err.stderr ?? '', /Usage: agy-tickets/);
        return true;
      },
    );
  }
});

void test('--move moves a ticket between folders offline via local store fallback', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-move-'));
  try {
    const repoDir = join(tmp, 'repo');
    mkdirSync(join(repoDir, 'docs', 'tickets', 'backlog'), { recursive: true });
    mkdirSync(join(repoDir, 'docs', 'tickets', 'todo'), { recursive: true });
    writeFileSync(
      join(repoDir, 'docs', 'tickets', 'backlog', 'demo-T01-move.md'),
      '# Demo — T01: Move me\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    writeFileSync(
      join(repoDir, 'docs', 'tickets', 'backlog', 'demo-T02-move.md'),
      '# Demo — T02: Move me too\n\n- **Spec:** none\n- **Blocked by:** none\n',
    );
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

    const { stdout } = await execFileAsync(
      'node',
      [
        join(repoCwd, 'src', 'cli.ts'),
        '--move',
        'demo-T01-move,demo-T02-move',
        'todo',
        '--port',
        '49991',
      ],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(stdout, /MOVED demo-T01-move to=todo/);
    assert.match(stdout, /MOVED demo-T02-move to=todo/);
    assert.equal(
      readFileSync(join(repoDir, 'docs', 'tickets', 'todo', 'demo-T01-move.md'), 'utf8').includes(
        'Move me',
      ),
      true,
    );
    assert.equal(
      readFileSync(join(repoDir, 'docs', 'tickets', 'todo', 'demo-T02-move.md'), 'utf8').includes(
        'Move me too',
      ),
      true,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--prune excludes backlog from active denominator and --stop handles stopped daemon', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-prune-stop-'));
  try {
    const repoDir = join(tmp, 'repo');
    mkdirSync(join(repoDir, 'docs', 'tickets', 'backlog'), { recursive: true });
    mkdirSync(join(repoDir, 'docs', 'tickets', 'todo'), { recursive: true });
    mkdirSync(join(repoDir, 'docs', 'tickets', 'in-progress'), { recursive: true });
    mkdirSync(join(repoDir, 'docs', 'tickets', 'done'), { recursive: true });
    writeFileSync(
      join(repoDir, 'docs', 'tickets', 'backlog', 'demo-T02-later.md'),
      '# Demo — T02: Later\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** demo-T01-done\n',
    );
    writeFileSync(
      join(repoDir, 'docs', 'tickets', 'done', 'demo-T01-done.md'),
      '# Demo — T01: Done\n\n- **Spec:** `docs/specs/demo.md`\n- **Blocked by:** none\n',
    );
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });

    const { stdout: pruneOut } = await execFileAsync(
      'node',
      [join(repoCwd, 'src', 'cli.ts'), '--prune', '--port', '49992'],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(pruneOut, /Remaining \(1\/1 done, 1 backlog/);

    const { stdout: stopOut } = await execFileAsync(
      'node',
      [join(repoCwd, 'src', 'cli.ts'), '--stop', '--json'],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.deepEqual(JSON.parse(stopOut), { stopped: false });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('--logs --tail, --review --diff, and --stop against a live daemon process', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-cli-live-'));
  let daemon: ReturnType<typeof spawn> | undefined;
  try {
    const repoDir = join(tmp, 'repo');
    const worktreesDir = join(tmp, 'worktrees');
    mkdirSync(join(repoDir, 'docs', 'tickets', 'todo'), { recursive: true });
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# Live\n');
    writeFileSync(join(repoDir, 'agy-tickets.json'), JSON.stringify({ worktreesDir }));
    execFileSync('git', ['add', 'README.md', 'agy-tickets.json'], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    execFileSync('git', ['commit', '-m', 'chore: init'], { cwd: repoDir, stdio: 'ignore' });

    const wtPath = join(worktreesDir, 'demo-T01-diff');
    execFileSync('git', ['worktree', 'add', '-b', 'ticket/demo-T01-diff', wtPath], {
      cwd: repoDir,
      stdio: 'ignore',
    });
    writeFileSync(join(wtPath, 'hello.txt'), 'hello diff world\n');
    execFileSync('git', ['add', 'hello.txt'], { cwd: wtPath, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'feat: add hello file'], { cwd: wtPath, stdio: 'ignore' });

    const port = 49993;
    const { stdout: reviewDiffOut } = await execFileAsync(
      'node',
      [
        join(repoCwd, 'src', 'cli.ts'),
        '--review',
        'demo-T01-diff',
        '--diff',
        '--port',
        String(port),
      ],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(reviewDiffOut, /feat: add hello file/);
    assert.match(reviewDiffOut, /\+hello diff world/);

    daemon = spawn('node', [join(repoCwd, 'src', 'cli.ts'), '--port', String(port)], {
      cwd: repoDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const serverFile = join(repoDir, 'docs', 'tickets', '.agy-tickets-server.json');
    for (let i = 0; i < 40 && !existsSync(serverFile); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(existsSync(serverFile), true);

    const { stdout: logsOut } = await execFileAsync(
      'node',
      [join(repoCwd, 'src', 'cli.ts'), '--logs', '--tail', '2', '--port', String(port)],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(logsOut, /server\.start/);

    const { stdout: stopOut } = await execFileAsync(
      'node',
      [join(repoCwd, 'src', 'cli.ts'), '--stop', '--port', String(port)],
      { cwd: repoDir, encoding: 'utf8' },
    );
    assert.match(stopOut, new RegExp(`STOPPED pid=${daemon.pid} port=${port}`));
    assert.equal(existsSync(serverFile), false);
    daemon = undefined;

    // stopRunningServer falls back to SIGKILL if a stuck daemon ignores SIGTERM
    const stuck = spawn(
      'node',
      ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
      { stdio: 'ignore' },
    );
    try {
      assert.ok(stuck.pid);
      writeFileSync(
        serverFile,
        JSON.stringify({ pid: stuck.pid, port: 49994, url: 'http://127.0.0.1:49994' }),
      );
      const killResult = await stopRunningServer(join(repoDir, 'docs', 'tickets'), 150);
      assert.equal(killResult.stopped, true);
      assert.equal(existsSync(serverFile), false);
    } finally {
      if (!stuck.killed) stuck.kill('SIGKILL');
    }
  } finally {
    if (daemon && !daemon.killed) daemon.kill('SIGKILL');
    rmSync(tmp, { recursive: true, force: true });
  }
});
