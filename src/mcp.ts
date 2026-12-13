import { createInterface } from 'node:readline';
import { TicketStore } from './store.ts';
import type { ProjectConfig } from './types.ts';
import { inspectTicketWorktree } from './worktree.ts';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const MCP_TOOLS = [
  {
    name: 'list_tickets',
    description: 'List all local tickets across backlog, todo, in-progress, and done.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_backlog',
    description: 'Create a new backlog ticket in docs/tickets/backlog/.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
    },
  },
  {
    name: 'move_ticket',
    description: 'Move a ticket between backlog, todo, in-progress, and done.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        to: { type: 'string', enum: ['backlog', 'todo', 'in-progress', 'done'] },
      },
      required: ['id', 'to'],
    },
  },
  {
    name: 'review_ticket',
    description:
      'Inspect git status, commits ahead, diff stat, and dry-run mergeability for a ticket worktree.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'handoff_ticket',
    description: 'Notify the running dashboard server that a ticket is ready or blocked.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        commit: { type: 'string' },
        summary: { type: 'string' },
        status: { type: 'string', enum: ['ready', 'blocked'] },
        force: { type: 'boolean' },
      },
      required: ['id'],
    },
  },
  {
    name: 'finalize_ticket',
    description: 'Archive conversation and prune finalized ticket on the dashboard.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, archive: { type: 'boolean' } },
      required: ['id'],
    },
  },
];

function textResult(data: unknown, isError = false): Record<string, unknown> {
  return {
    content: [
      { type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

/** Handles one JSON-RPC 2.0 MCP request against local store + optional dashboard HTTP API. */
export async function handleMcpRequest(
  req: JsonRpcRequest,
  ctx: { config: ProjectConfig; port: number },
): Promise<Record<string, unknown> | null> {
  const method = req.method ?? '';
  if (req.id === undefined || method.startsWith('notifications/')) {
    return null;
  }
  const id = req.id;
  const params = req.params ?? {};
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'agy-tickets', version: '0.1.0' },
      },
    };
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }
  if (method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  const toolName = typeof params['name'] === 'string' ? params['name'] : '';
  const args = (params['arguments'] as Record<string, unknown> | undefined) ?? {};
  const store = new TicketStore(ctx.config.ticketsRoot, ctx.config.projectName);
  const baseUrl = `http://127.0.0.1:${ctx.port}`;

  try {
    if (toolName === 'list_tickets') {
      return { jsonrpc: '2.0', id, result: textResult(store.scan()) };
    }
    if (toolName === 'create_backlog') {
      const title = typeof args['title'] === 'string' ? args['title'] : '';
      const created = store.createBacklog(title);
      if (!created) return { jsonrpc: '2.0', id, result: textResult('Title required', true) };
      return { jsonrpc: '2.0', id, result: textResult(created) };
    }
    if (toolName === 'move_ticket') {
      const ticketId = typeof args['id'] === 'string' ? args['id'] : '';
      const to = typeof args['to'] === 'string' ? args['to'] : '';
      const res = await fetch(`${baseUrl}/api/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: ticketId, to }),
        signal: AbortSignal.timeout(2000),
      }).catch(() => null);
      if (res?.ok) return { jsonrpc: '2.0', id, result: textResult(await res.json()) };
      const moved = store.move(ticketId, to as 'backlog' | 'todo' | 'in-progress' | 'done');
      if (!moved)
        return { jsonrpc: '2.0', id, result: textResult('Ticket or status invalid', true) };
      return { jsonrpc: '2.0', id, result: textResult(moved) };
    }
    if (toolName === 'review_ticket') {
      const ticketId = typeof args['id'] === 'string' ? args['id'] : '';
      return {
        jsonrpc: '2.0',
        id,
        result: textResult(inspectTicketWorktree(ctx.config, ticketId)),
      };
    }
    if (toolName === 'handoff_ticket') {
      const res = await fetch(`${baseUrl}/api/handoff`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      const text = await res.text();
      return { jsonrpc: '2.0', id, result: textResult(text, !res.ok) };
    }
    if (toolName === 'finalize_ticket') {
      const res = await fetch(`${baseUrl}/api/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      const text = await res.text();
      return { jsonrpc: '2.0', id, result: textResult(text, !res.ok) };
    }
    return { jsonrpc: '2.0', id, result: textResult(`Unknown tool: ${toolName}`, true) };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: textResult(err instanceof Error ? err.message : String(err), true),
    };
  }
}

/** Runs a newline-delimited JSON-RPC 2.0 MCP server on stdin/stdout. */
export function startMcpServer(ctx: { config: ProjectConfig; port: number }): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`,
      );
      return;
    }
    void handleMcpRequest(parsed, ctx).then((reply) => {
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  });
}
