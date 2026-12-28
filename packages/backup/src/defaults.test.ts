import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AppEnv } from "@fuse/config";
import type { BackupCommandRunner } from "./types";
import {
  createSystemCommandRunner,
  extractPgDumpOutputFile,
  parseToolMajor,
  rewritePostgresArgsForContainer
} from "./defaults";

const temps: string[] = [];

async function tempRepo(): Promise<string> {
  const repoRoot = await fs.mkdtemp(path.join(os.tmpdir(), "fuse-backup-tools-"));
  temps.push(repoRoot);
  await fs.mkdir(path.join(repoRoot, "infra"), { recursive: true });
  await fs.writeFile(path.join(repoRoot, "infra", "compose.yaml"), "services: {}\n");
  await fs.writeFile(path.join(repoRoot, ".env"), "FUSE_DB_PASSWORD=test\n");
  return repoRoot;
}

function envWith(databaseUrl: string): AppEnv {
  return { DATABASE_URL: databaseUrl, FUSE_DB_PORT: 55432 } as AppEnv;
}

function scriptedRunner(
  handler: (command: string, args: string[]) => Promise<{ stdout: string; stderr: string }> | undefined
) {
  const calls: Array<{
    command: string;
    args: string[];
    env?: Record<string, string | undefined>;
    cwd?: string;
    stdoutFile?: string;
  }> = [];
  const runCommand: BackupCommandRunner = async (command, args, options) => {
    calls.push({ command, args, env: options?.env, cwd: options?.cwd, stdoutFile: options?.stdoutFile });
    const result = handler(command, args);
    if (result) return result;
    return { stdout: "", stderr: "" };
  };
  return { runCommand, calls };
}

