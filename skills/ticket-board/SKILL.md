---
name: ticket-board
description: >-
  Start and operate the local agy-tickets Kanban dashboard and reactive
  --wait / --wait-handoff loop from an Antigravity agent session.
---

# Ticket Board Orchestration

Use this skill when the user asks to start, check, or run the local ticket dashboard (`agy-tickets`), or to listen for ticket claims and worktree handoffs.

## 1. Check & Start Daemon

Always launch the daemon from Antigravity's own shell (`IsDaemon: true`) so `ConversationService` credentials are inherited:

```bash
# Check if already running (exit 0 = running, exit 1 = stopped)
node tools/agy-tickets/src/cli.ts --status

# Start with --auto-spawn (toggleable live in the UI)
node tools/agy-tickets/src/cli.ts --auto-spawn
```

_(If the host repo defines a wrapper like `just tickets`, prefer `just tickets --status` / `just tickets --auto-spawn`.)_

## 2. Arm Reactive Wakeup

Launch the unified listener in the background (`IsDaemon: false`, short `WaitMsBeforeAsync`) and end your turn to wait:

```bash
node tools/agy-tickets/src/cli.ts --wait
```

## 3. Handle Wakeups

- **`CLAIM <id>: <title>`**: `Auto-spawn` was toggled Off in the UI. Implement `<id>` in this session, then re-arm `--wait`.
- **`HANDOFF <id> ... reason=handoff`**: Inspect the commit in the ticket's worktree, merge if ready, remove the worktree/branch, finalize on the dashboard, and re-arm `--wait`:

```bash
node tools/agy-tickets/src/cli.ts --finalize <id>
```

- **`HANDOFF <id> ... reason=blocked`**: Report the blocker summary to the user and re-arm `--wait`.
- **`HANDOFF <id> ... reason=stale`**: The worker has been idle past `staleMinutes` without calling `--handoff`. Inspect `--review <id>` or send a follow-up via `POST /api/followup` / MCP `send_followup`, then re-arm `--wait`.
