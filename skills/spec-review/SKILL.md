---
name: spec-review
description: >-
  Audit a local docs/specs/<slug>.md spec in a fresh read-only conversation
  before slicing it into tickets.
---

# Spec Review (`docs/specs/<slug>.review.md`)

> **Host Override Routing:** If the host repository defines `.agents/skills/spec-review/SKILL.md`, `agy-tickets.json`, or `GEMINI.md` / `AGENTS.md`, read and follow those host-specific rules first.

Audit the target spec in a fresh, read-only conversation. Read only the target `docs/specs/<slug>.md` and codebase files it references. Never edit application code or overwrite the spec.

## Audit Checklist

1. **Unspoken Assumptions & Ambiguity:** Identify undefined terms, implicit rules, missing edge cases, and absent error/empty states, cancellation, migration, or backwards-compatibility behavior.
2. **Contracts & Boundaries:** Verify API, IPC, schema, CLI, and UI contracts against actual referenced files. Flag missing file paths, field-name mismatches, and cross-layer impacts.
3. **Test Seams & Verification:** Confirm concrete test targets exist and align with `agy-tickets.json` `verifyCommand` when configured.
4. **YAGNI & Scope:** Flag over-engineering or scope creep outside **Problem & Goal** and **Non-Goals**.

## Output

Write findings only to `docs/specs/<slug>.review.md`, grouped under:

- **Blockers**
- **Ambiguities**
- **YAGNI / Simplifications**

Use 1–2 sentences per item and include exact file paths.