afterEach(async () => {
  while (temps.length > 0) {
    const dir = temps.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("system PostgreSQL command runner", () => {
  it("parses client and server versions and rewrites container args", () => {
    expect(parseToolMajor("pg_dump (PostgreSQL) 17.12 (Debian 17.12-1)")).toBe(17);
    expect(parseToolMajor("psql (PostgreSQL) 16.15 (Homebrew)")).toBe(16);
    expect(parseToolMajor("not a version")).toBeNull();
    expect(
      rewritePostgresArgsForContainer(["-h", "127.0.0.1", "-p", "55432", "-U", "fuse", "-d", "fuse", "--set", "ON_ERROR_STOP=1"])
    ).toEqual(["-U", "fuse", "-d", "fuse", "--set", "ON_ERROR_STOP=1"]);
    expect(extractPgDumpOutputFile(["-U", "fuse", "--file", "/tmp/database.sql", "--format=plain"])).toEqual({
      args: ["-U", "fuse", "--format=plain"],
      stdoutFile: "/tmp/database.sql"
    });
    expect(extractPgDumpOutputFile(["-U", "fuse", "--file=/tmp/a.sql"])).toEqual({
      args: ["-U", "fuse"],
      stdoutFile: "/tmp/a.sql"
    });
    expect(extractPgDumpOutputFile(["-U", "fuse", "-f/tmp/b.sql"])).toEqual({
      args: ["-U", "fuse"],
      stdoutFile: "/tmp/b.sql"
    });
  });

  it("uses matching host tools when their versions match the server", async () => {
    const repoRoot = await tempRepo();
    const { runCommand: base, calls } = scriptedRunner((command, args) => {
      if (args.includes("--version")) return Promise.resolve({ stdout: `${command} (PostgreSQL) 17.12\n`, stderr: "" });
      if (command === "psql" && args.includes("SHOW server_version_num")) {
        return Promise.resolve({ stdout: "170012\n", stderr: "" });
      }
      return undefined;
    });
    const runner = await createSystemCommandRunner({
      env: envWith("postgresql://fuse:test@127.0.0.1:55432/fuse"),
      repoRoot,
      runCommand: base
    });

    await runner("psql", ["-h", "127.0.0.1", "-p", "55432", "-U", "fuse", "-d", "fuse", "-tAc", "SELECT 1"], {
      env: { PGPASSWORD: "test" }
    });

    expect(calls.map((call) => call.command)).toEqual(["pg_dump", "psql", "createdb", "psql", "psql"]);
    expect(calls.at(-1)?.args).toContain("SELECT 1");
    expect(calls.some((call) => call.command === "docker")).toBe(false);
  });

  it("falls back to the local compose database container when host tools mismatch", async () => {
    const repoRoot = await tempRepo();
    const { runCommand: base, calls } = scriptedRunner((command, args) => {
      if (command !== "docker" && args.includes("--version")) {
        return Promise.resolve({ stdout: `${command} (PostgreSQL) 16.15\n`, stderr: "" });
      }
      if (command === "psql" && args.includes("SHOW server_version_num")) {
        return Promise.resolve({ stdout: "170012\n", stderr: "" });
      }
      if (command === "docker" && args.includes("ps")) {
        return Promise.resolve({ stdout: "container-id\n", stderr: "" });
      }
      if (command === "docker" && args.includes("psql")) {
        return Promise.resolve({ stdout: "170012\n", stderr: "" });
      }
      if (command === "docker" && args.includes("pg_dump")) {
        return Promise.resolve({ stdout: "pg_dump (PostgreSQL) 17.12\n", stderr: "" });
      }
      return undefined;
    });
    const runner = await createSystemCommandRunner({
      env: envWith("postgresql://fuse:test@127.0.0.1:55432/fuse"),
      repoRoot,
      runCommand: base
    });

    await runner("psql", ["-h", "127.0.0.1", "-p", "55432", "-U", "fuse", "-d", "postgres", "-tAc", "SELECT 1"], {
      env: { PGPASSWORD: "test" }
    });

    const dockerCall = calls.at(-1);
    expect(dockerCall?.command).toBe("docker");
    expect(dockerCall?.args).toEqual([
      "compose",
      "--env-file",
      path.join(repoRoot, ".env"),
      "-f",
      path.join(repoRoot, "infra", "compose.yaml"),
      "exec",
      "-T",
      "-e",
      "PGPASSWORD",
      "fuse-db",
      "psql",
      "-U",
      "fuse",
      "-d",
      "postgres",
      "-tAc",
      "SELECT 1"
    ]);
    expect(dockerCall?.args).not.toContain("55432");
    expect(dockerCall?.env).toMatchObject({ PGPASSWORD: "test" });
    const psCall = calls.find((call) => call.command === "docker" && call.args.includes("ps"));
    expect(psCall?.args).toEqual([
      "compose",
      "--env-file",
      path.join(repoRoot, ".env"),
      "-f",
      path.join(repoRoot, "infra", "compose.yaml"),
      "ps",
      "-q",
      "fuse-db"
    ]);
  });

  it("streams pg_dump output to a host file in container mode without passing host paths into the container", async () => {
    const repoRoot = await tempRepo();
    const { runCommand: base, calls } = scriptedRunner((command, args) => {
      if (command !== "docker" && args.includes("--version")) {
        return Promise.resolve({ stdout: `${command} (PostgreSQL) 16.15\n`, stderr: "" });
      }
      if (command === "psql" && args.includes("SHOW server_version_num")) {
        return Promise.resolve({ stdout: "170012\n", stderr: "" });
      }
      if (command === "docker" && args.includes("ps")) {
        return Promise.resolve({ stdout: "container-id\n", stderr: "" });
      }
      if (command === "docker" && args.includes("psql")) {
        return Promise.resolve({ stdout: "170012\n", stderr: "" });
      }
      if (command === "docker" && args.includes("pg_dump")) {
        return Promise.resolve({ stdout: "pg_dump (PostgreSQL) 17.12\n", stderr: "" });
      }
      return undefined;
    });
    const runner = await createSystemCommandRunner({
      env: envWith("postgresql://fuse:test@127.0.0.1:55432/fuse"),
      repoRoot,
      runCommand: base
    });
    const outputFile = path.join(repoRoot, "database.sql");

    await runner(
      "pg_dump",
      [
        "-h",
        "127.0.0.1",
        "-p",
        "55432",
        "-U",
        "fuse",
        "-d",
        "fuse",
        "--no-owner",
        "--format=plain",
        "--file",
        outputFile
      ],
      { env: { PGPASSWORD: "test" } }
    );

    const dumpCall = calls.at(-1);
    expect(dumpCall?.command).toBe("docker");
    expect(dumpCall?.args).toContain("pg_dump");
    expect(dumpCall?.args).not.toContain(outputFile);
    expect(dumpCall?.args).not.toContain("--file");
    expect(dumpCall?.args).not.toContain("55432");
    expect(dumpCall?.stdoutFile).toBe(outputFile);
  });

  it("fails safely when no compatible host or container tools exist for a remote or non-Compose loopback server", async () => {
    const repoRoot = await tempRepo();
    const { runCommand: base, calls } = scriptedRunner((command, args) => {
      if (args.includes("--version")) return Promise.resolve({ stdout: `${command} (PostgreSQL) 16.15\n`, stderr: "" });
      if (command === "psql") return Promise.resolve({ stdout: "170012\n", stderr: "" });
      return undefined;
    });

    for (const databaseUrl of [
      "postgresql://fuse:test@db.example.com:5432/fuse",
      "postgresql://fuse:test@127.0.0.1:55433/fuse"
    ]) {
      const runner = await createSystemCommandRunner({
        env: envWith(databaseUrl),
        repoRoot,
        runCommand: base
      });
      await expect(runner("pg_dump", ["--version"])).rejects.toThrow(/compatible PostgreSQL client tools/);
    }
    expect(calls.some((call) => call.command === "docker")).toBe(false);
  });
});
