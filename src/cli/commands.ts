import { createTicketClient, type TicketClient } from '../client.ts';
import { loadProjectConfig } from '../config.ts';
import { startMcpServer } from '../mcp.ts';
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
  runAbort,
  runFinalize,
  runHandoff,
  runMerge,
  runMove,
  runSpawnStacked,
  runSpawnWave,
  runStatus,
  runWaitHandoff,
} from './remote.handler.ts';
import { runServer, runStop } from './server.handler.ts';

type CommandHandler = (
  args: CliArgs,
  config: ProjectConfig,
  client: TicketClient,
) => Promise<void> | void;

const COMMANDS: Array<[match: (args: CliArgs) => boolean, run: CommandHandler]> = [
  [(a) => a.status, (a, _config, client) => runStatus(a, client)],
  [(a) => a.stop, (a, config) => runStop(a, config)],
  [(a) => Boolean(a.handoffId), (a, _config, client) => runHandoff(a, client)],
  [(a) => Boolean(a.finalizeId), (a, _config, client) => runFinalize(a, client)],
  [(a) => Boolean(a.abortId), (a, _config, client) => runAbort(a, client)],
  [(a) => a.waitHandoff, (a, _config, client) => runWaitHandoff(a, client)],
  [(a) => Boolean(a.mergeId), (a, _config, client) => runMerge(a, client)],
  [(a) => Boolean(a.moveId && a.moveTo), (a, _config, client) => runMove(a, client)],
  [(a) => a.spawnStacked, (a, _config, client) => runSpawnStacked(a, client)],
  [(a) => a.spawnWave, (a, _config, client) => runSpawnWave(a, client)],
  [
    (a) => a.mcp,
    (a, config) => startMcpServer({ config, ...(a.portExplicit ? { port: a.port } : {}) }),
  ],
  [(a) => a.doctor, runDoctor],
  [(a) => Boolean(a.reviewId), (a, _config, client) => runReview(a, client)],
  [(a) => a.metrics, runMetrics],
  [(a) => Boolean(a.reviewSpecPath), runReviewSpec],
  [(a) => a.init, runInit],
  [(a) => a.prune, (a, _config, client) => runPrune(a, client)],
  [(a) => a.once, (a, _config, client) => runOnce(a, client)],
  [(a) => a.waitClaim, runWaitClaim],
];

/** Executes the first matching CLI command or starts the dashboard server. */
export async function runCliCommand(args: CliArgs): Promise<void> {
  if (args.help) {
    console.log(CLI_USAGE);
    return;
  }

  const config = loadProjectConfig({
    explicitRoot: args.root,
    worktreeDir: args.worktreeDir,
    model: args.model,
  });
  const client = createTicketClient({
    config,
    port: args.port,
    portExplicit: args.portExplicit,
  });

  for (const [match, run] of COMMANDS) {
    if (match(args)) {
      await run(args, config, client);
      return;
    }
  }

  await runServer(args, config);
}
