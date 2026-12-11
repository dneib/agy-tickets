import type { LogEntry } from './types.ts';

export interface Logger {
  log: (event: string, fields?: Record<string, string | number | boolean | undefined>) => void;
}

function formatClock(date: Date): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function formatValue(value: string | number | boolean): string {
  if (typeof value === 'string' && /[\s="]/.test(value)) {
    return JSON.stringify(value);
  }
  return String(value);
}

/** Lightweight structured terminal event logger using Node stdout/stderr directly. */
export function createLogger(
  options: {
    quiet?: boolean;
    json?: boolean;
    stream?: NodeJS.WritableStream;
    onEntry?: (entry: LogEntry) => void;
  } = {},
): Logger {
  const quiet = Boolean(options.quiet);
  const json = Boolean(options.json);
  const stream = options.stream ?? process.stdout;
  const onEntry = options.onEntry;

  return {
    log(event, fields = {}) {
      const now = new Date();
      const clock = formatClock(now);
      const cleanFields: Record<string, string | number | boolean> = {};
      for (const [key, val] of Object.entries(fields)) {
        if (val !== undefined && val !== '') {
          cleanFields[key] = val;
        }
      }
      const pairs = Object.entries(cleanFields)
        .map(([key, val]) => `${key}=${formatValue(val)}`)
        .join(' ');
      const line = pairs ? `[${clock}] ${event} ${pairs}` : `[${clock}] ${event}`;
      onEntry?.({
        ts: now.toISOString(),
        clock,
        event,
        fields: cleanFields,
        line,
      });
      if (quiet) return;
      if (json) {
        stream.write(JSON.stringify({ ts: now.toISOString(), event, ...cleanFields }) + '\n');
        return;
      }
      stream.write(line + '\n');
    },
  };
}
