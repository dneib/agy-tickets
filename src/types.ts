export type TicketStatus = 'backlog' | 'todo' | 'in-progress' | 'done';

export const STATUSES: readonly TicketStatus[] = ['backlog', 'todo', 'in-progress', 'done'];

export const SAFE_ID_RE = /^[a-zA-Z0-9._-]+$/;

export type AgentRunState = 'running' | 'idle' | 'cancelling' | 'unknown';

export interface TicketSummary {
  id: string;
  key: string;
  title: string;
  fullTitle: string;
  epic: string;
  status: TicketStatus;
  spec: string;
  blockedBy: string[];
  blocked: boolean;
  scope: string[];
  model: string;
  implementedIn: string;
  branch: string;
  worktree: string;
  conversationId: string;
  spawnerId: string;
  spawnedAt: string;
  handoff: string;
  agentState?: AgentRunState;
  agentUpdatedAt?: string;
  conflictsWith?: string[];
  criteria: string[];
  updatedAt: string;
}

export interface LogEntry {
  ts: string;
  clock: string;
  event: string;
  fields: Record<string, string | number | boolean>;
  line: string;
}

export interface HandoffEvent {
  seq?: number;
  ticketId: string;
  branch: string;
  worktree: string;
  conversationId: string;
  spawnerId: string;
  commit: string;
  summary: string;
  reason: 'handoff' | 'blocked' | 'claim' | 'stale' | 'merged' | 'aborted';
  ts: string;
}

export interface ProjectConfig {
  repoRoot: string;
  projectName: string;
  ticketsRoot: string;
  specsRoot: string;
  worktreesDir: string;
  branchPrefix: string;
  model: string;
  maxConcurrency: number;
  fallbackModels: string[];
  staleMinutes: number;
  worktreeSetupCommand: string;
  reuseWorktrees: boolean;
  autoRefill: boolean;
  archiveOnMerge: boolean;
  verifyCommand: string;
}

export interface AntigravityConfig {
  lsAddress: string;
  csrfToken: string;
  projectId?: string;
  model?: string;
}

export interface DashboardAutomation {
  autoSpawn: boolean;
  antigravityReady: boolean;
  model: string;
  maxConcurrency?: number;
  fallbackModels?: string[];
  staleMinutes?: number;
}

export interface DashboardSnapshot {
  projectName: string;
  ticketsRoot: string;
  total: number;
  percentDone: number;
  counts: {
    backlog: number;
    todo: number;
    inProgress: number;
    done: number;
    ready: number;
    blocked: number;
    prunable: number;
  };
  automation: DashboardAutomation;
  specs: string[];
  generatedAt: string;
  tickets: TicketSummary[];
}

export interface SpawnResult {
  ok: boolean;
  ticketId: string;
  branch?: string;
  worktree?: string;
  conversationId?: string;
  model?: string;
  fallbackSuggested?: string;
  reused?: boolean;
  stackedOn?: string;
  category?: string;
  error?: string;
}

export interface WaveSkip {
  ticketId: string;
  reason: 'concurrency' | 'conflict' | 'in-flight' | 'blocked';
  detail?: string;
}

export interface WorktreeReview {
  ticketId: string;
  branch: string;
  baseBranch: string;
  worktree: string;
  exists: boolean;
  clean: boolean;
  dirtyFiles: string[];
  aheadCount: number;
  commits: string[];
  diffStat: string;
  mergeable: boolean;
  mergeError?: string;
}

export interface MetricsRecord {
  ts: string;
  event: 'spawn' | 'handoff' | 'blocked' | 'merge' | 'finalize';
  ticketId: string;
  model?: string;
  durationMs?: number;
  commit?: string;
}

export interface MetricsSummary {
  totalEvents: number;
  totalCompleted: number;
  avgCycleMs: number;
  byModel: Record<string, { spawns: number; completed: number; avgCycleMs: number }>;
}

export interface TicketRuntimeState {
  branch?: string;
  worktree?: string;
  conversationId?: string;
  spawnerId?: string;
  spawnedAt?: string;
  handoff?: string;
  implementedIn?: string;
  model?: string;
  staleAlertedAt?: string;
}

export interface PersistedRuntimeState {
  automation?: {
    autoSpawn?: boolean;
    model?: string;
  };
  tickets: Record<string, TicketRuntimeState>;
}

export interface ServerDiscoveryInfo {
  pid: number;
  port: number;
  url: string;
  startedAt: string;
}
