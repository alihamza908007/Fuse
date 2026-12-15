export interface ParsedSkillFrontmatter {
  name: string;
  description: string;
  version?: string;
  license?: string;
  allowedTools?: string[];
  metadata?: Record<string, unknown>;
}

export type SkillFrontmatterResult =
  | { ok: true; data: ParsedSkillFrontmatter }
  | { ok: false; reason: string };

const ALLOWED_KEYS = new Set(["name", "description", "version", "license", "allowed-tools", "metadata"]);

/** Minimal YAML frontmatter parser for SKILL.md. */
export function parseSkillFrontmatter(content: string): SkillFrontmatterResult {
  if (!content.startsWith("---\n")) {
    return { ok: false, reason: "missing frontmatter" };
  }
  const end = content.indexOf("\n---\n", 4);
  if (end === -1) {
    return { ok: false, reason: "unterminated frontmatter" };
  }
  const body = content.slice(4, end);
  const fields = new Map<string, string>();
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) {
      return { ok: false, reason: `malformed frontmatter line: ${rawLine}` };
    }
    const key = match[1];
    if (!key || !ALLOWED_KEYS.has(key)) {
      return { ok: false, reason: `unsupported frontmatter key: ${key ?? "unknown"}` };
    }
    const value = match[2] ?? "";
    fields.set(key, value.trim());
  }
  const name = fields.get("name")?.trim() ?? "";
  if (!name) {
    return { ok: false, reason: "name is required" };
  }
  const description = fields.get("description")?.trim() ?? "";
  if (!description) {
    return { ok: false, reason: "description is required" };
  }
  const data: ParsedSkillFrontmatter = {
    name,
    description: stripQuotes(description)
  };
  if (fields.has("version") && fields.get("version")) data.version = fields.get("version")!.trim();
  if (fields.has("license") && fields.get("license")) data.license = stripQuotes(fields.get("license")!);
  if (fields.has("allowed-tools") && fields.get("allowed-tools")) {
    data.allowedTools = (fields.get("allowed-tools") ?? "").split(",").map((v) => v.trim().replace(/^["']|["']$/g, "")).filter((v) => v.length > 0);
  }
  if (fields.has("metadata") && fields.get("metadata")) {
    try {
      data.metadata = JSON.parse(fields.get("metadata")!);
    } catch {
      return { ok: false, reason: "metadata must be a JSON object" };
    }
  }
  return { ok: true, data };
}

function stripQuotes(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}
