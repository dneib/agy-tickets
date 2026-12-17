---
name: implement-ticket
description: >-
  Claim and execute the next unblocked ticket from docs/tickets/todo/ using TDD,
  project verification gates, and a Conventional Commit.
---

# Implement Ticket

> **Host Override Routing:** If the host repository defines `.agents/skills/implement-ticket/SKILL.md`, `agy-tickets.json` (`verifyCommand`, `worktreeSetupCommand`), or `GEMINI.md` / `AGENTS.md`, follow those host-specific commands and rules first.

Execute one ticket file from `docs/tickets/` cleanly end-to-end. Status is represented strictly by which folder holds the ticket (`backlog/`, `todo/`, `in-progress/`, `done/`).

## 1. Select & Claim

- Pick the ticket named by the user (or passed via `--wait-claim` / `--auto-spawn`), or the first file in `docs/tickets/todo/` whose `Blocked by` dependencies are all already in `docs/tickets/done/` (or `none`). Never auto-claim from `docs/tickets/backlog/` unless explicitly requested.
- Read its referenced `docs/specs/*.md` section and inspect target files before editing.
- Move the ticket file to `in-progress` immediately if it is still in `todo/` or `backlog/`:

```bash
mkdir -p docs/tickets/in-progress
mv docs/tickets/todo/<ticket>.md docs/tickets/in-progress/<ticket>.md
```

## 2. Red-Green-Refactor (TDD)

- Write or extend failing **behavioral** test(s) first at the right seam: unit/regression tests for domain logic and bug fixes (beyond trivial arg-parsing), plus E2E/integration tests whenever a user-visible flow, UI interaction, or CLI/API contract changes.
- Implement the minimal code to pass cleanly, following project conventions (`GEMINI.md` / `AGENTS.md`).

## 3. Verify & Finish

- Run the host project's verification suite (`verifyCommand` in `agy-tickets.json`, or `just check && just lint && just test`, etc.) **and** every test suite you modified (including E2E/integration suites). Never commit or hand off unexecuted test edits — install missing dev dependencies first or report `blocked`.
- If sibling tickets sharing the same `Spec:` remain in `docs/tickets/backlog/`, `docs/tickets/todo/`, or `docs/tickets/in-progress/`, move the completed ticket to `done/` and note `- **Implemented in:** \`<commit>\``:

```bash
mkdir -p docs/tickets/done
mv docs/tickets/in-progress/<ticket>.md docs/tickets/done/<ticket>.md
```

- Once **this ticket completes its `Spec:`** (no sibling tickets for that spec remain in `backlog/`, `todo/`, or `in-progress/`), prune all tickets for that spec (`rm` or `agy-tickets --prune`), keeping local `docs/specs/<slug>.md` and git commit history as the permanent record.
- Commit code/tests with a Conventional Commit passing repo hooks.

## Worktree / Auto-Spawn Mode

- If you were spawned in a dedicated ticket worktree (`--auto-spawn`), do **not** move or delete files under `docs/tickets/`, merge into `master`/`main`, or remove the worktree yourself.
- Wait for all background tasks and verification commands to finish and pass before committing on your ticket branch, then notify the dashboard via `POST /api/handoff` (`commit` + `summary`, or `"status":"blocked"` if stuck).
