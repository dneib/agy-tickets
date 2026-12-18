# agy-tickets Agent Guide

> **CLI invocation:** Prefer `npx agy-tickets` / `agy-tickets` (or host wrappers like `just tickets`). Fall back to `node tools/agy-tickets/src/cli.ts` when installed as a git submodule, or `node src/cli.ts` when developing `agy-tickets` itself.

## Starting the Dashboard

- Always start the dashboard daemon from an **Antigravity agent shell** (`IsDaemon: true`) so it inherits `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID`.
- Check whether a server is already running first:
  `npx agy-tickets --status` (or `just tickets --status`)
- Verify environment, git `merge-tree`, and daemon health:
  `npx agy-tickets --doctor --json`
- Start with worktree auto-spawning enabled:
  `npx agy-tickets --auto-spawn` (or `just tickets --auto-spawn`)
- Stop or reload a running daemon cleanly:
  `npx agy-tickets --stop` / `npx agy-tickets --restart --auto-spawn`

## Orchestration Commands

- **Move / promote tickets:** `npx agy-tickets --move <id1,id2,...> <backlog|todo|in-progress|done>`
- **Spec audit (read-only):** `npx agy-tickets --review-spec docs/specs/<slug>.md`
- **Parallel non-conflicting wave:** `npx agy-tickets --spawn-wave [--max-concurrency <n>] [--ids a,b,c]`
- **Inspect worktree / diff / mergeability:** `npx agy-tickets --review <id> [--diff]`
- **One-step rebase, ff-only merge, cleanup, & archive:** `npx agy-tickets --merge <id> [--no-archive] [--refill]`
- **Tail daemon logs:** `npx agy-tickets --logs [--tail <n>]`
- **Abort / reset an in-progress ticket:** `npx agy-tickets --abort <id> [--no-archive]` (archives conversation, force-removes worktree & branch, clears runtime state, and returns ticket to `todo/`)
- **Cycle-time telemetry:** `npx agy-tickets --metrics --json`

## Unified Reactive Loop

- Arm the reactive listener in the background (`IsDaemon: false`, short `WaitMsBeforeAsync`):
  `npx agy-tickets --wait` (alias `--wait-handoff`)
- When woken up:
  - **`CLAIM <id>: <title>`** (`Auto-spawn: Off`): implement the ticket directly in the current session, then re-arm `--wait`.
  - **`HANDOFF <id> branch=... worktree=... commit=... reason=handoff|blocked|stale`**:
    - For `reason=handoff`, review the commit in the worktree (`--review <id>`), merge & clean up in one step (`--merge <id>`), or finalize manually (`--finalize <id>`), then re-arm `--wait`.
    - For `reason=blocked`, report the blocker to the user, send guidance via `POST /api/followup`, or reset with `--abort <id>`, then re-arm `--wait`.
    - For `reason=stale`, inspect the worktree (`--review <id>`), send a follow-up prompt via `POST /api/followup` (or MCP `send_followup`), or reset with `--abort <id>`, then re-arm `--wait`.
- Optional native MCP mode: `npx agy-tickets --mcp` exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, `finalize_ticket`, `abort_ticket`, `spawn_ticket`, `spawn_wave`, `merge_ticket`, and `send_followup` over stdio JSON-RPC.

## Developing `agy-tickets`

- Run the local CLI directly with `node src/cli.ts` (zero-build via Node type stripping).
- Write behavioral regression tests first (unit tests in `tests/`, E2E in `e2e/` for UI/CLI/MCP changes).
- Run `npm run typecheck && npm run lint && npm run test:all` before committing (run `npm ci` first if `node_modules` is missing; never commit unexecuted E2E edits).
