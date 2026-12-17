import type { AgentRunState, AntigravityConfig } from './types.ts';

function agHeaders(csrfToken: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': csrfToken,
  };
}

export async function createConversation(
  agConfig: AntigravityConfig,
  payload: { title: string; tags: string[]; model?: string; promptText: string },
): Promise<{ ok: true; conversationId: string } | { ok: false; error: string }> {
  try {
    const res = await fetch(
      `http://${agConfig.lsAddress}/product.v1.ConversationService/CreateConversation`,
      {
        method: 'POST',
        headers: agHeaders(agConfig.csrfToken),
        body: JSON.stringify({
          ...(agConfig.projectId ? { projectId: agConfig.projectId } : {}),
          title: payload.title,
          tags: payload.tags,
          model: payload.model ?? agConfig.model ?? 'gemini-4-hydrogen-medium',
          prompt: [{ text: payload.promptText }],
        }),
      },
    );
    if (!res.ok)
      return { ok: false, error: `CreateConversation HTTP ${res.status}: ${await res.text()}` };
    const data = (await res.json()) as { conversation?: { id?: string } };
    const conversationId = data.conversation?.id ?? '';
    if (!conversationId)
      return { ok: false, error: 'CreateConversation returned no conversation id' };
    return { ok: true, conversationId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
export function isQuotaError(message: string): boolean {
  return /429|quota|rate.?limit|exhausted|resource_exhausted/i.test(message);
}

export async function getConversationInfo(
  agConfig: AntigravityConfig,
  conversationId: string,
): Promise<{ state: AgentRunState; updateTime: string }> {
  try {
    const res = await fetch(
      `http://${agConfig.lsAddress}/product.v1.ConversationService/GetConversation`,
      {
        method: 'POST',
        headers: agHeaders(agConfig.csrfToken),
        body: JSON.stringify({ conversationId }),
        signal: AbortSignal.timeout(1500),
      },
    );
    if (!res.ok) return { state: 'unknown', updateTime: '' };
    const data = (await res.json()) as { state?: { runState?: unknown; updateTime?: unknown } };
    const rawState = typeof data.state?.runState === 'string' ? data.state.runState : '';
    const updateTime = typeof data.state?.updateTime === 'string' ? data.state.updateTime : '';
    let state: AgentRunState = 'unknown';
    if (rawState === 'RUN_STATE_RUNNING') state = 'running';
    else if (rawState === 'RUN_STATE_IDLE') state = 'idle';
    else if (rawState === 'RUN_STATE_CANCELLING') state = 'cancelling';
    return { state, updateTime };
  } catch {
    return { state: 'unknown', updateTime: '' };
  }
}

export async function getConversationRunState(
  agConfig: AntigravityConfig,
  conversationId: string,
): Promise<AgentRunState> {
  return (await getConversationInfo(agConfig, conversationId)).state;
}

export async function pinConversation(
  agConfig: AntigravityConfig,
  conversationId: string,
  pinned = true,
): Promise<boolean> {
  try {
    const res = await fetch(
      `http://${agConfig.lsAddress}/product.v1.ConversationService/UpdateConversation`,
      {
        method: 'POST',
        headers: agHeaders(agConfig.csrfToken),
        body: JSON.stringify({
          conversationId,
          annotations: pinned ? { pinned: true, archived: false } : { pinned: false },
        }),
        signal: AbortSignal.timeout(1500),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function archiveConversation(
  agConfig: AntigravityConfig,
  conversationId: string,
): Promise<boolean> {
  try {
    const res = await fetch(
      `http://${agConfig.lsAddress}/product.v1.ConversationService/UpdateConversation`,
      {
        method: 'POST',
        headers: agHeaders(agConfig.csrfToken),
        body: JSON.stringify({
          conversationId,
          annotations: { archived: true, pinned: false },
        }),
        signal: AbortSignal.timeout(1500),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function sendConversationMessage(
  agConfig: AntigravityConfig,
  conversationId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch(
      `http://${agConfig.lsAddress}/product.v1.ConversationService/SendMessage`,
      {
        method: 'POST',
        headers: agHeaders(agConfig.csrfToken),
        body: JSON.stringify({
          conversationId,
          prompt: [{ text }],
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    if (!res.ok) {
      return { ok: false, error: `SendMessage HTTP ${res.status}: ${await res.text()}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
