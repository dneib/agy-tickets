import { spawn } from 'node:child_process';
import { readServerDiscovery, removeServerDiscovery } from '../client.ts';
import { createLogger } from '../logger.ts';
import { startDashboardServer } from '../server.ts';
import type { ProjectConfig } from '../types.ts';
import type { CliArgs } from './args.ts';

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export async function stopRunningServer(
  ticketsRoot: string,
  timeoutMs = 3000,
): Promise<{ stopped: boolean; pid?: number; port?: number; url?: string }> {
  const existing = readServerDiscovery(ticketsRoot);
  if (!existing) return { stopped: false };
  try {
    process.kill(existing.pid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
      throw err;
    }
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(existing.pid)) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (isPidAlive(existing.pid)) {
    try {
      process.kill(existing.pid, 'SIGKILL');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ESRCH') {
        throw err;
      }
    }
    const killDeadline = Date.now() + 1000;
    while (Date.now() < killDeadline && isPidAlive(existing.pid)) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  if (isPidAlive(existing.pid)) {
    return { stopped: false, pid: existing.pid, port: existing.port, url: existing.url };
  }
  removeServerDiscovery(ticketsRoot, existing.pid);
  return { stopped: true, pid: existing.pid, port: existing.port, url: existing.url };
}

export async function runStop(args: CliArgs, config: ProjectConfig): Promise<void> {
  const result = await stopRunningServer(config.ticketsRoot);
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.stopped) {
    console.log(`STOPPED pid=${result.pid} port=${result.port}`);
  } else {
    console.log('NOT_RUNNING');
  }
}

export async function runServer(args: CliArgs, config: ProjectConfig): Promise<void> {
  if (args.restart) {
    await stopRunningServer(config.ticketsRoot);
  } else if (!args.portExplicit) {
    const existing = readServerDiscovery(config.ticketsRoot);
    if (existing) {
      console.error(
        `Server already running for ${config.projectName} at ${existing.url} (pid=${existing.pid}) — run with --status to inspect or --restart to reload`,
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
