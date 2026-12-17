import type { TicketClient } from '../client.ts';
import type { CliArgs as ParsedCliArgs } from './args.ts';

export async function runStatus(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const res = await client.status();
  if (res.running && res.snapshot) {
    const snap = res.snapshot;
    if (args.json) {
      console.log(JSON.stringify({ running: true, port: res.port, ...snap }, null, 2));
    } else {
      console.log(
        `RUNNING url=${res.url} autoSpawn=${snap.automation.autoSpawn} antigravity=${snap.automation.antigravityReady} model=${snap.automation.model} backlog=${snap.counts.backlog} todo=${snap.counts.todo} inProgress=${snap.counts.inProgress} done=${snap.counts.done}`,
      );
    }
    return;
  }
  if (args.json) {
    console.log(JSON.stringify({ running: false, port: res.port }, null, 2));
  } else {
    console.log(`STOPPED port=${res.port}`);
  }
  process.exitCode = 1;
}

export async function runHandoff(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const status = args.blocked ? 'blocked' : 'ready';
  const data = await client.handoff({
    id: args.handoffId!,
    commit: args.commit ?? '',
    summary: args.summary ?? '',
    status,
    force: args.force,
  });
  if (args.json) {
    console.log(JSON.stringify(data.handoff ?? data, null, 2));
  } else {
    console.log(
      `HANDOFF_SENT ${args.handoffId} status=${status} commit=${data.handoff?.commit || args.commit || 'none'}`,
    );
  }
}

export async function runFinalize(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const data = await client.finalize(args.finalizeId!, !args.noArchive);
  if (args.json) {
    console.log(JSON.stringify({ id: args.finalizeId, pruned: data.pruned ?? [] }, null, 2));
  } else {
    console.log(
      `FINALIZED ${args.finalizeId} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
    );
  }
}

export async function runAbort(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const data = await client.abort(args.abortId!, !args.noArchive);
  if (args.json) {
    console.log(JSON.stringify({ id: args.abortId, aborted: data.aborted }, null, 2));
  } else {
    console.log(
      `ABORTED ${args.abortId} worktreeRemoved=${Boolean(data.aborted?.removedWorktree)} branchRemoved=${Boolean(data.aborted?.removedBranch)}`,
    );
  }
}

export async function runWaitHandoff(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const evt = await client.waitHandoff(args.timeout);
  if (!evt) {
    process.exitCode = 124;
    return;
  }
  if (args.json) {
    console.log(JSON.stringify(evt, null, 2));
  } else if (evt.reason === 'claim') {
    console.log(`CLAIM ${evt.ticketId}: ${evt.summary}`);
  } else {
    console.log(
      `HANDOFF ${evt.ticketId} branch=${evt.branch} worktree=${evt.worktree} commit=${evt.commit || 'none'} reason=${evt.reason}: ${evt.summary}`,
    );
  }
}

export async function runMove(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const result = await client.move(args.moveId!, args.moveTo!);
  if (!result) {
    throw new Error(`Ticket not found: ${args.moveId}`);
  }
  if (args.json) {
    console.log(JSON.stringify({ id: args.moveId, to: args.moveTo, result }, null, 2));
  } else {
    console.log(`MOVED ${args.moveId} to=${args.moveTo}`);
  }
}

export async function runMerge(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const data = await client.merge(args.mergeId!, !args.noArchive);
  if (args.json) {
    console.log(
      JSON.stringify({ id: args.mergeId, merged: data.merged, pruned: data.pruned ?? [] }, null, 2),
    );
  } else {
    console.log(
      `MERGED ${args.mergeId} commit=${data.merged?.commit || 'none'} base=${data.merged?.baseBranch || 'HEAD'} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
    );
  }
}

export async function runSpawnStacked(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const data = await client.spawnStacked({
    maxConcurrency: args.maxConcurrency,
    category: args.category,
    ids: args.ids,
  });
  if (args.json) {
    console.log(JSON.stringify(data.spawned ?? [], null, 2));
  } else {
    const okCount = (data.spawned ?? []).filter((x) => x.ok).length;
    console.log(`SPAWN_STACKED spawned=${okCount}`);
  }
}

export async function runSpawnWave(args: ParsedCliArgs, client: TicketClient): Promise<void> {
  const data = await client.spawnWave(args.maxConcurrency, args.ids);
  const spawned = data.spawned ?? [];
  const skipped = data.skipped ?? [];
  if (args.json) {
    console.log(JSON.stringify({ spawned, skipped }, null, 2));
  } else {
    const okCount = spawned.filter((s) => s.ok).length;
    console.log(`SPAWN_WAVE spawned=${okCount} skipped=${skipped.length}`);
    for (const item of skipped) {
      console.log(
        `- skipped ${item.ticketId} (${item.reason}${item.detail ? `: ${item.detail}` : ''})`,
      );
    }
  }
}
