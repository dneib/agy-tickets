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
export function createLogger(options: {
  quiet?: boolean;
  json?: boolean;
  stream?: NodeJS.WritableStream;
} = {}): Logger {
  const quiet = Boolean(options.quiet);
  const json = Boolean(options.json);
  const stream = options.stream ?? process.stdout;

  return {
    log(event, fields = {}) {
      if (quiet) return;
      const now = new Date();
      if (json) {
        stream.write(JSON.stringify({ ts: now.toISOString(), event, ...fields }) + '\n');
        return;
      }
      const pairs = Object.entries(fields)
        .filter(([, val]) => val !== undefined && val !== '')
        .map(([key, val]) => `${key}=${formatValue(val!)}`)
        .join(' ');
      const line = pairs ? `[${formatClock(now)}] ${event} ${pairs}\n` : `[${formatClock(now)}] ${event}\n`;
      stream.write(line);
    },
  };
}
