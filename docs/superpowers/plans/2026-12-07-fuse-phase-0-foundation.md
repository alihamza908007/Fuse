# FUSE Phase 0 — Foundation Implementation Plan

**Status:** Implementation verified; workspace initialization acceptance is pending user approval. See [`docs/phase-reports/phase-0.md`](../../phase-reports/phase-0.md).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the first runnable FUSE foundation: a pnpm monorepo, dedicated pgvector PostgreSQL, validated config, Ollama discovery, safe memory/workspace bootstrap, a live worker heartbeat, and a real setup/command-center shell.

**Architecture:** A Next.js web app and a separate Node worker share typed packages. PostgreSQL stores settings, model roles, approved roots, audit events and worker heartbeats. Markdown remains the canonical memory store. The worker is the first durable process boundary; agent runs and pg-boss arrive in Phase 2/3.

**Tech Stack:** Node 22.12+, pnpm 10.28.1, TypeScript 5.9.3, Next.js 16.5.0, React 19.3.1, Tailwind CSS 4.3.5, Prisma 6.19.3, PostgreSQL 17 + pgvector, Zod 4.6.7, Vitest 5.1.2, Playwright 1.65.2.

**Spec:** `docs/superpowers/specs/2026-12-07-fuse-design.md`

## Global Constraints

- Runtime is Node `>=22.12.0`; use the installed Node 26 for development.
- Package manager is `pnpm@10.28.1`; do not introduce npm/yarn lockfiles.
- Application data is PostgreSQL 17 + pgvector. **No SQLite.** Do not touch the existing Brain-Bash container, database or volume.
- The database service is called `fuse-db`, uses its own `fuse_pgdata` volume, its own `fuse` database/user, and binds only to `127.0.0.1`.
- Never hardcode a password or assume port `5432`/`55432` is free. `.env` is generated and git-ignored.
- Ollama is the only inference provider. Never download a model, never fall back to cloud inference.
- The web server binds to `127.0.0.1`.
- Memory default is exactly `~/Desktop/Fuse-Memory/`; workspace default is exactly `~/Desktop/Fuse-Workspace/`.
- No arbitrary shell execution and no filesystem writes outside approved roots.
- All external input is validated with Zod.
- No fake metrics, fake tasks or mock product data in the application. Test fixtures are allowed only inside tests.
- Use `z.iso.datetime()` for ISO timestamps. Store database timestamps as UTC.
- Every task ends with a focused test run and a commit.
- Integration tests use `DATABASE_URL_TEST` pointing at a dedicated `fuse_test` database, never the development database. A shared setup file must copy `DATABASE_URL_TEST` into `DATABASE_URL` for the test process and abort when it is missing or identical to the development URL.
- Prisma Client is generated inside `packages/database`. Integration tests create their client through `@fuse/database`, never by importing a second `@prisma/client` instance from the root.

## Review Focus

These are the failure modes most likely to cause a bad first experience. Each has a test in the task that owns it.

1. **Ollama is offline, slow or returns malformed JSON.** The UI must show an actionable offline state and the app must not crash. Tested in Tasks 5 and 9.
2. **A user has existing memory files.** Bootstrap must never overwrite `USER.md`, `MEMORY.md` or any other file. Tested in Task 6.
3. **A path escapes an approved root through `..` or a symlink.** The operation must be rejected before any read/write. Tested in Tasks 2 and 6.
4. **PostgreSQL is absent or unmigrated.** Health must be `degraded` with a useful message, not an unhandled 500. Tested in Tasks 4 and 9.
5. **A database port or credential is wrong.** Setup must fail with a clear instruction and must not silently connect elsewhere. Tested in Task 3 and documented in Task 11.

---

## File Structure

```text
Fuse/
├── .env.example
├── .gitignore
├── .prettierignore
├── .prettierrc
├── eslint.config.mjs
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── vitest.config.ts
├── vitest.integration.config.ts
├── playwright.config.ts
├── infra/
│   └── compose.yaml
├── scripts/
│   ├── init-env.ts
│   └── setup-verify.ts
├── apps/
│   ├── web/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── next.config.ts
│   │   ├── postcss.config.mjs
│   │   └── src/
│   │       ├── app/
│   │       │   ├── layout.tsx
│   │       │   ├── page.tsx
│   │       │   ├── globals.css
│   │       │   ├── setup/page.tsx
│   │       │   └── api/v1/
│   │       │       ├── health/route.ts
│   │       │       ├── status/route.ts
│   │       │       ├── models/route.ts
│   │       │       ├── models/roles/route.ts
│   │       │       └── setup/bootstrap/route.ts
│   │       ├── components/
│   │       │   ├── app-shell.tsx
│   │       │   ├── status-pill.tsx
│   │       │   ├── setup-checklist.tsx
│   │       │   ├── model-role-form.tsx
│   │       │   └── command-center.tsx
│   │       └── lib/
│   │           ├── api-client.ts
│   │           ├── services.ts
│   │           ├── origin.ts
│   │           └── http.ts
│   └── worker/
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts
│           └── heartbeat.ts
├── packages/
│   ├── config/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── env.ts
│   │       ├── paths.ts
│   │       ├── redact.ts
│   │       ├── index.ts
│   │       └── *.test.ts
│   ├── contracts/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── health.ts
│   │       ├── models.ts
│   │       ├── setup.ts
│   │       ├── index.ts
│   │       └── *.test.ts
│   ├── database/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── prisma/schema.prisma
│   │   ├── prisma/migrations/<timestamp>_init/migration.sql
│   │   └── src/
│   │       ├── client.ts
│   │       ├── health.ts
│   │       ├── repositories.ts
│   │       ├── index.ts
│   │       └── *.test.ts
│   ├── memory/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── bootstrap.ts
│   │       ├── templates.ts
│   │       ├── files.ts
│   │       ├── index.ts
│   │       └── *.test.ts
│   ├── ollama/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/
│   │       ├── client.ts
│   │       ├── mapping.ts
│   │       ├── index.ts
│   │       └── *.test.ts
│   └── observability/
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── logger.ts
│           ├── index.ts
│           └── *.test.ts
├── tests/
│   ├── setup-unit.ts
│   ├── integration/
│   │   ├── setup-env.ts
│   │   ├── database.test.ts
│   │   └── repositories.test.ts
│   └── e2e/
│       ├── shell.spec.ts
│       └── setup.spec.ts
└── docs/
    ├── runbook.md
    └── phase-reports/phase-0.md
```

---

### Task 1: Repository scaffold, tooling and contracts

**Files:**
- Create: `.gitignore`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.prettierignore`, `vitest.config.ts`, `vitest.integration.config.ts`, `tests/setup-unit.ts`
- Create: `packages/contracts/package.json`, `packages/contracts/tsconfig.json`
- Create: `packages/contracts/src/health.ts`, `packages/contracts/src/models.ts`, `packages/contracts/src/setup.ts`, `packages/contracts/src/index.ts`
- Test: `packages/contracts/src/contracts.test.ts`

**Interfaces:**
- Produces: `HealthStatusSchema`, `HealthStatus`
- Produces: `ModelInfoSchema`, `ModelInfo`
- Produces: `ModelRoleNameSchema`, `ModelRoleName`, `ModelRoleSchema`, `ModelRole`
- Produces: `SetupStateSchema`, `SetupState`
- Produces: `StatusResponseSchema`, `StatusResponse` (SetupState plus recent audit events)

- [ ] **Step 1: Initialise the repository and workspace manifests**

```bash
git init -b main
```

Create the root `package.json` with these scripts and dependencies:

```json
{
  "name": "fuse",
  "private": true,
  "version": "0.1.0",
  "packageManager": "pnpm@10.28.1",
  "engines": { "node": "^22.12.0 || ^24.0.0 || >=26.0.0" },
  "scripts": {
    "dev": "pnpm --parallel --filter @fuse/web --filter @fuse/worker dev",
    "dev:web": "pnpm --filter @fuse/web dev",
    "dev:worker": "pnpm --filter @fuse/worker dev",
    "build": "pnpm --filter @fuse/web build",
    "typecheck": "pnpm -r typecheck",
    "test": "vitest run",
    "test:integration": "vitest run -c vitest.integration.config.ts",
    "test:e2e": "playwright test",
    "lint": "eslint .",
    "format": "prettier --write .",
    "db:up": "docker compose --env-file .env -f infra/compose.yaml up -d --wait",
    "db:down": "docker compose --env-file .env -f infra/compose.yaml down",
    "db:migrate": "pnpm --filter @fuse/database migrate:dev",
    "db:migrate:create": "pnpm --filter @fuse/database migrate:create",
    "db:deploy": "pnpm --filter @fuse/database migrate:deploy"
  },
  "devDependencies": {
    "@eslint/js": "^9.39.1",
    "@playwright/test": "1.65.2",
    "@types/node": "^22.19.1",
    "dotenv-cli": "^11.0.0",
    "eslint": "^9.39.1",
    "prettier": "^3.6.2",
    "tsx": "^4.23.15",
    "typescript": "5.9.3",
    "typescript-eslint": "^8.48.1",
    "vitest": "5.1.2"
  }
}
```

Create `pnpm-workspace.yaml`:

```yaml
packages:
  - "apps/*"
  - "packages/*"
