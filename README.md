# agy-tickets

Lightweight, zero-dependency local Kanban ticket board, backlog manager, git worktree auto-spawner, and stdio MCP server for Antigravity projects. Runs directly on Node `>= 22.18` with no runtime `node_modules` and no build step.

## Features

- **Local-first Kanban + Backlog (`docs/tickets/{backlog,todo,in-progress,done}`):** Folder is status; completed specs auto-prune from `done/` once every sibling ticket of that spec finishes (skipping active worktrees until merged). Runtime agent bindings and UI toggles persist atomically in `.agy-tickets-state.json`, and active daemons register in `.agy-tickets-server.json` for automatic repo-scoped CLI/MCP discovery without `--port`.
- **Unified reactive loop (`--wait` / `--wait-handoff`):** Follows the dashboard UI's `Auto-spawn` toggle using unlimited long-polling (`node:http`). When `Auto-spawn` is **Off**, dragging a ticket to `In Progress` wakes the listener with `CLAIM <id>: <title>`; when **On**, it spawns an isolated worktree agent and waits for explicit handoff or stale escalation (`HANDOFF <id> ... reason=handoff|blocked|stale`).
- **Worktree orchestration & safety:**
  - **Scope conflict detection:** Highlights overlapping `Scope:` paths/directories/globs across `in-progress` tickets (`Conflict: <keys>`).
  - **Wave spawning (`--spawn-wave`):** Fans out unblocked, non-conflicting `todo` tickets up to `maxConcurrency` (optionally scoped with `--ids`).
  - **Stacked spawning (`--spawn-stacked`):** Spawns related `todo` tickets sequentially with each branch stacked on its predecessor (or an active `in-progress` parent), selectable by `--ids`, `--category`, or largest spec/scope group.
  - **Per-ticket `Model:` & quota fallback:** Supports Gemini 4 models (`gemini-4-hydrogen-{low,medium,high}`, `gemini-4-neon-{medium,high}`, `gemini-4-carbon-{medium,high}`, `gemini-4-argon`), tier aliases (`flash_lite`, `flash`, `pro`), and custom model IDs, with automatic fallback retries on quota/429 errors.
  - **Observational turn polling:** Polls `GetConversation` for `Agent: Working` / `Agent: Idle <N>m` badges without auto-completing on `RUN_STATE_IDLE` (since Antigravity turns become idle while background tasks are still running).
  - **Pre-handoff guard, merge review, & abort/reset:** Rejects `ready` handoffs on dirty or zero-commit worktrees with structured JSON details (HTTP `409` `{ error, review }`, overridable with `--force`), previews `git merge-tree --write-tree` + `diffStat` via `--review`, sends follow-up instructions via `POST /api/followup` (or the ticket drawer), merges/cleans up/archives in one step via `--merge`, and scraps/resets an `in-progress` ticket back to `todo/` via `--abort`.
- **Fresh-context spec review (`--review-spec`):** Spawns a single read-only Antigravity conversation to audit a spec and write `docs/specs/<slug>.review.md` before ticket slicing.
- **Built-in stdio MCP server (`--mcp`):** Optional JSON-RPC 2.0 server meant to be registered in Antigravity's MCP configuration. Exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, `finalize_ticket`, `abort_ticket`, `spawn_ticket`, `spawn_wave`, `spawn_stacked`, `merge_ticket`, and `send_followup`.
- **Zero-build UI:** Browser-native HTML, CSS, and JavaScript modules serve directly from `ui/`. The app, drawer, palette, shared helpers, API client, and each view (`board`, `list`, `backlog`) live in separate component folders with their own HTML, CSS, and JS files.
- **Click-based dashboard controls:** Board (with drag-and-drop), list, backlog, command palette (`Ctrl+K` / `Cmd+K`), inline drawer editing, live SSE event logs, opt-in browser desktop notifications, and `.agy-tickets-metrics.jsonl` cycle-time stats (`--metrics`).

