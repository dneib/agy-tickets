import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadProjectConfig } from '../src/config.ts';
import { handleMcpRequest } from '../src/mcp.ts';
import { buildTicketPrompt } from '../src/prompt.ts';
import type { TicketSummary } from '../src/types.ts';

const packageRoot = resolve(import.meta.dirname, '..');

void test('mcp initialize reports version from package.json', async () => {
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    version: string;
  };
  const config = loadProjectConfig({ cwd: packageRoot });

  const reply = await handleMcpRequest(
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { config },
  );
  assert.ok(reply);
  const result = reply['result'] as { serverInfo: { name: string; version: string } };
  assert.equal(result.serverInfo.name, 'agy-tickets');
  assert.equal(result.serverInfo.version, pkg.version);
});

void test('buildTicketPrompt falls back to package skills/implement-ticket/SKILL.md', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-prompt-fallback-'));
  try {
    const config = loadProjectConfig({ cwd: tmp });
    const ticket: TicketSummary = {
      id: 'demo-T01-test',
      key: 'demo-T01',
      title: 'Test ticket',
      fullTitle: 'demo-T01-test',
      epic: 'demo',
      status: 'in-progress',
      spec: '',
      blockedBy: [],
      blocked: false,
      scope: [],
      model: '',
      implementedIn: '',
      branch: 'ticket/demo-T01-test',
      worktree: join(tmp, 'wt'),
      conversationId: '',
      spawnerId: '',
      spawnedAt: '',
      handoff: '',
      criteria: [],
      updatedAt: new Date().toISOString(),
    };
    const prompt = buildTicketPrompt(config, ticket, join(tmp, 'wt'), 'ticket/demo-T01-test');
    const expectedSkillPath = join(packageRoot, 'skills', 'implement-ticket', 'SKILL.md');
    assert.ok(prompt.includes(`following \`${expectedSkillPath}\`.`));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

void test('npm pack builds dist/cli.js, excludes dev files, and works via npx in a fresh repo', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'agy-npm-pack-'));
  try {
    const packOut = execFileSync('npm', ['pack', '--pack-destination', tmp, '--json'], {
      cwd: packageRoot,
      encoding: 'utf8',
    });
    const packInfo = JSON.parse(packOut) as Array<{
      filename: string;
      files: Array<{ path: string }>;
    }>;
    assert.equal(packInfo.length, 1);
    const entry = packInfo[0]!;
    const tarballPath = join(tmp, entry.filename);
    assert.equal(existsSync(tarballPath), true);

    const packedPaths = entry.files.map((f) => f.path);
    assert.ok(packedPaths.includes('dist/cli.js'), 'tarball must include dist/cli.js');
    assert.ok(
      packedPaths.some((p) => p.startsWith('skills/')),
      'tarball must include skills/',
    );
    assert.ok(
      packedPaths.some((p) => p.startsWith('ui/')),
      'tarball must include ui/',
    );
    assert.ok(packedPaths.includes('README.md'), 'tarball must include README.md');
    assert.ok(packedPaths.includes('LICENSE'), 'tarball must include LICENSE');
    assert.ok(
      packedPaths.includes('THIRD_PARTY_NOTICES.md'),
      'tarball must include THIRD_PARTY_NOTICES.md',
    );
    for (const forbidden of ['src/', 'tests/', 'e2e/', '.github/']) {
      assert.equal(
        packedPaths.some((p) => p.startsWith(forbidden)),
        false,
        `tarball must not include ${forbidden}`,
      );
    }

    const distCliPath = join(packageRoot, 'dist', 'cli.js');
    const distCliContent = readFileSync(distCliPath, 'utf8');
    assert.ok(distCliContent.startsWith('#!/usr/bin/env node\n'));

    const consumerRepo = join(tmp, 'consumer');
    mkdirSync(consumerRepo, { recursive: true });
    execFileSync('git', ['init'], { cwd: consumerRepo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: consumerRepo,
      stdio: 'ignore',
    });
    execFileSync('git', ['config', 'user.name', 'Test User'], {
      cwd: consumerRepo,
      stdio: 'ignore',
    });
    writeFileSync(
      join(consumerRepo, 'package.json'),
      JSON.stringify({ name: 'consumer-repo', private: true, version: '0.0.0' }, null, 2),
    );
    execFileSync('npm', ['install', '--no-audit', '--no-fund', tarballPath], {
      cwd: consumerRepo,
      stdio: 'ignore',
    });

    const installedCliPath = join(consumerRepo, 'node_modules', 'agy-tickets', 'dist', 'cli.js');
    const installedMode = statSync(installedCliPath).mode & 0o777;
    assert.equal(installedMode & 0o111, 0o111, 'installed dist/cli.js must be executable');

    const initOut = execFileSync('npx', ['--no', '--', 'agy-tickets', '--init'], {
      cwd: consumerRepo,
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.match(initOut, /init\.done/);

    const skillLink = join(consumerRepo, '.agents', 'skills', 'implement-ticket');
    assert.equal(lstatSync(skillLink).isSymbolicLink(), true);
    const linkTarget = readlinkSync(skillLink);
    assert.ok(
      linkTarget.includes(join('node_modules', 'agy-tickets', 'skills', 'implement-ticket')) ||
        resolve(join(consumerRepo, '.agents', 'skills'), linkTarget) ===
          join(consumerRepo, 'node_modules', 'agy-tickets', 'skills', 'implement-ticket'),
    );

    const doctorOut = execFileSync('npx', ['--no', '--', 'agy-tickets', '--doctor', '--json'], {
      cwd: consumerRepo,
      encoding: 'utf8',
      timeout: 15_000,
    });
    const doctor = JSON.parse(doctorOut) as {
      node: string;
      repoRoot: string;
      ticketsRoot: string;
    };
    assert.equal(doctor.node, process.version);
    assert.equal(doctor.repoRoot, consumerRepo);
    assert.equal(doctor.ticketsRoot, join(consumerRepo, 'docs', 'tickets'));

    const utilsUrl = pathToFileURL(
      join(consumerRepo, 'node_modules', 'agy-tickets', 'dist', 'http', 'utils.js'),
    ).href;
    const utilsMod = (await import(utilsUrl)) as {
      loadStaticUiAssets: () => Map<string, unknown>;
    };
    const assets = utilsMod.loadStaticUiAssets();
    assert.ok(assets.size > 0, 'installed package must resolve ui/ assets cleanly');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
