import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
    : resolve(import.meta.dirname, '..', 'skills', 'implement-ticket', 'SKILL.md');
  const ticketFile = join(config.ticketsRoot, 'in-progress', `${ticket.id}.md`);
  const specFile = ticket.spec ? join(config.repoRoot, ticket.spec) : 'none';

  const lines = [
    `Implement ticket \`${ticket.id}\` (${ticket.title}) following \`${skillRef}\`.`,
    `- Work exclusively inside git worktree \`${worktreePath}\` on branch \`${branch}\`.`,
  ];
  if (config.worktreeSetupCommand) {
    lines.push(
      `- If dependencies are missing in the worktree, run: \`${config.worktreeSetupCommand}\`.`,
    );
  }
  lines.push(`- Local ticket file: \`${ticketFile}\``, `- Referenced spec: \`${specFile}\``);
  if (config.verifyCommand) {
    lines.push(`- Verify before committing: \`${config.verifyCommand}\`.`);
  }
  lines.push(
    `- Commit your implementation on \`${branch}\` with a Conventional Commit only after all verification commands and background tasks have finished and passed.`,
    `- Do NOT move or delete ticket files under \`docs/tickets/\`, merge into master/main, or remove the worktree yourself — the dashboard and spawner own those transitions.`,
  );
  if (dashboardUrl) {
    const tsCliPath = resolve(import.meta.dirname, 'cli.ts');
    const cliPath = existsSync(tsCliPath) ? tsCliPath : resolve(import.meta.dirname, 'cli.js');
    let port = '4310';
    try {
      port = new URL(dashboardUrl).port || '4310';
    } catch {
      // Keep default port
    }
    const runtime = 'bun' in process.versions ? 'bun' : 'node';
    lines.push(
      `- When all checks pass and your commit is ready for the spawner to review, merge, and clean up, notify the dashboard:`,
      `  \`${runtime} ${cliPath} --handoff ${ticket.id} --port ${port} --commit <short-hash> --summary "<short summary>"\``,
      `- If you hit a blocker and cannot proceed, report it instead of leaving the ticket silent:`,
      `  \`${runtime} ${cliPath} --handoff ${ticket.id} --port ${port} --blocked --summary "<blocker reason>"\``,
    );
  }
  return lines.join('\n');
}
