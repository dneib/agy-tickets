---
name: to-spec
description: >-
  Synthesize an aligned design into a local-only spec under docs/specs/<slug>.md.
  Routes to host-specific .agents/skills/to-spec/SKILL.md if present.
---

# To Spec (`docs/specs/<slug>.md`)

> **Host Override Routing:** If the host repository defines `.agents/skills/to-spec/SKILL.md` or project-specific conventions in `GEMINI.md` / `AGENTS.md`, read and follow those domain-specific rules first.

Synthesize what has already been decided into a crisp, local-only (gitignored) specification. **Do not re-interview** — surface genuine unresolved questions only under **Open Risks**.

## 1. Inspect Existing Seams First

Before writing prose, check the real codebase seams:

- Backend/domain modules, persistence, and APIs.
- Frontend views, services, and state flows.
- Existing test seams (`agy-tickets.json` `verifyCommand`, unit tests, E2E checks).

## 2. Write `docs/specs/<slug>.md`

Keep it brief, concrete, and structured around **test seams before implementation**:

```markdown
# <Title>

## Problem & Goal

- <1-3 bullets stating user outcome>

## Non-Goals

- <Explicitly out of scope>

## Test Seams

- **Unit / Integration:** <domain invariants and edge cases>
- **UI / E2E:** <layout, accessibility, user journeys>

## Contracts

- <API / state / UI contracts>

## Open Risks

- <Optional: unresolved constraints>
```

## 3. Hand Off

Once saved, run `/to-tickets` to slice the spec into vertical tracer-bullet tickets under `docs/tickets/todo/` (or `docs/tickets/backlog/` for unscheduled items).

For cross-layer or high-risk specs, optionally run `--review-spec docs/specs/<slug>.md` first for a fresh-context read-only audit.
