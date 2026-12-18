import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "../../packages/database/src";
import {
  activeMcpConnectionCount,
  authorizeMcpServer,
  createMcpServer,
  discoverSkills,
  importSkill,
  loadMcpToolsForRun,
  previewMcpServer,
  recordSkillUsage,
  reconcileMcpAuditIntents,
  resolveSkillsForText,
  runMcpTestJob,
  setMcpToolEnabled,
  shutdownMcpClients,
  admitMcpTest,
  admitMcpToolCall,
  updateMcpServer
} from "../../packages/extensions/src";
import type { AgentTool, AgentToolContext } from "../../packages/agent/src";

const FIXTURE = fileURLToPath(new URL("../../packages/extensions/test-fixtures/mcp-echo-server.mjs", import.meta.url));

const noopEvent = async () => undefined;

function toolContext(signal = new AbortController().signal): AgentToolContext {
  return {
    runId: "run-integration",
    client: {} as AgentToolContext["client"],
    memoryRoot: "/tmp/fuse-memory",
    sourceText: "",
    onEvent: noopEvent,
    signal
  };
}

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeSkill(root: string, dir: string, frontmatter: string, body: string): Promise<string> {
  const target = path.join(root, dir);
  await fs.mkdir(target, { recursive: true });
  const file = path.join(target, "SKILL.md");
  await fs.writeFile(file, `---\n${frontmatter}\n---\n${body}`);
  return file;
}

async function createAuthorizedStdioServer(name: string) {
  const server = await createMcpServer({
    name,
    transport: "STDIO",
    command: process.execPath,
    args: [FIXTURE]
  });
  const preview = await previewMcpServer(server.id);
  await authorizeMcpServer(server.id, { confirm: true, previewToken: preview.previewToken });
  return db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
}

function findTool(tools: AgentTool[], exposedName: string): AgentTool {
  const tool = tools.find((entry) => entry.definition.function.name === exposedName);
  if (!tool) throw new Error(`Tool ${exposedName} was not exposed.`);
  return tool;
}

beforeEach(async () => {
  await db.mcpServer.deleteMany();
  await db.skillUsage.deleteMany();
  await db.skill.deleteMany();
  await db.auditEvent.deleteMany();
  await db.appSetting.deleteMany();
});

afterAll(async () => {
  await shutdownMcpClients();
  await db.$disconnect();
});

