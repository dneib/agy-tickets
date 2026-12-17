import { pinConversation, sendConversationMessage } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import { ServiceError } from '../errors.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { SseHub } from '../http/sse.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap } from '../markdown.ts';
import { TicketStore } from '../store.ts';
import {
  SAFE_ID_RE,
  type AntigravityConfig,
  type DashboardSnapshot,
  type HandoffEvent,
  type ProjectConfig,
  type SpawnResult,
  type TicketStatus,
  type TicketSummary,
  type WaveSkip,
  type WorktreeReview,
} from '../types.ts';
import type { AgentTracker } from './agent-tracker.ts';
import { spawnReadyWave, spawnStackedTickets, spawnTicketAgent } from './spawner.ts';
import { WorkflowLifecycleService } from './workflow-lifecycle.ts';
import { WorkflowStateService } from './workflow-state.ts';
import type {
  HandoffInput,
  TicketUpdatePatch,
  WorkflowConfigPatch,
  WorkflowContext,
  WorkflowOptions,
} from './workflow.types.ts';

/** Coordinates ticket state transitions, handoffs, merges, and SSE broadcasts. */
export class WorkflowService {
  private readonly config: ProjectConfig;
  private readonly store: TicketStore;
  private readonly tracker: AgentTracker;
  private readonly sse: SseHub;
  private readonly handoffBus: HandoffBus;
  private readonly logger: Logger;
  private readonly antigravityOverride: Partial<AntigravityConfig> | null | undefined;
  private readonly knownInProgress: Set<string>;
  private readonly inFlightSpawns = new Set<string>();
  private readonly stateService: WorkflowStateService;
  private readonly lifecycleService: WorkflowLifecycleService;
  private autoSpawn: boolean;
  private selectedModel: string;
  private dashboardUrl = '';
  private broadcastInFlight: Promise<void> | null = null;
  private broadcastQueued = false;

  constructor(options: WorkflowOptions) {
    this.config = options.config;
    this.store = options.store;
    this.tracker = options.tracker;
    this.sse = options.sse;
    this.handoffBus = options.handoffBus;
    this.logger = options.logger;
    this.autoSpawn = options.autoSpawn;
    this.selectedModel = options.selectedModel;
    this.antigravityOverride = options.antigravityOverride;
    this.knownInProgress = new Set(
      this.store
        .scan()
        .tickets.filter((t) => t.status === 'in-progress')
        .map((t) => t.id),
    );

    const context: WorkflowContext = {
      config: this.config,
      store: this.store,
      tracker: this.tracker,
      logger: this.logger,
      knownInProgress: this.knownInProgress,
      inFlightSpawns: this.inFlightSpawns,
      getAutoSpawn: () => this.autoSpawn,
      setAutoSpawn: (value) => {
        this.autoSpawn = value;
      },
      getSelectedModel: () => this.selectedModel,
      setSelectedModel: (value) => {
        this.selectedModel = value;
      },
      getDashboardUrl: () => this.dashboardUrl,
      currentAgConfig: () => this.currentAgConfig(),
      emitTicketEvent: (ticket, reason, overrides) =>
        this.emitTicketEvent(ticket, reason, overrides),
      clearTicketEvents: (ticketId) => this.handoffBus.clearTicket(ticketId),
      buildSnapshot: (enrich) => this.buildSnapshot(enrich),
      broadcast: () => this.broadcast(),
    };
    this.stateService = new WorkflowStateService(context);
    this.lifecycleService = new WorkflowLifecycleService(context);
  }

  setDashboardUrl(url: string): void {
    this.dashboardUrl = url;
  }

  isAutoSpawn(): boolean {
    return this.autoSpawn;
  }

  currentAgConfig(): AntigravityConfig | null {
    return resolveAntigravityConfig(
      this.antigravityOverride === null
        ? null
        : { ...this.antigravityOverride, model: this.selectedModel },
      this.selectedModel,
    );
  }

  async buildSnapshot(enrichAgentState = false): Promise<DashboardSnapshot> {
    const ag = this.currentAgConfig();
    const snapshot = this.store.scan({
      autoSpawn: this.autoSpawn,
      antigravityReady: Boolean(ag),
      model: ag?.model ?? this.selectedModel,
      maxConcurrency: this.config.maxConcurrency,
      fallbackModels: this.config.fallbackModels,
      staleMinutes: this.config.staleMinutes,
    });
    const inProgress = snapshot.tickets.filter((t) => t.status === 'in-progress');
    for (const ticket of snapshot.tickets) {
      if (ticket.scope.length === 0) continue;
      const conflicts = inProgress
        .filter((other) => other.id !== ticket.id && scopesOverlap(ticket.scope, other.scope))
        .map((other) => other.key);
      if (conflicts.length > 0) ticket.conflictsWith = conflicts;
    }
    if (enrichAgentState) {
      await this.tracker.enrich(snapshot.tickets, ag);
    }
    return snapshot;
  }

