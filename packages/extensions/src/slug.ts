import { createHash } from "node:crypto";

/** Lowercase, hyphenated slug; deterministic short hash suffix on collision. */
export function slugify(name: string, taken: Set<string>): string {
  const rawBase = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const base = rawBase || "skill";
  if (!taken.has(base)) return base;
  const suffixFor = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 8);
  let candidate = `${base.slice(0, 55)}-${suffixFor(base)}`;
  while (taken.has(candidate)) {
    candidate = `${base.slice(0, 55)}-${suffixFor(candidate)}`;
  }
  return candidate;
}
