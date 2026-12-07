const SECRET_KEY_PATTERN = /password|secret|token|api[-_]?key|authorization|database_url|dsn/i;

export function redact(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => redact(item));
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source)) {
      result[key] = SECRET_KEY_PATTERN.test(key) ? "[REDACTED]" : redact(source[key]);
    }
    return result;
  }
  return value;
}
