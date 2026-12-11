import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { TicketStatus, TicketSummary } from './types.ts';

function parseField(lines: readonly string[], label: string): string {
  const prefix = `- **${label}:**`;
  const line = lines.find((item) => item.trimStart().startsWith(prefix));
  return line ? line.trimStart().slice(prefix.length).trim().replace(/^`|`$/g, '') : '';
}

function parseScopeList(rawScope: string): string[] {
  if (!rawScope) return [];
  const items: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < rawScope.length; i++) {
    const ch = rawScope[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      items.push(rawScope.slice(start, i));
      start = i + 1;
    }
  }
  items.push(rawScope.slice(start));
  return items.map((part) => part.trim().replace(/`/g, '')).filter(Boolean);
}

function parseTitleParts(
  heading: string | undefined,
  id: string,
  spec: string,
): { key: string; title: string; fullTitle: string; epic: string } {
  const fullTitle = heading || id;
  const idMatch = id.match(/-(T\d+)-/i);
  const headingMatch = fullTitle.match(/^(.*?)\s*[—-]\s*(T\d+):\s*(.+)$/i);
  if (!idMatch && id.startsWith('backlog-')) {
    const backlogHeading = fullTitle.match(/^Backlog\s*[—-]\s*(.+)$/i);
    return {
      key: 'BACKLOG',
      title: backlogHeading?.[1]?.trim() || fullTitle,
      fullTitle,
      epic: 'Backlog',
    };
  }
  const key = (idMatch?.[1] ?? headingMatch?.[2] ?? id.slice(0, 8).replace(/-+$/, '')).toUpperCase();
  const title = headingMatch?.[3]?.trim() || fullTitle;
  const specBase = spec ? basename(spec, '.md') : '';
  const epic = headingMatch?.[1]?.trim() || specBase;
  return { key, title, fullTitle, epic };
}

function parseAcceptanceCriteria(lines: readonly string[]): string[] {
  const start = lines.findIndex((item) => /^##\s+Acceptance Criteria\b/i.test(item.trim()));
  if (start === -1) return [];
  const items: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('## ')) break;
    if (trimmed.startsWith('- ')) {
      items.push(
        trimmed
          .slice(2)
          .trim()
          .replace(/`([^`]+)`/g, '$1'),
      );
    }
  }
  return items;
}

/** Parses one markdown ticket file into a normalized TicketSummary (without blocked state). */
export function parseTicketMarkdown(
  id: string,
  status: TicketStatus,
  text: string,
  updatedAt: string,
): Omit<TicketSummary, 'blocked'> {
  const lines = text.split(/\r?\n/);
  const heading = lines
    .find((line) => line.startsWith('# '))
    ?.slice(2)
    .trim();
  const rawSpec = parseField(lines, 'Spec');
  const spec = rawSpec.toLowerCase() === 'none' ? '' : rawSpec;
  const { key, title, fullTitle, epic } = parseTitleParts(heading, id, spec);
  const rawBlocked = parseField(lines, 'Blocked by');
  const blockedBy =
    !rawBlocked || rawBlocked.toLowerCase() === 'none'
      ? []
      : rawBlocked
          .split(',')
          .map((entry) => entry.trim().replace(/^`|`$/g, '').replace(/\.md$/, ''))
          .filter(Boolean);

  return {
    id,
    key,
    title,
    fullTitle,
    epic,
    status,
    spec,
    blockedBy,
    scope: parseScopeList(parseField(lines, 'Scope')),
    implementedIn: parseField(lines, 'Implemented in'),
    branch: parseField(lines, 'Branch'),
    worktree: parseField(lines, 'Worktree'),
    conversationId: parseField(lines, 'Conversation'),
    spawnerId: parseField(lines, 'Spawner'),
    handoff: parseField(lines, 'Handoff'),
    criteria: parseAcceptanceCriteria(lines),
    updatedAt,
  };
}

export function slugifyTitle(rawTitle: string): string {
  return (
    rawTitle
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'item'
  );
}

export function serializeBacklogTicket(title: string): string {
  return [
    `# Backlog — ${title}`,
    '',
    '- **Spec:** none',
    '- **Blocked by:** none',
    '- **Scope:**',
    '',
    '## Acceptance Criteria',
    '-',
    '',
  ].join('\n');
}

/** Inserts or updates `- **Label:** \`value\`` in a ticket markdown file. */
export function upsertTicketField(filePath: string, label: string, value: string): void {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  const prefix = `- **${label}:**`;
  const formatted = `${prefix} \`${value}\``;
  const existingIndex = lines.findIndex((line) => line.trimStart().startsWith(prefix));
  if (existingIndex !== -1) {
    lines[existingIndex] = formatted;
  } else {
    let insertAt = lines.findIndex((line) => line.startsWith('# '));
    for (let i = insertAt + 1; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.startsWith('- **')) {
        insertAt = i;
      } else if (trimmed !== '') {
        break;
      }
    }
    lines.splice(insertAt + 1, 0, formatted);
  }
  writeFileSync(filePath, lines.join('\n'), 'utf8');
}
