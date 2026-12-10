export interface CronFields {
  minute: number[];
  hour: number[];
  dom: number[] | null;
  month: number[] | null;
  dow: number[] | null;
}

function parseField(part: string, max: number): number[] | null {
  if (part === "*") return null;
  const values = part.split(",");
  for (const value of values) {
    if (!/^\d+$/.test(value) || Number(value) > max) return null;
  }
  return values.map((value) => Number(value));
}

function isWildcard(part: string): boolean {
  return part === "*";
}

/**
 * Parses the standard 5-field cron syntax (minute hour day-of-month month day-of-week).
 * Wildcard fields are reported as null; anything unparseable returns null.
 */
export function parseCron(expr: string): CronFields | null {
  if (typeof expr !== "string") return null;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minutePart = parts[0]!;
  const hourPart = parts[1]!;
  const domPart = parts[2]!;
  const monthPart = parts[3]!;
  const dowPart = parts[4]!;
  const minute = parseField(minutePart, 59);
  const hour = parseField(hourPart, 23);
  const dom = parseField(domPart, 31);
  const month = parseField(monthPart, 12);
  const dow = parseField(dowPart, 6);
  if ((!isWildcard(minutePart) && minute === null) ||
      (!isWildcard(hourPart) && hour === null) ||
      (!isWildcard(domPart) && dom === null) ||
      (!isWildcard(monthPart) && month === null) ||
      (!isWildcard(dowPart) && dow === null)) {
    return null;
  }
  return { minute: minute ?? [], hour: hour ?? [], dom, month, dow };
}
