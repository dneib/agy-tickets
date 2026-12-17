import type { Logger } from '../logger.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { SseHub } from '../http/sse.ts';
import type { TicketStore } from '../store.ts';
import type {
  AntigravityConfig,
  DashboardSnapshot,
  HandoffEvent,
  ProjectConfig,
} from '../types.ts';
import type { AgentTracker } from './agent-tracker.ts';

export interface WorkflowContext {
  config: ProjectConfig;
  store: TicketStore;
  tracker: AgentTracker;
  logger: Logger;
  knownInProgress: Set<string>;
  inFlightSpawns: Set<string>;
  getAutoSpawn: () => boolean;
  setAutoSpawn: (value: boolean) => void;
  getSelectedModel: () => string;
  setSelectedModel: (value: string) => void;
  getDashboardUrl: () => string;
  currentAgConfig: () => AntigravityConfig | null;
  emitTicketEvent: (
    ticket: Partial<import('../types.ts').TicketSummary> & { id: string },
    reason: HandoffEvent['reason'],
    overrides?: { commit?: string; summary?: string; ts?: string; notifyOnly?: boolean },
  ) => HandoffEvent;
  clearTicketEvents: (ticketId: string) => void;
  spawnWave?: () => Promise<{ spawned: import('../types.ts').SpawnResult[] }>;
  buildSnapshot: (enrichAgentState?: boolean) => Promise<DashboardSnapshot>;
  broadcast: () => Promise<void>;
}

export interface WorkflowOptions {
  config: ProjectConfig;
  store: TicketStore;
  tracker: AgentTracker;
  sse: SseHub;
  handoffBus: HandoffBus;
  logger: Logger;
  autoSpawn: boolean;
  selectedModel: string;
  antigravityOverride?: Partial<AntigravityConfig> | null;
}

export interface TicketUpdatePatch {
  title?: string;
  scope?: string[];
  blockedBy?: string[];
  model?: string;
  criteria?: string[];
}

export interface HandoffInput {
  id: string;
  commit: string;
  summary: string;
  status: 'ready' | 'blocked';
  force: boolean;
}

export interface WorkflowConfigPatch {
  autoSpawn?: boolean;
  model?: string;
}
