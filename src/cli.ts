#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConversation } from './antigravity.ts';
import { loadProjectConfig, resolveAntigravityConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { startMcpServer } from './mcp.ts';
import { summarizeMetrics } from './metrics.ts';
import { startDashboardServer } from './server.ts';
import { TicketStore } from './store.ts';
import type { DashboardSnapshot, HandoffEvent, WorktreeReview } from './types.ts';
import { STATUSES } from './types.ts';
import { waitForClaim } from './watcher.ts';
import { inspectTicketWorktree } from './worktree.ts';

interface CliArgs {
  help: boolean;
  init: boolean;
  once: boolean;
  prune: boolean;
  status: boolean;
  waitClaim: boolean;
  waitHandoff: boolean;
  autoSpawn: boolean;
  quiet: boolean;
  json: boolean;
  port: number;
  timeout?: number;
  ignore: string[];
  model?: string;
  worktreeDir?: string;
  root?: string;
  handoffId?: string;
  finalizeId?: string;
  reviewId?: string;
  mergeId?: string;
  spawnWave: boolean;
  maxConcurrency?: number;
  metrics: boolean;
  doctor: boolean;
  mcp: boolean;
  open: boolean;
  force: boolean;
  commit?: string;
  summary?: string;
  blocked: boolean;
  noArchive: boolean;
  reviewSpecPath?: string;
}

function parseCliArgs(argv: string[]): CliArgs {
  let help = false;
  let init = false;
  let once = false;
  let prune = false;
  let status = false;
  let waitClaim = false;
  let waitHandoff = false;
  let autoSpawn = false;
  let quiet = false;
  let json = false;
  let port = 4310;
  let timeout: number | undefined;
  const ignore: string[] = [];
  let model: string | undefined;
  let worktreeDir: string | undefined;
  let root: string | undefined;
  let handoffId: string | undefined;
  let finalizeId: string | undefined;
  let reviewId: string | undefined;
  let mergeId: string | undefined;
  let spawnWave = false;
  let maxConcurrency: number | undefined;
  let metrics = false;
  let doctor = false;
  let mcp = false;
  let open = false;
  let force = false;
  let commit: string | undefined;
  let summary: string | undefined;
  let blocked = false;
  let noArchive = false;
  let reviewSpecPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--init') init = true;
    else if (arg === '--once') once = true;
    else if (arg === '--prune') prune = true;
    else if (arg === '--status') status = true;
    else if (arg === '--wait-claim') waitClaim = true;
    else if (arg === '--wait-handoff' || arg === '--wait') waitHandoff = true;
    else if (arg === '--auto-spawn') autoSpawn = true;
    else if (arg === '--spawn-wave') spawnWave = true;
    else if (arg === '--metrics') metrics = true;
    else if (arg === '--doctor') doctor = true;
    else if (arg === '--mcp') mcp = true;
    else if (arg === '--open') open = true;
    else if (arg === '--force') force = true;
    else if (arg === '--quiet' || arg === '-q') quiet = true;
    else if (arg === '--json') json = true;
    else if (arg === '--blocked') blocked = true;
    else if (arg === '--no-archive') noArchive = true;
    else if (arg === '--port' && argv[i + 1]) port = Number(argv[++i]);
    else if (arg === '--timeout' && argv[i + 1]) timeout = Number(argv[++i]);
    else if (arg === '--max-concurrency' && argv[i + 1]) maxConcurrency = Number(argv[++i]);
    else if (arg === '--ignore' && argv[i + 1]) {
      ignore.push(
        ...argv[++i]
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg === '--model' && argv[i + 1]) model = argv[++i];
    else if (arg === '--worktree-dir' && argv[i + 1]) worktreeDir = argv[++i];
    else if (arg === '--root' && argv[i + 1]) root = argv[++i];
    else if (arg === '--handoff' && argv[i + 1]) handoffId = argv[++i];
    else if (arg === '--finalize' && argv[i + 1]) finalizeId = argv[++i];
    else if (arg === '--review' && argv[i + 1]) reviewId = argv[++i];
    else if (arg === '--merge' && argv[i + 1]) mergeId = argv[++i];
    else if (arg === '--commit' && argv[i + 1]) commit = argv[++i];
    else if (arg === '--summary' && argv[i + 1]) summary = argv[++i];
    else if (arg === '--review-spec' && argv[i + 1]) reviewSpecPath = argv[++i];
  }
  return {
    help,
    init,
    once,
    prune,
    status,
    waitClaim,
    waitHandoff,
    autoSpawn,
    quiet,
    json,
    port,
    timeout,
    ignore,
    model,
    worktreeDir,
    root,
    handoffId,
    finalizeId,
    reviewId,
    mergeId,
    spawnWave,
    maxConcurrency,
    metrics,
    doctor,
    mcp,
    open,
    force,
    commit,
    summary,
    blocked,
    noArchive,
    reviewSpecPath,
  };
}

export function initHostProject(repoRoot: string, ticketsRoot: string, specsRoot: string): string[] {
  const actions: string[] = [];
  mkdirSync(specsRoot, { recursive: true });
  for (const status of STATUSES) {
    mkdirSync(join(ticketsRoot, status), { recursive: true });
  }
  actions.push(`ensured ${specsRoot} and ${ticketsRoot}/{${STATUSES.join(',')}}`);

  const gitignorePath = join(repoRoot, '.gitignore');
  const existingIgnore = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
  const missingEntries = ['docs/specs/', 'docs/tickets/'].filter(
    (entry) => !existingIgnore.split(/\r?\n/).some((line) => line.trim() === entry),
  );
  if (missingEntries.length > 0) {
    const suffix = (existingIgnore.endsWith('\n') || existingIgnore === '' ? '' : '\n') +
      missingEntries.join('\n') +
      '\n';
    writeFileSync(gitignorePath, existingIgnore + suffix, 'utf8');
    actions.push(`added ${missingEntries.join(', ')} to .gitignore`);
  }

  const hostSkillsDir = join(repoRoot, '.agents', 'skills');
  const moduleSkillsDir = resolve(import.meta.dirname, '..', 'skills');
  mkdirSync(hostSkillsDir, { recursive: true });
  for (const skill of ['to-spec', 'to-tickets', 'spec-review', 'implement-ticket', 'ticket-board']) {
    const target = join(hostSkillsDir, skill);
    if (existsSync(target)) {
      actions.push(`kept existing host skill .agents/skills/${skill}`);
      continue;
    }
    const source = join(moduleSkillsDir, skill);
    if (existsSync(source)) {
      symlinkSync(relative(hostSkillsDir, source), target, 'dir');
      actions.push(`linked .agents/skills/${skill}`);
    }
  }
  return actions;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      'Usage: agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--doctor] [--metrics] [--mcp] [--open] [--review-spec <path>] [--wait | --wait-handoff [--timeout <s>]] [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]] [--review <id>] [--merge <id> [--no-archive]] [--finalize <id> [--no-archive]] [--spawn-wave [--max-concurrency <n>]] [--wait-claim [--ignore a,b] [--timeout <s>]] [--auto-spawn] [--model <id>] [--worktree-dir <dir>] [--quiet] [--json]',
    );
    return;
  }

  if (args.status) {
    try {
      const res = await fetch(`http://127.0.0.1:${args.port}/api/tickets`, {
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const snap = (await res.json()) as DashboardSnapshot;
      if (args.json) {
        console.log(JSON.stringify({ running: true, port: args.port, ...snap }, null, 2));
      } else {
        console.log(
          `RUNNING url=http://127.0.0.1:${args.port} autoSpawn=${snap.automation.autoSpawn} antigravity=${snap.automation.antigravityReady} model=${snap.automation.model} backlog=${snap.counts.backlog} todo=${snap.counts.todo} inProgress=${snap.counts.inProgress} done=${snap.counts.done}`,
        );
      }
    } catch {
      if (args.json) {
        console.log(JSON.stringify({ running: false, port: args.port }, null, 2));
      } else {
        console.log(`STOPPED port=${args.port}`);
      }
      process.exitCode = 1;
    }
    return;
  }

  if (args.handoffId) {
    const status = args.blocked ? 'blocked' : 'ready';
    const res = await fetch(`http://127.0.0.1:${args.port}/api/handoff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: args.handoffId,
        commit: args.commit ?? '',
        summary: args.summary ?? '',
        status,
        force: args.force,
      }),
    });
    if (!res.ok) {
      throw new Error(`handoff HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as DashboardSnapshot & { handoff?: HandoffEvent };
    if (args.json) {
      console.log(JSON.stringify(data.handoff ?? data, null, 2));
    } else {
      console.log(
        `HANDOFF_SENT ${args.handoffId} status=${status} commit=${data.handoff?.commit || args.commit || 'none'}`,
      );
    }
    return;
  }

  if (args.finalizeId) {
    const res = await fetch(`http://127.0.0.1:${args.port}/api/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: args.finalizeId,
        archive: !args.noArchive,
      }),
    });
    if (!res.ok) {
      throw new Error(`finalize HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as DashboardSnapshot & { pruned?: string[] };
    if (args.json) {
      console.log(JSON.stringify({ id: args.finalizeId, pruned: data.pruned ?? [] }, null, 2));
    } else {
      console.log(
        `FINALIZED ${args.finalizeId} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
      );
    }
    return;
  }

  if (args.waitHandoff) {
    const query = args.timeout ? `?timeout=${args.timeout}` : '';
    const { status, body } = await new Promise<{ status: number; body: string }>(
      (resolveReq, rejectReq) => {
        const req = httpGet(
          `http://127.0.0.1:${args.port}/api/wait-handoff${query}`,
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolveReq({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.setTimeout(0);
        req.on('error', rejectReq);
      },
    );
    if (status === 204) {
      process.exitCode = 124;
      return;
    }
    if (status < 200 || status >= 300) {
      throw new Error(`wait-handoff HTTP ${status}: ${body}`);
    }
    const evt = JSON.parse(body) as HandoffEvent;
    if (args.json) {
      console.log(JSON.stringify(evt, null, 2));
    } else if (evt.reason === 'claim') {
      console.log(`CLAIM ${evt.ticketId}: ${evt.summary}`);
    } else {
      console.log(
        `HANDOFF ${evt.ticketId} branch=${evt.branch} worktree=${evt.worktree} commit=${evt.commit || 'none'} reason=${evt.reason}: ${evt.summary}`,
      );
    }
    return;
  }

  if (args.mergeId) {
    const res = await fetch(`http://127.0.0.1:${args.port}/api/merge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: args.mergeId,
        archive: !args.noArchive,
      }),
    });
    if (!res.ok) {
      throw new Error(`merge HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as DashboardSnapshot & {
      merged?: { commit: string; baseBranch: string };
      pruned?: string[];
    };
    if (args.json) {
      console.log(JSON.stringify({ id: args.mergeId, merged: data.merged, pruned: data.pruned ?? [] }, null, 2));
    } else {
      console.log(
        `MERGED ${args.mergeId} commit=${data.merged?.commit || 'none'} base=${data.merged?.baseBranch || 'HEAD'} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
      );
    }
    return;
  }

  if (args.spawnWave) {
    const res = await fetch(`http://127.0.0.1:${args.port}/api/spawn-wave`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(args.maxConcurrency ? { maxConcurrency: args.maxConcurrency } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`spawn-wave HTTP ${res.status}: ${await res.text()}`);
    }
    const data = (await res.json()) as DashboardSnapshot & { spawned?: { ok: boolean; ticketId: string }[] };
    if (args.json) {
      console.log(JSON.stringify(data.spawned ?? [], null, 2));
    } else {
      const okCount = (data.spawned ?? []).filter((s) => s.ok).length;
      console.log(`SPAWN_WAVE spawned=${okCount}`);
    }
    return;
  }

  const config = loadProjectConfig({
    explicitRoot: args.root,
    worktreeDir: args.worktreeDir,
    model: args.model,
  });

  if (args.reviewSpecPath) {
    const specPath = resolve(config.repoRoot, args.reviewSpecPath);
    if (!existsSync(specPath)) {
      console.error(`SPEC_REVIEW_ERROR spec file not found: ${specPath}`);
      process.exitCode = 1;
      return;
    }
    const reviewPath = specPath.endsWith('.md')
      ? `${specPath.slice(0, -3)}.review.md`
      : `${specPath}.review.md`;
    const agConfig = resolveAntigravityConfig(undefined, config.model);
    if (!agConfig) {
      console.error(
        'SPEC_REVIEW_ERROR Antigravity credentials unavailable (set ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN)',
      );
      process.exitCode = 1;
      return;
    }
    const created = await createConversation(agConfig, {
      title: `Spec review: ${specPath}`,
      tags: ['spec-review'],
      model: args.model,
      promptText:
        `Follow .agents/skills/spec-review/SKILL.md for this repository. ` +
        `Audit the target spec read-only at ${specPath}. ` +
        `Read only the spec and codebase files it references. ` +
        `Do not edit application code or overwrite the spec. ` +
        `Write findings only to ${reviewPath}.`,
    });
    if (!created.ok) {
      console.error(`SPEC_REVIEW_ERROR ${created.error}`);
      process.exitCode = 1;
      return;
    }
    if (args.json) {
      console.log(JSON.stringify({
        conversationId: created.conversationId,
        specPath,
        reviewPath,
      }, null, 2));
    } else {
      console.log(
        `SPEC_REVIEW_SPAWNED conversation=${created.conversationId} out=${reviewPath}`,
      );
    }
    return;
  }

  if (args.mcp) {
    startMcpServer({ config, port: args.port });
    return;
  }

  if (args.doctor) {
    let gitVersion = 'missing';
    let mergeTreeOk = false;
    try {
      gitVersion = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
      execFileSync('git', ['merge-tree', '--help'], { stdio: 'ignore' });
      mergeTreeOk = true;
    } catch {
      mergeTreeOk = false;
    }
    const ag = resolveAntigravityConfig(undefined, config.model);
    let serverRunning = false;
    try {
      const res = await fetch(`http://127.0.0.1:${args.port}/api/tickets`, {
        signal: AbortSignal.timeout(1000),
      });
      serverRunning = res.ok;
    } catch {
      serverRunning = false;
    }
    const report = {
      node: process.version,
      git: gitVersion,
      mergeTree: mergeTreeOk,
      repoRoot: config.repoRoot,
      ticketsRoot: config.ticketsRoot,
      antigravityEnv: Boolean(ag),
      model: config.model,
      maxConcurrency: config.maxConcurrency,
      serverRunning,
      port: args.port,
    };
    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`node=${report.node} git="${report.git}" mergeTree=${report.mergeTree}`);
      console.log(`repo=${report.repoRoot} tickets=${report.ticketsRoot}`);
      console.log(
        `antigravityEnv=${report.antigravityEnv} model=${report.model} maxConcurrency=${report.maxConcurrency} serverRunning=${report.serverRunning}`,
      );
    }
    return;
  }

  if (args.reviewId) {
    let review: WorktreeReview;
    try {
      const res = await fetch(
        `http://127.0.0.1:${args.port}/api/review?id=${encodeURIComponent(args.reviewId)}`,
        { signal: AbortSignal.timeout(1500) },
      );
      if (!res.ok) throw new Error('HTTP error');
      review = (await res.json()) as WorktreeReview;
    } catch {
      review = inspectTicketWorktree(config, args.reviewId);
    }
    if (args.json) {
      console.log(JSON.stringify(review, null, 2));
    } else {
      console.log(
        `REVIEW ${review.ticketId} clean=${review.clean} ahead=${review.aheadCount} mergeable=${review.mergeable} branch=${review.branch}`,
      );
      if (review.diffStat) console.log(review.diffStat);
      if (review.mergeError) console.log(`conflict: ${review.mergeError}`);
    }
    return;
  }

  if (args.metrics) {
    const summaryData = summarizeMetrics(config.ticketsRoot);
    if (args.json) {
      console.log(JSON.stringify(summaryData, null, 2));
    } else {
      console.log(
        `METRICS events=${summaryData.totalEvents} completed=${summaryData.totalCompleted} avgCycleSec=${Math.round(summaryData.avgCycleMs / 1000)}`,
      );
    }
    return;
  }

  if (args.init) {
    const logger = createLogger({ quiet: args.quiet, json: args.json });
    const actions = initHostProject(config.repoRoot, config.ticketsRoot, config.specsRoot);
    logger.log('init.done', { repo: config.repoRoot, steps: actions.length });
    if (!args.json && !args.quiet) {
      for (const action of actions) console.log(`- ${action}`);
    }
    return;
  }

  const store = new TicketStore(config.ticketsRoot, config.projectName);

  if (args.prune) {
    const pruned = store.pruneCompleted();
    const snapshot = store.scan();
    if (args.json) {
      console.log(JSON.stringify({ pruned, snapshot }, null, 2));
    } else {
      console.log(
        `Pruned ${pruned.length} completed ticket(s): ${pruned.length ? pruned.join(', ') : 'none'}`,
      );
      console.log(
        `Remaining (${snapshot.counts.done}/${snapshot.total} done, ${snapshot.counts.backlog} backlog, ${snapshot.counts.ready} ready, ${snapshot.counts.blocked} blocked, ${snapshot.counts.inProgress} in-progress)`,
      );
    }
    return;
  }

  if (args.once) {
    const snapshot = store.scan();
    if (args.json) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      const activeTotal = snapshot.counts.todo + snapshot.counts.inProgress + snapshot.counts.done;
      console.log(
        `Tickets (${snapshot.counts.done}/${activeTotal} done, ${snapshot.percentDone}%): ` +
          `${snapshot.counts.backlog} backlog, ${snapshot.counts.ready} ready, ${snapshot.counts.blocked} blocked, ${snapshot.counts.inProgress} in-progress`,
      );
      for (const ticket of snapshot.tickets) {
        const tag =
          (ticket.status === 'todo' || ticket.status === 'backlog') && ticket.blocked
            ? `${ticket.status}:blocked`
            : ticket.status;
        console.log(`- [${tag}] ${ticket.id}: ${ticket.title}`);
      }
    }
    return;
  }

  if (args.waitClaim) {
    const logger = createLogger({
      quiet: args.quiet,
      json: false,
      stream: args.json ? process.stderr : process.stdout,
    });
    const claimed = await waitForClaim(config.ticketsRoot, {
      ignore: args.ignore,
      timeoutSeconds: args.timeout,
      logger,
    });
    if (!claimed) {
      process.exitCode = 124;
      return;
    }
    if (args.json) {
      console.log(JSON.stringify(claimed, null, 2));
    } else {
      console.log(`CLAIMED ${claimed.id}: ${claimed.title}`);
    }
    return;
  }

  const logger = createLogger({ quiet: args.quiet, json: args.json });
  let handle;
  try {
    handle = await startDashboardServer({
      config,
      port: args.port,
      autoSpawn: args.autoSpawn,
      model: args.model,
      worktreeRoot: args.worktreeDir,
      logger,
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      console.error(
        `Port ${args.port} is already in use — run with --status to inspect or --port <n>`,
      );
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  if (args.open) {
    const opener =
      process.platform === 'darwin'
        ? ['open', [handle.url]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', handle.url]]
          : ['xdg-open', [handle.url]];
    try {
      const child = spawn(opener[0] as string, opener[1] as string[], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
    } catch {
      // Ignore browser launch failures in headless environments
    }
  }

  const shutdown = (): void => {
    void handle.close().then(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
