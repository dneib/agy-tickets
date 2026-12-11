# agy-tickets

A lightweight, local Kanban board and backlog for Antigravity projects. It runs directly with Node.js, requires no dependencies or build step, and can create isolated Git worktrees for tickets.

## Start

Requires Node.js 22.18 or newer.

```bash
git submodule add https://github.com/dneib/agy-tickets.git tools/agy-tickets
node tools/agy-tickets/src/cli.ts --init
node tools/agy-tickets/src/cli.ts --doctor
node tools/agy-tickets/src/cli.ts --open
```

`--init` creates the specs and ticket directories and installs the bundled agent skills. `--doctor` checks the local setup. `--open` starts the dashboard and opens it in your browser.

## Ticket workflow

Tickets live in `docs/tickets/{backlog,todo,in-progress,done}`. Move a ticket between folders to change its status. The dashboard also provides Kanban, list, backlog, and dependency views.

```text
node tools/agy-tickets/src/cli.ts --status
node tools/agy-tickets/src/cli.ts --wait
node tools/agy-tickets/src/cli.ts --spawn-wave
```

- `--status` shows current tickets and server state.
- `--wait` listens for tickets moved into `In Progress`.
- `--spawn-wave` creates worktrees for ready, non-conflicting tickets.

For automatic worktree agents, start the dashboard from an Antigravity agent shell:

```bash
node tools/agy-tickets/src/cli.ts --auto-spawn
```

## Configuration

Create `agy-tickets.json` in the host repository root:

```json
{
  "ticketsDir": "docs/tickets",
  "specsDir": "docs/specs",
  "worktreesDir": "../my-repo-worktrees",
  "branchPrefix": "ticket/",
  "model": "gemini-4-hydrogen-medium",
  "maxConcurrency": 2,
  "verifyCommand": "pnpm test"
}
```

Useful options include `fallbackModels`, `staleMinutes`, and `worktreeSetupCommand`.

## MCP

Run the stdio MCP server with:

```bash
node tools/agy-tickets/src/cli.ts --mcp
```

It exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, and `finalize_ticket`.

## Test

```bash
npm test
```
