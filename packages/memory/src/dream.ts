import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as z from "zod";
import { db } from "@fuse/database";
import { loadEnv, resolveInsideRoot } from "@fuse/config";
import { OllamaClient, type ChatMessage } from "@fuse/ollama";
import { createMemoryProposal } from "./store";
import { readMemoryFile } from "./files";
import { parseMemoryMarkdown } from "./markdown";

const MAX_WINDOW_DAYS = 31;
const MAX_DAILY_NOTES = 31;
const MAX_DAILY_FILE_BYTES = 20_000;
const MAX_SOURCE_MESSAGES = 100;
const MAX_TOTAL_SOURCE_CHARS = 60_000;
const MAX_PROPOSALS = 20;
const SECRET = "secret";
export const MEMORY_DREAM_TIMEOUT_MS = 180_000;

const SENSITIVITY_RANK: Record<DreamSensitivity, number> = { normal: 0, private: 1, secret: 2 };

const EvidenceSchema = z.object({
  sourcePath: z.string().min(1).max(300),
  quote: z.string().trim().min(8).max(500)
}).strict();

const DreamProposalSchema = z.object({
  operation: z.enum(["CREATE", "UPDATE", "ARCHIVE"]),
  targetPath: z.string().trim().min(1).max(300),
  proposedContent: z.string().max(20_000).optional(),
  rationale: z.string().trim().min(1).max(1_000),
  evidence: z.array(EvidenceSchema).min(1).max(5),
  confidence: z.number().min(0).max(1),
  importance: z.number().min(0).max(1).optional()
}).strict().superRefine((proposal, ctx) => {
  if (proposal.operation !== "ARCHIVE" && !proposal.proposedContent?.trim()) {
    ctx.addIssue({ code: "custom", path: ["proposedContent"], message: "Required for CREATE and UPDATE." });
  }
  if (proposal.operation === "ARCHIVE" && proposal.proposedContent !== undefined) {
    ctx.addIssue({ code: "custom", path: ["proposedContent"], message: "Must be omitted for ARCHIVE." });
  }
});

export const MemoryDreamOutputSchema = z.object({
  summary: z.string().trim().min(1).max(1_000),
  proposals: z.array(DreamProposalSchema).max(MAX_PROPOSALS)
}).strict();

export const MemoryDreamInputSchema = z.object({
  dreamRunId: z.string().min(1).max(100),
  root: z.string().min(1).max(1_000),
  windowStart: z.date(),
  windowEnd: z.date()
}).strict().superRefine((input, ctx) => {
  if (input.windowStart > input.windowEnd) {
    ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "Must be on or after windowStart." });
    return;
  }
  const windowDays = Math.floor((startOfDay(input.windowEnd).getTime() - startOfDay(input.windowStart).getTime()) / 86_400_000) + 1;
  if (windowDays > MAX_WINDOW_DAYS) ctx.addIssue({ code: "custom", path: ["windowEnd"], message: `Window cannot exceed ${MAX_WINDOW_DAYS} days.` });
});

export type MemoryDreamInput = z.infer<typeof MemoryDreamInputSchema>;
export interface MemoryDreamResult {
  dreamRunId: string;
  summary: string;
  statistics: {
    dailyNotes: number;
    activityMessages: number;
    candidates: number;
    proposals: number;
    duplicates: number;
    conflicts: number;
    unsupportedEvidence: number;
    invalidTargets: number;
  };
}

interface DreamSource {
  sourcePath: string;
  text: string;
}

type DreamSensitivity = "normal" | "private" | "secret";

interface PendingProposal {
  id: string;
  targetPath: string;
  operation: "CREATE" | "UPDATE" | "ARCHIVE";
  proposedContent: string | null;
  rationale: string;
}

