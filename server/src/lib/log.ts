// One JSON object per line (what log collectors ingest). No dependency needed for this.
import { config } from '../config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;
type Fields = Record<string, unknown>;

function write(level: Level, msg: string, fields?: Fields) {
  if (LEVELS[level] < LEVELS[config.LOG_LEVEL] || config.NODE_ENV === 'test') return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}

export const log = {
  debug: (msg: string, f?: Fields) => write('debug', msg, f),
  info: (msg: string, f?: Fields) => write('info', msg, f),
  warn: (msg: string, f?: Fields) => write('warn', msg, f),
  error: (msg: string, f?: Fields) => write('error', msg, f),
};

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
