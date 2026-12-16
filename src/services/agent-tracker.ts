import { getConversationInfo } from '../antigravity.ts';
import type { Logger } from '../logger.ts';
import type { AgentRunState, AntigravityConfig, TicketStatus, TicketSummary } from '../types.ts';

const AGENT_STATE_TTL_MS = 3000;

interface CachedAgentState {
  state: AgentRunState;
  updateTime: string;
  checkedAt: number;
}

export interface AgentPollOptions {
  staleMinutes?: number;
  isStaleAlerted?: (ticketId: string) => boolean;
  onClearStaleAlert?: (ticketId: string) => void;
  onStaleAgent?: (ticket: TicketSummary, idleMinutes: number) => void;
}

/** Caches and polls Antigravity conversation run states for active tickets. */
export class AgentTracker {
  private readonly cache = new Map<string, CachedAgentState>();
  private readonly lastRunStates = new Map<string, AgentRunState>();

  shouldTrack(t: { conversationId: string; handoff: string; status: TicketStatus }): boolean {
    return Boolean(
      t.conversationId &&
      t.handoff !== 'merged' &&
      (t.status === 'in-progress' || (t.status === 'done' && t.handoff !== 'ready')),
    );
  }

  async enrich(tickets: TicketSummary[], ag: AntigravityConfig | null): Promise<void> {
    if (!ag) return;
    const now = Date.now();
    const active = tickets.filter((t) => this.shouldTrack(t));
    await Promise.all(
      active.map(async (ticket) => {
        const cached = this.cache.get(ticket.conversationId);
        if (cached && now - cached.checkedAt < AGENT_STATE_TTL_MS) {
          if (!this.lastRunStates.has(ticket.id)) this.lastRunStates.set(ticket.id, cached.state);
          ticket.agentState = cached.state;
          if (cached.updateTime) ticket.agentUpdatedAt = cached.updateTime;
          return;
        }
        const info = await getConversationInfo(ag, ticket.conversationId);
        this.cache.set(ticket.conversationId, {
          state: info.state,
          updateTime: info.updateTime,
          checkedAt: Date.now(),
        });
        this.lastRunStates.set(ticket.id, info.state);
        ticket.agentState = info.state;
        if (info.updateTime) ticket.agentUpdatedAt = info.updateTime;
      }),
    );
  }

  async checkState(ag: AntigravityConfig | null, conversationId: string): Promise<AgentRunState> {
    if (!ag) return 'unknown';
    return (await getConversationInfo(ag, conversationId)).state;
  }

  clearTicketState(ticketId: string, conversationId?: string): void {
    this.lastRunStates.delete(ticketId);
    if (conversationId) this.cache.delete(conversationId);
  }

  startPolling(
    intervalMs: number,
    getAg: () => AntigravityConfig | null,
    getTickets: () => TicketSummary[],
    logger: Logger,
    onStateChange: () => void,
    options?: AgentPollOptions,
  ): () => void {
    if (intervalMs <= 0) return () => {};
    const timer = setInterval(() => {
      const ag = getAg();
      if (!ag) return;
      const active = getTickets().filter((t) => this.shouldTrack(t));
      for (const ticket of active) {
        void getConversationInfo(ag, ticket.conversationId).then((info) => {
          const prevState = this.lastRunStates.get(ticket.id);
          this.lastRunStates.set(ticket.id, info.state);
          this.cache.set(ticket.conversationId, {
            state: info.state,
            updateTime: info.updateTime,
            checkedAt: Date.now(),
          });
          if (prevState !== undefined && prevState !== info.state) {
            logger.log('agent.state', { ticket: ticket.id, from: prevState, to: info.state });
            onStateChange();
          }
          if (info.state === 'running') {
            options?.onClearStaleAlert?.(ticket.id);
          } else if (
            info.state === 'idle' &&
            ticket.status === 'in-progress' &&
            !ticket.handoff &&
            options?.staleMinutes &&
            options.staleMinutes > 0 &&
            options.onStaleAgent &&
            !options.isStaleAlerted?.(ticket.id)
          ) {
            const refIso = info.updateTime || ticket.spawnedAt;
            const refMs = refIso ? Date.parse(refIso) : Number.NaN;
            if (!Number.isNaN(refMs)) {
              const idleMinutes = Math.floor((Date.now() - refMs) / 60_000);
              if (idleMinutes >= options.staleMinutes) {
                options.onStaleAgent(ticket, idleMinutes);
              }
            }
          }
        });
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }
}