  async broadcast(): Promise<void> {
    if (!this.sse.hasClients()) return;
    if (this.broadcastInFlight) {
      this.broadcastQueued = true;
      return this.broadcastInFlight;
    }
    this.broadcastInFlight = (async () => {
      try {
        do {
          this.broadcastQueued = false;
          if (!this.sse.hasClients()) break;
          this.sse.broadcastSnapshot(await this.buildSnapshot(true));
        } while (this.broadcastQueued);
      } catch (err) {
        this.logger.log('sse.broadcast.error', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.broadcastInFlight = null;
      }
    })();
    return this.broadcastInFlight;
  }

  private emitTicketEvent(
    ticket: Partial<TicketSummary> & { id: string },
    reason: HandoffEvent['reason'],
    overrides?: { commit?: string; summary?: string; ts?: string },
  ): HandoffEvent {
    const evt: HandoffEvent = {
      ticketId: ticket.id,
      branch: ticket.branch ?? '',
      worktree: ticket.worktree ?? '',
      conversationId: ticket.conversationId ?? '',
      spawnerId: ticket.spawnerId ?? '',
      commit: overrides?.commit ?? ticket.implementedIn ?? '',
      summary: overrides?.summary ?? ticket.title ?? ticket.id,
      reason,
      ts: overrides?.ts ?? new Date().toISOString(),
    };
    this.logger.log(reason === 'claim' ? 'ticket.claim' : 'agent.handoff', {
      ticket: evt.ticketId,
      reason: evt.reason,
      commit: evt.commit || undefined,
      branch: evt.branch || undefined,
    });
    this.handoffBus.emit(evt);
    return evt;
  }

  handleFsChange(evt: { status: TicketStatus; filename: string | null }): void {
    this.logger.log('fs.change', { folder: evt.status, file: evt.filename || undefined });
    const currentInProgress = this.store.scan().tickets.filter((t) => t.status === 'in-progress');
    const currentIds = new Set(currentInProgress.map((t) => t.id));
    for (const id of this.knownInProgress) {
      if (!currentIds.has(id)) {
        this.knownInProgress.delete(id);
        this.store.updateTicketRuntime(id, { staleAlertedAt: '' });
        this.tracker.clearTicketState(id);
      }
    }
    for (const ticket of currentInProgress) {
      if (this.knownInProgress.has(ticket.id)) continue;
      this.knownInProgress.add(ticket.id);
      if (this.autoSpawn) {
        if (!ticket.conversationId && !this.inFlightSpawns.has(ticket.id)) {
          this.inFlightSpawns.add(ticket.id);
          void spawnTicketAgent({
            config: this.config,
            store: this.store,
            ticketId: ticket.id,
            dashboardUrl: this.dashboardUrl,
            antigravity: this.currentAgConfig(),
            logger: this.logger,
            knownInProgress: this.knownInProgress,
          })
            .catch((err: unknown) => {
              this.logger.log('agent.spawn.error', {
                ticket: ticket.id,
                error: err instanceof Error ? err.message : String(err),
              });
            })
            .finally(() => {
              this.inFlightSpawns.delete(ticket.id);
              void this.broadcast();
            });
        }
      } else {
        this.emitTicketEvent(ticket, 'claim');
      }
    }
    void this.broadcast();
  }

  move(id: string, to: string) {
    return this.stateService.move(id, to);
  }

  async spawn(
    id: string,
    modelOverride?: string,
  ): Promise<{ status: number; body: DashboardSnapshot & { spawn: SpawnResult } }> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    if (this.inFlightSpawns.has(id)) {
      throw new ServiceError(409, 'Spawn already in progress');
    }
    this.inFlightSpawns.add(id);
    let spawn: SpawnResult;
    try {
      spawn = await spawnTicketAgent({
        config: this.config,
        store: this.store,
        ticketId: id,
        dashboardUrl: this.dashboardUrl,
        antigravity: this.currentAgConfig(),
        modelOverride,
        logger: this.logger,
        knownInProgress: this.knownInProgress,
      });
    } finally {
      this.inFlightSpawns.delete(id);
    }
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { status: spawn.ok ? 200 : 502, body: { ...snapshot, spawn } };
  }

