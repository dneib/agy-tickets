import { spawn } from 'node:child_process';
import { createLogger } from '../logger.ts';
import { startDashboardServer } from '../server.ts';
import type { ProjectConfig } from '../types.ts';
import type { CliArgs } from './args.ts';

export async function runServer(args: CliArgs, config: ProjectConfig): Promise<void> {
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
