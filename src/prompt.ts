import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectConfig, TicketSummary } from './types.ts';

/** Builds a project-agnostic Antigravity worker prompt referencing host skills/config. */
export function buildTicketPrompt(
  config: ProjectConfig,
  ticket: TicketSummary,
  worktreePath: string,
  branch: string,
  dashboardUrl?: string,
): string {
  const hostSkill = join(config.repoRoot, '.agents', 'skills', 'implement-ticket', 'SKILL.md');
  const skillRef = existsSync(hostSkill)
    ? '.agents/skills/implement-ticket/SKILL.md'
    : 'tools/agy-tickets/skills/implement-ticket/SKILL.md';
  const ticketFile = join(config.ticketsRoot, 'in-progress', `${ticket.id}.md`);
  const specFile = ticket.spec ? join(config.repoRoot, ticket.spec) : 'none';

  const lines = [
    `Implement ticket \`${ticket.id}\` (${ticket.title}) following \`${skillRef}\`.`,
    `- Work exclusively inside git worktree \`${worktreePath}\` on branch \`${branch}\`.`,
  ];
  if (config.worktreeSetupCommand) {
    lines.push(`- If dependencies are missing in the worktree, run: \`${config.worktreeSetupCommand}\`.`);
  }
  lines.push(
    `- Local ticket file: \`${ticketFile}\``,
    `- Referenced spec: \`${specFile}\``,
  );
  if (config.verifyCommand) {
    lines.push(`- Verify before committing: \`${config.verifyCommand}\`.`);
  }
  lines.push(
    `- Commit your implementation on \`${branch}\` with a Conventional Commit. Do NOT merge into master/main or remove the worktree yourself.`,
  );
  if (dashboardUrl) {
    lines.push(
      `- When ready for the spawner to review, merge, and clean up, notify the dashboard:`,
      `  \`curl -fsS -X POST ${dashboardUrl}/api/handoff -H "Content-Type: application/json" -d '{"id":"${ticket.id}","commit":"<short-hash>","summary":"<short summary>"}'\``,
    );
  }
  return lines.join('\n');
}
