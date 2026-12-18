#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseCliArgs } from './cli/args.ts';
import { runCliCommand } from './cli/commands.ts';

export async function main(): Promise<void> {
  try {
    const args = parseCliArgs(process.argv.slice(2));
    await runCliCommand(args);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}

function resolveEntrypoint(argv1: string): string {
  try {
    return realpathSync(argv1);
  } catch {
    return argv1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolveEntrypoint(process.argv[1])).href) {
  void main();
}
