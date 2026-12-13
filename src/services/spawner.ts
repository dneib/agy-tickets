import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createConversation, isQuotaError } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap, upsertTicketFields } from '../markdown.ts';
import { appendMetric } from '../metrics.ts';
import { buildTicketPrompt } from '../prompt.ts';
import type { TicketStore } from '../store.ts';
import type { AntigravityConfig, ProjectConfig, SpawnResult } from '../types.ts';
import { ensureTicketWorktree } from '../worktree.ts';

/** Spawns an Antigravity worker agent in an isolated worktree with quota fallback retries. */
export async function spawnTicketAgent(options: {
  config: ProjectConfig;
  store: TicketStore;
  ticketId: string;
  dashboardUrl?: string;
  antigravity?: AntigravityConfig | null;
  modelOverride?: string;
  logger?: Logger;
}): Promise<SpawnResult> {
  const { config, store, ticketId, dashboardUrl, modelOverride, logger } = options;
  const ticket = store.scan().tickets.find((item) => item.id === ticketId);
  if (!ticket) {
    return { ok: false, ticketId, error: 'Ticket not found' };
  }
  if (ticket.conversationId) {
    return {
      ok: true,
      ticketId: ticket.id,
      branch: ticket.branch,
      worktree: ticket.worktree,
      conversationId: ticket.conversationId,
      model: ticket.model || undefined,
      reused: true,
    };
  }
  const agConfig =
    options.antigravity === undefined
      ? resolveAntigravityConfig(undefined, config.model)
      : options.antigravity;
  if (!agConfig) {
    return {
      ok: false,
      ticketId: ticket.id,
      error:
        'Antigravity ConversationService env (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN) is not set',
    };
  }
  if (ticket.status !== 'in-progress') {
    store.move(ticket.id, 'in-progress', false);
  }
  const wt = ensureTicketWorktree(config, ticket.id);
  logger?.log('worktree.ready', {
    ticket: ticket.id,
    branch: wt.branch,
    created: wt.created,
    path: wt.path,
  });

  const primaryModel = modelOverride || ticket.model || agConfig.model || config.model;
  const candidates = [...new Set([primaryModel, ...config.fallbackModels].filter(Boolean))];
  const promptText = buildTicketPrompt(config, ticket, wt.path, wt.branch, dashboardUrl);
  let usedModel = primaryModel;
  let created = await createConversation(agConfig, {
    title: `[${ticket.key}] ${ticket.title}`,
    tags: ['ticket', ticket.id],
    model: usedModel,
    promptText,
  });

  if (!created.ok && isQuotaError(created.error)) {
    for (const fallback of candidates.slice(1)) {
      logger?.log('agent.spawn.fallback', {
        ticket: ticket.id,
        from: usedModel,
        to: fallback,
      });
      usedModel = fallback;
      created = await createConversation(agConfig, {
        title: `[${ticket.key}] ${ticket.title}`,
        tags: ['ticket', ticket.id],
        model: usedModel,
        promptText,
      });
      if (created.ok || !isQuotaError(created.error)) break;
    }
  }

  if (!created.ok) {
    logger?.log('agent.spawn.error', { ticket: ticket.id, error: created.error });
    const fallbackSuggested = candidates.find((m) => m !== usedModel);
    return {
      ok: false,
      ticketId: ticket.id,
      branch: wt.branch,
      worktree: wt.path,
      model: usedModel,
      ...(fallbackSuggested ? { fallbackSuggested } : {}),
      error: created.error,
    };
  }

  const spawnedAt = new Date().toISOString();
  const ticketFile = join(config.ticketsRoot, 'in-progress', `${ticket.id}.md`);
  if (existsSync(ticketFile)) {
    const spawnerId = process.env['ANTIGRAVITY_CONVERSATION_ID'] ?? '';
    upsertTicketFields(ticketFile, {
      Branch: wt.branch,
      Worktree: wt.path,
      Conversation: created.conversationId,
      Model: usedModel,
      'Spawned at': spawnedAt,
      ...(spawnerId ? { Spawner: spawnerId } : {}),
    });
  }
  appendMetric(config.ticketsRoot, {
    ts: spawnedAt,
    event: 'spawn',
    ticketId: ticket.id,
    model: usedModel,
  });
  logger?.log('agent.spawn', {
    ticket: ticket.id,
    conversation: created.conversationId,
    branch: wt.branch,
    model: usedModel,
  });

  return {
    ok: true,
    ticketId: ticket.id,
    branch: wt.branch,
    worktree: wt.path,
    conversationId: created.conversationId,
    model: usedModel,
    reused: false,
  };
}

/** Spawns a wave of unblocked, non-conflicting todo tickets up to maxConcurrency. */
export async function spawnReadyWave(options: {
  config: ProjectConfig;
  store: TicketStore;
  inFlightSpawns: Set<string>;
  maxConcurrency: number;
  dashboardUrl?: string;
  antigravity: AntigravityConfig | null;
  logger?: Logger;
}): Promise<SpawnResult[]> {
  const { config, store, inFlightSpawns, maxConcurrency, dashboardUrl, antigravity, logger } =
    options;
  const snapBefore = store.scan();
  const active = snapBefore.tickets.filter((t) => t.status === 'in-progress');
  const slots = Math.max(0, maxConcurrency - active.length);
  const ready = snapBefore.tickets.filter((t) => t.status === 'todo' && !t.blocked);
  const chosenScopes = active.map((t) => t.scope);
  const spawned: SpawnResult[] = [];

  for (const candidate of ready) {
    if (spawned.length >= slots) break;
    if (chosenScopes.some((scope) => scopesOverlap(candidate.scope, scope))) continue;
    if (inFlightSpawns.has(candidate.id)) continue;
    inFlightSpawns.add(candidate.id);
    try {
      const result = await spawnTicketAgent({
        config,
        store,
        ticketId: candidate.id,
        dashboardUrl,
        antigravity,
        logger,
      });
      spawned.push(result);
      if (result.ok) chosenScopes.push(candidate.scope);
    } finally {
      inFlightSpawns.delete(candidate.id);
    }
  }
  return spawned;
}
