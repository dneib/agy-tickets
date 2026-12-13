import type { LogEntry, SnapshotResponse, SpawnResult, WorktreeReview } from './types.ts';

const specCache = new Map<string, string>();

async function postJson(path: string, payload: unknown): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function moveTicketApi(id: string, to: string): Promise<SnapshotResponse | null> {
  const res = await postJson('/api/move', { id, to });
  return res.ok ? ((await res.json()) as SnapshotResponse) : null;
}

export async function spawnAgentApi(id: string, modelOverride?: string): Promise<SnapshotResponse & { spawn: SpawnResult }> {
  const res = await postJson('/api/spawn', modelOverride ? { id, model: modelOverride } : { id });
  return (await res.json()) as SnapshotResponse & { spawn: SpawnResult };
}

export async function spawnWaveApi(): Promise<SnapshotResponse | null> {
  const res = await postJson('/api/spawn-wave', {});
  return res.ok ? ((await res.json()) as SnapshotResponse) : null;
}

export async function mergeTicketApi(id: string): Promise<{ ok: true; data: SnapshotResponse } | { ok: false; error: string }> {
  const res = await postJson('/api/merge', { id });
  if (!res.ok) return { ok: false, error: await res.text() };
  return { ok: true, data: (await res.json()) as SnapshotResponse };
}

export interface TicketEdits {
  title?: string;
  model?: string;
  scope?: string[];
  blockedBy?: string[];
  criteria?: string[];
}

export async function saveTicketEditsApi(id: string, patch: TicketEdits): Promise<{ ok: true; data: SnapshotResponse } | { ok: false; error: string }> {
  const res = await postJson('/api/update', { id, ...patch });
  if (!res.ok) return { ok: false, error: await res.text() };
  return { ok: true, data: (await res.json()) as SnapshotResponse };
}

export async function loadReviewApi(id: string): Promise<WorktreeReview | null> {
  const res = await fetch('/api/review?id=' + encodeURIComponent(id));
  if (!res.ok) return null;
  return (await res.json()) as WorktreeReview;
}

export async function triggerManualHandoffApi(id: string): Promise<{ ok: true; data: SnapshotResponse } | { ok: false; error: string }> {
  const res = await postJson('/api/handoff', {
    id,
    force: true,
    summary: 'Marked ready manually from dashboard',
  });
  if (!res.ok) return { ok: false, error: await res.text() };
  return { ok: true, data: (await res.json()) as SnapshotResponse };
}

export interface ConfigPatch {
  autoSpawn?: boolean;
  model?: string;
}

export async function updateConfigApi(patch: ConfigPatch): Promise<SnapshotResponse | null> {
  const res = await postJson('/api/config', patch);
  return res.ok ? ((await res.json()) as SnapshotResponse) : null;
}

export async function pruneDoneApi(): Promise<SnapshotResponse | null> {
  const res = await fetch('/api/prune', { method: 'POST' });
  return res.ok ? ((await res.json()) as SnapshotResponse) : null;
}

export async function createBacklogApi(title: string): Promise<SnapshotResponse | null> {
  const res = await postJson('/api/create', { title });
  return res.ok ? ((await res.json()) as SnapshotResponse) : null;
}

export async function loadSpecTextApi(specPath: string): Promise<string> {
  if (specCache.has(specPath)) return specCache.get(specPath) as string;
  const res = await fetch('/api/spec?path=' + encodeURIComponent(specPath));
  const text = res.ok ? await res.text() : 'Spec preview unavailable.';
  specCache.set(specPath, text);
  return text;
}

export interface MetricsSummary {
  totalEvents: number;
  totalCompleted: number;
  avgCycleMs: number;
  byModel: Record<string, { spawns: number; completed: number; avgCycleMs: number }>;
}

export async function fetchMetricsApi(): Promise<MetricsSummary | null> {
  const res = await fetch('/api/metrics');
  return res.ok ? ((await res.json()) as MetricsSummary) : null;
}

export interface EventHandlers {
  onOpen: () => void;
  onLogs: (entries: LogEntry[]) => void;
  onLog: (entry: LogEntry) => void;
  onSnapshot: (snapshot: SnapshotResponse) => void;
  onError: () => void;
}

export function connectEvents({ onOpen, onLogs, onLog, onSnapshot, onError }: EventHandlers): EventSource {
  const source = new EventSource('/events');
  source.onopen = onOpen;
  source.addEventListener('logs', (event) => onLogs(JSON.parse((event as MessageEvent).data) as LogEntry[]));
  source.addEventListener('log', (event) => onLog(JSON.parse((event as MessageEvent).data) as LogEntry));
  source.onmessage = (event) => onSnapshot(JSON.parse(event.data) as SnapshotResponse);
  source.onerror = onError;
  return source;
}
