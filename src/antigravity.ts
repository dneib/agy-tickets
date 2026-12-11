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
  payload: {
    title: string;
    tags: string[];
    model?: string;
    promptText: string;
  },
): Promise<{ ok: true; conversationId: string } | { ok: false; error: string }> {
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
  if (!res.ok) {
    return { ok: false, error: `CreateConversation HTTP ${res.status}: ${await res.text()}` };
  }
  const data = (await res.json()) as { conversation?: { id?: string } };
  const conversationId = data.conversation?.id ?? '';
  if (!conversationId) {
    return { ok: false, error: 'CreateConversation returned no conversation id' };
  }
  return { ok: true, conversationId };
}

export async function getConversationRunState(
  agConfig: AntigravityConfig,
  conversationId: string,
): Promise<AgentRunState> {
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
    if (!res.ok) return 'unknown';
    const data = (await res.json()) as { state?: { runState?: string } };
    const state = data.state?.runState;
    if (state === 'RUN_STATE_RUNNING') return 'running';
    if (state === 'RUN_STATE_IDLE') return 'idle';
    if (state === 'RUN_STATE_CANCELLING') return 'cancelling';
    return 'unknown';
  } catch {
    return 'unknown';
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
          annotations: { archived: true },
        }),
        signal: AbortSignal.timeout(1500),
      },
    );
    return res.ok;
  } catch {
    return false;
  }
}
