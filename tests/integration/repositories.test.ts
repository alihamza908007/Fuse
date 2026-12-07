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
