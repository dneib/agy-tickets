# agy-tickets

Lightweight, zero-dependency local ticket board, backlog manager, reactive watcher, and Antigravity worktree auto-spawner. Runs directly on Node `>= 22.18` with no `node_modules` and no build step.

## Features
- **Local-first Kanban + Backlog (`docs/tickets/{backlog,todo,in-progress,done}`):** Folder is status; specs auto-prune from `done/` once every sibling ticket of that spec completes.
- **High performance:** `mtimeMs` + `size` parse cache per ticket file, per-folder `fs.watch` triggers, and in-memory static UI buffers.
- **Structured terminal event logs:** Timestamped `[HH:MM:SS] <event> key=value` logs (or NDJSON with `--json`) for server lifecycle, SSE clients, filesystem changes, moves, prunes, worktrees, and agent spawns.
- **Mode 1 (`--wait-claim`):** Zero-polling reactive watcher that sleeps on `in-progress/` and exits the instant a ticket is claimed, waking the current Antigravity session.
- **Mode 2 (`--auto-spawn`) + unified `--wait` / `--wait-handoff`:** Creates an isolated git worktree (`ticket/<id>`) and calls Antigravity's `ConversationService/CreateConversation` API (`ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, defaulting to `gemini-4-hydrogen-medium`) to spawn a fresh agent conversation. Polls `GetConversation` for live `Agent: Working` / `Agent: Idle / Waiting` card badges without auto-completing tickets on `RUN_STATE_IDLE` (since Antigravity turns become idle while background tasks are still running). Workers explicitly report completion or blockers via `POST /api/handoff` (`ready` / `blocked`), waking `--wait` / `--wait-handoff` so the spawner can review, merge, and call `POST /api/finalize`. When the UI `Auto-spawn` toggle is `Off`, `--wait` / `--wait-handoff` automatically wakes on local ticket claims (`CLAIM <id>: <title>`) instead.

## Add as a Git Submodule

```bash
git submodule add https://github.com/dneib/agy-tickets.git tools/agy-tickets
node tools/agy-tickets/src/cli.ts --init
```

`--init` creates `docs/specs/` and `docs/tickets/{backlog,todo,in-progress,done}`, adds `docs/specs/` and `docs/tickets/` to `.gitignore`, and symlinks `.agents/skills/{to-spec,to-tickets,implement-ticket,ticket-board}` while preserving any existing host-specific skill overrides.

## Optional `agy-tickets.json`

Place at the host repository root to customize paths or worker prompt commands:

```json
{
  "ticketsDir": "docs/tickets",
  "specsDir": "docs/specs",
  "worktreesDir": "../my-repo-worktrees",
  "branchPrefix": "ticket/",
  "model": "flash",
  "worktreeSetupCommand": "pnpm install --prefer-offline",
  "verifyCommand": "just check && just lint && just test"
}
```

## CLI Usage

```text
agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--doctor]
            [--metrics] [--mcp] [--open]
            [--wait | --wait-handoff [--timeout <s>]]
            [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]]
            [--review <id>] [--merge <id> [--no-archive]] [--finalize <id> [--no-archive]]
            [--spawn-wave [--max-concurrency <n>]]
            [--wait-claim [--ignore a,b] [--timeout <s>]]
            [--auto-spawn] [--model <id>] [--worktree-dir <dir>]
            [--quiet] [--json]
```

## Tests

```bash
node --test tests/*.test.ts
```
