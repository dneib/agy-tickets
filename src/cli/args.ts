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

/** Parses CLI flags from process.argv.slice(2). */
export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    help: false,
    init: false,
    once: false,
    prune: false,
    status: false,
    stop: false,
    restart: false,
    waitClaim: false,
    waitHandoff: false,
    autoSpawn: false,
    autoSpawnExplicit: false,
    quiet: false,
    json: false,
    port: 4310,
    portExplicit: false,
    ignore: [],
    diff: false,
    refill: false,
    logs: false,
    spawnWave: false,
    metrics: false,
    doctor: false,
    mcp: false,
    open: false,
    force: false,
    blocked: false,
    noArchive: false,
  };

  const requireValue = (flag: string, value: string | undefined): string => {
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${flag}\n${CLI_USAGE}`);
    }
    return value;
  };
  const requirePositiveNumber = (flag: string, value: string | undefined): number => {
    const parsed = Number(requireValue(flag, value));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid numeric value for ${flag}: ${value}\n${CLI_USAGE}`);
    }
    return parsed;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    switch (arg) {
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--init':
        args.init = true;
        break;
      case '--once':
        args.once = true;
        break;
      case '--prune':
        args.prune = true;
        break;
      case '--status':
        args.status = true;
        break;
      case '--stop':
        args.stop = true;
        break;
      case '--restart':
        args.restart = true;
        break;
      case '--wait-claim':
        args.waitClaim = true;
        break;
      case '--wait-handoff':
      case '--wait':
        args.waitHandoff = true;
        break;
      case '--auto-spawn':
        args.autoSpawn = true;
        args.autoSpawnExplicit = true;
        break;
      case '--spawn-wave':
        args.spawnWave = true;
        break;
      case '--diff':
        args.diff = true;
        break;
      case '--refill':
        args.refill = true;
        break;
      case '--logs':
        args.logs = true;
        break;
      case '--metrics':
        args.metrics = true;
        break;
      case '--doctor':
        args.doctor = true;
        break;
      case '--mcp':
        args.mcp = true;
        break;
      case '--open':
        args.open = true;
        break;
      case '--force':
        args.force = true;
        break;
      case '--quiet':
      case '-q':
        args.quiet = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--blocked':
        args.blocked = true;
        break;
      case '--no-archive':
        args.noArchive = true;
        break;
      case '--port':
        args.port = requirePositiveNumber('--port', next);
        args.portExplicit = true;
        i++;
        break;
      case '--timeout':
        args.timeout = requirePositiveNumber('--timeout', next);
        i++;
        break;
      case '--max-concurrency':
        args.maxConcurrency = requirePositiveNumber('--max-concurrency', next);
        i++;
        break;
      case '--ids': {
        args.ids = requireValue('--ids', next)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        i++;
        break;
      }
      case '--tail':
        args.tail = requirePositiveNumber('--tail', next);
        i++;
        break;
      case '--ignore': {
        const value = requireValue('--ignore', next);
        i++;
        args.ignore.push(
          ...value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
        break;
      }
      case '--model':
        args.model = requireValue('--model', next);
        i++;
        break;
      case '--worktree-dir':
        args.worktreeDir = requireValue('--worktree-dir', next);
        i++;
        break;
      case '--root':
        args.root = requireValue('--root', next);
        i++;
        break;
      case '--handoff':
        args.handoffId = requireValue('--handoff', next);
        i++;
        break;
      case '--finalize':
        args.finalizeId = requireValue('--finalize', next);
        i++;
        break;
      case '--abort':
        args.abortId = requireValue('--abort', next);
        i++;
        break;
      case '--review':
        args.reviewId = requireValue('--review', next);
        i++;
        break;
      case '--merge':
        args.mergeId = requireValue('--merge', next);
        i++;
        break;
      case '--move': {
        const rawIds = requireValue('--move', next);
        const targetStatus = requireValue('--move <id> <status>', argv[i + 2]);
        if (!VALID_MOVE_STATUSES.has(targetStatus)) {
          throw new Error(
            `Invalid target status for --move: ${targetStatus} (expected backlog, todo, in-progress, or done)\n${CLI_USAGE}`,
          );
        }
        const ids = rawIds
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        if (ids.length === 0) {
          throw new Error(`Missing value for --move\n${CLI_USAGE}`);
        }
        args.moveIds = ids;
        args.moveTo = targetStatus as TicketStatus;
        i += 2;
        break;
      }
      case '--commit':
        args.commit = requireValue('--commit', next);
        i++;
        break;
      case '--summary':
        args.summary = requireValue('--summary', next);
        i++;
        break;
      case '--review-spec':
        args.reviewSpecPath = requireValue('--review-spec', next);
        i++;
        break;
    }
  }
  return args;
}
