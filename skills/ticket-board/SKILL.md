---
name: ticket-board
description: >-
  Start and operate the local agy-tickets Kanban dashboard and reactive
  --wait / --wait-handoff loop from an Antigravity agent session.
---

# Ticket Board Orchestration

Use this skill when the user asks to start, check, or run the local ticket dashboard (`agy-tickets`), spawn worker waves/stacks, or listen for ticket claims and worktree handoffs.

## 1. Check & Start Daemon

Always launch the daemon from Antigravity's own shell (`IsDaemon: true`) so `ConversationService` credentials are inherited:

```bash
# Check if already running (exit 0 = running, exit 1 = stopped)
node tools/agy-tickets/src/cli.ts --status

# Verify git merge-tree, env credentials, and daemon health
node tools/agy-tickets/src/cli.ts --doctor

# Start with --auto-spawn (toggleable live in the UI)
node tools/agy-tickets/src/cli.ts --auto-spawn

# Stop or reload a running daemon cleanly
node tools/agy-tickets/src/cli.ts --stop
node tools/agy-tickets/src/cli.ts --restart --auto-spawn
```

_(If the host repo defines a wrapper like `just tickets`, prefer `just tickets --status` / `just tickets --auto-spawn`.)_

## 2. Spawn & Review Commands

```bash
# Move / promote a ticket between folders (backlog, todo, in-progress, done)
node tools/agy-tickets/src/cli.ts --move <id> <backlog|todo|in-progress|done>

# Read-only spec audit before slicing into tickets
node tools/agy-tickets/src/cli.ts --review-spec docs/specs/<slug>.md

# Spawn a parallel wave of unblocked, non-conflicting todo tickets
node tools/agy-tickets/src/cli.ts --spawn-wave [--max-concurrency <n>] [--ids a,b,c]

# Spawn sequential stacked branches for related tickets
node tools/agy-tickets/src/cli.ts --spawn-stacked [--max-concurrency <n>] [--category <value>] [--ids a,b,c]

# Inspect worktree diff, dirty files, and dry-run mergeability
node tools/agy-tickets/src/cli.ts --review <id>

# View cycle-time and model throughput metrics
node tools/agy-tickets/src/cli.ts --metrics --json
```

## 3. Arm Reactive Wakeup

Launch the unified listener in the background (`IsDaemon: false`, short `WaitMsBeforeAsync`) and end your turn to wait:

```bash
node tools/agy-tickets/src/cli.ts --wait
```

## 4. Handle Wakeups

- **`CLAIM <id>: <title>`**: `Auto-spawn` was toggled Off in the UI. Implement `<id>` in this session, then re-arm `--wait`.
- **`HANDOFF <id> ... reason=handoff`**: Inspect the worktree with `--review <id>`, then merge & clean up in one step (or finalize after a manual merge) and re-arm `--wait`:

```bash
# Preferred: merge branch into base, remove worktree/branch, archive, and prune
node tools/agy-tickets/src/cli.ts --merge <id>

# Or, if already merged manually:
node tools/agy-tickets/src/cli.ts --finalize <id>
```

- **`HANDOFF <id> ... reason=blocked`**: Report the blocker summary to the user, send guidance via `POST /api/followup`, or reset the ticket back to `todo/` with `--abort <id>`, then re-arm `--wait`.
- **`HANDOFF <id> ... reason=stale`**: The worker has been idle past `staleMinutes` without calling `--handoff`. Inspect `--review <id>`, send a follow-up via `POST /api/followup` / MCP `send_followup`, or scrap and reset with `--abort <id>`, then re-arm `--wait`.