onlyBuiltDependencies:
  - "@prisma/client"
  - "@prisma/engines"
  - prisma
  - esbuild
  - sharp
```

Create `tsconfig.base.json` with `target: ES2022`, `module: ESNext`, `moduleResolution: Bundler`, `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`, `skipLibCheck: true`, `esModuleInterop: true`, `resolveJsonModule: true`.

Create `.gitignore` with at least: `node_modules/`, `.next/`, `dist/`, `coverage/`, `.env`, `.env.*`, `!.env.example`, `playwright-report/`, `test-results/`, `next-env.d.ts`, `*.log`, `.DS_Store`.

Create `vitest.config.ts` with `include: ["packages/**/src/**/*.test.ts", "apps/**/src/**/*.test.ts", "scripts/**/*.test.ts"]`, `environment: "node"`, `passWithNoTests: false` and `setupFiles: ["tests/setup-unit.ts"]`. Create `tests/setup-unit.ts`:

```ts
// tests/setup-unit.ts
import { loadEnvFile } from "node:process";

try {
  loadEnvFile();
} catch {
  // .env is created by scripts/init-env.ts in Task 3; unit tests before that do not need it.
}
```

Create `vitest.integration.config.ts` with `include: ["tests/integration/**/*.test.ts"]`, `environment: "node"`, `fileParallelism: false`, `testTimeout: 30_000` and `setupFiles: ["tests/integration/setup-env.ts"]`.

Run `pnpm install` once after the manifests exist so the workspace links and test runner are available before Step 3.

Every workspace package must expose `"typecheck": "tsc --noEmit -p tsconfig.json"`. `packages/contracts/package.json` must include `zod: "4.6.7"`, `"type": "module"`, and an `exports` map pointing at `./src/index.ts`.

- [ ] **Step 2: Write the failing contracts test**

```ts
// packages/contracts/src/contracts.test.ts
import { describe, expect, it } from "vitest";
import { HealthStatusSchema } from "./health";
import { ModelInfoSchema, ModelRoleNameSchema } from "./models";

