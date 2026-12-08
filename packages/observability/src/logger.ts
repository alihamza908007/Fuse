import { redact } from "@fuse/config";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 } as const;

const LOG_LEVEL_DEFAULT: LogLevel = "info";

function getLogLevel(): LogLevel {
  const level = process.env.LOG_LEVEL as LogLevel | undefined;
  return level ? level : LOG_LEVEL_DEFAULT;
}

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

function isRedactKey(key: string): boolean {
  const redactPattern = /password|secret|token|api[-_]?key|authorization|database_url|dsn/i;
  return redactPattern.test(key);
}

function redactValue(value: unknown): unknown {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if (Array.isArray(value)) return value.map(redactValue);
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isRedactKey(k)) {
        result[k] = "REDACTED";
      } else {
        result[k] = redactValue(v);
      }
    }
    return result;
  }
  return value;
}

function redactObject(obj: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (isRedactKey(k)) {
      result[k] = "REDACTED";
    } else {
      result[k] = redactValue(v);
    }
  }
  return result;
}

export function createLogger(name: string, base: Record<string, unknown> = {}): Logger {
  const level = getLogLevel();
  return {
    debug: (message, fields) => {
      if (LEVELS.debug < LEVELS[level]) return;
      const line = `${new Date().toISOString()} debug ${name}: ${redactStringSafe(message)} ${JSON.stringify(redactObject({ ...base, ...fields }))}`;
      process.stdout.write(`${line}\n`);
    },
    info: (message, fields) => {
      if (LEVELS.info < LEVELS[level]) return;
      const line = `${new Date().toISOString()} info ${name}: ${redactStringSafe(message)} ${JSON.stringify(redactObject({ ...base, ...fields }))}`;
      process.stdout.write(`${line}\n`);
    },
    warn: (message, fields) => {
      if (LEVELS.warn < LEVELS[level]) return;
      const line = `${new Date().toISOString()} warn ${name}: ${redactStringSafe(message)} ${JSON.stringify(redactObject({ ...base, ...fields }))}`;
      process.stderr.write(`${line}\n`);
    },
    error: (message, fields) => {
      if (LEVELS.error < LEVELS[level]) return;
      const line = `${new Date().toISOString()} error ${name}: ${redactStringSafe(message)} ${JSON.stringify(redactObject({ ...base, ...fields }))}`;
      process.stderr.write(`${line}\n`);
    },
    child: (fields: Record<string, unknown>): Logger => createLogger(name, { ...base, ...fields }),
  };
}

function redactStringSafe(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

export function withLogContext<T>(
  ctx: { correlationId?: string; runId?: string; taskId?: string },
  fn: () => T,
): T {
  // AsyncLocalStorage not used in this simplified version
  return fn();
}

export function getCorrelationContext() {
  return {};
}

export function newCorrelationId(): string {
  return `cor_${Math.random().toString(36).substring(2, 11)}`;
}