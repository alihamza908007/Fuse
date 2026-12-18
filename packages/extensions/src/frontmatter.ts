export interface ParsedSkillFrontmatter {
  name: string;
  description: string;
  version?: string;
  license?: string;
  allowedTools?: string[];
  metadata?: Record<string, unknown>;
}

export type SkillFrontmatterResult =
  | { ok: true; data: ParsedSkillFrontmatter; body: string }
  | { ok: false; reason: string };

const ALLOWED_KEYS = new Set(["name", "description", "version", "license", "allowed-tools", "metadata"]);

/** Minimal YAML frontmatter parser for SKILL.md. */
export function parseSkillFrontmatter(content: string): SkillFrontmatterResult {
  const normalized = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
  const lines = normalized.split(/\r?\n/);
  if ((lines[0] ?? "").trim() !== "---") {
    return { ok: false, reason: "missing frontmatter" };
  }
  let end = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if ((lines[index] ?? "").trim() === "---") {
      end = index;
      break;
    }
  }
  if (end === -1) {
    return { ok: false, reason: "unterminated frontmatter" };
  }

  const fields = new Map<string, string>();
  let allowedTools: string[] | undefined;
  let metadata: Record<string, unknown> | undefined;

  for (let index = 1; index < end; index += 1) {
    const rawLine = lines[index] ?? "";
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^[ \t]/.test(rawLine)) {
      return { ok: false, reason: `malformed frontmatter line: ${rawLine}` };
    }
    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(rawLine);
    if (!match) {
      return { ok: false, reason: `malformed frontmatter line: ${rawLine}` };
    }
    const key = match[1];
    if (!key || !ALLOWED_KEYS.has(key)) {
      return { ok: false, reason: `unsupported frontmatter key: ${key ?? "unknown"}` };
    }
    if (fields.has(key)) {
      return { ok: false, reason: `duplicate frontmatter key: ${key}` };
    }
    const value = (match[2] ?? "").trim();
    fields.set(key, value);

    if (!value) {
      const blockLines: string[] = [];
      while (index + 1 < end) {
        const next = lines[index + 1] ?? "";
        if (!next.trim()) {
          let lookahead = index + 2;
          while (lookahead < end && !(lines[lookahead] ?? "").trim()) lookahead += 1;
          if (lookahead < end && /^[ \t]/.test(lines[lookahead] ?? "")) {
            blockLines.push(next);
            index += 1;
            continue;
          }
          break;
        }
        if (!/^[ \t]/.test(next)) break;
        blockLines.push(next);
        index += 1;
      }
      if (key === "allowed-tools") {
        const parsedList = parseBlockList(blockLines);
        if (!parsedList) return { ok: false, reason: "allowed-tools must be a list of strings" };
        allowedTools = parsedList;
      } else if (key === "metadata") {
        if (blockLines.some((line) => line.trim().length > 0)) {
          try {
            const parsedMetadata = parseYamlBlock(blockLines);
            if (!isPlainObject(parsedMetadata)) {
              return { ok: false, reason: "metadata must be a mapping" };
            }
            metadata = parsedMetadata;
          } catch {
            return { ok: false, reason: "metadata must be a mapping" };
          }
        }
      }
    }
  }

  const name = parseScalar(fields.get("name") ?? "").trim();
  if (!name) {
    return { ok: false, reason: "name is required" };
  }
  const description = parseScalar(fields.get("description") ?? "").trim();
  if (!description) {
    return { ok: false, reason: "description is required" };
  }
  const data: ParsedSkillFrontmatter = { name, description };
  const version = parseScalar(fields.get("version") ?? "").trim();
  if (version) data.version = version;
  const license = parseScalar(fields.get("license") ?? "").trim();
  if (license) data.license = license;

  if (allowedTools === undefined && fields.get("allowed-tools")) {
    const inline = parseInlineList(fields.get("allowed-tools") ?? "");
    if (!inline) return { ok: false, reason: "allowed-tools must be a list of strings" };
    allowedTools = inline;
  }
  if (allowedTools !== undefined) data.allowedTools = allowedTools;

  if (metadata === undefined && fields.get("metadata")) {
    const raw = fields.get("metadata") ?? "";
    const parsed = parseScalarValue(raw);
    if (!isPlainObject(parsed)) {
      return { ok: false, reason: "metadata must be a JSON object" };
    }
    metadata = parsed;
  }
  if (metadata !== undefined) data.metadata = metadata;

  return { ok: true, data, body: lines.slice(end + 1).join("\n") };
}

function parseScalar(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseInlineList(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let values: unknown;
  if (trimmed.startsWith("[")) {
    try {
      values = JSON.parse(trimmed);
    } catch {
      if (!trimmed.endsWith("]")) return null;
      values = trimmed.slice(1, -1).split(",").map((item) => parseScalar(item)).filter((item) => item.length > 0);
    }
  } else {
    const text = parseScalar(trimmed);
    values = text.split(",").map((item) => parseScalar(item)).filter((item) => item.length > 0);
  }
  if (!Array.isArray(values) || !values.every((item) => typeof item === "string")) return null;
  return values.map((item) => item.trim()).filter((item) => item.length > 0);
}

function parseBlockList(lines: string[]): string[] | null {
  const result: string[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (!line.startsWith("-")) return null;
    const item = parseScalar(line.slice(1).trim());
    if (!item) continue;
    result.push(item);
  }
  return result;
}

function parseScalarValue(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Fall through to the small YAML subset below.
    }
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return parseScalar(trimmed);
}

interface IndentedLine {
  indent: number;
  text: string;
}

function parseYamlBlock(lines: string[]): unknown {
  const entries: IndentedLine[] = [];
  for (const rawLine of lines) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const expanded = rawLine.replace(/\t/g, "  ");
    const indent = expanded.length - expanded.trimStart().length;
    entries.push({ indent, text: expanded.trim() });
  }
  if (entries.length === 0) return undefined;
  const [value] = parseIndented(entries, 0, entries[0]!.indent);
  return value;
}

function parseIndented(entries: IndentedLine[], start: number, indent: number): [unknown, number] {
  if (entries[start]!.text.startsWith("-")) {
    const list: unknown[] = [];
    let index = start;
    while (index < entries.length) {
      const entry = entries[index]!;
      if (entry.indent !== indent || !entry.text.startsWith("-")) break;
      const rest = entry.text.slice(1).trim();
      if (rest) {
        list.push(parseScalarValue(rest));
        index += 1;
      } else if (index + 1 < entries.length && entries[index + 1]!.indent > indent) {
        const [nested, next] = parseIndented(entries, index + 1, entries[index + 1]!.indent);
        list.push(nested);
        index = next;
      } else {
        list.push(null);
        index += 1;
      }
    }
    return [list, index];
  }
  const object: Record<string, unknown> = {};
  let index = start;
  while (index < entries.length) {
    const entry = entries[index]!;
    if (entry.indent !== indent) break;
    const match = /^([A-Za-z0-9_-]+):(?:\s*(.*))?$/.exec(entry.text);
    if (!match) {
      throw new Error("malformed metadata mapping");
    }
    const key = match[1]!;
    const rest = (match[2] ?? "").trim();
    if (rest) {
      object[key] = parseScalarValue(rest);
      index += 1;
    } else if (index + 1 < entries.length && entries[index + 1]!.indent > indent) {
      const [nested, next] = parseIndented(entries, index + 1, entries[index + 1]!.indent);
      object[key] = nested;
      index = next;
    } else {
      object[key] = null;
      index += 1;
    }
  }
  return [object, index];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
