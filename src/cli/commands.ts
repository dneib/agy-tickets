import { loadProjectConfig } from '../config.ts';
import { startMcpServer } from '../mcp.ts';
import { TicketStore } from '../store.ts';
import type { ProjectConfig } from '../types.ts';
import { CLI_USAGE, type CliArgs } from './args.ts';
import {
  runDoctor,
  runInit,
  runMetrics,
  runOnce,
  runPrune,
  runReview,
  runReviewSpec,
  runWaitClaim,
} from './local.handler.ts';
import {
  runFinalize,
  runHandoff,
  runMerge,
  runSpawnWave,
  runStatus,
  runWaitHandoff,
} from './remote.handler.ts';
import { runServer } from './server.handler.ts';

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
  [
    (a) => a.prune,
    (a, config) => runPrune(a, new TicketStore(config.ticketsRoot, config.projectName)),
  ],
  [
    (a) => a.once,
    (a, config) => runOnce(a, new TicketStore(config.ticketsRoot, config.projectName)),
  ],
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
