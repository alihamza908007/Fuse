export interface CronFields {
  minute: number[];
  hour: number[];
  dom: number[] | null;
  month: number[] | null;
  dow: number[] | null;
}

function parseField(part: string, min: number, max: number): number[] | null {
  if (part === "*") return null;
  const values = new Set<number>();
  for (const item of part.split(",")) {
    if (item === "") return null;
    const [rangePart, stepPart, extra] = item.split("/");
    if (extra !== undefined || rangePart === undefined) return null;
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart)) return null;
      step = Number(stepPart);
      if (step < 1) return null;
    }
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else {
      const bounds = rangePart.split("-");
      if (bounds.length === 1) {
        if (!/^\d+$/.test(bounds[0]!)) return null;
        start = Number(bounds[0]);
        end = stepPart === undefined ? start : max;
      } else if (bounds.length === 2) {
        if (!/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) return null;
        start = Number(bounds[0]);
        end = Number(bounds[1]);
      } else {
        return null;
      }
    }
    if (start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return [...values].sort((a, b) => a - b);
}

function isWildcard(part: string): boolean {
  return part === "*";
}

/**
 * Parses the standard 5-field cron syntax (minute hour day-of-month month day-of-week).
 * Supports wildcards, comma lists, ranges (`1-5`) and steps (`*\/5`, `1-5/2`).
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
  const minute = parseField(minutePart, 0, 59);
  const hour = parseField(hourPart, 0, 23);
  const dom = parseField(domPart, 1, 31);
  const month = parseField(monthPart, 1, 12);
  const rawDow = parseField(dowPart, 0, 7);
  if ((!isWildcard(minutePart) && minute === null) ||
      (!isWildcard(hourPart) && hour === null) ||
      (!isWildcard(domPart) && dom === null) ||
      (!isWildcard(monthPart) && month === null) ||
      (!isWildcard(dowPart) && rawDow === null)) {
    return null;
  }
  // Standard cron accepts 7 as an alias for Sunday.
  const dow = rawDow === null ? null : [...new Set(rawDow.map((value) => (value === 7 ? 0 : value)))].sort((a, b) => a - b);
  return { minute: minute ?? [], hour: hour ?? [], dom, month, dow };
}
