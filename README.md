# agy-tickets

[![CI](https://github.com/dneib/agy-tickets/actions/workflows/ci.yml/badge.svg)](https://github.com/dneib/agy-tickets/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/agy-tickets)](https://www.npmjs.com/package/agy-tickets)
[![Node.js >=22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Local-first Kanban ticket board, backlog manager, git worktree auto-spawner, and stdio MCP server for Antigravity projects. Runs on Node `>= 22.18` (or Bun) with zero runtime dependencies.

![Example project (example-app) — live Kanban board showing an active Antigravity worker (Agent: Working), a completed handoff (Handoff: Ready), and queued/blocked tickets](.github/assets/dashboard.png)
_Example project (`example-app`): live Kanban board tracking an active Antigravity worker (`Agent: Working`), a ready handoff (`Handoff: Ready`), and blocked/ready follow-up tickets._

## Why `agy-tickets`?

- **Fresh context per ticket (save quota & prevent context rot):** Long single-chat sessions accumulate megabytes of stale tool output and dead ends, burning model quota and degrading code quality. Align on a spec once (`to-spec` → `--review-spec` → `to-tickets`), slice it into small tickets with explicit `Scope:` and `Acceptance Criteria`, and spawn a **fresh Antigravity conversation + git worktree** per ticket — keeping each worker focused on only the context it needs instead of paying for a sprawling single-chat history.
- **Observe & intervene before anything goes off the rails:** The dashboard polls active Antigravity sessions in real time (`Agent: Working`, `Agent: Idle <N>m`, `Handoff: Ready`, `Blocked`) and previews `git merge-tree` mergeability and `diffStat` before anything touches `main`. Every spawned worker chat is auto-pinned in Antigravity so you can jump in and steer it directly, or use the ticket drawer to review its commits, merge cleanly, or click **Abort & Reset** to scrap the worktree and return the ticket to `todo/`.
- **Safe parallel execution:** Fan out non-conflicting tickets across parallel git worktrees (`--spawn-wave`) while overlapping `Scope:` paths are flagged before merge conflicts happen.

![Example project (example-app) — ticket drawer showing Agent: Working, Merge & Finalize, Abort & Reset, and live Diff & Merge Readiness](.github/assets/dashboard-drawer.png)
_Example project (`example-app`): ticket drawer for observing a live `Agent: Working` session, verifying `Clean` / `Mergeable` diff readiness before merging, or clicking `Abort & Reset` to scrap and retry._

## Quickstart

```bash
npm install -D agy-tickets
npx agy-tickets --init
npx agy-tickets --doctor
npx agy-tickets --open   # board UI only; ask your Antigravity agent to start `--auto-spawn` so it inherits Antigravity env vars
```

_(Also works with Bun without Node installed: `bun add -d agy-tickets && bunx --bun agy-tickets --init`.)_

`--init` creates `docs/specs/` and `docs/tickets/{backlog,todo,in-progress,done}`, adds them to `.gitignore`, and symlinks `.agents/skills/{to-spec,to-tickets,spec-review,implement-ticket,ticket-board}` (preserving any host-specific overrides).

### Optional: MCP Server (`mcp_config.json`)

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

<details>
<summary>Alternative: zero-build Git Submodule install</summary>

```bash
git submodule add https://github.com/dneib/agy-tickets.git tools/agy-tickets
node tools/agy-tickets/src/cli.ts --init
node tools/agy-tickets/src/cli.ts --doctor
```

</details>

## Key Features

- **Folder-is-status Kanban & Backlog:** Tickets live as plain Markdown in `docs/tickets/{backlog,todo,in-progress,done}`; completed specs auto-prune from `done/` once every sibling finishes.
- **Unified reactive listener (`--wait`):** Follows the dashboard's `Auto-spawn` toggle — waking your session on manual `CLAIM` drags (`Off`) or worktree `HANDOFF` / `blocked` / `stale` escalations (`On`).
- **Parallel waves & reusable worktrees:** `--spawn-wave` launches non-conflicting tickets up to `maxConcurrency`; optional `reuseWorktrees: true` reuses `slot-N` directories to keep gitignored caches (`node_modules/`, `target/`, `.venv/`).
- **Model selection & quota fallback:** Pick a default model in the dashboard or `agy-tickets.json` (Gemini Helium, Gemini 4, tier aliases `flash_lite` / `flash` / `pro`, or custom IDs) with automatic fallback retries on quota/429 errors.
- **Safe handoff, review, merge & abort:** Blocks `ready` handoffs on dirty or zero-commit worktrees (overridable with `--force`), previews `git merge-tree` diffs via `--review`, merges/cleans up/archives in one step via `--merge`, or resets via `--abort`.
- **Fresh-context spec review (`--review-spec`):** Spawns a read-only Antigravity session to audit a spec and write `docs/specs/<slug>.review.md` before slicing tickets.
- **Built-in stdio MCP server (`--mcp`):** Exposes ticket listing, backlog creation, moves, spawning, wave fan-out, review, handoff, merge, finalize, and abort over JSON-RPC 2.0.
- **Zero-build dashboard UI:** Native HTML/CSS/ESM board, list, backlog, drag-and-drop, inline drawer editing, command palette (`Ctrl+K` / `Cmd+K`), live SSE logs, desktop notifications, and cycle-time metrics (`--metrics`).

## Configuration (`agy-tickets.json`)

Optional file at the host repository root to customize paths, concurrency, fallback models, or worker commands:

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

| Command                                                   | Purpose                                                                     |
| --------------------------------------------------------- | --------------------------------------------------------------------------- |
| `--init` / `--doctor`                                     | Scaffold folders/skills; verify Node, `git merge-tree`, and Antigravity env |
| `--auto-spawn` / `--status` / `--stop` / `--restart`      | Manage the local dashboard daemon (auto-discovered without `--port`)        |
| `--wait` / `--wait-handoff`                               | Reactive long-poll listener for `CLAIM` and `HANDOFF` events                |
| `--move <ids> <status>`                                   | Move one or more tickets (`backlog`, `todo`, `in-progress`, `done`)         |
| `--spawn-wave [--max-concurrency <n>] [--ids a,b]`        | Fan out unblocked, non-conflicting `todo` tickets in parallel worktrees     |
| `--review <id> [--diff]` / `--merge <id> [--refill]`      | Preview mergeability & diff; rebase, ff-merge, clean up, and archive        |
| `--handoff <id>` / `--finalize <id>` / `--abort <id>`     | Signal handoff/blocker, finalize manual merge, or scrap & reset to `todo/`  |
| `--review-spec <path>` / `--metrics` / `--logs` / `--mcp` | Read-only spec audit, cycle-time stats, daemon log tail, or stdio MCP mode  |

<details>
<summary>Full CLI usage</summary>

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

</details>

## Agent Usage

Launch the dashboard daemon from an **Antigravity agent shell** so `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID` are inherited. See [AGENTS.md](AGENTS.md) and [skills/ticket-board/SKILL.md](skills/ticket-board/SKILL.md) for the full orchestration loop.

## Development

The published npm package ships precompiled `dist/` with zero runtime dependencies; git submodule installs and local development run TypeScript directly on Node `>= 22.18` with no build step.

```bash
npm install
npm run typecheck
npm run lint
npm run test:all
```

## Changelog & Releases

See [CHANGELOG.md](CHANGELOG.md) for release history and [RELEASE.md](RELEASE.md) for maintainer release instructions.

## Disclaimer

`agy-tickets` is an independent, unofficial project and is not affiliated with, endorsed by, or sponsored by Google or the Antigravity team. Worktree auto-spawning and agent turn polling rely on Antigravity's local session environment variables and internal `ConversationService` RPCs, which are undocumented and may change across Antigravity releases.

## License

This project is licensed under the [MIT License](LICENSE). Adapted Matt Pocock
skills are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
