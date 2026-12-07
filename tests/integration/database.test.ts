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