describe("contracts", () => {
  it("parses a degraded health response without exposing Ollama config", () => {
    const health = HealthStatusSchema.parse({
      status: "degraded",
      app: { name: "fuse", version: "0.1.0", uptimeSeconds: 10 },
      database: { status: "ok", latencyMs: 2, message: undefined },
      ollama: {
        status: "offline",
        version: null,
        modelCount: 0,
        latencyMs: null,
        message: "Ollama is not reachable at the configured local endpoint."
      },
      worker: { status: "offline", lastSeenAt: null, message: "No heartbeat yet." },
      memory: { status: "ok", fileCount: 8, message: undefined },
      checkedAt: "2026-12-07T08:00:00.000Z"
    });

    expect(health.status).toBe("degraded");
    expect(JSON.stringify(health)).not.toContain("11434");
    expect(JSON.stringify(health)).not.toContain("127.0.0.1");
  });

  it("normalises Ollama model capabilities and sizes", () => {
    const model = ModelInfoSchema.parse({
      name: "bge-m3:latest",
      sizeBytes: 1157672605,
      modifiedAt: "2026-10-30T15:41:04.411Z",
      capabilities: ["embedding"],
      contextLength: 8192,
      parameterSize: "566.70M",
      quantization: "F16"
    });

    expect(model.capabilities).toEqual(["embedding"]);
    expect(ModelRoleNameSchema.parse("embedding")).toBe("embedding");
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run packages/contracts/src/contracts.test.ts`  
Expected: FAIL because `./health` and `./models` do not exist.

- [ ] **Step 4: Implement the contracts**

`packages/contracts/src/health.ts`:

```ts
import * as z from "zod";

export const DependencyStatusSchema = z.enum(["ok", "degraded", "offline", "error"]);

export const HealthStatusSchema = z.object({
  status: DependencyStatusSchema,
  app: z.object({
    name: z.literal("fuse"),
    version: z.string(),
    uptimeSeconds: z.number().int().nonnegative()
  }),
  database: z.object({
    status: DependencyStatusSchema,
    latencyMs: z.number().nonnegative().nullable(),
    message: z.string().optional()
  }),
  ollama: z.object({
    status: DependencyStatusSchema,
    version: z.string().nullable(),
    modelCount: z.number().int().nonnegative(),
    latencyMs: z.number().nonnegative().nullable(),
    message: z.string().optional()
  }),
  worker: z.object({
    status: DependencyStatusSchema,
    lastSeenAt: z.iso.datetime().nullable(),
    message: z.string().optional()
  }),
  memory: z.object({
    status: DependencyStatusSchema,
    fileCount: z.number().int().nonnegative(),
    message: z.string().optional()
  }),
  checkedAt: z.iso.datetime()
});

export type HealthStatus = z.infer<typeof HealthStatusSchema>;
export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;
```

`packages/contracts/src/models.ts`:

```ts
import * as z from "zod";

export const ModelRoleNameSchema = z.enum([
  "primary",
  "fast",
  "memory",
  "embedding",
  "vision"
]);

export const ModelInfoSchema = z.object({
  name: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime(),
  capabilities: z.array(z.string()),
  contextLength: z.number().int().positive().nullable(),
  parameterSize: z.string().nullable(),
  quantization: z.string().nullable()
});

export const ModelRoleSchema = z.object({
  role: ModelRoleNameSchema,
  modelName: z.string().min(1).nullable(),
  enabled: z.boolean(),
  requiredCapabilities: z.array(z.string())
});

export type ModelRoleName = z.infer<typeof ModelRoleNameSchema>;
export type ModelInfo = z.infer<typeof ModelInfoSchema>;
export type ModelRole = z.infer<typeof ModelRoleSchema>;
```

`packages/contracts/src/setup.ts`:

```ts
import * as z from "zod";
import { ModelInfoSchema, ModelRoleNameSchema, ModelRoleSchema } from "./models";

export const SetupStateSchema = z.object({
  ollamaReachable: z.boolean(),
  models: z.array(ModelInfoSchema),
  roles: z.array(ModelRoleSchema),
  missingRoles: z.array(ModelRoleNameSchema),
  memoryReady: z.boolean(),
  workspaceReady: z.boolean(),
  workerOnline: z.boolean(),
  databaseReady: z.boolean()
});

export const AuditEventSummarySchema = z.object({
  id: z.string(),
  action: z.string(),
  targetType: z.string(),
  createdAt: z.iso.datetime()
});

export const StatusResponseSchema = SetupStateSchema.extend({
  memoryFileCount: z.number().int().nonnegative(),
  recentAudit: z.array(AuditEventSummarySchema)
});

export type SetupState = z.infer<typeof SetupStateSchema>;
export type StatusResponse = z.infer<typeof StatusResponseSchema>;
```

`packages/contracts/src/index.ts` re-exports all three modules.

- [ ] **Step 5: Run the tests and typecheck**

Run: `pnpm install && pnpm vitest run packages/contracts/src/contracts.test.ts && pnpm --filter @fuse/contracts typecheck`  
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add .
git commit -m "chore: scaffold fuse workspace and contracts"
```

---

### Task 2: Configuration, path safety and redaction

**Files:**
- Create: `packages/config/package.json`, `packages/config/tsconfig.json`
- Create: `packages/config/src/env.ts`, `paths.ts`, `redact.ts`, `index.ts`
- Test: `packages/config/src/config.test.ts`

**Interfaces:**
- Consumes: nothing from Task 1 except workspace tooling.
- Produces: `loadEnv(source?: NodeJS.ProcessEnv): AppEnv`
- Produces: `resolveInsideRoot(root: string, relativePath: string): Promise<string>`
- Produces: `expandHome(value: string): string`
- Produces: `redact(value: unknown): unknown`

- [ ] **Step 1: Write the failing tests**

```ts
// packages/config/src/config.test.ts
import { mkdtemp, mkdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadEnv } from "./env";
import { resolveInsideRoot } from "./paths";
import { redact } from "./redact";

describe("loadEnv", () => {
  it("applies defaults without inventing a database URL", () => {
    const env = loadEnv({ DATABASE_URL: "postgresql://fuse:secret@127.0.0.1:55432/fuse" });
    expect(env.FUSE_MEMORY_DIR.endsWith("Desktop/Fuse-Memory")).toBe(true);
    expect(env.FUSE_WEB_PORT).toBe(3210);
    expect(env.OLLAMA_BASE_URL).toBe("http://127.0.0.1:11434");
  });

  it("rejects a missing DATABASE_URL", () => {
    expect(() => loadEnv({})).toThrow(/DATABASE_URL/);
  });
});

describe("resolveInsideRoot", () => {
  it("rejects traversal and symlink escape", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "fuse-root-"));
    const outside = await mkdtemp(path.join(tmpdir(), "fuse-outside-"));
    await writeFile(path.join(outside, "secret.txt"), "nope");
    await mkdir(path.join(root, "memory"));
    await symlink(outside, path.join(root, "memory", "escape"));

    await expect(resolveInsideRoot(root, "../secret.txt")).rejects.toThrow(/outside/i);
    await expect(resolveInsideRoot(root, "memory/escape/secret.txt")).rejects.toThrow(/outside/i);
    await expect(resolveInsideRoot(root, "memory/note.md")).resolves.toContain("memory/note.md");
  });
});

describe("redact", () => {
  it("removes secret-looking keys and values", () => {
    expect(redact({ password: "hunter2", token: "abc", nested: { apiKey: "xyz" } })).toEqual({
      password: "[REDACTED]",
      token: "[REDACTED]",
      nested: { apiKey: "[REDACTED]" }
    });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/config/src/config.test.ts`  
Expected: FAIL because the package modules do not exist.

- [ ] **Step 3: Implement the config package**

`packages/config/package.json` depends on `zod: "4.6.7"` and exposes `src/index.ts` through the same `exports` pattern as contracts. The package never reads process env at import time; callers pass the environment to `loadEnv`.

`env.ts` uses a Zod object with these fields and defaults:

- `DATABASE_URL: z.string().min(1)`
- `FUSE_MEMORY_DIR: z.string().min(1).default(path.join(os.homedir(), "Desktop", "Fuse-Memory"))`
- `FUSE_WORKSPACE_DIR: z.string().min(1).default(path.join(os.homedir(), "Desktop", "Fuse-Workspace"))`
- `OLLAMA_BASE_URL: z.url({ protocol: /^https?$/ }).default("http://127.0.0.1:11434")`
- `FUSE_WEB_PORT: z.coerce.number().int().min(1).max(65535).default(3210)`
- `FUSE_DB_PORT: z.coerce.number().int().min(1).max(65535).default(55432)`
- `FUSE_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2)`
- `FUSE_MAX_AGENT_STEPS: z.coerce.number().int().min(1).max(32).default(8)`
- `LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info")`
- `NODE_ENV: z.enum(["development", "test", "production"]).default("development")`

`loadEnv` returns parsed data and throws a readable error containing the flattened Zod issues. `paths.ts` expands a leading `~`, rejects NUL bytes and absolute child paths, canonicalises the existing root with `realpath`, canonicalises the candidate (or its nearest existing parent), and checks `candidate === root || candidate.startsWith(root + path.sep)`. `redact` recursively redacts keys matching `/password|secret|token|api[-_]?key|authorization|database_url|dsn/i` and handles arrays.

- [ ] **Step 4: Run the tests and typecheck**

Run: `pnpm vitest run packages/config/src/config.test.ts && pnpm --filter @fuse/config typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/config
git commit -m "feat: add validated config and path sandbox"
```

---

### Task 3: Environment generator, pgvector Compose and first migration

**Files:**
- Create: `.env.example`
- Create: `scripts/init-env.ts`
- Test: `scripts/init-env.test.ts`
- Create: `infra/compose.yaml`
- Create: `packages/database/package.json`, `packages/database/tsconfig.json`
- Create: `packages/database/prisma/schema.prisma`
- Create: `packages/database/prisma/migrations/<timestamp>_init/migration.sql`
- Create: `tests/integration/setup-env.ts`

**Interfaces:**
- Produces: `.env` with `DATABASE_URL`, `FUSE_DB_PASSWORD`, `FUSE_DB_PORT`, `POSTGRES_DB=fuse`, `POSTGRES_USER=fuse`
- Produces: Prisma models `AppSetting`, `ModelRole`, `ApprovedRoot`, `AuditEvent`, `WorkerHeartbeat`
- Produces: working `docker compose --env-file .env -f infra/compose.yaml up -d`
- Produces: `vector` extension enabled in the `fuse` database

- [ ] **Step 1: Write the failing env-generator test**

```ts
// scripts/init-env.test.ts
import { describe, expect, it } from "vitest";
import { renderEnv, selectPort } from "./init-env";

describe("renderEnv", () => {
  it("renders a valid local database URL and never includes a hardcoded password", () => {
    const rendered = renderEnv({
      password: "generated-password",
      port: 55432,
      memoryDir: "/Users/bob/Desktop/Fuse-Memory",
      workspaceDir: "/Users/bob/Desktop/Fuse-Workspace"
    });

    expect(rendered).toContain("FUSE_DB_PASSWORD=generated-password");
    expect(rendered).toContain("FUSE_DB_PORT=55432");
    expect(rendered).toContain("DATABASE_URL=postgresql://fuse:generated-password@127.0.0.1:55432/fuse");
    expect(rendered).not.toContain("hunter2");
  });
});

describe("selectPort", () => {
  it("skips an occupied port instead of assuming the default is free", async () => {
    const occupied = new Set([55432]);
    const port = await selectPort({
      start: 55432,
      isFree: async (candidate) => !occupied.has(candidate)
    });
    expect(port).toBe(55433);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run scripts/init-env.test.ts`  
Expected: FAIL because `scripts/init-env.ts` does not exist.

- [ ] **Step 3: Implement `scripts/init-env.ts`**

Implement `renderEnv(input)` and a CLI block that:

1. reads `.env.example`;
2. when `.env` already exists and `--force` is absent, prints that it is keeping the existing file and exits `0` without rewriting it;
3. generates a 32-byte base64url password with `node:crypto`;
4. checks candidate ports starting at `55432` with `node:net` until one is free;
5. writes `.env` with mode `0600`.

`renderEnv` must include the exact database URL format shown in the test. `selectPort` accepts `{ start, isFree }` so the test can inject a fake checker. The CLI must print the selected port and must not print the password. The CLI passes `path.join(os.homedir(), "Desktop", "Fuse-Memory")` and the matching workspace path into `renderEnv`, so the generated `.env` is correct for the current user rather than copying the example's absolute paths. Guard the CLI with `if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)` so importing the module in tests never writes files.

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run scripts/init-env.test.ts`  
Expected: PASS.

- [ ] **Step 5: Create `.env.example` and Compose**

`.env.example` must contain placeholders only:

```dotenv
POSTGRES_DB=fuse
POSTGRES_USER=fuse
FUSE_DB_PASSWORD=<generated-by-pnpm-setup>
FUSE_DB_PORT=55432
DATABASE_URL=postgresql://fuse:<generated-by-pnpm-setup>@127.0.0.1:55432/fuse
FUSE_MEMORY_DIR=/Users/bob/Desktop/Fuse-Memory
FUSE_WORKSPACE_DIR=/Users/bob/Desktop/Fuse-Workspace
OLLAMA_BASE_URL=http://127.0.0.1:11434
FUSE_WEB_PORT=3210
FUSE_WORKER_CONCURRENCY=2
LOG_LEVEL=info
```

`infra/compose.yaml`:

```yaml
name: fuse

services:
  fuse-db:
    image: pgvector/pgvector:pg17
    restart: unless-stopped
    environment:
      POSTGRES_DB: ${POSTGRES_DB:-fuse}
      POSTGRES_USER: ${POSTGRES_USER:-fuse}
      POSTGRES_PASSWORD: ${FUSE_DB_PASSWORD:?FUSE_DB_PASSWORD is required}
    ports:
      - "127.0.0.1:${FUSE_DB_PORT:-55432}:5432"
    volumes:
      - fuse_pgdata:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}"]
      interval: 5s
      timeout: 5s
      retries: 10

volumes:
  fuse_pgdata:
    name: fuse_pgdata
```

Do not reference the Brain-Bash container, network or volume.

- [ ] **Step 6: Add the Prisma schema**

`packages/database/prisma/schema.prisma`:

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum ModelRoleName {
  PRIMARY
  FAST
  MEMORY
  EMBEDDING
  VISION
}

enum RootMode {
  READ_ONLY
  READ_WRITE
  ARTIFACT_WRITE
}

model AppSetting {
  key       String   @id
  value     Json
  updatedAt DateTime @updatedAt
}

model ModelRole {
  role      ModelRoleName @id
  modelName String?
  enabled   Boolean       @default(true)
  options   Json?
  updatedAt DateTime      @updatedAt
}

model ApprovedRoot {
  id        String   @id @default(cuid())
  path      String   @unique
  label     String
  mode      RootMode
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt
}

model AuditEvent {
  id         String   @id @default(cuid())
  actor      String
  action     String
  targetType String
  targetId   String?
  metadata   Json?
  createdAt  DateTime @default(now())

  @@index([createdAt])
  @@index([targetType, targetId])
}

model WorkerHeartbeat {
  workerId   String   @id
  version    String
  lastSeenAt DateTime
  metadata   Json?
}
```

`packages/database/package.json` declares `@prisma/client: "6.19.3"` as a dependency, and `prisma: "6.19.3"` plus `dotenv-cli: "11.0.0"` as devDependencies. Its scripts are:

```json
{
  "postinstall": "prisma generate",
  "generate": "prisma generate",
  "migrate:dev": "dotenv -e ../../.env -- prisma migrate dev",
  "migrate:create": "dotenv -e ../../.env -- prisma migrate dev --create-only",
  "migrate:deploy": "dotenv -e ../../.env -- prisma migrate deploy",
  "typecheck": "prisma generate && tsc --noEmit -p tsconfig.json"
}
```

It also exposes `src/index.ts` through an `exports` map. `postinstall` runs `prisma generate` without needing a live database.

- [ ] **Step 7: Create the migration and enable pgvector**

Run:

```bash
pnpm install
pnpm tsx scripts/init-env.ts
pnpm db:up
pnpm --filter @fuse/database exec dotenv -e ../../.env -- prisma migrate dev --create-only --name init
```

Open the generated migration and prepend:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
```

Then run `pnpm db:migrate`. Confirm:

```bash
docker compose --env-file .env -f infra/compose.yaml ps
docker compose --env-file .env -f infra/compose.yaml exec -T fuse-db psql -U fuse -d fuse -c "SELECT extname FROM pg_extension WHERE extname = 'vector';"
```

Expected: the container is healthy and one `vector` row is returned.

- [ ] **Step 8: Provision the test database and verify the schema**

Create `tests/integration/setup-env.ts` before running any integration test:

```ts
// tests/integration/setup-env.ts
const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl) {
  throw new Error("DATABASE_URL_TEST is required for integration tests.");
}
if (testUrl === process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL_TEST must differ from DATABASE_URL.");
}
process.env.DATABASE_URL = testUrl;
```

Create the dedicated test database once and migrate it. Skip `createdb` if `fuse_test` already exists. `prisma migrate deploy` reads `DATABASE_URL`, so override that variable for the migration itself:

```bash
docker compose --env-file .env -f infra/compose.yaml exec -T fuse-db createdb -U fuse fuse_test
DATABASE_URL=postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test pnpm --filter @fuse/database exec prisma migrate deploy
```

Verify the schema directly until the automated database test exists in Task 4:

```bash
docker compose --env-file .env -f infra/compose.yaml exec -T fuse-db psql -U fuse -d fuse_test -c "SELECT extname FROM pg_extension WHERE extname = 'vector';"
docker compose --env-file .env -f infra/compose.yaml exec -T fuse-db psql -U fuse -d fuse_test -c "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('AppSetting','ModelRole','ApprovedRoot','AuditEvent','WorkerHeartbeat') ORDER BY table_name;"
```

Expected: one `vector` row and five foundation tables. Never run these commands against `fuse` or `brain-bash-db`.

- [ ] **Step 9: Commit**

```bash
git add .env.example scripts infra packages/database tests/integration pnpm-lock.yaml
git commit -m "feat: add pgvector postgres and foundation schema"
```

---

### Task 4: Database client, repositories and health

**Files:**
- Create: `packages/database/src/client.ts`, `health.ts`, `repositories.ts`, `index.ts`
- Test: `tests/integration/database.test.ts`, `tests/integration/repositories.test.ts`

**Interfaces:**
- Consumes: Prisma schema from Task 3.
- Produces: `createPrismaClient(databaseUrl: string): PrismaClient`
- Produces: `db: PrismaClient`
- Produces: `checkDatabase(client?: Pick<PrismaClient, "$queryRaw">): Promise<{ status: "ok" | "error"; latencyMs: number | null; message?: string }>`
- Produces: `upsertWorkerHeartbeat(workerId: string, version: string): Promise<void>`
- Produces: `getWorkerHeartbeat(workerId: string): Promise<WorkerHeartbeat | null>`
- Produces: `listModelRoles(): Promise<ModelRole[]>`
- Produces: `saveModelRole(role: ModelRoleName, modelName: string | null, enabled: boolean): Promise<ModelRole>`
- Produces: `listApprovedRoots(): Promise<ApprovedRoot[]>`
- Produces: `upsertApprovedRoot(input: { path: string; label: string; mode: "READ_ONLY" | "READ_WRITE" | "ARTIFACT_WRITE" }): Promise<ApprovedRoot>`
- Produces: `recordAuditEvent(input: { actor: string; action: string; targetType: string; targetId?: string; metadata?: unknown }): Promise<void>`
- Produces: `listRecentAuditEvents(limit: number): Promise<AuditEvent[]>`

- [ ] **Step 1: Write the failing integration tests**

```ts
// tests/integration/repositories.test.ts
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkDatabase,
  createPrismaClient,
  getWorkerHeartbeat,
  listRecentAuditEvents,
  recordAuditEvent,
  saveModelRole,
  upsertApprovedRoot,
  upsertWorkerHeartbeat
} from "../../packages/database/src";

const testUrl = process.env.DATABASE_URL_TEST;
if (!testUrl) {
  throw new Error("DATABASE_URL_TEST is required.");
}

const prisma = createPrismaClient(testUrl);

beforeEach(async () => {
  await prisma.auditEvent.deleteMany();
  await prisma.workerHeartbeat.deleteMany();
  await prisma.modelRole.deleteMany();
  await prisma.approvedRoot.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("database repositories", () => {
  it("reports database health with latency", async () => {
    const health = await checkDatabase();
    expect(health.status).toBe("ok");
    expect(health.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("returns an error state instead of throwing when the database is unavailable", async () => {
    const failing = {
      $queryRaw: async () => {
        throw new Error("connection refused");
      }
    };
    const health = await checkDatabase(failing as never);
    expect(health.status).toBe("error");
    expect(health.message).toMatch(/database/i);
  });

  it("upserts a worker heartbeat", async () => {
    await upsertWorkerHeartbeat("worker-test", "0.1.0");
    const heartbeat = await getWorkerHeartbeat("worker-test");
    expect(heartbeat?.version).toBe("0.1.0");
    expect(heartbeat?.lastSeenAt).toBeInstanceOf(Date);
  });

  it("stores model roles and audit events", async () => {
    await saveModelRole("embedding", "bge-m3:latest", true);
    const roles = await prisma.modelRole.findMany();
    expect(roles[0]?.modelName).toBe("bge-m3:latest");

    await recordAuditEvent({ actor: "test", action: "role.save", targetType: "ModelRole", targetId: "embedding" });
    expect(await prisma.auditEvent.count()).toBe(1);

    const recent = await listRecentAuditEvents(5);
    expect(recent[0]?.action).toBe("role.save");
  });

  it("upserts an approved root without duplicating it", async () => {
    await upsertApprovedRoot({ path: "/tmp/fuse-memory", label: "Memory", mode: "READ_WRITE" });
    await upsertApprovedRoot({ path: "/tmp/fuse-memory", label: "Memory", mode: "READ_WRITE" });
    expect(await prisma.approvedRoot.count()).toBe(1);
  });
});
```

The integration setup file sets `DATABASE_URL` to `DATABASE_URL_TEST`, so the singleton used by the repository functions targets the test database.

Also add `tests/integration/database.test.ts`:

```ts
// tests/integration/database.test.ts
import { afterAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../../packages/database/src";

const prisma = createPrismaClient(process.env.DATABASE_URL!);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("database foundation", () => {
  it("has pgvector and the foundation tables", async () => {
    const extensions = await prisma.$queryRaw<Array<{ extname: string }>>`
      SELECT extname FROM pg_extension WHERE extname = 'vector'
    `;
    expect(extensions).toEqual([{ extname: "vector" }]);

    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
      SELECT table_name AS name
      FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'ModelRole'
    `;
    expect(tables[0]?.name).toBe("ModelRole");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `DATABASE_URL_TEST=postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test pnpm test:integration -- tests/integration/database.test.ts tests/integration/repositories.test.ts`  
Expected: FAIL because the database package has no source exports.

- [ ] **Step 3: Implement the database client and repositories**

- `client.ts` exports `createPrismaClient(databaseUrl)` and a singleton `PrismaClient` (`db`) that reads the validated `DATABASE_URL`, reusing `globalThis` in development. `createPrismaClient` is only used by tests and tooling that needs a different database.
- `health.ts` runs `SELECT 1` on the provided client (default `db`), measures wall-clock latency and catches failures into `{ status: "error", message: "Database unavailable: <sanitised reason>" }`.
- `repositories.ts` implements the exact functions in the Interfaces block using the singleton `db`. Import the generated Prisma enum as `PrismaModelRoleName` to avoid colliding with the contract `ModelRoleName`. It maps the uppercase Prisma enum to the lowercase contract `ModelRoleName` and returns contract-shaped `ModelRole` records with derived `requiredCapabilities`. Role capability requirements are derived in code: `primary`, `fast` and `memory` require `completion`; `primary` additionally requires `tools`; `embedding` requires `embedding`; `vision` requires `vision`. `recordAuditEvent` omits `undefined` optional fields rather than writing `undefined`. `listRecentAuditEvents` orders by `createdAt` descending. `upsertApprovedRoot` uses the unique `path`.
- `index.ts` exports all public functions and Prisma types.

- [ ] **Step 4: Run tests and typecheck**

Run: `DATABASE_URL_TEST=postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test pnpm test:integration -- tests/integration/database.test.ts tests/integration/repositories.test.ts && pnpm --filter @fuse/database typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/database tests/integration/database.test.ts tests/integration/repositories.test.ts
git commit -m "feat: add database health and repositories"
```

---

### Task 5: Ollama discovery client

**Files:**
- Create: `packages/ollama/package.json`, `packages/ollama/tsconfig.json`
- Create: `packages/ollama/src/client.ts`, `mapping.ts`, `index.ts`
- Test: `packages/ollama/src/client.test.ts`

**Interfaces:**
- Consumes: `ModelInfoSchema`, `ModelInfo` from `@fuse/contracts`.
- Produces: `OllamaClient` with:
  - `checkConnection(): Promise<{ status: "ok" | "offline"; version: string | null; modelCount: number; latencyMs: number | null; message?: string }>`
  - `listModels(): Promise<ModelInfo[]>`
  - `inspectModel(name: string): Promise<{ name: string; capabilities: string[]; contextLength: number | null }>`

- [ ] **Step 1: Write the failing tests**

```ts
// packages/ollama/src/client.test.ts
import { describe, expect, it, vi } from "vitest";
import { OllamaClient } from "./client";

describe("OllamaClient", () => {
  it("returns an offline status instead of throwing when Ollama is unreachable", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl, timeoutMs: 50 });

    const status = await client.checkConnection();
    expect(status.status).toBe("offline");
    expect(status.modelCount).toBe(0);
    expect(status.message).toMatch(/unreachable|connection/i);
  });

  it("maps installed model metadata and capabilities from tags plus show", async () => {
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    const fetchImpl = vi.fn(async (input: string) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return json({
          models: [{
            name: "bge-m3:latest",
            size: 1157672605,
            modified_at: "2026-10-30T15:41:04.411Z",
            details: { parameter_size: "566.70M", quantization_level: "F16" }
          }]
        });
      }
      if (url.endsWith("/api/show")) {
        return json({
          capabilities: ["embedding"],
          model_info: { "general.context_length": 8192 },
          details: { parameter_size: "566.70M", quantization_level: "F16" }
        });
      }
      throw new Error(`unexpected URL ${url}`);
    });

    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    const models = await client.listModels();
    expect(models).toHaveLength(1);
    expect(models[0]?.name).toBe("bge-m3:latest");
    expect(models[0]?.contextLength).toBe(8192);
    expect(models[0]?.capabilities).toEqual(["embedding"]);
  });

  it("fails clearly on malformed JSON", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response("not json", { status: 200 }));
    const client = new OllamaClient({ baseUrl: "http://127.0.0.1:11434", fetchImpl });
    await expect(client.listModels()).rejects.toThrow(/invalid response/i);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/ollama/src/client.test.ts`  
Expected: FAIL because `./client` does not exist.

- [ ] **Step 3: Implement the client**

`packages/ollama/package.json` depends on `@fuse/contracts: "workspace:*"` and `zod: "4.6.7"`.

- Use `fetch` with an `AbortController` and a configurable timeout. The constructor accepts an optional `fetchImpl: (input: string) => Promise<Response>` so tests can inject a fake without depending on DOM types.
- Retry once on network errors and HTTP 5xx for discovery/health; do not retry 4xx.
- Parse and validate with `ModelInfoSchema` and throw `Error("Ollama returned an invalid response.")` on malformed JSON or shape mismatches.
- Convert Unix/ISO timestamps safely. If a timestamp is missing, use `new Date(0).toISOString()` and include a warning in the message? For the model list, reject invalid data with the required `invalid response` message.
- `listModels` calls `/api/tags` for name, size and modified time, then calls `inspectModel` for each model with bounded concurrency (4) to obtain real capabilities and context length. It must not assume `/api/tags` carries capabilities. If `/api/show` fails for one model, keep the model with `capabilities: []` and `contextLength: null` rather than inventing capabilities.
- `checkConnection` calls `/api/version`; if that succeeds, call `/api/tags` and return `ok` with version, latency and the real model count. On failure return `{ status: "offline", version: null, modelCount: 0, latencyMs: null, message }`. Never include the base URL in the message.
- Sanitise error messages: never include the base URL, headers or any credential.
- `inspectModel` calls `/api/show` and extracts capabilities/context length from `details` or `model_info`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run packages/ollama/src/client.test.ts && pnpm --filter @fuse/ollama typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/ollama
git commit -m "feat: add ollama discovery client"
```

---

### Task 6: Memory and workspace bootstrap with safe files

**Files:**
- Create: `packages/memory/package.json`, `packages/memory/tsconfig.json`
- Create: `packages/memory/src/templates.ts`, `bootstrap.ts`, `files.ts`, `index.ts`
- Test: `packages/memory/src/memory.test.ts`

**Interfaces:**
- Consumes: `resolveInsideRoot` from `@fuse/config`.
- Produces: `ensureMemoryDirectory(root: string): Promise<{ root: string; created: string[]; existing: string[] }>`
- Produces: `ensureWorkspaceDirectory(root: string): Promise<{ root: string; created: boolean }>`
- Produces: `listMemoryFiles(root: string): Promise<Array<{ path: string; size: number; mtimeMs: number }>>`
- Produces: `readMemoryFile(root: string, relativePath: string): Promise<{ content: string; mtimeMs: number }>`
- Produces: `writeMemoryFile(root: string, relativePath: string, content: string): Promise<{ path: string; bytes: number }>`

- [ ] **Step 1: Write the failing tests**

```ts
// packages/memory/src/memory.test.ts
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ensureMemoryDirectory,
  ensureWorkspaceDirectory,
  listMemoryFiles,
  readMemoryFile,
  writeMemoryFile
} from "./index";

async function tempRoot(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "fuse-memory-"));
}

describe("memory bootstrap", () => {
  it("creates the required tree and never overwrites existing user files", async () => {
    const root = await tempRoot();
    const first = await ensureMemoryDirectory(root);
    expect(first.created).toContain("USER.md");
    expect(first.created).toContain("memory/daily");
    expect(first.created).toContain("index/metadata.json");

    await writeFile(path.join(root, "USER.md"), "This is my edited profile.\n");
    const second = await ensureMemoryDirectory(root);
    expect(second.existing).toContain("USER.md");
    expect(await readFile(path.join(root, "USER.md"), "utf8")).toContain("edited profile");
  });

  it("rejects traversal and symlink escapes", async () => {
    const root = await tempRoot();
    const outside = await tempRoot();
    await ensureMemoryDirectory(root);
    await writeFile(path.join(outside, "secret.md"), "outside");
    await symlink(outside, path.join(root, "memory", "escape"));

    await expect(readMemoryFile(root, "../outside.md")).rejects.toThrow(/outside/i);
    await expect(readMemoryFile(root, "memory/escape/secret.md")).rejects.toThrow(/outside/i);
  });

  it("writes atomically and lists files", async () => {
    const root = await tempRoot();
    await ensureMemoryDirectory(root);
    const result = await writeMemoryFile(root, "memory/preferences/preferences.md", "# Preferences\n");
    expect(result.bytes).toBeGreaterThan(0);
    const files = await listMemoryFiles(root);
    expect(files.some((file) => file.path === "memory/preferences/preferences.md")).toBe(true);
  });

  it("creates the dedicated workspace", async () => {
    const root = await tempRoot();
    const result = await ensureWorkspaceDirectory(root);
    expect(result.created).toBe(true);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/memory/src/memory.test.ts`  
Expected: FAIL because `./index` does not exist.

- [ ] **Step 3: Implement templates and bootstrap**

`packages/memory/package.json` depends on `@fuse/config: "workspace:*"`.

`ensureMemoryDirectory` creates the exact directory tree from the design, and pushes each relative POSIX path it creates (directories and files) into `created`; paths that already exist go into `existing`. Seed files only when absent:

- `IDENTITY.md` — agent name, purpose, operating principles.
- `SOUL.md` — communication style and decision principles.
- `USER.md` — stable user profile template.
- `MEMORY.md` — concise memory index template.
- `AGENTS.md` — workspace agent rules.
- `instructions/standing-instructions.md`
- `instructions/agent-rules.md`
- `memory/daily/`, `memory/projects/`, `memory/decisions/`, `memory/preferences/`, `memory/proposed/`, `memory/archived/`
- `knowledge/topics/`, `knowledge/people/`, `knowledge/references/`
- `skills/imported/`
- `backups/versions/`
- `index/metadata.json` with `{ "schemaVersion": 1, "files": {}, "embeddingModel": null, "embeddingDimension": null }`

Each seeded Markdown file begins with valid YAML frontmatter and a short human-readable body. Do not seed fake personal facts into `USER.md`.

`files.ts` uses `resolveInsideRoot` for every operation. `writeMemoryFile` writes to a sibling `.tmp-<random>` file, fsyncs, renames, and returns bytes. `listMemoryFiles` walks only regular `.md` files and returns POSIX-style relative paths.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run packages/memory/src/memory.test.ts && pnpm --filter @fuse/memory typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/memory
git commit -m "feat: add safe memory and workspace bootstrap"
```

---

### Task 7: Worker process, logging and heartbeat

**Files:**
- Create: `packages/observability/package.json`, `packages/observability/tsconfig.json`
- Create: `packages/observability/src/logger.ts`, `index.ts`
- Test: `packages/observability/src/logger.test.ts`
- Create: `apps/worker/package.json`, `apps/worker/tsconfig.json`
- Create: `apps/worker/src/heartbeat.ts`, `apps/worker/src/index.ts`
- Test: `apps/worker/src/heartbeat.test.ts`

**Interfaces:**
- Consumes: `upsertWorkerHeartbeat` from `@fuse/database`, wired in `index.ts` rather than inside the pure heartbeat helper.
- Produces: `createLogger(options: { level: string; name: string; write?: (line: string) => void }): Logger`
- Produces: `runHeartbeatOnce(input: { workerId: string; version: string; beat: (workerId: string, version: string) => Promise<void> }): Promise<void>`
- Produces: a worker process that logs startup, writes a heartbeat every 5 seconds, and exits cleanly on `SIGINT`/`SIGTERM`.

- [ ] **Step 1: Write the failing tests**

```ts
// packages/observability/src/logger.test.ts
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger";

describe("createLogger", () => {
  it("redacts secret fields", () => {
    const lines: string[] = [];
    const logger = createLogger({ level: "info", name: "test", write: (line) => lines.push(line) });
    logger.info({ password: "hunter2", runId: "run_1" }, "hello");
    const output = lines.join("\n");
    expect(output).toContain("run_1");
    expect(output).not.toContain("hunter2");
  });
});
```

```ts
// apps/worker/src/heartbeat.test.ts
import { describe, expect, it, vi } from "vitest";
import { runHeartbeatOnce } from "./heartbeat";

describe("runHeartbeatOnce", () => {
  it("calls the heartbeat store with the worker identity", async () => {
    const beat = vi.fn().mockResolvedValue(undefined);
    await runHeartbeatOnce({ workerId: "worker-1", version: "0.1.0", beat });
    expect(beat).toHaveBeenCalledWith("worker-1", "0.1.0");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run packages/observability/src/logger.test.ts apps/worker/src/heartbeat.test.ts`  
Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement logging and the worker**

`packages/observability/package.json` depends on `pino: "10.4.0"` and `@fuse/config: "workspace:*"`. `apps/worker` depends on `@fuse/config`, `@fuse/database`, `@fuse/observability`, and `tsx` for development.

- `createLogger` wraps `pino` with a `{ write: (line: string) => void }` destination adapter so tests can capture output. It applies `redact` from `@fuse/config` to every binding and object argument, serialises JSON, and never logs the raw environment.
- `heartbeat.ts` exports `runHeartbeatOnce` and a `startHeartbeat({ intervalMs, ... })` helper that returns a stop function. A failed heartbeat is logged and retried on the next interval; it never crashes the worker.
- `apps/worker` scripts are `"dev": "dotenv -e ../../.env -- tsx watch src/index.ts"`, `"start": "dotenv -e ../../.env -- tsx src/index.ts"`, and `"typecheck": "tsc --noEmit -p tsconfig.json"`. It declares `dotenv-cli: "11.0.0"` as a devDependency.
- `apps/worker/src/index.ts` reads the environment loaded by its `dotenv-cli` scripts, calls `loadEnv()`, creates a Prisma client and logger, generates a stable worker ID from `hostname + pid`, starts the heartbeat, and handles `SIGINT`/`SIGTERM` by stopping the timer and disconnecting.
- The worker must not start web servers or read memory files in Phase 0.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run packages/observability/src/logger.test.ts apps/worker/src/heartbeat.test.ts && pnpm --filter @fuse/worker typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/observability apps/worker
git commit -m "feat: add worker process and heartbeat"
```

---

### Task 8: Next.js shell and design tokens

**Files:**
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/next.config.ts`, `apps/web/postcss.config.mjs`
- Create: `apps/web/src/app/layout.tsx`, `globals.css`, `page.tsx`
- Create: `apps/web/src/components/app-shell.tsx`, `status-pill.tsx`
- Create: `playwright.config.ts`
- Test: `tests/e2e/shell.spec.ts`

**Interfaces:**
- Produces: a server-rendered `/` page with the FUSE shell.
- Produces: design tokens for graphite/amber, light/dark, Inter and JetBrains Mono.
- Produces: accessible navigation to Command Center and Setup.

- [ ] **Step 1: Write the failing e2e test**

```ts
// tests/e2e/shell.spec.ts
import { expect, test } from "@playwright/test";

test("renders the FUSE shell", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "FUSE" })).toBeVisible();
  await expect(page.getByRole("link", { name: /command center/i })).toBeVisible();
  await expect(page.getByRole("link", { name: /setup/i })).toBeVisible();
  await expect(page.getByText(/local-first personal agent/i)).toBeVisible();
});
```

Create `playwright.config.ts` with `testDir: "tests/e2e"`, `baseURL: "http://127.0.0.1:3210"`, Chromium, `webServer.command = "pnpm --filter @fuse/web dev"`, `reuseExistingServer: !process.env.CI`, and `timeout: 30_000`. Run `pnpm exec playwright install chromium` once.

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test:e2e -- tests/e2e/shell.spec.ts`  
Expected: FAIL because the web app does not exist.

- [ ] **Step 3: Implement the Next.js shell**

`apps/web/package.json` dependencies:

```json
{
  "dependencies": {
    "@fuse/config": "workspace:*",
    "@fuse/contracts": "workspace:*",
    "@fuse/database": "workspace:*",
    "@fuse/memory": "workspace:*",
    "@fuse/ollama": "workspace:*",
    "@phosphor-icons/react": "2.1.10",
    "@fontsource-variable/inter": "5.3.1",
    "@fontsource-variable/jetbrains-mono": "5.3.1",
    "clsx": "2.1.1",
    "next": "16.5.0",
    "react": "19.3.1",
    "react-dom": "19.3.1",
    "tailwind-merge": "3.7.3",
    "zod": "4.6.7"
  },
  "devDependencies": {
    "@tailwindcss/postcss": "4.3.5",
    "@types/react": "^19.2.7",
    "@types/react-dom": "^19.2.3",
    "dotenv-cli": "11.0.0",
    "tailwindcss": "4.3.5",
    "typescript": "5.9.3"
  }
}
```

Set `apps/web` scripts to `"dev": "dotenv -e ../../.env -- next dev --hostname 127.0.0.1 --port 3210"`, `"build": "dotenv -e ../../.env -- next build"`, `"start": "dotenv -e ../../.env -- next start --hostname 127.0.0.1 --port 3210"`, and `"typecheck": "next typegen && tsc --noEmit -p tsconfig.json"`. Loading the root `.env` explicitly matters because Next only searches the app directory. `tsconfig.json` must include `next-env.d.ts`, `.next/types/**/*.ts`, and the source files.

Set `next.config.ts` to `transpilePackages: ["@fuse/config", "@fuse/contracts", "@fuse/database", "@fuse/memory", "@fuse/ollama"]` and `serverExternalPackages: ["@prisma/client", "pino"]`.

`apps/web/tsconfig.json` extends the base and sets `jsx: "preserve"`, `noEmit: true`, `incremental: true`, `lib: ["dom", "dom.iterable", "esnext"]`, the Next plugin, and includes `next-env.d.ts`, `.next/types/**/*.ts`, `src/**/*.ts`, `src/**/*.tsx`.

`apps/worker/tsconfig.json` extends the base, sets `types: ["node"]`, `noEmit: true`, and includes `src/**/*.ts`.

Import the font CSS in `layout.tsx`. Build the shell with:

- a fixed left rail with `Command Center`, `Setup`, and a disabled `Memory` item labelled “Phase 1” (disabled is honest, not fake);
- a top bar with the FUSE wordmark, “Local-first personal agent” subtitle, and an Ollama status pill showing “Checking” until real data arrives;
- a main area with an empty state: “Your agent is not configured yet. Start with model roles.” and a real link to `/setup`;
- dark-first tokens: background `#0A0B0D`, surface `#111419`, elevated `#171B21`, border `#262C35`, text `#E7E9EC`, muted `#8C95A3`, amber `#D9A441`, teal `#5FB49C`, red `#D96C6C`, blue `#7AA2F7`;
- a `[data-theme="light"]` token set with bone/ink;
- focus-visible outlines, 44px minimum interactive targets, `prefers-reduced-motion` handling.

Do not render fake task counts, fake activity or fake memory statistics.

- [ ] **Step 4: Run the e2e test and build**

Run: `pnpm test:e2e -- tests/e2e/shell.spec.ts && pnpm --filter @fuse/web build`  
Expected: PASS and a successful production build.

- [ ] **Step 5: Commit**

```bash
git add apps/web playwright.config.ts tests/e2e/shell.spec.ts pnpm-lock.yaml
git commit -m "feat: add fuse web shell and design tokens"
```

---

### Task 9: Health, status, models and setup APIs

**Files:**
- Create: `apps/web/src/lib/services.ts`, `origin.ts`, `http.ts`
- Create: `apps/web/src/app/api/v1/health/route.ts`
- Create: `apps/web/src/app/api/v1/status/route.ts`
- Create: `apps/web/src/app/api/v1/models/route.ts`
- Create: `apps/web/src/app/api/v1/models/roles/route.ts`
- Create: `apps/web/src/app/api/v1/setup/bootstrap/route.ts`
- Test: `apps/web/src/lib/services.test.ts`

**Interfaces:**
- Consumes: `checkDatabase`, repositories and `OllamaClient`.
- Produces: `buildHealthStatus(deps): Promise<HealthStatus>`
- Produces: `buildSetupState(deps): Promise<SetupState>`
- Produces: `buildStatusResponse(deps): Promise<StatusResponse>`
- Produces: `assertSameOrigin(request: Request, appUrl: string): void`
- Produces: REST handlers with Zod-validated responses.

- [ ] **Step 1: Write the failing service tests**

```ts
// apps/web/src/lib/services.test.ts
import { describe, expect, it, vi } from "vitest";
import { buildHealthStatus, buildSetupState } from "./services";
import { assertSameOrigin } from "./origin";

describe("buildHealthStatus", () => {
  it("reports degraded when Ollama is offline and does not throw", async () => {
    const health = await buildHealthStatus({
      appVersion: "0.1.0",
      startedAt: Date.now() - 1_000,
      database: vi.fn().mockResolvedValue({ status: "ok", latencyMs: 1 }),
      ollama: vi.fn().mockResolvedValue({ status: "offline", version: null, modelCount: 0, latencyMs: null, message: "Ollama unreachable." }),
      worker: vi.fn().mockResolvedValue({ status: "offline", lastSeenAt: null, message: "No heartbeat." }),
      memory: vi.fn().mockResolvedValue({ status: "ok", fileCount: 8 })
    });

    expect(health.status).toBe("degraded");
    expect(health.ollama.status).toBe("offline");
  });

  it("reports degraded rather than throwing when the database is unavailable", async () => {
    const health = await buildHealthStatus({
      appVersion: "0.1.0",
      startedAt: Date.now() - 1_000,
      database: vi.fn().mockResolvedValue({ status: "error", latencyMs: null, message: "Database unavailable." }),
      ollama: vi.fn().mockResolvedValue({ status: "ok", version: "0.40.17", modelCount: 10, latencyMs: 3 }),
      worker: vi.fn().mockResolvedValue({ status: "offline", lastSeenAt: null }),
      memory: vi.fn().mockResolvedValue({ status: "ok", fileCount: 8 })
    });

    expect(health.status).toBe("degraded");
    expect(health.database.status).toBe("error");
  });
});

describe("buildSetupState", () => {
  it("lists missing roles without guessing model availability", async () => {
    const state = await buildSetupState({
      listModels: vi.fn().mockResolvedValue([]),
      listRoles: vi.fn().mockResolvedValue([]),
      isMemoryReady: vi.fn().mockResolvedValue(true),
      isWorkspaceReady: vi.fn().mockResolvedValue(true),
      isDatabaseReady: vi.fn().mockResolvedValue(true),
      isWorkerOnline: vi.fn().mockResolvedValue(false)
    });

    expect(state.missingRoles).toEqual(["primary", "fast", "memory", "embedding", "vision"]);
    expect(state.ollamaReachable).toBe(true);
  });

  it("reports Ollama unreachable instead of throwing when discovery fails", async () => {
    const state = await buildSetupState({
      listModels: vi.fn().mockRejectedValue(new Error("offline")),
      listRoles: vi.fn().mockResolvedValue([]),
      isMemoryReady: vi.fn().mockResolvedValue(false),
      isWorkspaceReady: vi.fn().mockResolvedValue(false),
      isDatabaseReady: vi.fn().mockResolvedValue(true),
      isWorkerOnline: vi.fn().mockResolvedValue(false)
    });

    expect(state.ollamaReachable).toBe(false);
    expect(state.models).toEqual([]);
    expect(state.missingRoles).toEqual(["primary", "fast", "memory", "embedding", "vision"]);
  });
});

describe("assertSameOrigin", () => {
  it("rejects a cross-origin mutation", () => {
    const request = new Request("http://127.0.0.1:3210/api/v1/models/roles", {
      method: "POST",
      headers: { origin: "http://evil.example" }
    });
    expect(() => assertSameOrigin(request, "http://127.0.0.1:3210")).toThrow(/origin/i);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run apps/web/src/lib/services.test.ts`  
Expected: FAIL because `./services` does not exist.

- [ ] **Step 3: Implement the service layer and routes**

- Read configuration with `loadEnv(process.env)` only inside route handlers and `services.ts` (server-only). Never import `@fuse/config` from a client component; client components receive data through the API.
- `buildHealthStatus` composes dependency checks with `Promise.allSettled`; any failed check becomes `error`/`degraded` and never crashes the route. The Ollama dependency must return the real `modelCount` from discovery. A missing memory directory produces `memory.status: "degraded"`, `fileCount: 0` and a short message. Overall status is `ok` only when database, Ollama, memory and worker are all `ok`; otherwise `degraded`.
- `buildSetupState` returns installed models, configured roles, missing roles, memory/workspace readiness, DB readiness and worker online state. If `listModels` throws, set `ollamaReachable: false`, `models: []`, and keep the full missing-role list; never throw. `missingRoles` is computed from roles that are absent or have no model assigned.
- `buildStatusResponse` adds `memoryFileCount` from a real directory walk and the five most recent audit events, mapping `createdAt` to ISO strings. A missing memory directory yields `memoryFileCount: 0` and `memoryReady: false`, not an exception.
- `isWorkerOnline` is true only when a heartbeat exists and `lastSeenAt` is within 15 seconds of now.
- `assertSameOrigin` compares `Origin` to the configured local app URL for `POST`/`PUT`/`PATCH`/`DELETE`; missing Origin on same-origin local requests is allowed only when `Host` matches. Every mutating route calls it before any work.
- `http.ts` provides `jsonResponse(status, schema, data)` and `errorResponse(status, code, message)` helpers; no route returns raw error objects or stack traces.
- `GET /health` returns `HealthStatus`.
- `GET /status` returns a `StatusResponse`: the setup state plus the five most recent audit events (`buildStatusResponse`). If the database is down, return roles `[]`, audit `[]` and `databaseReady: false` instead of a 500.
- `GET /models` returns discovered models; if Ollama is offline, return `503` with `{ error: { code: "OLLAMA_OFFLINE", message } }`.
- `GET /models/roles` returns roles. `PUT /models/roles` validates each model exists and has required capabilities; reject with `422` otherwise. Persist and audit.
- `POST /setup/bootstrap` never accepts a client-supplied path; paths come from validated server env only. It creates the directories/files via `ensureMemoryDirectory`/`ensureWorkspaceDirectory`, upserts the memory root as `READ_WRITE` and the workspace root as `ARTIFACT_WRITE` in `ApprovedRoot`, records audit events, and returns the setup state. Existing files are never modified.
- Mark all route files `export const runtime = "nodejs"` and `export const dynamic = "force-dynamic"`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run apps/web/src/lib/services.test.ts && pnpm --filter @fuse/web typecheck`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/api apps/web/src/lib
git commit -m "feat: add health and setup apis"
```

---

### Task 10: Setup and Command Center UI with real data

**Files:**
- Modify: `apps/web/src/app/page.tsx` (render the real command center)
- Create: `apps/web/src/app/setup/page.tsx`
- Create: `apps/web/src/components/setup-checklist.tsx`, `model-role-form.tsx`, `command-center.tsx`
- Create: `apps/web/src/lib/api-client.ts`
- Test: `tests/e2e/setup.spec.ts`

**Interfaces:**
- Consumes: `/api/v1/status`, `/api/v1/models`, `/api/v1/models/roles`, `/api/v1/setup/bootstrap`.
- Produces: a real first-run flow with no fake model list.

- [ ] **Step 1: Write the failing setup e2e test**

```ts
// tests/e2e/setup.spec.ts
import { expect, test } from "@playwright/test";

test("shows offline state and a real setup checklist", async ({ page }) => {
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ollamaReachable: false,
        models: [],
        roles: [],
        missingRoles: ["primary", "fast", "memory", "embedding", "vision"],
        memoryReady: false,
        workspaceReady: false,
        workerOnline: false,
        databaseReady: true,
        memoryFileCount: 0,
        recentAudit: []
      })
    })
  );
  await page.route("**/api/v1/models", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "OLLAMA_OFFLINE", message: "Ollama is not reachable." } })
    })
  );
  await page.route("**/api/v1/models/roles", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) })
  );

  await page.goto("/setup");
  await expect(page.getByRole("heading", { name: /setup/i })).toBeVisible();
  await expect(page.getByText(/ollama is not reachable/i)).toBeVisible();
  await expect(page.getByText(/database/i)).toBeVisible();
  await expect(page.getByRole("button", { name: /create memory directory/i })).toBeVisible();
});

test("saves a discovered model role", async ({ page }) => {
  await page.route("**/api/v1/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ollamaReachable: true,
        models: [{
          name: "bge-m3:latest",
          sizeBytes: 1157672605,
          modifiedAt: "2026-10-30T15:41:04.411Z",
          capabilities: ["embedding"],
          contextLength: 8192,
          parameterSize: "566.70M",
          quantization: "F16"
        }],
        roles: [],
        missingRoles: ["primary", "fast", "memory", "embedding", "vision"],
        memoryReady: true,
        workspaceReady: true,
        workerOnline: true,
        databaseReady: true,
        memoryFileCount: 0,
        recentAudit: []
      })
    })
  );
  await page.route("**/api/v1/models", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{
        name: "bge-m3:latest",
        sizeBytes: 1157672605,
        modifiedAt: "2026-10-30T15:41:04.411Z",
        capabilities: ["embedding"],
        contextLength: 8192,
        parameterSize: "566.70M",
        quantization: "F16"
      }])
    })
  );
  await page.route("**/api/v1/models/roles", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
  });

  await page.goto("/setup");
  await page.getByLabel(/embedding model/i).selectOption("bge-m3:latest");
  await page.getByRole("button", { name: /save embedding role/i }).click();
  await expect(page.getByText(/saved/i)).toBeVisible();
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm test:e2e -- tests/e2e/setup.spec.ts`  
Expected: FAIL because `/setup` does not exist.

- [ ] **Step 3: Implement the setup and command center**

- `api-client.ts` wraps `fetch`, throws typed errors for non-2xx responses, and never exposes raw HTML.
- `/setup` loads status and models, shows a checklist (database, Ollama, memory directory, workspace directory, worker heartbeat), and renders model role selects grouped by capability.
- The role form only offers models that satisfy the role's capabilities. It disables save when no model is available. Each role row uses a visible `<label>` with an accessible name like `Embedding model` and a button named `Save embedding role`; the e2e test depends on these names.
- "Create memory directory" and "Create workspace directory" call the bootstrap API and then refresh status.
- `/` uses the same status endpoint and displays real states only: connected/offline, model count, memory file count, worker heartbeat age, recent audit events. If setup is incomplete, it links to `/setup`.- All async states: loading skeleton, empty state, error state with retry. Poll status every 10 seconds and clear the timer on unmount.
- Use Phosphor icons, visible labels, keyboard focus and `aria-live="polite"` for status updates.

- [ ] **Step 4: Run the tests and build**

Run: `pnpm test:e2e -- tests/e2e/setup.spec.ts && pnpm --filter @fuse/web build`  
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/setup apps/web/src/components apps/web/src/lib/api-client.ts tests/e2e/setup.spec.ts
git commit -m "feat: add real setup and command center"
```

---

### Task 11: Documentation, runbook and Phase 0 verification

**Files:**
- Create: `README.md`, `docs/runbook.md`, `docs/phase-reports/phase-0.md`, `scripts/setup-verify.ts`
- Modify: `package.json` (add `setup` and `setup:verify` scripts)

**Interfaces:**
- Consumes: everything from Tasks 1–10.
- Produces: a reproducible local setup and an honest Phase 0 report.

- [ ] **Step 1: Add the setup script**

Add:

```json
"setup": "pnpm install && pnpm tsx scripts/init-env.ts && pnpm db:up && pnpm db:deploy && pnpm setup:verify",
"setup:verify": "pnpm tsx scripts/setup-verify.ts"
```

Add `setup:verify` as a small script that loads the root `.env` at startup (`process.loadEnvFile()`), checks env validation, database connectivity and Ollama reachability, and prints actionable messages without secrets. It must parse `DATABASE_URL`, confirm it targets `127.0.0.1`, confirm its port equals `FUSE_DB_PORT`, its database and user are `fuse`, and its password equals `FUSE_DB_PASSWORD` without printing either value. A mismatch exits `1` with an instruction to regenerate `.env`. If Ollama is offline, exit `0` with a yellow warning; if the database is unavailable, exit `1`.

- [ ] **Step 2: Write the runbook**

`docs/runbook.md` must cover:

- prerequisites and exact versions;
- `pnpm setup`;
- how to start `pnpm dev`, web only, worker only;
- how to create the test database and run integration tests;
- how to recover from a port conflict (change `FUSE_DB_PORT`, update `DATABASE_URL`, restart);
- how to recover from a wrong password (regenerate `.env`, recreate only the FUSE container after backing up, never touch Brain-Bash);
- how to verify pgvector;
- what is deferred to Phase 1 (memory indexing) and Phase 2 (chat and tools).

- [ ] **Step 3: Write the Phase 0 report**

Include: implemented capabilities, files, architecture changes, commands run, test results, known limitations (no chat, no memory index, no tasks yet), and next phase. Do not claim Phase 0 is the full agent.

- [ ] **Step 4: Run the full verification**

```bash
pnpm typecheck
pnpm test
DATABASE_URL_TEST=postgresql://fuse:<password>@127.0.0.1:<port>/fuse_test pnpm test:integration
pnpm test:e2e
pnpm --filter @fuse/web build
docker compose --env-file .env -f infra/compose.yaml ps
```

Expected: all checks pass; the database container is healthy; the web build succeeds. If Ollama is offline, the app still loads and reports a degraded state.

- [ ] **Step 5: Commit**

```bash
git add README.md docs package.json
git commit -m "docs: record phase 0 and phase 1 verification"
```

---

## Phase 0 Acceptance

Phase 0 is complete only when:

- [x] Setup steps are verified: existing `.env` retained, dedicated `fuse-db` reachable, migrations applied, and environment checked. The aggregate `pnpm setup` command was not rerun; see the report.
- [x] `pnpm dev` starts the web app on `127.0.0.1:3210` and worker heartbeat; `/api/v1/status` reported `workerOnline: true`.
- [x] Command Center and Setup use real API data, including truthful unavailable states.
- [x] Memory/workspace bootstrap code is path-safe and does not overwrite existing files.
- [ ] User approves creation of the configured workspace directory in Setup; current status is `workspaceReady: false`.
- [x] Installed models and capabilities are discovered dynamically; no model name is hardcoded.
- [x] Health reports database, Ollama, worker and memory status without exposing secrets or internal Ollama config.
- [x] Unit, integration and e2e tests pass.
- [x] The implementation uses PostgreSQL, local Ollama, live dashboard data and approved-root filesystem writes; no SQLite or arbitrary shell execution was introduced.

At the Phase 0 boundary there was no indexed memory core. Phase 1 is now implemented and verified; Phase 2 still needs retrieval-backed agent context and memory tools. Durable tasks, dreaming and proactivity remain later roadmap work. The live workspace directory is not initialized; the user must approve it in Setup.