  async spawnWave(
    options?: number | { maxConcurrency?: number; ids?: string[] },
  ): Promise<DashboardSnapshot & { spawned: SpawnResult[]; skipped: WaveSkip[] }> {
    const requestedMax = typeof options === 'number' ? options : options?.maxConcurrency;
    const ids = typeof options === 'object' ? options?.ids : undefined;
    const limit =
      typeof requestedMax === 'number' && requestedMax > 0
        ? requestedMax
        : this.config.maxConcurrency;
    const { spawned, skipped } = await spawnReadyWave({
      config: this.config,
      store: this.store,
      inFlightSpawns: this.inFlightSpawns,
      maxConcurrency: limit,
      ids,
      dashboardUrl: this.dashboardUrl,
      antigravity: this.currentAgConfig(),
      logger: this.logger,
      knownInProgress: this.knownInProgress,
    });
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { ...snapshot, spawned, skipped };
  }

  async spawnStacked(
    options: {
      maxConcurrency?: number;
      ids?: string[];
      category?: string;
      ticketId?: string;
    } = {},
  ): Promise<DashboardSnapshot & { spawned: SpawnResult[] }> {
    const limit =
      typeof options.maxConcurrency === 'number' && options.maxConcurrency > 0
        ? options.maxConcurrency
        : this.config.maxConcurrency;
    const spawned = await spawnStackedTickets({
      config: this.config,
      store: this.store,
      inFlightSpawns: this.inFlightSpawns,
      maxConcurrency: limit,
      ids: options.ids,
      category: options.category,
      ticketId: options.ticketId,
      dashboardUrl: this.dashboardUrl,
      antigravity: this.currentAgConfig(),
      logger: this.logger,
      knownInProgress: this.knownInProgress,
    });
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { ...snapshot, spawned };
  }

  review(id: string): Promise<WorktreeReview> {
    return this.stateService.review(id);
  }

  merge(id: string, shouldArchive = true) {
    return this.lifecycleService.merge(id, shouldArchive);
  }

  update(id: string, patch: TicketUpdatePatch) {
    return this.stateService.update(id, patch);
  }

  handoff(input: HandoffInput) {
    return this.lifecycleService.handoff(input);
  }

  finalize(id: string, shouldArchive = true) {
    return this.lifecycleService.finalize(id, shouldArchive);
  }

  abort(id: string, shouldArchive = true) {
    return this.lifecycleService.abort(id, shouldArchive);
  }

  updateConfig(patch: WorkflowConfigPatch) {
    return this.stateService.updateConfig(patch);
  }

  prune() {
    return this.stateService.prune();
  }

  createBacklog(title: string) {
    return this.stateService.createBacklog(title);
  }

  readSpec(specPath: string): string {
    return this.stateService.readSpec(specPath);
  }

  async sendFollowup(id: string, message: string): Promise<{ ok: true; conversationId: string }> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    const text = message.trim();
    if (!text) {
      throw new ServiceError(400, 'Message required');
    }
    const ticket = this.store.scan().tickets.find((item) => item.id === id);
    if (!ticket) {
      throw new ServiceError(404, 'Ticket not found');
    }
    if (!ticket.conversationId) {
      throw new ServiceError(409, 'Ticket has no active agent conversation');
    }
    const ag = this.currentAgConfig();
    if (!ag) {
      throw new ServiceError(503, 'Antigravity ConversationService env is not configured');
    }
    const sent = await sendConversationMessage(ag, ticket.conversationId, text);
    if (!sent.ok) {
      throw new ServiceError(502, sent.error);
    }
    await pinConversation(ag, ticket.conversationId, true);
    this.logger.log('agent.followup', { ticket: id, conversation: ticket.conversationId });
    return { ok: true, conversationId: ticket.conversationId };
  }

  isStaleAlerted(ticketId: string): boolean {
    return Boolean(this.store.readRuntimeState().tickets[ticketId]?.staleAlertedAt);
  }

  clearStaleAlert(ticketId: string): void {
    if (!this.isStaleAlerted(ticketId)) return;
    this.store.updateTicketRuntime(ticketId, { staleAlertedAt: '' });
  }

  notifyStaleAgent(ticket: TicketSummary, idleMinutes: number): void {
    if (this.isStaleAlerted(ticket.id)) return;
    const now = new Date().toISOString();
    this.store.updateTicketRuntime(ticket.id, { staleAlertedAt: now });
    this.emitTicketEvent(ticket, 'stale', {
      summary: `Agent has been idle for ${idleMinutes}m without calling /api/handoff`,
      ts: now,
    });
  }
}
