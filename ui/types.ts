/**
 * Browser-side type definitions for the ticket dashboard.
 * These mirror the server shapes in src/types.ts but are standalone: the UI is
 * served to the browser and stripped of types at serve time (no build step).
 */

export type TicketStatus = 'backlog' | 'todo' | 'in-progress' | 'done';

export type AgentRunState = 'running' | 'idle' | 'cancelling' | 'unknown';

export interface Ticket {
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

export interface Automation {
  autoSpawn: boolean;
  antigravityReady: boolean;
  model: string;
  maxConcurrency?: number;
  fallbackModels?: string[];
  staleMinutes?: number;
}

export interface SnapshotCounts {
  backlog: number;
  todo: number;
  inProgress: number;
  done: number;
  ready: number;
  blocked: number;
  prunable: number;
}

export interface Snapshot {
  projectName: string;
  ticketsRoot: string;
  total: number;
  percentDone: number;
  counts: SnapshotCounts;
  automation: Automation;
  specs: string[];
  generatedAt: string;
  tickets: Ticket[];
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
  error?: string;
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

export interface LogEntry {
  ts: string;
  clock: string;
  event: string;
  fields: Record<string, string | number | boolean>;
  line: string;
}

/** Snapshot plus the optional extras the server appends to specific responses. */
export interface SnapshotResponse extends Snapshot {
  spawn?: SpawnResult;
  spawned?: SpawnResult[];
  merged?: { ok: true; commit: string; baseBranch: string; warning?: string };
  pruned?: string[];
  warning?: string;
}

export type ViewMode = 'board' | 'list' | 'backlog' | 'graph';

/**
 * The superset of options the app passes to every view renderer. Each renderer
 * only reads the fields it needs (board/list/backlog/graph), matching the
 * original "pass everything, use a subset" pattern.
 */
export interface ViewOptions {
  workspaceEl: HTMLElement;
  items: Ticket[];
  latest: Snapshot | null;
  selectedTicketId: string | null;
  getDraggedId: () => string | null;
  clearDraggedId: () => void;
  onMoveTicket: (id: string, to: string) => void;
}
