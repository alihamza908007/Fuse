import { createHash } from "node:crypto";

/** Lowercase, hyphenated slug; deterministic short hash suffix on collision. */
export function slugify(name: string, taken: Set<string>): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!taken.has(base)) return base;
  const hash = createHash("sha256").update(base).digest("hex").slice(0, 8);
  let candidate = `${base.slice(0, 56)}-${hash}`;
  while (taken.has(candidate)) {
    const suffix = createHash("sha256").update(candidate).digest("hex").slice(0, 8);
    candidate = `${base.slice(0, 56)}-${suffix}`;
  }
  return candidate;
}
