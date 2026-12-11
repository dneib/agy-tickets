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
  implementedIn: string;
  branch: string;
  worktree: string;
  conversationId: string;
  spawnerId: string;
  handoff: string;
  agentState?: AgentRunState;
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
  ticketId: string;
  branch: string;
  worktree: string;
  conversationId: string;
  spawnerId: string;
  commit: string;
  summary: string;
  reason: 'handoff' | 'blocked' | 'claim';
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
  worktreeSetupCommand: string;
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
  reused?: boolean;
  error?: string;
}
