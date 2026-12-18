import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { archiveConversation, pinConversation, sendConversationMessage } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import { ServiceError } from '../errors.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { SseHub } from '../http/sse.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap, updateTicketEditableFields } from '../markdown.ts';
import { appendMetric } from '../metrics.ts';
import { readSpecDocument, TicketStore } from '../store.ts';
import {
  SAFE_ID_RE,
  STATUSES,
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
import {
  cleanupTicketWorktree,
  inspectTicketWorktree,
  mergeAndCleanupWorktree,
} from '../worktree.ts';
import type { AgentTracker } from './agent-tracker.ts';
import { spawnReadyWave, spawnTicketAgent } from './spawner.ts';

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

function computeDurationMs(spawnedAt: string): number | undefined {
  if (!spawnedAt) return undefined;
  const durationMs = Math.max(0, Date.now() - Date.parse(spawnedAt));
  return Number.isNaN(durationMs) ? undefined : durationMs;
}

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
  private autoSpawn: boolean;
  private selectedModel: string;
  private dashboardUrl = '';
  private broadcastInFlight: Promise<void> | null = null;
  private broadcastQueued = false;
  private mergeChain: Promise<unknown> = Promise.resolve();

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
  }

  private requireTicket(id: string): TicketSummary {
    const ticket = this.store.scan().tickets.find((item) => item.id === id);
    if (!ticket) throw new ServiceError(404, 'Ticket not found');
    return ticket;
  }

  private async finishConversation(
    conversationId: string | undefined,
    shouldArchive: boolean,
  ): Promise<void> {
    const ag = this.currentAgConfig();
    if (!conversationId || !ag) return;
    if (shouldArchive) {
      await archiveConversation(ag, conversationId);
    } else {
      await pinConversation(ag, conversationId, false);
    }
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
    overrides?: { commit?: string; summary?: string; ts?: string; notifyOnly?: boolean },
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
    if (!overrides?.notifyOnly) {
      this.logger.log(reason === 'claim' ? 'ticket.claim' : 'agent.handoff', {
        ticket: evt.ticketId,
        reason: evt.reason,
        commit: evt.commit || undefined,
        branch: evt.branch || undefined,
      });
    }
    return this.handoffBus.emit(evt, { notifyOnly: overrides?.notifyOnly });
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

  async move(
    id: string,
    to: string,
  ): Promise<DashboardSnapshot & { spawn?: SpawnResult; warning?: string }> {
    if (!STATUSES.includes(to as TicketStatus)) {
      throw new ServiceError(400, 'Invalid target status');
    }
    const targetStatus = to as TicketStatus;
    const preTicket = this.store.scan().tickets.find((t) => t.id === id);
    if (targetStatus === 'in-progress') this.knownInProgress.add(id);
    else this.knownInProgress.delete(id);

    const moved = this.store.move(id, targetStatus);
    if (!moved) {
      if (targetStatus === 'in-progress') this.knownInProgress.delete(id);
      throw new ServiceError(404, 'Ticket not found');
    }
    if (moved.movedFrom === 'in-progress' && targetStatus !== 'in-progress') {
      this.store.updateTicketRuntime(id, { staleAlertedAt: '' });
      this.tracker.clearTicketState(id, preTicket?.conversationId);
    }

    this.logger.log('ticket.move', {
      ticket: id,
      from: moved.movedFrom,
      to: targetStatus,
      pruned: moved.pruned.length || undefined,
    });
    if (moved.pruned.length > 0) {
      this.logger.log('ticket.prune', {
        count: moved.pruned.length,
        tickets: moved.pruned.join(','),
      });
    }

    let warning: string | undefined;
    const ag = this.currentAgConfig();
    if (
      targetStatus === 'done' &&
      preTicket?.conversationId &&
      preTicket.handoff !== 'ready' &&
      preTicket.handoff !== 'merged'
    ) {
      const state = await this.tracker.checkState(ag, preTicket.conversationId);
      if (state === 'running') {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} is still running — wait for /api/handoff before merging`;
        this.logger.log('ticket.move.warning', { ticket: id, reason: 'agent-still-running' });
      } else {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} has not called /api/handoff yet (may still have background tasks running)`;
        this.logger.log('ticket.move.warning', { ticket: id, reason: 'handoff-not-received' });
      }
    }

    let spawn: SpawnResult | undefined;
    if (targetStatus === 'in-progress' && moved.movedFrom !== 'in-progress') {
      if (this.autoSpawn && !this.inFlightSpawns.has(id)) {
        this.inFlightSpawns.add(id);
        try {
          spawn = await spawnTicketAgent({
            config: this.config,
            store: this.store,
            ticketId: id,
            dashboardUrl: this.dashboardUrl,
            antigravity: ag,
            logger: this.logger,
          });
        } finally {
          this.inFlightSpawns.delete(id);
        }
      } else if (!this.autoSpawn) {
        this.emitTicketEvent(preTicket ?? { id }, 'claim', { summary: preTicket?.title ?? id });
      }
    }

    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return {
      ...snapshot,
      ...(spawn ? { spawn } : {}),
      ...(warning ? { warning } : {}),
    };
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

  async review(id: string): Promise<WorktreeReview> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    const review = await inspectTicketWorktree(this.config, id);
    if (!review.exists) {
      const ticket = this.store.scan().tickets.find((item) => item.id === id);
      if (ticket?.handoff === 'merged') {
        return {
          ...review,
          mergeError: `Ticket already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
        };
      }
    }
    return review;
  }

  async merge(
    id: string,
    options?: boolean | { archive?: boolean; refill?: boolean },
  ): Promise<
    DashboardSnapshot & {
      merged: { ok: true; commit: string; baseBranch: string; warning?: string };
      pruned: string[];
      refilled?: SpawnResult[];
    }
  > {
    const run = this.mergeChain.then(() => this.executeMerge(id, options));
    this.mergeChain = run.catch(() => {});
    return run;
  }

  private async executeMerge(
    id: string,
    options?: boolean | { archive?: boolean; refill?: boolean },
  ): Promise<
    DashboardSnapshot & {
      merged: { ok: true; commit: string; baseBranch: string; warning?: string };
      pruned: string[];
      refilled?: SpawnResult[];
    }
  > {
    const shouldArchive =
      typeof options === 'boolean' ? options : (options?.archive ?? this.config.archiveOnMerge);
    const shouldRefill =
      typeof options === 'object' && options?.refill !== undefined
        ? options.refill
        : this.config.autoRefill && this.autoSpawn;
    const ticket = this.requireTicket(id);
    if (ticket.handoff === 'merged') {
      throw new ServiceError(
        409,
        `Ticket ${ticket.id} is already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
      );
    }
    const merged = await mergeAndCleanupWorktree(this.config, id);
    if (!merged.ok) {
      throw new ServiceError(409, merged.error);
    }
    await this.finishConversation(ticket.conversationId, shouldArchive);
    this.store.updateTicketRuntime(ticket.id, {
      implementedIn: merged.commit,
      handoff: 'merged',
      staleAlertedAt: '',
    });
    this.knownInProgress.delete(ticket.id);
    this.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.handoffBus.clearTicket(ticket.id);
    this.emitTicketEvent(ticket, 'merged', {
      commit: merged.commit,
      summary: 'Merged into base branch',
      notifyOnly: true,
    });
    if (ticket.status !== 'done') {
      this.store.move(ticket.id, 'done', false);
    }
    const pruned = this.store.pruneCompleted({ skipActiveWorktrees: true });
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'merge',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: merged.commit,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.logger.log('ticket.merge', { ticket: id, commit: merged.commit, pruned: pruned.length });
    if (merged.warning) {
      this.logger.log('ticket.merge.warning', { ticket: id, warning: merged.warning });
    }
    let refilled: SpawnResult[] | undefined;
    if (shouldRefill) {
      const wave = await this.spawnWave();
      refilled = wave.spawned;
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, merged, pruned, ...(refilled ? { refilled } : {}) };
  }

  async update(id: string, patch: TicketUpdatePatch): Promise<DashboardSnapshot> {
    const ticket = this.requireTicket(id);
    const ticketPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (!existsSync(ticketPath)) {
      throw new ServiceError(404, 'Ticket file not found');
    }
    updateTicketEditableFields(ticketPath, patch);
    if (patch.model !== undefined) {
      this.store.updateTicketRuntime(id, { model: patch.model.trim() });
    }
    this.logger.log('ticket.update', { ticket: id });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return snapshot;
  }

  async handoff(input: HandoffInput): Promise<DashboardSnapshot & { handoff: HandoffEvent }> {
    const ticket = this.requireTicket(input.id);
    if (ticket.handoff === 'merged') {
      throw new ServiceError(409, `Ticket ${ticket.id} is already merged`);
    }
    if (input.status === 'ready' && ticket.worktree && !input.force) {
      const review = await inspectTicketWorktree(this.config, ticket.id);
      if (review.exists && (!review.clean || review.aheadCount === 0)) {
        const reason = !review.clean
          ? `Worktree has ${review.dirtyFiles.length} uncommitted change(s) — commit first or pass force`
          : `Branch ${review.branch} has no commits ahead of ${review.baseBranch} — commit first or pass force`;
        throw new ServiceError(409, reason, { review });
      }
    }
    this.store.updateTicketRuntime(ticket.id, {
      ...(input.status === 'ready' && input.commit ? { implementedIn: input.commit } : {}),
      handoff: input.status,
    });
    if (input.status === 'ready' && ticket.status !== 'done') {
      this.knownInProgress.delete(ticket.id);
      this.store.move(ticket.id, 'done', true);
    }
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: input.status === 'blocked' ? 'blocked' : 'handoff',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: input.commit || ticket.implementedIn || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    const handoff = this.emitTicketEvent(
      ticket,
      input.status === 'blocked' ? 'blocked' : 'handoff',
      {
        commit: input.commit || ticket.implementedIn,
        summary:
          input.summary ||
          (input.status === 'blocked'
            ? 'Agent reported a blocker'
            : 'Ready for spawner review and merge'),
      },
    );
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, handoff };
  }

  async finalize(id: string, archive?: boolean): Promise<DashboardSnapshot & { pruned: string[] }> {
    const shouldArchive = archive ?? this.config.archiveOnMerge;
    const ticket = this.requireTicket(id);
    await this.finishConversation(ticket.conversationId, shouldArchive);
    this.store.updateTicketRuntime(ticket.id, { handoff: 'merged', staleAlertedAt: '' });
    this.knownInProgress.delete(ticket.id);
    this.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.handoffBus.clearTicket(ticket.id);
    if (ticket.status !== 'done') {
      this.store.move(ticket.id, 'done', false);
    }
    const pruned = this.store.pruneCompleted({ skipActiveWorktrees: true });
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'finalize',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.logger.log('ticket.finalize', { ticket: id, pruned: pruned.length });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, pruned };
  }

  async abort(
    id: string,
    archive?: boolean,
  ): Promise<
    DashboardSnapshot & {
      aborted: {
        ticketId: string;
        removedWorktree: boolean;
        removedBranch: boolean;
        warning?: string;
      };
    }
  > {
    const shouldArchive = archive ?? this.config.archiveOnMerge;
    const ticket = this.requireTicket(id);
    await this.finishConversation(ticket.conversationId, shouldArchive);
    const cleanup = await cleanupTicketWorktree(this.config, ticket.id);
    this.knownInProgress.delete(ticket.id);
    this.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.handoffBus.clearTicket(ticket.id);
    this.emitTicketEvent(ticket, 'aborted', {
      summary: 'Ticket aborted and returned to todo',
      notifyOnly: true,
    });
    this.store.deleteTicketRuntime(ticket.id);
    if (ticket.status === 'in-progress') {
      this.store.move(ticket.id, 'todo', false);
    }
    this.logger.log('ticket.abort', {
      ticket: id,
      removedWorktree: cleanup.removedWorktree,
      removedBranch: cleanup.removedBranch,
    });
    if (cleanup.warning) {
      this.logger.log('ticket.abort.warning', { ticket: id, warning: cleanup.warning });
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, aborted: { ticketId: ticket.id, ...cleanup } };
  }

  async updateConfig(patch: WorkflowConfigPatch): Promise<DashboardSnapshot> {
    let changed = false;
    if (typeof patch.autoSpawn === 'boolean') {
      this.autoSpawn = patch.autoSpawn;
      changed = true;
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.selectedModel = patch.model.trim();
      changed = true;
    }
    if (changed) {
      this.store.updateAutomationState({
        autoSpawn: this.autoSpawn,
        model: this.selectedModel,
      });
      this.logger.log('config.update', {
        autoSpawn: this.autoSpawn,
        model: this.selectedModel,
      });
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return snapshot;
  }

  async prune(): Promise<DashboardSnapshot & { pruned: string[] }> {
    const pruned = this.store.pruneCompleted();
    this.logger.log('ticket.prune', {
      count: pruned.length,
      tickets: pruned.join(',') || 'none',
    });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, pruned };
  }

  async createBacklog(title: string): Promise<DashboardSnapshot & { created: TicketSummary }> {
    const created = this.store.createBacklog(title);
    if (!created) {
      throw new ServiceError(400, 'Ticket title required');
    }
    this.logger.log('ticket.create', { ticket: created.id, title: created.title });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, created };
  }

  readSpec(specPath: string): string {
    const content = readSpecDocument(this.config.repoRoot, this.config.specsRoot, specPath);
    if (content === null) {
      throw new ServiceError(404, 'Spec not found');
    }
    return content;
  }

  async sendFollowup(id: string, message: string): Promise<{ ok: true; conversationId: string }> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    const text = message.trim();
    if (!text) {
      throw new ServiceError(400, 'Message required');
    }
    const ticket = this.requireTicket(id);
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
