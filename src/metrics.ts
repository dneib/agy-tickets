import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MetricsRecord, MetricsSummary } from './types.ts';

const METRICS_FILE = '.agy-tickets-metrics.jsonl';
const COMPLETION_EVENTS = new Set<MetricsRecord['event']>(['handoff', 'merge', 'finalize']);

interface ModelAccumulator {
  spawns: number;
  completed: number;
  totalDurationMs: number;
  completedWithDuration: number;
}

function createAccumulator(): ModelAccumulator {
  return { spawns: 0, completed: 0, totalDurationMs: 0, completedWithDuration: 0 };
}

function computeAverage(totalMs: number, count: number): number {
  return count > 0 ? Math.round(totalMs / count) : 0;
}

function isValidDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

/** Appends one NDJSON metric event to docs/tickets/.agy-tickets-metrics.jsonl. */
export function appendMetric(ticketsRoot: string, record: MetricsRecord): void {
  try {
    appendFileSync(join(ticketsRoot, METRICS_FILE), `${JSON.stringify(record)}\n`, 'utf8');
  } catch {
    // Never fail ticket operations if metrics cannot be written
  }
}

/** Reads and parses valid NDJSON metric records from disk. */
export function readMetricRecords(ticketsRoot: string): MetricsRecord[] {
  const filePath = join(ticketsRoot, METRICS_FILE);
  if (!existsSync(filePath)) return [];

  const records: MetricsRecord[] = [];
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        records.push(parsed as MetricsRecord);
      }
    } catch {
      continue;
    }
  }
  return records;
}

/** Summarizes cycle-time and model throughput from parsed metric records without double-counting completions. */
export function summarizeMetricRecords(records: readonly MetricsRecord[]): MetricsSummary {
  const byModelRaw: Record<string, ModelAccumulator> = {};
  const completedTickets = new Set<string>();
  let totalCompleted = 0;
  let totalDurationMs = 0;
  let completedWithDuration = 0;

  for (const rec of records) {
    const modelKey = rec.model || 'unknown';
    const bucket = (byModelRaw[modelKey] ??= createAccumulator());

    if (rec.event === 'spawn') {
      bucket.spawns++;
      if (rec.ticketId) completedTickets.delete(rec.ticketId);
      continue;
    }

    if (!COMPLETION_EVENTS.has(rec.event)) continue;
    if (rec.ticketId && completedTickets.has(rec.ticketId)) continue;
    if (rec.ticketId) completedTickets.add(rec.ticketId);

    bucket.completed++;
    totalCompleted++;
    if (isValidDuration(rec.durationMs)) {
      bucket.totalDurationMs += rec.durationMs;
      bucket.completedWithDuration++;
      totalDurationMs += rec.durationMs;
      completedWithDuration++;
    }
  }

  const byModel: MetricsSummary['byModel'] = {};
  for (const [model, data] of Object.entries(byModelRaw)) {
    byModel[model] = {
      spawns: data.spawns,
      completed: data.completed,
      avgCycleMs: computeAverage(data.totalDurationMs, data.completedWithDuration),
    };
  }

  return {
    totalEvents: records.length,
    totalCompleted,
    avgCycleMs: computeAverage(totalDurationMs, completedWithDuration),
    byModel,
  };
}

/** Summarizes cycle-time and model throughput from the local NDJSON metrics ledger. */
export function summarizeMetrics(ticketsRoot: string): MetricsSummary {
  return summarizeMetricRecords(readMetricRecords(ticketsRoot));
}