describe("skill discovery and import", () => {
  it("discovers valid skills, reports malformed ones and honours disabled roots", async () => {
    const root = await tempDir("fuse-skills-");
    try {
      await writeSkill(root, "writer", "name: Writer\ndescription: Drafts documentation", "# Writer\nWrite clearly.");
      await writeSkill(root, "broken", "description: Missing a name", "body");

      const outcome = await discoverSkills([
        { id: "root", label: "Root", path: root, enabled: true },
        { id: "off", label: "Off", path: path.join(root, "missing"), enabled: false }
      ]);

      expect(outcome.skills.map((skill) => skill.name)).toEqual(["Writer"]);
      expect(outcome.skills[0]?.source).toBe("EXTERNAL");
      expect(outcome.skills[0]?.enabled).toBe(false);
      expect(outcome.diagnostics).toEqual([
        expect.objectContaining({ path: path.join(root, "broken", "SKILL.md"), reason: expect.stringContaining("name") })
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rejects SKILL.md that escapes its root through a symlink", async () => {
    const root = await tempDir("fuse-skills-");
    const outside = await tempDir("fuse-outside-");
    try {
      await writeSkill(outside, "escapee", "name: Escapee\ndescription: Outside the root", "body");
      await fs.symlink(path.join(outside, "escapee"), path.join(root, "escape"), "dir");

      const outcome = await discoverSkills([{ id: "root", label: "Root", path: root, enabled: true }]);
      expect(outcome.skills).toHaveLength(0);
      expect(outcome.diagnostics[0]?.reason).toContain("symlink");
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("imports atomically, retains the origin and is not re-offered by a rescan", async () => {
    const root = await tempDir("fuse-skills-");
    const memoryRoot = await tempDir("fuse-memory-");
    try {
      const file = await writeSkill(root, "writer", "name: Writer\ndescription: Drafts documentation", "# Writer\nWrite clearly.");
      await discoverSkills([{ id: "root", label: "Root", path: root, enabled: true }]);
      const row = await db.skill.findUniqueOrThrow({ where: { originPath: file } });

      const result = await importSkill({ skillId: row.id, bundleHash: row.bundleHash }, memoryRoot);
      expect(result).toMatchObject({ ok: true, skillId: row.id });

      const imported = await db.skill.findUniqueOrThrow({ where: { id: row.id } });
      expect(imported.source).toBe("IMPORTED");
      expect(imported.originPath).toBe(file);
      const copied = await fs.readFile(path.join(memoryRoot, "skills", "imported", imported.slug, "SKILL.md"), "utf8");
      expect(copied).toContain("Write clearly.");

      const rescan = await discoverSkills([{ id: "root", label: "Root", path: root, enabled: true }]);
      expect(rescan.skills).toHaveLength(0);

      const again = await importSkill({ skillId: row.id, bundleHash: row.bundleHash }, memoryRoot);
      expect(again).toMatchObject({ ok: false, code: "INVALID_SOURCE", message: expect.stringContaining("external") });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(memoryRoot, { recursive: true, force: true });
    }
  });

  it("refuses an import whose previewed bundle hash changed and leaves no temp directory", async () => {
    const root = await tempDir("fuse-skills-");
    const memoryRoot = await tempDir("fuse-memory-");
    try {
      const file = await writeSkill(root, "writer", "name: Writer\ndescription: Drafts documentation", "original body");
      await discoverSkills([{ id: "root", label: "Root", path: root, enabled: true }]);
      const row = await db.skill.findUniqueOrThrow({ where: { originPath: file } });

      await fs.writeFile(file, "---\nname: Writer\ndescription: Drafts documentation\n---\nchanged body");

      const result = await importSkill({ skillId: row.id, bundleHash: row.bundleHash }, memoryRoot);
      expect(result).toMatchObject({ ok: false, code: "SKILL_CHANGED" });
      await expect(fs.stat(path.join(memoryRoot, "skills", "imported", row.slug))).rejects.toThrow();
      const entries = await fs.readdir(memoryRoot);
      expect(entries.filter((entry) => entry.startsWith(".import-"))).toHaveLength(0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
      await fs.rm(memoryRoot, { recursive: true, force: true });
    }
  });
});

describe("skill matching and usage", () => {
  async function seedSkills() {
    await db.skill.create({
      data: {
        slug: "writer",
        name: "Writer",
        description: "Documentation drafting helper",
        instructions: "Write clearly and cite sources.",
        source: "BUILTIN",
        contentHash: "content-writer",
        bundleHash: "bundle-writer",
        enabled: true
      }
    });
    await db.skill.create({
      data: {
        slug: "debugger",
        name: "Debugger",
        description: "Trace failures through logs",
        instructions: "Reproduce before fixing.",
        source: "BUILTIN",
        contentHash: "content-debugger",
        bundleHash: "bundle-debugger",
        enabled: true
      }
    });
  }

  it("selects the expected top-k and force-includes explicitly requested skills", async () => {
    await seedSkills();
    const automatic = await resolveSkillsForText("writer documentation", { autoMatchLimit: 1 });
    expect(automatic.selected.map((skill) => skill.slug)).toEqual(["writer"]);
    expect(automatic.selected[0]?.matchedBy).toBe("AUTO");

    const requested = await resolveSkillsForText("writer documentation", {
      autoMatchLimit: 1,
      requestedSkills: ["debugger"]
    });
    expect(requested.selected.map((skill) => skill.slug).sort()).toEqual(["debugger", "writer"]);
    expect(requested.selected.find((skill) => skill.slug === "debugger")?.matchedBy).toBe("MANUAL");
  });

  it("respects the instruction character budget and reports truncation", async () => {
    await seedSkills();
    const result = await resolveSkillsForText("writer documentation", { maxInstructionsChars: 10 });
    expect(result.context.truncated).toBe(true);
    expect(result.context.skills[0]?.instructions.length).toBe(10);
    expect(result.context.skills[0]?.instructions).not.toContain("##");
  });

  it("dedupes usage rows per skill and run while keeping the latest outcome", async () => {
    await seedSkills();
    const skill = await db.skill.findUniqueOrThrow({ where: { slug: "writer" } });
    await recordSkillUsage([{ skillId: skill.id, runId: "run-1", matchedBy: "AUTO", outcome: "UNKNOWN" }]);
    await recordSkillUsage([{ skillId: skill.id, runId: "run-1", matchedBy: "MANUAL", outcome: "COMPLETED", durationMs: 42 }]);
    const rows = await db.skillUsage.findMany({ where: { skillId: skill.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ matchedBy: "MANUAL", outcome: "COMPLETED", durationMs: 42 });
  });
});

describe("MCP admission and audit", () => {
  it("creates unauthorised servers that expose nothing", async () => {
    const server = await createMcpServer({ name: "Idle", transport: "STDIO", command: "node", args: ["server.js"] });
    expect(server.enabled).toBe(false);
    expect(server.authorizedAt).toBeNull();
    expect(await db.mcpTool.count({ where: { serverId: server.id } })).toBe(0);
    expect(await loadMcpToolsForRun({ onEvent: noopEvent })).toEqual([]);
  });

  it("rejects a stale test job without I/O and audits the rejection", async () => {
    const server = await createAuthorizedStdioServer("Stale test");
    const result = await admitMcpTest({
      serverId: server.id,
      revision: server.revision + 7,
      configHash: server.configHash
    });
    expect(result).toMatchObject({ ok: false, code: "mcp_test_rejected_stale" });
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_test_rejected_stale" } })).not.toBeNull();
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_server_test_started" } })).toBeNull();
  });

  it("only admits a tool call when the server and tool are both currently enabled", async () => {
    const server = await createAuthorizedStdioServer("Gated");
    const tool = await db.mcpTool.create({
      data: {
        serverId: server.id,
        name: "echo",
        exposedName: "mcp__gated__echo",
        description: "Echo",
        inputSchema: { type: "object", properties: {} },
        enabled: true,
        exposable: true,
        definitionHash: "hash-echo"
      }
    });
    const base = {
      serverId: server.id,
      toolId: tool.id,
      expectedConfigHash: server.configHash,
      expectedPermissionVersion: 0,
      runId: "run-admission",
      exposedName: "mcp__gated__echo"
    };

    expect(await admitMcpToolCall(base)).toMatchObject({ ok: false, code: "MCP_AUTHORIZATION_REQUIRED" });

    await updateMcpServer(server.id, { enabled: true });
    const disabledTool = await db.mcpTool.update({ where: { id: tool.id }, data: { enabled: false, permissionVersion: { increment: 1 } } });
    expect(await admitMcpToolCall(base)).toMatchObject({ ok: false, code: "MCP_TOOL_NOT_AUTHORIZED" });

    await setMcpToolEnabled(disabledTool.id, true);
    const enabledTool = await db.mcpTool.findUniqueOrThrow({ where: { id: tool.id } });
    const admitted = await admitMcpToolCall({ ...base, expectedPermissionVersion: enabledTool.permissionVersion });
    expect(admitted.ok).toBe(true);
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_tool_call_started" } })).not.toBeNull();
  });

  it("reconciles crash-orphaned intents as unknown without re-executing", async () => {
    const old = new Date(Date.now() - 120_000);
    await db.auditEvent.create({
      data: {
        actor: "worker",
        action: "mcp_tool_call_started",
        targetType: "mcp_tool",
        targetId: "orphan-tool",
        createdAt: old,
        metadata: { intentId: "orphan-intent", serverId: "s", toolId: "orphan-tool", toolName: "echo", exposedName: "mcp__x__echo", runId: "run-orphan" }
      }
    });
    const count = await reconcileMcpAuditIntents();
    expect(count).toBe(1);
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_tool_call_unknown" } })).not.toBeNull();
  });
});

describe("MCP stdio fixture", () => {
  it("discovers tools over stdio, keeps them disabled and proves the env allowlist", async () => {
    const server = await createAuthorizedStdioServer("Fixture");
    const outcome = await runMcpTestJob({
      kind: "mcp_test",
      serverId: server.id,
      revision: server.revision,
      configHash: server.configHash
    });
    expect(outcome).toEqual({ ok: true });
    expect(activeMcpConnectionCount()).toBe(0);

    const discovered = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id }, include: { tools: true } });
    expect(discovered.status).toBe("TEST_SUCCEEDED");
    expect(discovered.toolsComplete).toBe(true);
    expect(discovered.tools.map((tool) => tool.name).sort()).toEqual(["echo", "echo_env", "slow"]);
    expect(discovered.tools.every((tool) => tool.enabled === false)).toBe(true);

    const envTool = discovered.tools.find((tool) => tool.name === "echo_env");
    if (!envTool) throw new Error("Fixture did not expose echo_env.");
    await setMcpToolEnabled(envTool.id, true);
    await updateMcpServer(server.id, { enabled: true });

    const tools = await loadMcpToolsForRun({ onEvent: noopEvent });
    expect(tools.map((tool) => tool.definition.function.name)).toEqual([envTool.exposedName]);
    const result = await findTool(tools, envTool.exposedName).handler({}, toolContext());
    const report = JSON.parse(String(result.value)) as {
      keys: string[];
      databaseUrl: string | null;
      nodeOptions: string | null;
      proxyKeys: string[];
    };
    expect(report.databaseUrl).toBeNull();
    expect(report.nodeOptions).toBeNull();
    expect(report.proxyKeys).toEqual([]);
    expect(report.keys).not.toContain("DATABASE_URL");
    expect(report.keys).not.toContain("NODE_OPTIONS");
  }, 30_000);

  it("preserves an enabled tool when the definition is unchanged and revokes it when it changes", async () => {
    const server = await createAuthorizedStdioServer("Definition changes");
    await runMcpTestJob({ kind: "mcp_test", serverId: server.id, revision: server.revision, configHash: server.configHash });
    const echo = await db.mcpTool.findFirstOrThrow({ where: { serverId: server.id, name: "echo" } });
    await setMcpToolEnabled(echo.id, true);

    const afterEnable = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(await runMcpTestJob({
      kind: "mcp_test",
      serverId: server.id,
      revision: afterEnable.revision,
      configHash: afterEnable.configHash
    })).toEqual({ ok: true });
    const preserved = await db.mcpTool.findUniqueOrThrow({ where: { id: echo.id } });
    expect(preserved.enabled).toBe(true);

    await db.mcpTool.update({ where: { id: echo.id }, data: { definitionHash: "tampered-hash" } });
    const beforeChange = await db.mcpServer.findUniqueOrThrow({ where: { id: server.id } });
    expect(await runMcpTestJob({
      kind: "mcp_test",
      serverId: server.id,
      revision: beforeChange.revision,
      configHash: beforeChange.configHash
    })).toEqual({ ok: true });
    const revoked = await db.mcpTool.findUniqueOrThrow({ where: { id: echo.id } });
    expect(revoked.enabled).toBe(false);
    expect(revoked.permissionVersion).toBeGreaterThan(preserved.permissionVersion);
    expect(await db.auditEvent.findFirst({ where: { action: "mcp_tool_definition_changed", targetId: echo.id } })).not.toBeNull();
  }, 30_000);

  it("rejects invalid arguments locally before any server request", async () => {
    const server = await createAuthorizedStdioServer("Validation");
    await runMcpTestJob({ kind: "mcp_test", serverId: server.id, revision: server.revision, configHash: server.configHash });
    const row = await db.mcpTool.findFirstOrThrow({ where: { serverId: server.id, name: "echo" } });
    await setMcpToolEnabled(row.id, true);
    await updateMcpServer(server.id, { enabled: true });

    const tools = await loadMcpToolsForRun({ onEvent: noopEvent });
    const echo = findTool(tools, row.exposedName);
    const before = await db.auditEvent.count({ where: { action: "mcp_tool_call_started" } });
    await expect(echo.handler({ text: 5 }, toolContext())).rejects.toThrow(/Invalid MCP tool arguments/);
    expect(await db.auditEvent.count({ where: { action: "mcp_tool_call_started" } })).toBe(before);
  }, 30_000);

  it("aborts an in-flight call when its permission is revoked", async () => {
    const server = await createAuthorizedStdioServer("Watchdog");
    await runMcpTestJob({ kind: "mcp_test", serverId: server.id, revision: server.revision, configHash: server.configHash });
    const slow = await db.mcpTool.findFirstOrThrow({ where: { serverId: server.id, name: "slow" } });
    await setMcpToolEnabled(slow.id, true);
    await updateMcpServer(server.id, { enabled: true });

    const tools = await loadMcpToolsForRun({ onEvent: noopEvent });
    const slowTool = findTool(tools, slow.exposedName);
    const events: string[] = [];
    const context = toolContext();
    context.onEvent = async (type) => { events.push(type); };

    const call = slowTool.handler({}, context);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await setMcpToolEnabled(slow.id, false);
    await expect(call).rejects.toThrow(/mcp_call_invalidated/);
    expect(events).toContain("mcp_call_invalidated");
    const outcome = await db.auditEvent.findFirst({ where: { action: "mcp_tool_called", targetId: slow.id } });
    expect(outcome).not.toBeNull();
    expect((outcome?.metadata as { status?: string } | null)?.status).toBe("invalidated");
  }, 30_000);
});
