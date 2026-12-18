import { parseArgs } from 'node:util';
import type { TicketStatus } from '../types.ts';

const VALID_MOVE_STATUSES: ReadonlySet<string> = new Set<TicketStatus>([
  'backlog',
  'todo',
  'in-progress',
  'done',
]);

export interface CliArgs {
  help: boolean;
  init: boolean;
  once: boolean;
  prune: boolean;
  status: boolean;
  stop: boolean;
  restart: boolean;
  waitClaim: boolean;
  waitHandoff: boolean;
  autoSpawn: boolean;
  autoSpawnExplicit: boolean;
  quiet: boolean;
  json: boolean;
  port: number;
  portExplicit: boolean;
  timeout?: number;
  ignore: string[];
  model?: string;
  worktreeDir?: string;
  root?: string;
  handoffId?: string;
  finalizeId?: string;
  abortId?: string;
  reviewId?: string;
  diff: boolean;
  mergeId?: string;
  refill: boolean;
  moveIds?: string[];
  moveTo?: TicketStatus;
  logs: boolean;
  tail?: number;
  spawnWave: boolean;
  ids?: string[];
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

export const CLI_USAGE =
  'Usage: agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--stop] [--restart] [--logs [--tail <n>]] [--doctor] [--metrics] [--mcp] [--open] [--review-spec <path>] [--move <id1,id2,...> <backlog|todo|in-progress|done>] [--wait | --wait-handoff [--timeout <s>]] [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]] [--review <id> [--diff]] [--merge <id> [--no-archive] [--refill]] [--finalize <id> [--no-archive]] [--abort <id> [--no-archive]] [--spawn-wave [--max-concurrency <n>] [--ids a,b,c]] [--wait-claim [--ignore a,b] [--timeout <s>]] [--auto-spawn] [--model <id>] [--worktree-dir <dir>] [--quiet] [--json]';

const CLI_OPTIONS = {
  help: { type: 'boolean', short: 'h' },
  init: { type: 'boolean' },
  once: { type: 'boolean' },
  prune: { type: 'boolean' },
  status: { type: 'boolean' },
  stop: { type: 'boolean' },
  restart: { type: 'boolean' },
  'wait-claim': { type: 'boolean' },
  'wait-handoff': { type: 'boolean' },
  wait: { type: 'boolean' },
  'auto-spawn': { type: 'boolean' },
  'spawn-wave': { type: 'boolean' },
  diff: { type: 'boolean' },
  refill: { type: 'boolean' },
  logs: { type: 'boolean' },
  metrics: { type: 'boolean' },
  doctor: { type: 'boolean' },
  mcp: { type: 'boolean' },
  open: { type: 'boolean' },
  force: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  json: { type: 'boolean' },
  blocked: { type: 'boolean' },
  'no-archive': { type: 'boolean' },
  port: { type: 'string' },
  timeout: { type: 'string' },
  'max-concurrency': { type: 'string' },
  ids: { type: 'string' },
  tail: { type: 'string' },
  ignore: { type: 'string', multiple: true },
  model: { type: 'string' },
  'worktree-dir': { type: 'string' },
  root: { type: 'string' },
  handoff: { type: 'string' },
  finalize: { type: 'string' },
  abort: { type: 'string' },
  review: { type: 'string' },
  merge: { type: 'string' },
  commit: { type: 'string' },
  summary: { type: 'string' },
  'review-spec': { type: 'string' },
} as const;

function requireValue(flag: string, value: string | boolean | undefined): string {
  if (typeof value !== 'string' || !value || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}\n${CLI_USAGE}`);
  }
  return value;
}

function optStr(flag: string, value: string | boolean | undefined): string | undefined {
  return value === undefined ? undefined : requireValue(`--${flag}`, value);
}

function optPosNum(flag: string, value: string | boolean | undefined): number | undefined {
  const raw = optStr(flag, value);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid numeric value for --${flag}: ${raw}\n${CLI_USAGE}`);
  }
  return parsed;
}

function splitCsv(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Parses CLI flags from process.argv.slice(2). */
export function parseCliArgs(argv: string[]): CliArgs {
  let moveIds: string[] | undefined;
  let moveTo: TicketStatus | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--move') {
      rest.push(argv[i]!);
      continue;
    }
    const rawIds = requireValue('--move', argv[i + 1]);
    const targetStatus = requireValue('--move <id> <status>', argv[i + 2]);
    if (!VALID_MOVE_STATUSES.has(targetStatus)) {
      throw new Error(
        `Invalid target status for --move: ${targetStatus} (expected backlog, todo, in-progress, or done)\n${CLI_USAGE}`,
      );
    }
    const ids = splitCsv(rawIds);
    if (ids.length === 0) throw new Error(`Missing value for --move\n${CLI_USAGE}`);
    moveIds = ids;
    moveTo = targetStatus as TicketStatus;
    i += 2;
  }

  const { values: v } = parseArgs({
    args: rest,
    options: CLI_OPTIONS,
    strict: false,
    allowPositionals: true,
  });

  const port = optPosNum('port', v.port);
  const autoSpawn = Boolean(v['auto-spawn']);
  const idsRaw = optStr('ids', v.ids);
  const ignore = (v.ignore ?? []).flatMap((val) => splitCsv(requireValue('--ignore', val)));

  return {
    help: Boolean(v.help),
    init: Boolean(v.init),
    once: Boolean(v.once),
    prune: Boolean(v.prune),
    status: Boolean(v.status),
    stop: Boolean(v.stop),
    restart: Boolean(v.restart),
    waitClaim: Boolean(v['wait-claim']),
    waitHandoff: Boolean(v['wait-handoff'] || v.wait),
    autoSpawn,
    autoSpawnExplicit: autoSpawn,
    quiet: Boolean(v.quiet),
    json: Boolean(v.json),
    port: port ?? 4310,
    portExplicit: port !== undefined,
    timeout: optPosNum('timeout', v.timeout),
    ignore,
    model: optStr('model', v.model),
    worktreeDir: optStr('worktree-dir', v['worktree-dir']),
    root: optStr('root', v.root),
    handoffId: optStr('handoff', v.handoff),
    finalizeId: optStr('finalize', v.finalize),
    abortId: optStr('abort', v.abort),
    reviewId: optStr('review', v.review),
    diff: Boolean(v.diff),
    mergeId: optStr('merge', v.merge),
    refill: Boolean(v.refill),
    moveIds,
    moveTo,
    logs: Boolean(v.logs),
    tail: optPosNum('tail', v.tail),
    spawnWave: Boolean(v['spawn-wave']),
    ids: idsRaw !== undefined ? splitCsv(idsRaw) : undefined,
    maxConcurrency: optPosNum('max-concurrency', v['max-concurrency']),
    metrics: Boolean(v.metrics),
    doctor: Boolean(v.doctor),
    mcp: Boolean(v.mcp),
    open: Boolean(v.open),
    force: Boolean(v.force),
    commit: optStr('commit', v.commit),
    summary: optStr('summary', v.summary),
    blocked: Boolean(v.blocked),
    noArchive: Boolean(v['no-archive']),
    reviewSpecPath: optStr('review-spec', v['review-spec']),
  };
}
