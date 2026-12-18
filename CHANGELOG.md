# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0]

### Added

- Local-first Kanban board, backlog manager, and ticket state persistence (`docs/tickets/{backlog,todo,in-progress,done}`, `.agy-tickets-state.json`, `.agy-tickets-server.json`).
- Unified reactive listener (`--wait` / `--wait-handoff`) supporting manual `CLAIM` workflows and automated git worktree spawning (`--auto-spawn`).
- Reusable git worktree slots (`reuseWorktrees`), scope conflict detection, parallel wave spawning (`--spawn-wave`), per-ticket `Model:` selection with quota fallback, and observational agent turn polling.
- Pre-handoff guard, `git merge-tree` review (`--review`), follow-up prompts (`POST /api/followup`), one-step merge/cleanup/archive (`--merge`), and ticket reset (`--abort`).
- Fresh-context spec review (`--review-spec`), environment health diagnostics (`--doctor`), and cycle-time telemetry (`--metrics`).
- Built-in stdio JSON-RPC 2.0 MCP server (`--mcp`) and zero-build browser dashboard UI with drag-and-drop, command palette, and live SSE logs.
