import { spawn } from 'node:child_process';
import { readServerDiscovery } from '../client.ts';
import { createLogger } from '../logger.ts';
import { startDashboardServer } from '../server.ts';
import type { ProjectConfig } from '../types.ts';
import type { CliArgs } from './args.ts';

export async function runServer(args: CliArgs, config: ProjectConfig): Promise<void> {
  if (!args.portExplicit) {
    const existing = readServerDiscovery(config.ticketsRoot);
    if (existing) {
      console.error(
        `Server already running for ${config.projectName} at ${existing.url} (pid=${existing.pid}) — run with --status to inspect`,
      );
      process.exitCode = 1;
      return;
    }
  }

  const logger = createLogger({ quiet: args.quiet, json: args.json });
  const serverOpts = {
    config,
    ...(args.autoSpawnExplicit ? { autoSpawn: args.autoSpawn } : {}),
    model: args.model,
    worktreeRoot: args.worktreeDir,
    logger,
  };
  let handle;
  try {
    handle = await startDashboardServer({ ...serverOpts, port: args.port });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'EADDRINUSE') {
      if (!args.portExplicit) {
        handle = await startDashboardServer({ ...serverOpts, port: 0 });
      } else {
        console.error(
          `Port ${args.port} is already in use — run with --status to inspect or --port <n>`,
        );
        process.exitCode = 1;
        return;
      }
    } else {
      throw err;
    }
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
