# agy-tickets

[![CI](https://github.com/dneib/agy-tickets/actions/workflows/ci.yml/badge.svg)](https://github.com/dneib/agy-tickets/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/agy-tickets)](https://www.npmjs.com/package/agy-tickets)
[![Node.js >=22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Lightweight, zero-dependency local Kanban ticket board, backlog manager, git worktree auto-spawner, and stdio MCP server for Antigravity projects. Runs on Node `>= 22.18` with zero runtime dependencies.

![Example project (example-app) — live Kanban board showing an active Antigravity worker (Agent: Working), a completed handoff (Handoff: Ready), and queued/blocked tickets](.github/assets/dashboard.png)
_Example project (`example-app`): live Kanban board tracking an active Antigravity worker (`Agent: Working`), a ready handoff (`Handoff: Ready`), and blocked/ready follow-up tickets._

## Why `agy-tickets`?

- **Fresh context per ticket (save quota & prevent context rot):** Long single-chat agent sessions accumulate megabytes of stale tool output, dead ends, and repeated file reads — burning through model quota and degrading code quality. With `agy-tickets`, you align on a spec once (`to-spec` → `--review-spec` → `to-tickets`), slice it into small, self-contained tickets with explicit `Scope:` and `Acceptance Criteria`, and spawn a **fresh, isolated Antigravity conversation + git worktree** for each ticket. Every worker starts clean with only the context it needs, and you can assign right-sized models per ticket (`flash`, `gemini-4-hydrogen-low`, `gemini-4-neon-high`, etc.) instead of running everything on your most expensive model.
- **Observe & intervene before anything goes off the rails:** The dashboard polls active Antigravity sessions in real time (`Agent: Working`, `Agent: Idle <N>m`, `Handoff: Ready`, `Blocked`) and previews `git merge-tree` mergeability and `diffStat` before anything touches `main`. If a worker drifts or misses an edge case, open its drawer to send a mid-flight **follow-up instruction**, review its commits, merge cleanly, or `--abort` and reset the ticket back to `todo/`.
- **Safe parallel execution:** Non-conflicting tickets fan out across parallel git worktrees (`--spawn-wave`) while overlapping `Scope:` paths are highlighted before merge conflicts occur.

![Example project (example-app) — ticket drawer showing Agent: Working, mid-flight follow-up input, Merge & Finalize, and live Diff & Merge Readiness](.github/assets/dashboard-drawer.png)
_Example project (`example-app`): ticket drawer for observing a live `Agent: Working` session, steering it mid-flight with a follow-up instruction, and verifying `Clean` / `Mergeable` diff readiness before merging._

## Features

- **Local-first Kanban + Backlog (`docs/tickets/{backlog,todo,in-progress,done}`):** Folder is status; completed specs auto-prune from `done/` once every sibling ticket of that spec finishes (skipping active worktrees until merged). Runtime agent bindings and UI toggles persist atomically in `.agy-tickets-state.json`, and active daemons register in `.agy-tickets-server.json` for automatic repo-scoped CLI/MCP discovery without `--port`.
- **Unified reactive loop (`--wait` / `--wait-handoff`):** Follows the dashboard UI's `Auto-spawn` toggle using unlimited long-polling (`node:http`). When `Auto-spawn` is **Off**, dragging a ticket to `In Progress` wakes the listener with `CLAIM <id>: <title>`; when **On**, it spawns an isolated worktree agent and waits for explicit handoff or stale escalation (`HANDOFF <id> ... reason=handoff|blocked|stale`).
- **Worktree orchestration & safety:**
  - **Reusable worktree slots (`reuseWorktrees: true`):** Reuses persistent `slot-1`, `slot-2`, ... directories across tickets using `git clean -fd` and detached HEAD on merge/abort, preserving gitignored build caches (`target/`, `node_modules/`, `.venv/`, `build/`).
  - **Scope conflict detection:** Highlights overlapping `Scope:` paths/directories/globs across `in-progress` tickets (`Conflict: <keys>`).
  - **Wave spawning (`--spawn-wave`):** Fans out unblocked, non-conflicting `todo` tickets up to `maxConcurrency` (optionally scoped with `--ids`), reporting skipped tickets and reasons (`blocked`, `concurrency`, `conflict`, `in-flight`), with optional `--merge <id> --refill` or `autoRefill: true`.
  - **Per-ticket `Model:` & quota fallback:** Supports Gemini 4 models (`gemini-4-hydrogen-{low,medium,high}`, `gemini-4-neon-{medium,high}`, `gemini-4-carbon-{medium,high}`, `gemini-4-argon`), tier aliases (`flash_lite`, `flash`, `pro`), and custom model IDs, with automatic fallback retries on quota/429 errors.
  - **Observational turn polling:** Polls `GetConversation` for `Agent: Working` / `Agent: Idle <N>m` badges without auto-completing on `RUN_STATE_IDLE` (since Antigravity turns become idle while background tasks are still running).
  - **Pre-handoff guard, merge review, & abort/reset:** Rejects `ready` handoffs on dirty or zero-commit worktrees with structured JSON details (HTTP `409` `{ error, review }`, overridable with `--force`), previews `git merge-tree --write-tree` + `diffStat` via `--review`, sends follow-up instructions via `POST /api/followup` (or the ticket drawer), merges/cleans up/archives in one step via `--merge`, and scraps/resets an `in-progress` ticket back to `todo/` via `--abort`.
- **Fresh-context spec review (`--review-spec`):** Spawns a single read-only Antigravity conversation to audit a spec and write `docs/specs/<slug>.review.md` before ticket slicing.
- **Built-in stdio MCP server (`--mcp`):** Optional JSON-RPC 2.0 server meant to be registered in Antigravity's MCP configuration. Exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, `finalize_ticket`, `abort_ticket`, `spawn_ticket`, `spawn_wave`, `merge_ticket`, and `send_followup`.
- **Zero-build UI:** Browser-native HTML, CSS, and JavaScript modules serve directly from `ui/`. The app, drawer, palette, keyboard shortcuts, logs, notifications, shared helpers, API client, and each view (`board`, `list`, `backlog`) live in separate component folders.
- **Click-based dashboard controls:** Board (with drag-and-drop), list, backlog, command palette (`Ctrl+K` / `Cmd+K`), inline drawer editing, live SSE event logs, opt-in browser desktop notifications, and `.agy-tickets-metrics.jsonl` cycle-time stats (`--metrics`).

## Quickstart (npm)

```bash
npm install -D agy-tickets
npx agy-tickets --init
npx agy-tickets --doctor
```

`--init` creates `docs/specs/` and `docs/tickets/{backlog,todo,in-progress,done}`, adds `docs/specs/` and `docs/tickets/` to `.gitignore`, and symlinks `.agents/skills/{to-spec,to-tickets,spec-review,implement-ticket,ticket-board}` while preserving any existing host-specific skill overrides.

To register the built-in stdio MCP server in Antigravity's MCP configuration (`mcp_config.json`):

```json
{
  "mcpServers": {
    "agy-tickets": {
      "command": "npx",
      "args": ["agy-tickets", "--mcp"]
    }
  }
}
```

## Quickstart (Git Submodule)

If you prefer a zero-build git submodule instead of npm:

```bash
git submodule add https://github.com/dneib/agy-tickets.git tools/agy-tickets
node tools/agy-tickets/src/cli.ts --init
node tools/agy-tickets/src/cli.ts --doctor
```

## Configuration (`agy-tickets.json`)

Place at the host repository root to customize paths, concurrency, fallback models, or worker prompt commands:

```json
{
  "ticketsDir": "docs/tickets",
  "specsDir": "docs/specs",
  "worktreesDir": "../my-repo-worktrees",
  "branchPrefix": "ticket/",
  "model": "gemini-4-hydrogen-medium",
  "maxConcurrency": 2,
  "fallbackModels": ["gemini-4-hydrogen-medium", "flash"],
  "staleMinutes": 10,
  "worktreeSetupCommand": "pnpm install --prefer-offline",
  "reuseWorktrees": true,
  "autoRefill": false,
  "archiveOnMerge": true,
  "verifyCommand": "just check && just lint && just test"
}
```

## CLI Reference

```text
agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--stop] [--restart]
            [--logs [--tail <n>]] [--doctor] [--metrics] [--mcp] [--open]
            [--review-spec <path>]
            [--move <id1,id2,...> <backlog|todo|in-progress|done>]
            [--wait | --wait-handoff [--timeout <s>]]
            [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]]
            [--review <id> [--diff]] [--merge <id> [--no-archive] [--refill]]
            [--finalize <id> [--no-archive]] [--abort <id> [--no-archive]]
            [--spawn-wave [--max-concurrency <n>] [--ids a,b,c]]
            [--wait-claim [--ignore a,b] [--timeout <s>]]
            [--auto-spawn] [--model <id>] [--worktree-dir <dir>]
            [--quiet] [--json]
```

`--review-spec docs/specs/<slug>.md` starts a fresh read-only conversation using the `spec-review` skill and writes findings to `docs/specs/<slug>.review.md`. The target spec and referenced code files remain unchanged.

## Agent Usage

Launch the dashboard daemon from an **Antigravity agent shell** so `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID` are inherited. See [AGENTS.md](AGENTS.md) and [skills/ticket-board/SKILL.md](skills/ticket-board/SKILL.md) for the `--status` / `--auto-spawn` / `--wait` / `--merge` / `--abort` loop.

## Tests & Quality Checks

The published npm package ships precompiled `dist/` with zero runtime dependencies; git submodule installs and local development run TypeScript directly on Node `>= 22.18` with no `node_modules` or build step. Development checks (TypeScript 7.0, oxlint, Prettier, unit tests, and Playwright E2E tests) can be run via:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run test:all
```

## Changelog & Releases

See [CHANGELOG.md](CHANGELOG.md) for release history and [RELEASE.md](RELEASE.md) for maintainer release instructions.

## Disclaimer

`agy-tickets` is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by Google or the Antigravity team. Worktree auto-spawning and agent turn polling rely on Antigravity's local session environment variables and internal `ConversationService` RPCs, which are undocumented and may change across Antigravity releases.

## License

This project is licensed under the [MIT License](LICENSE). Adapted Matt Pocock
skills are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
