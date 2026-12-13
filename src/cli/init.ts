import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { STATUSES } from '../types.ts';

const SKILL_NAMES = [
  'to-spec',
  'to-tickets',
  'spec-review',
  'implement-ticket',
  'ticket-board',
] as const;

/** Scaffolds docs/specs, docs/tickets/*, .gitignore entries, and .agents/skills links. */
export function initHostProject(
  repoRoot: string,
  ticketsRoot: string,
  specsRoot: string,
): string[] {
  const actions: string[] = [];
  mkdirSync(specsRoot, { recursive: true });
  for (const status of STATUSES) {
    mkdirSync(join(ticketsRoot, status), { recursive: true });
  }
  actions.push(`ensured ${specsRoot} and ${ticketsRoot}/{${STATUSES.join(',')}}`);

  const gitignorePath = join(repoRoot, '.gitignore');
  const existingIgnore = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
  const missingEntries = ['docs/specs/', 'docs/tickets/'].filter(
    (entry) => !existingIgnore.split(/\r?\n/).some((line) => line.trim() === entry),
  );
  if (missingEntries.length > 0) {
    const suffix =
      (existingIgnore.endsWith('\n') || existingIgnore === '' ? '' : '\n') +
      missingEntries.join('\n') +
      '\n';
    writeFileSync(gitignorePath, existingIgnore + suffix, 'utf8');
    actions.push(`added ${missingEntries.join(', ')} to .gitignore`);
  }

  const hostSkillsDir = join(repoRoot, '.agents', 'skills');
  const moduleSkillsDir = resolve(import.meta.dirname, '..', '..', 'skills');
  mkdirSync(hostSkillsDir, { recursive: true });
  for (const skill of SKILL_NAMES) {
    const target = join(hostSkillsDir, skill);
    if (existsSync(target)) {
      actions.push(`kept existing host skill .agents/skills/${skill}`);
      continue;
    }
    const source = join(moduleSkillsDir, skill);
    if (existsSync(source)) {
      if (process.platform === 'win32') {
        symlinkSync(resolve(source), target, 'junction');
      } else {
        symlinkSync(relative(hostSkillsDir, source), target, 'dir');
      }
      actions.push(`linked .agents/skills/${skill}`);
    }
  }
  return actions;
}
