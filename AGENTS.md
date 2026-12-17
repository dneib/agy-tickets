# agy-tickets Agent Guide

## Starting the Dashboard

- Always start the dashboard daemon from an **Antigravity agent shell** (`IsDaemon: true`) so it inherits `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID`.
- Check whether a server is already running first:
  `node tools/agy-tickets/src/cli.ts --status` (or `just tickets --status`)
- Verify environment, git `merge-tree`, and daemon health:
  `node tools/agy-tickets/src/cli.ts --doctor --json`
- Start with worktree auto-spawning enabled:
  `node tools/agy-tickets/src/cli.ts --auto-spawn` (or `just tickets --auto-spawn`)
- Stop or reload a running daemon cleanly:
  `node tools/agy-tickets/src/cli.ts --stop` / `node tools/agy-tickets/src/cli.ts --restart --auto-spawn`

## Orchestration Commands

- **Move / promote tickets:** `node tools/agy-tickets/src/cli.ts --move <id1,id2,...> <backlog|todo|in-progress|done>`
- **Spec audit (read-only):** `node tools/agy-tickets/src/cli.ts --review-spec docs/specs/<slug>.md`
- **Parallel non-conflicting wave:** `node tools/agy-tickets/src/cli.ts --spawn-wave [--max-concurrency <n>] [--ids a,b,c]`
- **Inspect worktree / diff / mergeability:** `node tools/agy-tickets/src/cli.ts --review <id> [--diff]`
- **One-step rebase, ff-only merge, cleanup, & archive:** `node tools/agy-tickets/src/cli.ts --merge <id> [--no-archive] [--refill]`
- **Tail daemon logs:** `node tools/agy-tickets/src/cli.ts --logs [--tail <n>]`
- **Abort / reset an in-progress ticket:** `node tools/agy-tickets/src/cli.ts --abort <id> [--no-archive]` (archives conversation, force-removes worktree & branch, clears runtime state, and returns ticket to `todo/`)
- **Cycle-time telemetry:** `node tools/agy-tickets/src/cli.ts --metrics --json`

## Unified Reactive Loop

- Arm the reactive listener in the background (`IsDaemon: false`, short `WaitMsBeforeAsync`):
  `node tools/agy-tickets/src/cli.ts --wait` (alias `--wait-handoff`)
- When woken up:
  - **`CLAIM <id>: <title>`** (`Auto-spawn: Off`): implement the ticket directly in the current session, then re-arm `--wait`.
  - **`HANDOFF <id> branch=... worktree=... commit=... reason=handoff|blocked|stale`**:
    - For `reason=handoff`, review the commit in the worktree (`--review <id>`), merge & clean up in one step (`--merge <id>`), or finalize manually (`--finalize <id>`), then re-arm `--wait`.
    - For `reason=blocked`, report the blocker to the user, send guidance via `POST /api/followup`, or reset with `--abort <id>`, then re-arm `--wait`.
    - For `reason=stale`, inspect the worktree (`--review <id>`), send a follow-up prompt via `POST /api/followup` (or MCP `send_followup`), or reset with `--abort <id>`, then re-arm `--wait`.
- Optional native MCP mode: `node tools/agy-tickets/src/cli.ts --mcp` exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, `finalize_ticket`, `abort_ticket`, `spawn_ticket`, `spawn_wave`, `merge_ticket`, and `send_followup` over stdio JSON-RPC.

## Developing `agy-tickets`

- Write behavioral regression tests first (unit tests in `tests/`, E2E in `e2e/` for UI/CLI/MCP changes).
- Run `npm run typecheck && npm run lint && npm run test:all` before committing (run `npm ci` first if `node_modules` is missing; never commit unexecuted E2E edits).
