import { get as httpGet } from 'node:http';
import type { DashboardSnapshot, HandoffEvent } from '../types.ts';
import type { CliArgs as ParsedCliArgs } from './args.ts';

async function postJson<T>(url: string, body: unknown, label: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`${label} HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export async function runStatus(args: ParsedCliArgs): Promise<void> {
  try {
    const res = await fetch(`http://127.0.0.1:${args.port}/api/tickets`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const snap = (await res.json()) as DashboardSnapshot;
    if (args.json) {
      console.log(JSON.stringify({ running: true, port: args.port, ...snap }, null, 2));
    } else {
      console.log(
        `RUNNING url=http://127.0.0.1:${args.port} autoSpawn=${snap.automation.autoSpawn} antigravity=${snap.automation.antigravityReady} model=${snap.automation.model} backlog=${snap.counts.backlog} todo=${snap.counts.todo} inProgress=${snap.counts.inProgress} done=${snap.counts.done}`,
      );
    }
  } catch {
    if (args.json) {
      console.log(JSON.stringify({ running: false, port: args.port }, null, 2));
    } else {
      console.log(`STOPPED port=${args.port}`);
    }
    process.exitCode = 1;
  }
}

export async function runHandoff(args: ParsedCliArgs): Promise<void> {
  const status = args.blocked ? 'blocked' : 'ready';
  const data = await postJson<DashboardSnapshot & { handoff?: HandoffEvent }>(
    `http://127.0.0.1:${args.port}/api/handoff`,
    {
      id: args.handoffId,
      commit: args.commit ?? '',
      summary: args.summary ?? '',
      status,
      force: args.force,
    },
    'handoff',
  );
  if (args.json) {
    console.log(JSON.stringify(data.handoff ?? data, null, 2));
  } else {
    console.log(
      `HANDOFF_SENT ${args.handoffId} status=${status} commit=${data.handoff?.commit || args.commit || 'none'}`,
    );
  }
}

export async function runFinalize(args: ParsedCliArgs): Promise<void> {
  const data = await postJson<DashboardSnapshot & { pruned?: string[] }>(
    `http://127.0.0.1:${args.port}/api/finalize`,
    { id: args.finalizeId, archive: !args.noArchive },
    'finalize',
  );
  if (args.json) {
    console.log(JSON.stringify({ id: args.finalizeId, pruned: data.pruned ?? [] }, null, 2));
  } else {
    console.log(
      `FINALIZED ${args.finalizeId} pruned=${data.pruned?.length ? data.pruned.join(',') : 'none'}`,
    );
  }
}

export async function runWaitHandoff(args: ParsedCliArgs): Promise<void> {
  const query = args.timeout ? `?timeout=${args.timeout}` : '';
  const { status, body } = await new Promise<{ status: number; body: string }>(
    (resolveReq, rejectReq) => {
      const req = httpGet(
        `http://127.0.0.1:${args.port}/api/wait-handoff${query}`,
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () =>
            resolveReq({
              status: res.statusCode ?? 0,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.setTimeout(0);
      req.on('error', rejectReq);
    },
  );
  if (status === 204) {
    process.exitCode = 124;
    return;
  }
  if (status < 200 || status >= 300) {
    throw new Error(`wait-handoff HTTP ${status}: ${body}`);
  }
  const evt = JSON.parse(body) as HandoffEvent;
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

export async function runMerge(args: ParsedCliArgs): Promise<void> {
  const data = await postJson<
    DashboardSnapshot & {
      merged?: { commit: string; baseBranch: string };
      pruned?: string[];
    }
  >(
    `http://127.0.0.1:${args.port}/api/merge`,
    { id: args.mergeId, archive: !args.noArchive },
    'merge',
  );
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

export async function runSpawnWave(args: ParsedCliArgs): Promise<void> {
  const data = await postJson<
    DashboardSnapshot & { spawned?: { ok: boolean; ticketId: string }[] }
  >(
    `http://127.0.0.1:${args.port}/api/spawn-wave`,
    args.maxConcurrency ? { maxConcurrency: args.maxConcurrency } : {},
    'spawn-wave',
  );
  if (args.json) {
    console.log(JSON.stringify(data.spawned ?? [], null, 2));
  } else {
    const okCount = (data.spawned ?? []).filter((s) => s.ok).length;
    console.log(`SPAWN_WAVE spawned=${okCount}`);
  }
}
