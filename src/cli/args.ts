export interface CliArgs {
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

export const CLI_USAGE =
  'Usage: agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--doctor] [--metrics] [--mcp] [--open] [--review-spec <path>] [--wait | --wait-handoff [--timeout <s>]] [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]] [--review <id>] [--merge <id> [--no-archive]] [--finalize <id> [--no-archive]] [--spawn-wave [--max-concurrency <n>]] [--wait-claim [--ignore a,b] [--timeout <s>]] [--auto-spawn] [--model <id>] [--worktree-dir <dir>] [--quiet] [--json]';

/** Parses CLI flags from process.argv.slice(2). */
export function parseCliArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    help: false,
    init: false,
    once: false,
    prune: false,
    status: false,
    waitClaim: false,
    waitHandoff: false,
    autoSpawn: false,
    quiet: false,
    json: false,
    port: 4310,
    ignore: [],
    spawnWave: false,
    metrics: false,
    doctor: false,
    mcp: false,
    open: false,
    force: false,
    blocked: false,
    noArchive: false,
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
      case '--wait-claim':
        args.waitClaim = true;
        break;
      case '--wait-handoff':
      case '--wait':
        args.waitHandoff = true;
        break;
      case '--auto-spawn':
        args.autoSpawn = true;
        break;
      case '--spawn-wave':
        args.spawnWave = true;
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
        if (next) args.port = Number(argv[++i]);
        break;
      case '--timeout':
        if (next) args.timeout = Number(argv[++i]);
        break;
      case '--max-concurrency':
        if (next) args.maxConcurrency = Number(argv[++i]);
        break;
      case '--ignore':
        if (next) {
          const value = argv[++i];
          if (!value) break;
          args.ignore.push(
            ...value
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          );
        }
        break;
      case '--model':
        if (next) args.model = argv[++i];
        break;
      case '--worktree-dir':
        if (next) args.worktreeDir = argv[++i];
        break;
      case '--root':
        if (next) args.root = argv[++i];
        break;
      case '--handoff':
        if (next) args.handoffId = argv[++i];
        break;
      case '--finalize':
        if (next) args.finalizeId = argv[++i];
        break;
      case '--review':
        if (next) args.reviewId = argv[++i];
        break;
      case '--merge':
        if (next) args.mergeId = argv[++i];
        break;
      case '--commit':
        if (next) args.commit = argv[++i];
        break;
      case '--summary':
        if (next) args.summary = argv[++i];
        break;
      case '--review-spec':
        if (next) args.reviewSpecPath = argv[++i];
        break;
    }
  }
  return args;
}