## Quickstart (Git Submodule)

```bash
git submodule add [https://github.com/dneib/agy-tickets.git](https://github.com/dneib/agy-tickets.git) tools/agy-tickets
node tools/agy-tickets/src/cli.ts --init
node tools/agy-tickets/src/cli.ts --doctor
```

`--init` creates `docs/specs/` and `docs/tickets/{backlog,todo,in-progress,done}`, adds `docs/specs/` and `docs/tickets/` to `.gitignore`, and symlinks `.agents/skills/{to-spec,to-tickets,spec-review,implement-ticket,ticket-board}` while preserving any existing host-specific skill overrides.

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
  "verifyCommand": "just check && just lint && just test"
}
```

## CLI Reference

```text
agy-tickets [--port <n>] [--root <dir>] [--init] [--once] [--prune] [--status] [--doctor]
            [--metrics] [--mcp] [--open]
            [--review-spec <path>]
            [--wait | --wait-handoff [--timeout <s>]]
            [--handoff <id> [--commit <hash>] [--summary <text>] [--blocked] [--force]]
            [--review <id>] [--merge <id> [--no-archive]] [--finalize <id> [--no-archive]]
            [--abort <id> [--no-archive]]
            [--spawn-wave [--max-concurrency <n>] [--ids a,b,c]]
            [--spawn-stacked [--max-concurrency <n>] [--category <value>] [--ids a,b,c]]
            [--wait-claim [--ignore a,b] [--timeout <s>]]
            [--auto-spawn] [--model <id>] [--worktree-dir <dir>]
            [--quiet] [--json]
```

`--review-spec docs/specs/<slug>.md` starts a fresh read-only conversation using the `spec-review` skill and writes findings to `docs/specs/<slug>.review.md`. The target spec and referenced code files remain unchanged.

## Agent Usage

Launch the dashboard daemon from an **Antigravity agent shell** so `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID` are inherited. See [AGENTS.md](AGENTS.md) and [skills/ticket-board/SKILL.md](skills/ticket-board/SKILL.md) for the `--status` / `--auto-spawn` / `--wait` / `--merge` / `--abort` loop.

## Tests & Quality Checks

Runtime usage requires no `node_modules` or build step. Development checks (TypeScript 7.0, oxlint, Prettier, unit tests, and Playwright E2E tests) can be run via:

```bash
npm install
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run test:all
```

## Release TODOs (npm)

- [ ] **Align `package.json` `bin`, `files`, and build scripts:** Currently `package.json` points `bin.agy-tickets` to `src/cli.js` and runs `tsc -p tsconfig.build.json` in `prepack`, neither of which exists. Choose one approach:
  - **Option A — Zero-build (recommended for Node `>= 22.18`):** Point `bin.agy-tickets` to `src/cli.ts`, replace `src/cli.js` and `dist` in `files` with `src`, and remove the `build` / `prepack` scripts.
  - **Option B — Compiled `dist/`:** Add `tsconfig.build.json` (`noEmit: false`, `outDir: "dist"`, `rewriteRelativeImportExtensions: true`), point `bin.agy-tickets` to `dist/cli.js`, and remove `src/cli.js` from `files`.
- [ ] **Verify packed tarball and asset resolution:** Run `npm pack`, install the generated `.tgz` into a fresh temporary git repository, and run `npx agy-tickets --init` and `npx agy-tickets --doctor` to verify `skills/` (`src/cli/init.ts`) and `ui/` (`src/http/utils.ts`) resolve cleanly from `node_modules/agy-tickets/`.
- [ ] **Verify CLI executable permissions:** Confirm the `bin` entrypoint keeps `#!/usr/bin/env node` and executable permissions inside the packed tarball.
- [ ] **Document npm installation:** Add `npm install -D agy-tickets` / `npx agy-tickets --init` instructions to this README and remove this TODO section once published.

## License

This project is licensed under the [MIT License](LICENSE). Adapted Matt Pocock
skills are documented in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
