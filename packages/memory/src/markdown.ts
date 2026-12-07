import { createHash } from "node:crypto";
import * as z from "zod";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export const MemoryFrontmatterSchema = z.object({
  id: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  title: z.string().optional(),
  created: z.union([z.string(), z.date()]).transform((value) => value instanceof Date ? value.toISOString() : value).optional(),
  updated: z.union([z.string(), z.date()]).transform((value) => value instanceof Date ? value.toISOString() : value).optional(),
  tags: z.array(z.string()).default([]),
  importance: z.number().min(0).max(1).default(0.5),
  sensitivity: z.enum(["normal", "private", "secret"]).default("normal"),
  status: z.string().default("active"),
  sources: z.array(z.string()).default([])
}).passthrough();

export type MemorySensitivity = "normal" | "private" | "secret";
export interface MemoryFrontmatter {
  id?: string;
  type?: string;
  title?: string;
  created?: string;
  updated?: string;
  tags: string[];
  importance: number;
  sensitivity: MemorySensitivity;
  status: string;
  sources: string[];
  [key: string]: unknown;
}
export interface CompleteMemoryFrontmatter extends MemoryFrontmatter { id: string; type: string; title: string }
export interface ParsedMemoryMarkdown { frontmatter: CompleteMemoryFrontmatter; body: string; bodyStartLine: number; hash: string }
export interface MemoryChunk { ordinal: number; headingPath: string[]; startLine: number; endLine: number; content: string }

export function hashContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function inferDocumentType(relativePath: string): string {
  if (relativePath === "IDENTITY.md" || relativePath === "SOUL.md") return "identity";
  if (relativePath === "USER.md") return "user";
  if (relativePath === "MEMORY.md") return "long_term";
  if (relativePath.startsWith("memory/daily/")) return "daily";
  if (relativePath.startsWith("memory/projects/")) return "project";
  if (relativePath.startsWith("memory/decisions/")) return "decision";
  if (relativePath.startsWith("memory/preferences/")) return "preference";
  if (relativePath.startsWith("knowledge/")) return "knowledge";
  return "note";
}

export function parseMemoryMarkdown(relativePath: string, content: string): ParsedMemoryMarkdown {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) throw new Error(`Managed memory file is missing YAML frontmatter: ${relativePath}`);
  const end = normalized.indexOf("\n---\n", 4);
  const boundaryLength = 5;
  if (end < 0) throw new Error(`Managed memory file has unterminated YAML frontmatter: ${relativePath}`);
  let raw: unknown;
  try { raw = parseYaml(normalized.slice(4, end)); }
  catch { throw new Error(`Managed memory file has invalid YAML frontmatter: ${relativePath}`); }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`Managed memory file frontmatter must be a mapping: ${relativePath}`);
  const parsed = MemoryFrontmatterSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Managed memory file has invalid frontmatter fields: ${relativePath}`);
  const frontmatter: CompleteMemoryFrontmatter = {
    ...parsed.data,
    id: parsed.data.id ?? `mem_${relativePath.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")}`,
    type: parsed.data.type ?? inferDocumentType(relativePath),
    title: parsed.data.title ?? relativePath.split("/").at(-1)?.replace(/\.md$/i, "") ?? relativePath
  } as CompleteMemoryFrontmatter;
  const body = normalized.slice(end + boundaryLength);
  return { frontmatter, body, bodyStartLine: normalized.slice(0, end + boundaryLength).split("\n").length, hash: hashContent(normalized) };
}

export function serializeMemoryMarkdown(frontmatter: MemoryFrontmatter, body: string): string {
  const ordered = Object.fromEntries(Object.entries({
    id: frontmatter.id,
    type: frontmatter.type,
    title: frontmatter.title,
    created: frontmatter.created,
    updated: frontmatter.updated,
    tags: frontmatter.tags,
    importance: frontmatter.importance,
    sensitivity: frontmatter.sensitivity,
    status: frontmatter.status,
    sources: frontmatter.sources
  }).filter(([, value]) => value !== undefined));
  return `---\n${stringifyYaml(ordered).trimEnd()}\n---\n${body.replace(/^\n+/, "")}`;
}

export function chunkMarkdown(body: string, maxCharacters = 1_600, lineOffset = 0): MemoryChunk[] {
  const lines = body.split("\n");
  const chunks: MemoryChunk[] = [];
  const headingPath: string[] = [];
  let pending: string[] = [];
  let startLine = 1;
  let currentLength = 0;

  const flush = (endLine: number) => {
    const text = pending.join("\n").trim();
    if (text) chunks.push({ ordinal: chunks.length, headingPath: [...headingPath], startLine: startLine + lineOffset, endLine: endLine + lineOffset, content: text });
    pending = [];
    currentLength = 0;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush(index);
      const depth = (heading[1] ?? "#").length;
      headingPath.splice(depth - 1);
      headingPath[depth - 1] = heading[2] ?? "";
      startLine = index + 2;
      continue;
    }
    if (!pending.length && !line.trim()) { startLine = index + 2; continue; }
    if (line.length > maxCharacters) {
      flush(index);
      for (let offset = 0; offset < line.length; offset += maxCharacters) {
        const segment = line.slice(offset, offset + maxCharacters).trim();
        if (segment) chunks.push({ ordinal: chunks.length, headingPath: [...headingPath], startLine: index + 1 + lineOffset, endLine: index + 1 + lineOffset, content: segment });
      }
      startLine = index + 2;
      continue;
    }
    if (currentLength + line.length + 1 > maxCharacters && pending.length) {
      flush(index);
      startLine = index + 1;
    }
    pending.push(line);
    currentLength += line.length + 1;
    if (!line.trim()) startLine = index + 2;
  }
  flush(lines.length);
  return chunks;
}
