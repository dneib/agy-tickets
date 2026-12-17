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
  const key = (
    idMatch?.[1] ??
    headingMatch?.[2] ??
    id.slice(0, 8).replace(/-+$/, '')
  ).toUpperCase();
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
    const line = lines[i];
    if (line === undefined) continue;
    const trimmed = line.trim();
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
    model: parseField(lines, 'Model'),
    implementedIn: parseField(lines, 'Implemented in'),
    branch: parseField(lines, 'Branch'),
    worktree: parseField(lines, 'Worktree'),
    conversationId: parseField(lines, 'Conversation'),
    spawnerId: parseField(lines, 'Spawner'),
    spawnedAt: parseField(lines, 'Spawned at'),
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

type UpsertFieldValue = string | { raw: string } | undefined;

function formatCodeList(items: readonly string[]): string {
  return items.map((item) => `\`${item}\``).join(', ');
}

function applyUpsertFields(lines: string[], fields: Record<string, UpsertFieldValue>): void {
  for (const [label, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const prefix = `- **${label}:**`;
    const existingIndex = lines.findIndex((line) => line.trimStart().startsWith(prefix));
    const isRaw = typeof value === 'object';
    const rawValue = isRaw ? value.raw : value;
    if (rawValue === '') {
      if (existingIndex !== -1) lines.splice(existingIndex, 1);
      continue;
    }
    const formatted = isRaw ? `${prefix} ${rawValue}` : `${prefix} \`${rawValue}\``;
    if (existingIndex !== -1) {
      const existing = lines[existingIndex];
      if (existing !== undefined) lines[existingIndex] = formatted;
    } else {
      let insertAt = lines.findIndex((line) => line.startsWith('# '));
      for (let i = insertAt + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line === undefined) continue;
        const trimmed = line.trim();
        if (trimmed.startsWith('- **')) {
          insertAt = i;
        } else if (trimmed !== '') {
          break;
        }
      }
      lines.splice(insertAt + 1, 0, formatted);
    }
  }
}

/** Inserts or updates multiple `- **Label:** \`value\`` fields in a single read/write pass. */
export function upsertTicketFields(
  filePath: string,
  fields: Record<string, string | undefined>,
): void {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  applyUpsertFields(lines, fields);
  writeFileSync(filePath, lines.join('\n'), 'utf8');
}

/** Inserts or updates `- **Label:** \`value\`` in a ticket markdown file. */
export function upsertTicketField(filePath: string, label: string, value: string): void {
  upsertTicketFields(filePath, { [label]: value });
}

function normalizeScopePattern(pattern: string): string {
  const starIdx = pattern.indexOf('*');
  const sliced = starIdx === -1 ? pattern : pattern.slice(0, starIdx);
  return sliced.replace(/^\.\//, '').replace(/\/+$/, '');
}

/** Returns true if two ticket scope lists touch overlapping files or directories. */
export function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  for (const rawA of a) {
    const normA = normalizeScopePattern(rawA);
    if (!normA) continue;
    for (const rawB of b) {
      const normB = normalizeScopePattern(rawB);
      if (!normB) continue;
      if (normA === normB || normA.startsWith(`${normB}/`) || normB.startsWith(`${normA}/`)) {
        return true;
      }
    }
  }
  return false;
}

/** Updates editable metadata and acceptance criteria in a ticket markdown file. */
export function updateTicketEditableFields(
  filePath: string,
  patch: {
    title?: string;
    scope?: string[];
    blockedBy?: string[];
    model?: string;
    criteria?: string[];
  },
): void {
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  if (patch.title !== undefined) {
    const cleanTitle = patch.title.trim().replace(/\r?\n/g, ' ');
    if (cleanTitle) {
      const headingIdx = lines.findIndex((line) => line.startsWith('# '));
      if (headingIdx !== -1) {
        const heading = lines[headingIdx];
        if (heading !== undefined) {
          const existing = heading.slice(2).trim();
          const match = existing.match(/^(.*?\s*[—-]\s*T\d+:\s*).+$/i);
          const backlogMatch = existing.match(/^(Backlog\s*[—-]\s*).+$/i);
          if (match) lines[headingIdx] = `# ${match[1]}${cleanTitle}`;
          else if (backlogMatch) lines[headingIdx] = `# ${backlogMatch[1]}${cleanTitle}`;
          else lines[headingIdx] = `# ${cleanTitle}`;
        }
      }
    }
  }
  applyUpsertFields(lines, {
    Scope: patch.scope !== undefined ? { raw: formatCodeList(patch.scope) } : undefined,
    'Blocked by':
      patch.blockedBy !== undefined
        ? { raw: patch.blockedBy.length > 0 ? formatCodeList(patch.blockedBy) : 'none' }
        : undefined,
    Model: patch.model !== undefined ? patch.model.trim() : undefined,
  });
  if (patch.criteria !== undefined) {
    const start = lines.findIndex((item) => /^##\s+Acceptance Criteria\b/i.test(item.trim()));
    const bullets = patch.criteria.map((c) => `- ${c.trim()}`).filter((c) => c.length > 2);
    if (start !== -1) {
      let end = lines.length;
      for (let i = start + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line !== undefined && line.trim().startsWith('## ')) {
          end = i;
          break;
        }
      }
      lines.splice(start + 1, end - start - 1, ...(bullets.length ? bullets : ['-']), '');
    } else {
      lines.push('', '## Acceptance Criteria', ...(bullets.length ? bullets : ['-']), '');
    }
  }
  writeFileSync(filePath, lines.join('\n'), 'utf8');
}
