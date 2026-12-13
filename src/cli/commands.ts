import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { resolve } from 'node:path';
import { createConversation } from '../antigravity.ts';
import { loadProjectConfig, resolveAntigravityConfig } from '../config.ts';
import { createLogger } from '../logger.ts';
import { startMcpServer } from '../mcp.ts';
import { summarizeMetrics } from '../metrics.ts';
import { startDashboardServer } from '../server.ts';
import { TicketStore } from '../store.ts';
import type { DashboardSnapshot, HandoffEvent, ProjectConfig, WorktreeReview } from '../types.ts';
import { waitForClaim } from '../watcher.ts';
import { inspectTicketWorktree } from '../worktree.ts';
import { CLI_USAGE, type CliArgs } from './args.ts';
import { initHostProject } from './init.ts';

async function postJson<T>(url: string, body: unknown, label: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${label} HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

async function runStatus(args: CliArgs): Promise<void> {
  try {
    const res = await fetch(`http://127.0.0.1:${args.port}/api/tickets`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
}

async function runHandoff(args: CliArgs): Promise<void> {
  const status = args.blocked ? 'blocked' : 'ready';
  const data = await postJson<DashboardSnapshot & { handoff?: HandoffEvent }>(
    `http://127.0.0.1:${args.port}/api/handoff`,
    {
      id: args.handoffId,
      commit: args.commit ?? '',
      summary: args.summary ?? '',
      status,
      force: args.force,
    },
    'handoff',
  );
  if (args.json) {
    console.log(JSON.stringify(data.handoff ?? data, null, 2));
  } else {
    console.log(
      `HANDOFF_SENT ${args.handoffId} status=${status} commit=${data.handoff?.commit || args.commit || 'none'}`,
    );
  }
}

async function runFinalize(args: CliArgs): Promise<void> {
  const data = await postJson<DashboardSnapshot & { pruned?: string[] }>(
    `http://127.0.0.1:${args.port}/api/finalize`,
    { id: args.finalizeId, archive: !args.noArchive },
    'finalize',
  );
  if (args.json) {
    console.log(JSON.stringify({ id: args.finalizeId, pruned: data.pruned ?? [] }, null, 2));
  } else {
    console.log(
      `FINALIZED ${args.finalizeId} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
    );
  }
}

async function runWaitHandoff(args: CliArgs): Promise<void> {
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
}

async function runMerge(args: CliArgs): Promise<void> {
  const data = await postJson<
    DashboardSnapshot & {
      merged?: { commit: string; baseBranch: string };
      pruned?: string[];
    }
  >(
    `http://127.0.0.1:${args.port}/api/merge`,
    { id: args.mergeId, archive: !args.noArchive },
    'merge',
  );
  if (args.json) {
    console.log(
      JSON.stringify({ id: args.mergeId, merged: data.merged, pruned: data.pruned ?? [] }, null, 2),
    );
  } else {
    console.log(
      `MERGED ${args.mergeId} commit=${data.merged?.commit || 'none'} base=${data.merged?.baseBranch || 'HEAD'} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
    );
  }
}

async function runSpawnWave(args: CliArgs): Promise<void> {
  const data = await postJson<
    DashboardSnapshot & { spawned?: { ok: boolean; ticketId: string }[] }
  >(
    `http://127.0.0.1:${args.port}/api/spawn-wave`,
    args.maxConcurrency ? { maxConcurrency: args.maxConcurrency } : {},
    'spawn-wave',
  );
  if (args.json) {
    console.log(JSON.stringify(data.spawned ?? [], null, 2));
  } else {
    const okCount = (data.spawned ?? []).filter((s) => s.ok).length;
    console.log(`SPAWN_WAVE spawned=${okCount}`);
  }
}

async function runDoctor(args: CliArgs, config: ProjectConfig): Promise<void> {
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
}

async function runReview(args: CliArgs, config: ProjectConfig): Promise<void> {
  const reviewId = args.reviewId!;
  let review: WorktreeReview;
  try {
    const res = await fetch(
      `http://127.0.0.1:${args.port}/api/review?id=${encodeURIComponent(reviewId)}`,
      { signal: AbortSignal.timeout(1500) },
    );
    if (!res.ok) throw new Error('HTTP error');
    review = (await res.json()) as WorktreeReview;
  } catch {
    review = inspectTicketWorktree(config, reviewId);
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
}

function runMetrics(args: CliArgs, config: ProjectConfig): void {
  const summaryData = summarizeMetrics(config.ticketsRoot);
  if (args.json) {
    console.log(JSON.stringify(summaryData, null, 2));
  } else {
    console.log(
      `METRICS events=${summaryData.totalEvents} completed=${summaryData.totalCompleted} avgCycleSec=${Math.round(summaryData.avgCycleMs / 1000)}`,
    );
  }
}

async function runReviewSpec(args: CliArgs, config: ProjectConfig): Promise<void> {
  const specPath = resolve(config.repoRoot, args.reviewSpecPath!);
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
    console.log(
      JSON.stringify({ conversationId: created.conversationId, specPath, reviewPath }, null, 2),
    );
  } else {
    console.log(`SPEC_REVIEW_SPAWNED conversation=${created.conversationId} out=${reviewPath}`);
  }
}

function runInit(args: CliArgs, config: ProjectConfig): void {
  const logger = createLogger({ quiet: args.quiet, json: args.json });
  const actions = initHostProject(config.repoRoot, config.ticketsRoot, config.specsRoot);
  logger.log('init.done', { repo: config.repoRoot, steps: actions.length });
  if (!args.json && !args.quiet) {
    for (const action of actions) console.log(`- ${action}`);
  }
}

function runPrune(args: CliArgs, store: TicketStore): void {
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
}

function runOnce(args: CliArgs, store: TicketStore): void {
  const snapshot = store.scan();
  if (args.json) {
    console.log(JSON.stringify(snapshot, null, 2));
    return;
  }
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

async function runWaitClaim(args: CliArgs, config: ProjectConfig): Promise<void> {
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
}

async function runServer(args: CliArgs, config: ProjectConfig): Promise<void> {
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

type RemoteHandler = (args: CliArgs) => Promise<void> | void;
type LocalHandler = (args: CliArgs, config: ProjectConfig) => Promise<void> | void;

const REMOTE_COMMANDS: Array<[match: (args: CliArgs) => boolean, run: RemoteHandler]> = [
  [(a) => a.help, () => console.log(CLI_USAGE)],
  [(a) => a.status, runStatus],
  [(a) => Boolean(a.handoffId), runHandoff],
  [(a) => Boolean(a.finalizeId), runFinalize],
  [(a) => a.waitHandoff, runWaitHandoff],
  [(a) => Boolean(a.mergeId), runMerge],
  [(a) => a.spawnWave, runSpawnWave],
];

const LOCAL_COMMANDS: Array<[match: (args: CliArgs) => boolean, run: LocalHandler]> = [
  [(a) => a.mcp, (a, config) => startMcpServer({ config, port: a.port })],
  [(a) => a.doctor, runDoctor],
  [(a) => Boolean(a.reviewId), runReview],
  [(a) => a.metrics, runMetrics],
  [(a) => Boolean(a.reviewSpecPath), runReviewSpec],
  [(a) => a.init, runInit],
  [(a) => a.prune, (a, config) => runPrune(a, new TicketStore(config.ticketsRoot, config.projectName))],
  [(a) => a.once, (a, config) => runOnce(a, new TicketStore(config.ticketsRoot, config.projectName))],
  [(a) => a.waitClaim, runWaitClaim],
];

/** Executes the first matching CLI command or starts the dashboard server. */
export async function runCliCommand(args: CliArgs): Promise<void> {
  for (const [match, run] of REMOTE_COMMANDS) {
    if (match(args)) {
      await run(args);
      return;
    }
  }

  const config = loadProjectConfig({
    explicitRoot: args.root,
    worktreeDir: args.worktreeDir,
    model: args.model,
  });

  for (const [match, run] of LOCAL_COMMANDS) {
    if (match(args)) {
      await run(args, config);
      return;
    }
  }

  await runServer(args, config);
}
