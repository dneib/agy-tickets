import { createConversation, isQuotaError, pinConversation } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap } from '../markdown.ts';
import { appendMetric } from '../metrics.ts';
import { buildTicketPrompt } from '../prompt.ts';
import type { TicketStore } from '../store.ts';
import type {
  AntigravityConfig,
  ProjectConfig,
  SpawnResult,
  TicketSummary,
  WaveSkip,
} from '../types.ts';
import { ensureTicketWorktree } from '../worktree.ts';

function selectOrderedTickets(
  tickets: readonly TicketSummary[],
  ids: readonly string[],
): TicketSummary[] {
  const ordered: TicketSummary[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const needle = raw.trim();
    if (!needle) continue;
    const match =
      tickets.find((t) => t.id === needle) ??
      tickets.find((t) => t.key.toLowerCase() === needle.toLowerCase());
    if (match && !seen.has(match.id)) {
      seen.add(match.id);
      ordered.push(match);
    }
  }
  return ordered;
}
/** Spawns an Antigravity worker agent in an isolated worktree with quota fallback retries. */
export async function spawnTicketAgent(options: {
  config: ProjectConfig;
  store: TicketStore;
  ticketId: string;
  dashboardUrl?: string;
  antigravity?: AntigravityConfig | null;
  modelOverride?: string;
  baseRef?: string;
  stackedOn?: string;
  category?: string;
  logger?: Logger;
  knownInProgress?: Set<string>;
}): Promise<SpawnResult> {
  const { config, store, ticketId, dashboardUrl, modelOverride, logger } = options;
  const resultMetadata = {
    ...(options.stackedOn ? { stackedOn: options.stackedOn } : {}),
    ...(options.category ? { category: options.category } : {}),
  };
  const ticket = store.scan().tickets.find((item) => item.id === ticketId);
  if (!ticket) {
    return { ok: false, ticketId, error: 'Ticket not found' };
  }
  const agConfig =
    options.antigravity === undefined
      ? resolveAntigravityConfig(undefined, config.model)
      : options.antigravity;
  if (ticket.conversationId) {
    if (agConfig) {
      await pinConversation(agConfig, ticket.conversationId, true);
    }
    return {
      ok: true,
      ticketId: ticket.id,
      branch: ticket.branch,
      worktree: ticket.worktree,
      conversationId: ticket.conversationId,
      model: ticket.model || undefined,
      reused: true,
      ...resultMetadata,
    };
  }
  if (!agConfig) {
    return {
      ok: false,
      ticketId: ticket.id,
      error:
        'Antigravity ConversationService env (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN) is not set',
    };
  }
  const previousStatus = ticket.status;
  const rollbackStatus = (): void => {
    if (previousStatus !== 'in-progress') {
      store.move(ticket.id, previousStatus, false);
      options.knownInProgress?.delete(ticket.id);
    }
  };
  options.knownInProgress?.add(ticket.id);
  if (previousStatus !== 'in-progress') {
    store.move(ticket.id, 'in-progress', false);
  }
  let wt: Awaited<ReturnType<typeof ensureTicketWorktree>>;
  try {
    wt = await ensureTicketWorktree(config, ticket.id, { baseRef: options.baseRef });
  } catch (err) {
    rollbackStatus();
    throw err;
  }
  logger?.log('worktree.ready', {
    ticket: ticket.id,
    branch: wt.branch,
    created: wt.created,
    path: wt.path,
  });

  const primaryModel = modelOverride || ticket.model || agConfig.model || config.model;
  const candidates = [...new Set([primaryModel, ...config.fallbackModels].filter(Boolean))];
  const promptText = buildTicketPrompt(config, ticket, wt.path, wt.branch, dashboardUrl);
  const attemptCreate = (modelName: string) =>
    createConversation(agConfig, {
      title: `[${ticket.key}] ${ticket.title}`,
      tags: ['ticket', ticket.id],
      model: modelName,
      promptText,
    });

  let usedModel = primaryModel;
  let created = await attemptCreate(usedModel);

  if (!created.ok && isQuotaError(created.error)) {
    for (const fallback of candidates.slice(1)) {
      logger?.log('agent.spawn.fallback', {
        ticket: ticket.id,
        from: usedModel,
        to: fallback,
      });
      usedModel = fallback;
      created = await attemptCreate(usedModel);
      if (created.ok || !isQuotaError(created.error)) break;
    }
  }

  if (!created.ok) {
    rollbackStatus();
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
      ...resultMetadata,
    };
  }

  await pinConversation(agConfig, created.conversationId, true);

  const spawnedAt = new Date().toISOString();
  const spawnerId = process.env['ANTIGRAVITY_CONVERSATION_ID'] ?? '';
  store.updateTicketRuntime(ticket.id, {
    branch: wt.branch,
    worktree: wt.path,
    conversationId: created.conversationId,
    model: usedModel,
    spawnedAt,
    ...(spawnerId ? { spawnerId } : {}),
  });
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
    ...resultMetadata,
  };
}

