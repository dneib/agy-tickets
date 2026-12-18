---
name: agy-api-doctor
description: >-
  Audit and self-heal agy-tickets against the current Antigravity ConversationService API
  and available model catalog (ui/app/app.html, src/antigravity.ts, defaults, and test mocks).
---

# Antigravity API Doctor & Self-Heal

Use this maintainer skill inside the `agy-tickets` repository to verify that `agy-tickets` uses Antigravity's `ConversationService` API and model IDs accurately — and to self-heal any drift when Antigravity ships new models or API changes.

## 1. Audit `ConversationService` Contract (`src/antigravity.ts`)

1. Read Antigravity's built-in `conversations` skill (`SKILL.md`) as the authoritative reference for `product.v1.ConversationService` methods, headers (`Content-Type: application/json`, `Connect-Protocol-Version: 1`, `x-antigravity-csrf-token`), request payloads, and response shapes.
2. Read `src/antigravity.ts` and compare every RPC call, field name, and status/state enum (`RUN_STATE_RUNNING`, `RUN_STATE_IDLE`, `RUN_STATE_CANCELLING`) against the `conversations` skill.
3. Flag any undocumented, deprecated, or mismatched RPC methods or fields (also check `e2e/harness.ts` and `tests/` mocks so mocks never drift ahead of the real API).

## 2. Audit Model IDs & Thinking Levels (`ui/app/app.html`, `src/config.ts`, `src/store.ts`)

1. Check Google's live Antigravity docs per the `antigravity-guide` skill:
   - `https://antigravity.google/docs/models.md`
   - `https://antigravity.google/api/releases.json`
2. When running inside an Antigravity agent shell (`ANTIGRAVITY_LS_ADDRESS` and `ANTIGRAVITY_CSRF_TOKEN` are set), live-validate every `<option value="...">` in `ui/app/app.html` plus one sentinel unknown model using empty `CreateConversation` (zero prompt = zero quota) followed immediately by `DeleteConversation`:
   - Confirm every listed option returns HTTP `200`.
   - Inspect the `available models:` list returned for the sentinel ID to spot newly launched models (or retired/Enterprise-only models) missing from or rejected in `ui/app/app.html`.
   - Never probe undocumented endpoints or non-`ConversationService` host services.

## 3. Report & Self-Heal

1. Present a concise diff report:
   - **API drift:** any `ConversationService` method/field mismatches in `src/antigravity.ts` or mocks.
   - **Model drift:** unsupported options in `ui/app/app.html`, newly available models to add, and whether the default model in `src/config.ts` / `src/store.ts` / `ui/app/app.js` is still valid.
2. When asked to heal/fix:
   - Update `src/antigravity.ts`, `ui/app/app.html`, `src/config.ts`, `src/store.ts`, `README.md`, and mocks (`e2e/harness.ts`, `tests/`) as needed.
   - Run `npm run typecheck && npm run lint && npm run test:all` before committing.