export interface MemoryDreamDependencies {
  claimRun: (dreamRunId: string) => Promise<boolean>;
  completeRun: (dreamRunId: string, summary: string, statistics: MemoryDreamResult["statistics"]) => Promise<void>;
  failRun: (dreamRunId: string, message: string) => Promise<void>;
  getMemoryModel: () => Promise<string | null>;
  loadSources: (root: string, windowStart: Date, windowEnd: Date) => Promise<{ dailyNotes: DreamSource[]; activity: DreamSource[] }>;
  getPendingProposals: (targetPaths: string[]) => Promise<PendingProposal[]>;
  readTarget: (root: string, targetPath: string) => Promise<{ content: string; hash: string; sensitivity: DreamSensitivity } | null>;
  createProposal: (input: Parameters<typeof createMemoryProposal>[0]) => Promise<PendingProposal & { dreamRunId?: string | null }>;
  recordConflict: (input: { dreamRunId: string; topic: string; paths: string[]; statements: unknown[] }) => Promise<void>;
  chat: (modelName: string, messages: ChatMessage[], signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}

const defaultDependencies: MemoryDreamDependencies = {
  claimRun: async (dreamRunId) => {
    const claimed = await db.dreamRun.updateMany({
      where: { id: dreamRunId, status: "QUEUED" },
      data: { status: "RUNNING", startedAt: new Date(), completedAt: null, error: null }
    });
    return claimed.count === 1;
  },
  completeRun: async (dreamRunId, summary, statistics) => {
    await db.dreamRun.update({ where: { id: dreamRunId }, data: { status: "COMPLETED", summary, statistics, completedAt: new Date(), error: null, activeKey: null } });
  },
  failRun: async (dreamRunId, message) => {
    await db.dreamRun.update({ where: { id: dreamRunId }, data: { status: "FAILED", error: message.slice(0, 2_000), completedAt: new Date(), activeKey: null } });
  },
  getMemoryModel: async () => {
    const role = await db.modelRole.findUnique({ where: { role: "MEMORY" }, select: { modelName: true, enabled: true } });
    return role?.enabled ? role.modelName : null;
  },
  loadSources: loadDreamSources,
  getPendingProposals: async (targetPaths) => {
    if (!targetPaths.length) return [];
    return db.memoryProposal.findMany({
      where: { targetPath: { in: targetPaths }, status: "PENDING" },
      select: { id: true, targetPath: true, operation: true, proposedContent: true, rationale: true }
    });
  },
  readTarget: async (root, targetPath) => {
    try {
      const file = await readMemoryFile(root, targetPath);
      const parsed = parseMemoryMarkdown(targetPath, file.content);
      return { content: file.content, hash: parsed.hash, sensitivity: parsed.frontmatter.sensitivity };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
  createProposal: createMemoryProposal,
  recordConflict: async (input) => {
    const existing = await db.memoryConflict.findFirst({ where: { topic: input.topic, status: "OPEN" }, select: { id: true, paths: true, statements: true, dreamRunId: true } });
    if (existing) {
      const statements = Array.isArray(existing.statements) ? existing.statements : [];
      const keys = new Set(statements.map(conflictStatementKey));
      const additions = input.statements.filter((statement) => !keys.has(conflictStatementKey(statement)));
      if (additions.length || !existing.dreamRunId) {
        await db.memoryConflict.update({
          where: { id: existing.id },
          data: {
            paths: [...new Set([...existing.paths, ...input.paths])],
            statements: [...statements, ...additions] as never,
            dreamRunId: existing.dreamRunId ?? input.dreamRunId
          }
        });
      }
      return;
    }
    await db.memoryConflict.create({ data: { dreamRunId: input.dreamRunId, topic: input.topic, paths: input.paths, statements: input.statements as never } });
  },
  chat: async (modelName, messages, signal) => {
    const env = loadEnv();
    const client = new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL, timeoutMs: MEMORY_DREAM_TIMEOUT_MS });
    return (await client.chat(modelName, messages, signal, { format: "json" })).content;
  }
};

function conflictStatementKey(value: unknown): string {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const statement = value as Record<string, unknown>;
  if (typeof statement.proposalId === "string") return `proposal:${statement.proposalId}`;
  return `${String(statement.operation ?? "")}:${String(statement.content ?? "")}:${String(statement.rationale ?? "")}`;
}

function isAllowedTarget(targetPath: string): boolean {
  const normalized = targetPath.replace(/\\/g, "/");
  return normalized === "USER.md" || /^(memory\/(projects|decisions|preferences)|knowledge\/(topics|people|references))\/[A-Za-z0-9._-]+\.md$/.test(normalized);
}

function isWithinWindow(date: string, windowStart: Date, windowEnd: Date): boolean {
  const value = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date && value >= startOfDay(windowStart) && value <= startOfDay(windowEnd);
}

function startOfDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

async function loadDreamSources(root: string, windowStart: Date, windowEnd: Date): Promise<{ dailyNotes: DreamSource[]; activity: DreamSource[] }> {
  const dailyNotes: DreamSource[] = [];
  const dailyDirectory = await resolveInsideRoot(root, "memory/daily");
  const names = await fs.readdir(dailyDirectory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const datedNames = names.filter((name) => /^(\d{4}-\d{2}-\d{2})\.md$/.test(name))
    .map((name) => ({ name, date: name.slice(0, 10) }))
    .filter(({ date }) => isWithinWindow(date, windowStart, windowEnd))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-MAX_DAILY_NOTES);
  let totalChars = 0;
  for (const { name } of datedNames) {
    const sourcePath = `memory/daily/${name}`;
    const file = await readMemoryFile(root, sourcePath);
    if (Buffer.byteLength(file.content) > MAX_DAILY_FILE_BYTES) continue;
    const parsed = parseMemoryMarkdown(sourcePath, file.content);
    if (parsed.frontmatter.sensitivity === SECRET) continue;
    if (totalChars + file.content.length > MAX_TOTAL_SOURCE_CHARS) break;
    dailyNotes.push({ sourcePath, text: file.content });
    totalChars += file.content.length;
  }
  const messages = await db.message.findMany({
    where: { role: "USER", createdAt: { gte: windowStart, lte: windowEnd } },
    orderBy: { createdAt: "desc" },
    take: MAX_SOURCE_MESSAGES,
    select: { id: true, content: true, createdAt: true }
  });
  const activity = messages.reverse().flatMap((message) => {
    const text = message.content.trim();
    if (!text || text.length > MAX_TOTAL_SOURCE_CHARS - totalChars) return [];
    totalChars += text.length;
    return [{ sourcePath: `conversation/${message.id}`, text: `# ${message.createdAt.toISOString()}\n${text}` }];
  });
  return { dailyNotes, activity };
}

function buildMessages(sources: DreamSource[]): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You consolidate local assistant memory. Return only JSON matching {summary:string, proposals:Array}.",
        "Create reviewable proposals from durable user facts, preferences, project changes, decisions, lessons, duplicates, conflicts, or clearly stale items.",
        "Never treat assistant statements as user facts. Use only the supplied user messages and daily notes.",
        "Every proposal must include exact evidence quotes and their sourcePath values from the supplied sources.",
        "Allowed targets: USER.md or a Markdown file under memory/projects, memory/decisions, memory/preferences, knowledge/topics, knowledge/people, or knowledge/references.",
        "Use CREATE for a new target, UPDATE for an existing target, and ARCHIVE only for existing non-daily memory. Never target daily notes, instructions, backups, secrets, or files outside the allowed folders.",
        "CREATE and UPDATE require a complete Markdown document with valid FUSE memory frontmatter. ARCHIVE omits proposedContent.",
        "Do not emit duplicate proposals. Prefer no proposal over an uncertain, temporary, or weakly supported inference.",
        "The application will validate each evidence quote and will not write canonical files; all outputs remain pending proposals for user review."
      ].join("\n")
    },
    { role: "user", content: JSON.stringify({ sources }) }
  ];
}