/** Spawns a wave of unblocked, non-conflicting todo tickets up to maxConcurrency. */
export async function spawnReadyWave(options: {
  config: ProjectConfig;
  store: TicketStore;
  inFlightSpawns: Set<string>;
  maxConcurrency: number;
  ids?: string[];
  dashboardUrl?: string;
  antigravity: AntigravityConfig | null;
  logger?: Logger;
  knownInProgress?: Set<string>;
}): Promise<{ spawned: SpawnResult[]; skipped: WaveSkip[] }> {
  const { config, store, inFlightSpawns, maxConcurrency, ids, dashboardUrl, antigravity, logger } =
    options;
  const snapBefore = store.scan();
  const active = snapBefore.tickets.filter((t) => t.status === 'in-progress');
  const slots = Math.max(0, maxConcurrency - active.length);
  const allTodo = snapBefore.tickets.filter((t) => t.status === 'todo');
  const candidates = ids && ids.length > 0 ? selectOrderedTickets(allTodo, ids) : allTodo;
  const chosen: Array<{ id: string; scope: string[] }> = active.map((t) => ({
    id: t.id,
    scope: t.scope,
  }));
  const spawned: SpawnResult[] = [];
  const skipped: WaveSkip[] = [];

  for (const candidate of candidates) {
    if (candidate.blocked) {
      skipped.push({
        ticketId: candidate.id,
        reason: 'blocked',
        ...(candidate.blockedBy.length ? { detail: `blocked by ${candidate.blockedBy.join(', ')}` } : {}),
      });
      continue;
    }
    if (spawned.length >= slots) {
      skipped.push({
        ticketId: candidate.id,
        reason: 'concurrency',
        detail: `${active.length + spawned.length}/${maxConcurrency} slots busy`,
      });
      continue;
    }
    const conflicting = chosen.find((item) => scopesOverlap(candidate.scope, item.scope));
    if (conflicting) {
      skipped.push({
        ticketId: candidate.id,
        reason: 'conflict',
        detail: `scope overlaps ${conflicting.id}`,
      });
      continue;
    }
    if (inFlightSpawns.has(candidate.id)) {
      skipped.push({ ticketId: candidate.id, reason: 'in-flight' });
      continue;
    }
    inFlightSpawns.add(candidate.id);
    try {
      const result = await spawnTicketAgent({
        config,
        store,
        ticketId: candidate.id,
        dashboardUrl,
        antigravity,
        logger,
        knownInProgress: options.knownInProgress,
      });
      spawned.push(result);
      if (result.ok) chosen.push({ id: candidate.id, scope: candidate.scope });
    } finally {
      inFlightSpawns.delete(candidate.id);
    }
  }
  return { spawned, skipped };
}

function stackGroupKey(ticket: TicketSummary): string {
  if (ticket.spec) return `spec:${ticket.spec.toLowerCase()}`;
  if (ticket.epic) return `epic:${ticket.epic.toLowerCase()}`;
  const scope = ticket.scope[0]
    ?.trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
    .toLowerCase();
  return scope ? `scope:${scope}` : '';
}
function sliceNumber(ticket: TicketSummary): number {
  const match = `${ticket.key} ${ticket.id}`.match(/T(\d+)/i);
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}
export async function spawnStackedTickets(options: {
  config: ProjectConfig;
  store: TicketStore;
  inFlightSpawns: Set<string>;
  maxConcurrency: number;
  ids?: string[];
  category?: string;
  ticketId?: string;
  dashboardUrl?: string;
  antigravity: AntigravityConfig | null;
  logger?: Logger;
  knownInProgress?: Set<string>;
}): Promise<SpawnResult[]> {
  const {
    config,
    store,
    inFlightSpawns,
    maxConcurrency,
    ids,
    category,
    ticketId,
    dashboardUrl,
    antigravity,
    logger,
  } = options;
  const tickets = store.scan().tickets;
  const todo = tickets.filter((t) => t.status === 'todo');
  const explicitIds = ids?.map((x) => x.trim()).filter(Boolean) ?? [];
  let ordered: TicketSummary[];
  if (explicitIds.length > 0) {
    ordered = selectOrderedTickets(todo, explicitIds);
  } else {
    let group: TicketSummary[];
    if (ticketId) {
      const anchor = tickets.find((t) => t.id === ticketId);
      if (!anchor) return [];
      const key = stackGroupKey(anchor);
      group = todo.filter(
        (t) =>
          t.id === anchor.id ||
          (key !== '' && stackGroupKey(t) === key) ||
          scopesOverlap(t.scope, anchor.scope),
      );
    } else if (category) {
      const needle = category.toLowerCase();
      group = todo.filter((t) =>
        [stackGroupKey(t), t.epic, t.spec, ...t.scope].some((v) =>
          v.toLowerCase().includes(needle),
        ),
      );
    } else {
      const groups = new Map<string, TicketSummary[]>();
      for (const t of todo) {
        const key = stackGroupKey(t);
        if (!key) continue;
        const list = groups.get(key) ?? [];
        list.push(t);
        groups.set(key, list);
      }
      group = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? [];
    }
    ordered = [...group].sort(
      (a, b) => sliceNumber(a) - sliceNumber(b) || a.id.localeCompare(b.id),
    );
  }
  const active = tickets.filter((t) => t.status === 'in-progress');
  const slots = Math.max(0, maxConcurrency - active.length);
  const eligible = ordered.filter((c) => !c.blocked && !inFlightSpawns.has(c.id));
  const groupKey = eligible[0] ? stackGroupKey(eligible[0]) : '';
  const activeParent = active
    .filter((t) => t.branch && groupKey && stackGroupKey(t) === groupKey)
    .sort((a, b) => sliceNumber(b) - sliceNumber(a) || b.id.localeCompare(a.id))[0];
  let prevBranch = activeParent?.branch;
  const spawned: SpawnResult[] = [];
  for (const candidate of eligible) {
    if (spawned.length >= slots) break;
    if (inFlightSpawns.has(candidate.id)) continue;
    inFlightSpawns.add(candidate.id);
    try {
      const result = await spawnTicketAgent({
        config,
        store,
        ticketId: candidate.id,
        dashboardUrl,
        antigravity,
        baseRef: prevBranch,
        stackedOn: prevBranch,
        category,
        logger,
        knownInProgress: options.knownInProgress,
      });
      spawned.push(result);
      if (result.ok && result.branch) prevBranch = result.branch;
    } finally {
      inFlightSpawns.delete(candidate.id);
    }
  }
  return spawned;
}
