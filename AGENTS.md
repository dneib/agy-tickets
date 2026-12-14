# agy-tickets Agent Guide

## Starting the Dashboard

- Always start the dashboard daemon from an **Antigravity agent shell** (`IsDaemon: true`) so it inherits `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_PROJECT_ID`, and `ANTIGRAVITY_CONVERSATION_ID`.
- Check whether a server is already running first:
  `node tools/agy-tickets/src/cli.ts --status` (or `just tickets --status`)
- Start with worktree auto-spawning enabled:
  `node tools/agy-tickets/src/cli.ts --auto-spawn` (or `just tickets --auto-spawn`)

## Unified Reactive Loop

- Arm the reactive listener in the background (`IsDaemon: false`, short `WaitMsBeforeAsync`):
  `node tools/agy-tickets/src/cli.ts --wait` (alias `--wait-handoff`)
- When woken up:
  - **`CLAIM <id>: <title>`** (`Auto-spawn: Off`): implement the ticket directly in the current session, then re-arm `--wait`.
  - **`HANDOFF <id> branch=... worktree=... commit=... reason=handoff|blocked|stale`**:
    - For `reason=handoff`, review the commit in the worktree (`--review <id>`), merge & clean up in one step (`--merge <id>`), or finalize manually (`--finalize <id>`), then re-arm `--wait`.
    - For `reason=stale`, inspect the worktree (`--review <id>`) or send a follow-up prompt via `POST /api/followup` (or MCP `send_followup`), then re-arm `--wait`.
- Optional native MCP mode: `node tools/agy-tickets/src/cli.ts --mcp` exposes `list_tickets`, `create_backlog`, `move_ticket`, `review_ticket`, `handoff_ticket`, `finalize_ticket`, `spawn_ticket`, `spawn_wave`, `merge_ticket`, and `send_followup` over stdio JSON-RPC.
