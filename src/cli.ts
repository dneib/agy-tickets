#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { parseCliArgs } from './cli/args.ts';
import { runCliCommand } from './cli/commands.ts';

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  await runCliCommand(args);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
