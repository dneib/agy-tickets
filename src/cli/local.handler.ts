import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createConversation } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import { createLogger } from '../logger.ts';
import { summarizeMetrics } from '../metrics.ts';
import { TicketStore } from '../store.ts';
import { waitForClaim } from '../watcher.ts';
import type { ProjectConfig, WorktreeReview } from '../types.ts';
import { inspectTicketWorktree } from '../worktree.ts';
import type { CliArgs } from './args.ts';
import { initHostProject } from './init.ts';

export async function runDoctor(args: CliArgs, config: ProjectConfig): Promise<void> {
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

export async function runReview(args: CliArgs, config: ProjectConfig): Promise<void> {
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

export function runMetrics(args: CliArgs, config: ProjectConfig): void {
  const summaryData = summarizeMetrics(config.ticketsRoot);
  if (args.json) {
    console.log(JSON.stringify(summaryData, null, 2));
  } else {
    console.log(
      `METRICS events=${summaryData.totalEvents} completed=${summaryData.totalCompleted} avgCycleSec=${Math.round(summaryData.avgCycleMs / 1000)}`,
    );
  }
}

export async function runReviewSpec(args: CliArgs, config: ProjectConfig): Promise<void> {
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

export function runInit(args: CliArgs, config: ProjectConfig): void {
  const logger = createLogger({ quiet: args.quiet, json: args.json });
  const actions = initHostProject(config.repoRoot, config.ticketsRoot, config.specsRoot);
  logger.log('init.done', { repo: config.repoRoot, steps: actions.length });
  if (!args.json && !args.quiet) {
    for (const action of actions) console.log(`- ${action}`);
  }
}

export function runPrune(args: CliArgs, store: TicketStore): void {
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

export function runOnce(args: CliArgs, store: TicketStore): void {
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

export async function runWaitClaim(args: CliArgs, config: ProjectConfig): Promise<void> {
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
