import { createInterface } from 'node:readline';
import { createTicketClient, type TicketClient } from './client.ts';
import type { ProjectConfig, TicketStatus } from './types.ts';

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
  {
    name: 'abort_ticket',
    description:
      'Archive conversation, remove worktree and branch, clear runtime state, and return an in-progress ticket to todo.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, archive: { type: 'boolean' } },
      required: ['id'],
    },
  },
  {
    name: 'spawn_ticket',
    description: 'Create an isolated git worktree and spawn an Antigravity worker for a ticket.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, model: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'spawn_wave',
    description: 'Spawn a wave of unblocked, non-conflicting todo tickets up to maxConcurrency.',
    inputSchema: {
      type: 'object',
      properties: {
        maxConcurrency: { type: 'number' },
        ids: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'spawn_stacked',
    description:
      'Spawn todo tickets sequentially in order with each branch based on its predecessor.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        maxConcurrency: { type: 'number' },
        category: { type: 'string' },
        id: { type: 'string' },
      },
    },
  },
  {
    name: 'merge_ticket',
    description:
      'Merge a clean ticket branch into the base branch, clean up worktree, and archive.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, archive: { type: 'boolean' } },
      required: ['id'],
    },
  },
  {
    name: 'send_followup',
    description: 'Send a follow-up message to an active or idle ticket agent conversation.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, message: { type: 'string' } },
      required: ['id', 'message'],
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

function readString(args: Record<string, unknown>, key: string): string {
  return typeof args[key] === 'string' ? args[key] : '';
}

function readOptionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const v = args[key];
  if (!Array.isArray(v)) return undefined;
  const items = v
    .filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    .map((x) => x.trim());
  return items.length > 0 ? items : undefined;
}

function readOptionalString(args: Record<string, unknown>, key: string): string | undefined {
  return typeof args[key] === 'string' ? args[key] : undefined;
}

function readBoolean(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  return typeof args[key] === 'boolean' ? args[key] : fallback;
}

function readOptionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  return typeof args[key] === 'number' ? args[key] : undefined;
}

type ToolHandler = (
  client: TicketClient,
  args: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  list_tickets: async (client) => textResult(await client.list()),
  create_backlog: async (client, args) => {
    const created = await client.createBacklog(readString(args, 'title'));
    return created ? textResult(created) : textResult('Title required', true);
  },
  move_ticket: async (client, args) => {
    const moved = await client.move(readString(args, 'id'), readString(args, 'to') as TicketStatus);
    return moved ? textResult(moved) : textResult('Ticket or status invalid', true);
  },
  review_ticket: async (client, args) => textResult(await client.review(readString(args, 'id'))),
  handoff_ticket: async (client, args) => {
    const commit = readOptionalString(args, 'commit');
    const summary = readOptionalString(args, 'summary');
    const status =
      args['status'] === 'blocked' || args['status'] === 'ready' ? args['status'] : undefined;
    const force = typeof args['force'] === 'boolean' ? args['force'] : undefined;
    return textResult(
      await client.handoff({
        id: readString(args, 'id'),
        ...(commit !== undefined ? { commit } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(force !== undefined ? { force } : {}),
      }),
    );
  },
  finalize_ticket: async (client, args) =>
    textResult(await client.finalize(readString(args, 'id'), readBoolean(args, 'archive', true))),
  abort_ticket: async (client, args) =>
    textResult(await client.abort(readString(args, 'id'), readBoolean(args, 'archive', true))),
  spawn_ticket: async (client, args) =>
    textResult(await client.spawn(readString(args, 'id'), readOptionalString(args, 'model'))),
  spawn_wave: async (client, args) =>
    textResult(
      await client.spawnWave(
        readOptionalNumber(args, 'maxConcurrency'),
        readOptionalStringArray(args, 'ids'),
      ),
    ),
  spawn_stacked: async (client, args) =>
    textResult(
      await client.spawnStacked({
        ids: readOptionalStringArray(args, 'ids'),
        maxConcurrency: readOptionalNumber(args, 'maxConcurrency'),
        category: readOptionalString(args, 'category'),
        ticketId: readOptionalString(args, 'id'),
      }),
    ),
  merge_ticket: async (client, args) =>
    textResult(await client.merge(readString(args, 'id'), readBoolean(args, 'archive', true))),
  send_followup: async (client, args) =>
    textResult(await client.followup(readString(args, 'id'), readString(args, 'message'))),
};

/** Handles one JSON-RPC 2.0 MCP request against local store + optional dashboard HTTP API. */
export async function handleMcpRequest(
  req: JsonRpcRequest,
  ctx: { config: ProjectConfig; port?: number },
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

  const toolName = readString(params, 'name');
  const handler = TOOL_HANDLERS[toolName];
  if (!handler) {
    return { jsonrpc: '2.0', id, result: textResult(`Unknown tool: ${toolName}`, true) };
  }

  const args = (params['arguments'] as Record<string, unknown> | undefined) ?? {};
  const client = createTicketClient({
    config: ctx.config,
    ...(ctx.port !== undefined ? { port: ctx.port, portExplicit: true } : {}),
  });

  try {
    return { jsonrpc: '2.0', id, result: await handler(client, args) };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      result: textResult(err instanceof Error ? err.message : String(err), true),
    };
  }
}

/** Runs a newline-delimited JSON-RPC 2.0 MCP server on stdin/stdout. */
export function startMcpServer(ctx: { config: ProjectConfig; port?: number }): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}
`,
      );
      return;
    }
    void handleMcpRequest(parsed, ctx).then((reply) => {
      if (reply)
        process.stdout.write(`${JSON.stringify(reply)}
`);
    });
  });
}
