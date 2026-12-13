import { existsSync, readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, resolve } from 'node:path';
import { ServiceError } from '../errors.ts';

const MAX_BODY_BYTES = 65_536;

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
};

export interface StaticAsset {
  contentType: string;
  body: Buffer;
}

/** Rejects browser cross-origin / cross-site requests to state-changing endpoints. */
export function assertSafeOrigin(req: IncomingMessage): void {
  if (req.headers['sec-fetch-site'] === 'cross-site') {
    throw new ServiceError(403, 'Cross-site request blocked');
  }
  const origin = req.headers.origin;
  if (!origin) return;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new ServiceError(403, 'Invalid origin');
  }
  if (
    parsed.hostname !== '127.0.0.1' &&
    parsed.hostname !== 'localhost' &&
    parsed.hostname !== '[::1]'
  ) {
    throw new ServiceError(403, 'Forbidden origin');
  }
}

/** Reads and parses a JSON request body capped at 64 KB. */
export function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      rejectPromise(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(new ServiceError(413, 'Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch {
        rejectPromise(new ServiceError(400, 'Invalid JSON payload'));
      }
    });
    req.on('error', (err) => fail(err));
  });
}

/**
 * Preloads static HTML/CSS/TS UI assets from ui/ into a route map.
 *
 * The dashboard UI is authored in TypeScript (ui/*.ts) and served to the
 * browser as plain JavaScript: Node's built-in stripTypeScriptTypes() erases
 * type annotations at load time, so there is no build step and no new
 * dependency. .ts files are served with a text/javascript MIME type and keep
 * their .ts URL path (the browser treats them as modules via type="module").
 */
export function loadStaticUiAssets(): Map<string, StaticAsset> {
  const uiDir = resolve(import.meta.dirname, '..', '..', 'ui');
  const assets = new Map<string, StaticAsset>();
  if (!existsSync(uiDir)) return assets;

  const walk = (dir: string, urlPrefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const urlPath = `${urlPrefix}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(fullPath, urlPath);
        continue;
      }
      const ext = extname(entry.name);
      const contentType = MIME_TYPES[ext];
      if (!contentType) continue;
      const raw = readFileSync(fullPath);
      const body = ext === '.ts' ? Buffer.from(stripTypeScriptTypes(raw.toString('utf8'))) : raw;
      const asset: StaticAsset = { contentType, body };
      assets.set(urlPath, asset);
      if (urlPath === '/index.html') {
        assets.set('/', asset);
      }
    }
  };

  walk(uiDir, '');
  return assets;
}

export function sendJson(res: ServerResponse, status: number, data: unknown, pretty = false): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data));
}

export function sendText(
  res: ServerResponse,
  status: number,
  text: string | Buffer,
  contentType = 'text/plain; charset=utf-8',
): void {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  });
  res.end(text);
}