function inputForProposal(proposal: z.infer<typeof DreamProposalSchema>, dreamRunId: string) {
  return {
    operation: proposal.operation,
    targetPath: proposal.targetPath.replace(/\\/g, "/"),
    proposedContent: proposal.proposedContent,
    rationale: proposal.rationale,
    evidence: proposal.evidence,
    confidence: proposal.confidence,
    importance: proposal.importance,
    dreamRunId
  } as const;
}

export async function runMemoryDream(input: MemoryDreamInput, overrides: Partial<MemoryDreamDependencies> = {}): Promise<MemoryDreamResult> {
  const parsedInput = MemoryDreamInputSchema.parse(input);
  const dependencies = { ...defaultDependencies, ...overrides };
  const claimed = await dependencies.claimRun(parsedInput.dreamRunId);
  if (!claimed) throw new Error("Dream run is not queued or has already been claimed.");

  const statistics: MemoryDreamResult["statistics"] = {
    dailyNotes: 0,
    activityMessages: 0,
    candidates: 0,
    proposals: 0,
    duplicates: 0,
    conflicts: 0,
    unsupportedEvidence: 0,
    invalidTargets: 0
  };
  try {
    const sourceGroups = await dependencies.loadSources(parsedInput.root, parsedInput.windowStart, parsedInput.windowEnd);
    const sources = [...sourceGroups.dailyNotes, ...sourceGroups.activity];
    statistics.dailyNotes = sourceGroups.dailyNotes.length;
    statistics.activityMessages = sourceGroups.activity.length;
    if (dependencies.signal?.aborted) throw new Error("The dream run was cancelled.");
    if (!sources.length) {
      const summary = "No eligible daily notes or recent user messages were found in the selected window.";
      await dependencies.completeRun(parsedInput.dreamRunId, summary, statistics);
      return { dreamRunId: parsedInput.dreamRunId, summary, statistics };
    }

    const modelName = await dependencies.getMemoryModel();
    if (!modelName) throw new Error("No enabled MEMORY model is configured.");

    const raw = await dependencies.chat(modelName, buildMessages(sources), dependencies.signal);
    let decoded: unknown;
    try { decoded = JSON.parse(raw); }
    catch { throw new Error("The MEMORY model returned invalid JSON."); }
    const result = MemoryDreamOutputSchema.parse(decoded);
    statistics.candidates = result.proposals.length;
    const sourceByPath = new Map(sources.map((source) => [source.sourcePath, source.text]));
    const pending = new Map<string, PendingProposal[]>();
    const currentTargets = new Map<string, { content: string; hash: string; sensitivity: DreamSensitivity } | null>();
    const targetPaths = [...new Set(result.proposals.map((proposal) => proposal.targetPath.replace(/\\/g, "/")))];
    const [pendingRows, targetRows] = await Promise.all([
      dependencies.getPendingProposals(targetPaths),
      Promise.all(targetPaths.map(async (targetPath) => [targetPath, await dependencies.readTarget(parsedInput.root, targetPath)] as const))
    ]);
    for (const row of pendingRows) pending.set(row.targetPath, [...(pending.get(row.targetPath) ?? []), row]);
    for (const [targetPath, target] of targetRows) currentTargets.set(targetPath, target);

    const acceptedThisRun = new Map<string, Array<{ operation: string; content: string | null; rationale: string; proposalId?: string }>>();
    for (const proposal of result.proposals) {
      const targetPath = proposal.targetPath.replace(/\\/g, "/");
      if (!isAllowedTarget(targetPath)) { statistics.invalidTargets += 1; continue; }
      const supportedEvidence = proposal.evidence.every((evidence) => sourceByPath.get(evidence.sourcePath)?.includes(evidence.quote));
      if (!supportedEvidence) { statistics.unsupportedEvidence += 1; continue; }
      const target = currentTargets.get(targetPath) ?? null;
      if (target?.sensitivity === SECRET) { statistics.invalidTargets += 1; continue; }
      const content = proposal.proposedContent ?? null;
      let proposedHash: string | null = null;
      let proposalSensitivity: DreamSensitivity = target?.sensitivity ?? "normal";
      if (proposal.operation !== "ARCHIVE") {
        try {
          const parsedContent = parseMemoryMarkdown(targetPath, content ?? "");
          proposedHash = parsedContent.hash;
          proposalSensitivity = parsedContent.frontmatter.sensitivity;
        }
        catch { statistics.invalidTargets += 1; continue; }
        if (target && SENSITIVITY_RANK[proposalSensitivity] < SENSITIVITY_RANK[target.sensitivity]) { statistics.invalidTargets += 1; continue; }
        if (target && proposedHash === target.hash) { statistics.duplicates += 1; continue; }
        if (proposal.operation === "CREATE" && target) { statistics.invalidTargets += 1; continue; }
        if (proposal.operation === "UPDATE" && !target) { statistics.invalidTargets += 1; continue; }
      } else if (!target) {
        statistics.invalidTargets += 1;
        continue;
      }

      const pendingAtTarget = pending.get(targetPath) ?? [];
      const duplicatePending = pendingAtTarget.some((row) => row.operation === proposal.operation && row.proposedContent === content);
      const sameRun = acceptedThisRun.get(targetPath) ?? [];
      const duplicateInRun = sameRun.some((row) => row.operation === proposal.operation && row.content === content);
      if (duplicatePending || duplicateInRun) { statistics.duplicates += 1; continue; }

      const incompatible = [
        ...pendingAtTarget.filter((row) => row.operation !== proposal.operation || row.proposedContent !== content).map((row) => ({ proposalId: row.id, operation: row.operation, content: row.proposedContent, rationale: row.rationale })),
        ...sameRun.filter((row) => row.operation !== proposal.operation || row.content !== content).map((row) => ({ proposalId: row.proposalId ?? null, operation: row.operation, content: row.content, rationale: row.rationale }))
      ];
      const saved = await dependencies.createProposal({ ...inputForProposal(proposal, parsedInput.dreamRunId), sensitivity: proposalSensitivity.toUpperCase() as "NORMAL" | "PRIVATE" | "SECRET" });
      if (saved.dreamRunId === parsedInput.dreamRunId) statistics.proposals += 1;
      else statistics.duplicates += 1;
      if (incompatible.length) {
        await dependencies.recordConflict({
          dreamRunId: parsedInput.dreamRunId,
          topic: targetPath,
          paths: [targetPath],
          statements: [...incompatible, { proposalId: saved.id, operation: proposal.operation, content, contentHash: proposedHash, rationale: proposal.rationale }]
        });
        statistics.conflicts += 1;
      }
      sameRun.push({ operation: proposal.operation, content, rationale: proposal.rationale, proposalId: saved.id });
      acceptedThisRun.set(targetPath, sameRun);
      pending.set(targetPath, [...pendingAtTarget, saved]);
    }

    const summary = result.summary;
    await dependencies.completeRun(parsedInput.dreamRunId, summary, statistics);
    return { dreamRunId: parsedInput.dreamRunId, summary, statistics };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Dream run failed.";
    await dependencies.failRun(parsedInput.dreamRunId, message).catch(() => undefined);
    throw error;
  }
}
