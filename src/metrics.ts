import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MetricsRecord, MetricsSummary } from './types.ts';

const METRICS_FILE = '.agy-tickets-metrics.jsonl';

/** Appends one NDJSON metric event to docs/tickets/.agy-tickets-metrics.jsonl. */
export function appendMetric(ticketsRoot: string, record: MetricsRecord): void {
  try {
    appendFileSync(join(ticketsRoot, METRICS_FILE), `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Never fail ticket operations if metrics cannot be written
  }
}

/** Summarizes cycle-time and model throughput from the local NDJSON metrics ledger. */
export function summarizeMetrics(ticketsRoot: string): MetricsSummary {
  const filePath = join(ticketsRoot, METRICS_FILE);
  if (!existsSync(filePath)) {
    return { totalEvents: 0, totalCompleted: 0, avgCycleMs: 0, byModel: {} };
  }
  const lines = readFileSync(filePath, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const byModelRaw: Record<
    string,
    { spawns: number; completed: number; totalMs: number; completedWithDuration: number }
  > = {};
  let totalEvents = 0;
  let totalCompleted = 0;
  let totalMs = 0;
  let completedWithDuration = 0;

  for (const line of lines) {
    let rec: MetricsRecord;
    try {
      rec = JSON.parse(line) as MetricsRecord;
    } catch {
      continue;
    }
    totalEvents++;
    const modelKey = rec.model || 'unknown';
    const bucket = (byModelRaw[modelKey] ??= {
      spawns: 0,
      completed: 0,
      totalMs: 0,
      completedWithDuration: 0,
    });
    if (rec.event === 'spawn') {
      bucket.spawns++;
    } else if (rec.event === 'handoff') {
      bucket.completed++;
      totalCompleted++;
      if (typeof rec.durationMs === 'number' && rec.durationMs >= 0) {
        bucket.totalMs += rec.durationMs;
        bucket.completedWithDuration++;
        totalMs += rec.durationMs;
        completedWithDuration++;
      }
    }
  }

  const byModel: MetricsSummary['byModel'] = {};
  for (const [model, data] of Object.entries(byModelRaw)) {
    byModel[model] = {
      spawns: data.spawns,
      completed: data.completed,
      avgCycleMs:
        data.completedWithDuration > 0 ? Math.round(data.totalMs / data.completedWithDuration) : 0,
    };
  }
  return {
    totalEvents,
    totalCompleted,
    avgCycleMs: completedWithDuration > 0 ? Math.round(totalMs / completedWithDuration) : 0,
    byModel,
  };
}
