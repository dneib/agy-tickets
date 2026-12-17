---
name: to-tickets
description: >-
  Break a spec in docs/specs/<slug>.md into one file per vertical tracer-bullet
  ticket under docs/tickets/{backlog,todo}/ for single fresh agent sessions.
---

# To Tickets (`docs/tickets/`)

> **Host Override Routing:** If the host repository defines `.agents/skills/to-tickets/SKILL.md`, `agy-tickets.json`, or `GEMINI.md` / `AGENTS.md`, follow those host-specific commands and scope rules first.

Decompose an agreed spec (or aligned conversation) into **vertical tracer-bullet tickets**, stored locally (gitignored) as **one file per ticket** in status folders:

```text
docs/tickets/
  backlog/      <- unscheduled ideas, bugs, or deferred tickets (promote to todo/ when ready)
  todo/         <- unstarted tickets (<slug>-T01-<short-title>.md)
  in-progress/  <- actively claimed ticket(s)
  done/         <- completed blocker tickets while sibling spec tickets remain open
```

## Rules

- **One ticket = one file:** Name scheduled files `docs/tickets/todo/<slug>-T<NN>-<short-kebab-title>.md` (zero-padded `T01`, `T02`, ...), or place unscheduled ideas/fixes in `docs/tickets/backlog/` (with `- **Spec:** none` if not yet spec'd).
- **Folder IS status:** Never duplicate a mutable `Status:` line inside the markdown body; moving a ticket between `backlog/`, `todo/`, `in-progress/`, and `done/` (`mv`) is the single source of truth.
- **Keep `done/` ephemeral per spec:** `done/` holds completed blocker tickets only while sibling tickets in the same `Spec:` remain open in `backlog/`, `todo/`, or `in-progress/`. Once the final ticket of a spec completes, remove its completed tickets (`rm` / `agy-tickets --prune`).
- **Vertical slices over horizontal layers:** Each ticket should be one runnable, verifiable slice sized for a single fresh agent session.
- **Explicit dependencies:** Record `Blocked by:` referencing exact blocker ticket IDs (`none` or `<slug>-T01-<short-title>`).
- **Name the test seam up front:** Every ticket's `Acceptance Criteria` should state the behavioral unit/regression test(s) to add — and an E2E/integration test whenever a user-visible flow, UI interaction, or CLI/API contract changes.

## Output Format (`docs/tickets/todo/<slug>-T01-<short-title>.md`)

```markdown
# <Spec Title> — T01: <Imperative title>

- **Spec:** `docs/specs/<slug>.md`
- **Blocked by:** none
- **Scope:** <files/modules + tests>

## Acceptance Criteria

- <Concrete observable behavior>
- Failing-before-fix unit/regression test(s) added (plus E2E/integration test if user-visible flow or contract changed)
- Project quality gates and all affected test suites pass (`agy-tickets.json` `verifyCommand` if configured)
```
