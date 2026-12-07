import { loadEnv } from "@fuse/config";
import { OllamaClient } from "@fuse/ollama";

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  try { process.loadEnvFile(); } catch { /* setup verification reports missing env values below */ }
  let env: ReturnType<typeof loadEnv>;
  try { env = loadEnv(); }
  catch (error) { fail(error instanceof Error ? error.message : "Invalid environment configuration."); }
  const { db, checkDatabase } = await import("@fuse/database");

  let url: URL;
  try { url = new URL(env.DATABASE_URL); }
  catch { fail("DATABASE_URL is invalid. Regenerate .env with `pnpm tsx scripts/init-env.ts --force`."); }
  const valid = url.protocol === "postgresql:" && url.hostname === "127.0.0.1" && Number(url.port) === env.FUSE_DB_PORT && url.username === "fuse" && url.pathname === "/fuse" && decodeURIComponent(url.password) === process.env.FUSE_DB_PASSWORD;
  if (!valid) fail("DATABASE_URL must target the local fuse database/user and match FUSE_DB_PORT and FUSE_DB_PASSWORD. Regenerate .env with `pnpm tsx scripts/init-env.ts --force`.");
  console.log("✓ Environment configuration is valid.");

  const database = await checkDatabase();
  if (database.status !== "ok") fail("The FUSE database is unavailable. Start it with `pnpm db:up`.");
  let vectorReady = false;
  try {
    const extensions = await db.$queryRaw<Array<{ extname: string }>>`SELECT extname FROM pg_extension WHERE extname = 'vector'`;
    vectorReady = extensions.length > 0;
  } catch { /* report the missing database capability below */ }
  if (!vectorReady) fail("The PostgreSQL vector extension is missing. Apply FUSE migrations with `pnpm db:deploy`.");
  console.log(`✓ Database is reachable${database.latencyMs === null ? "." : ` (${database.latencyMs} ms)`} Vector extension is enabled.`);

  const ollama = await new OllamaClient({ baseUrl: env.OLLAMA_BASE_URL }).checkConnection();
  if (ollama.status === "offline") {
    console.warn("⚠ Ollama is offline. FUSE will report a degraded state until Ollama starts.");
  } else {
    console.log(`✓ Ollama is reachable; ${ollama.modelCount} installed model(s) discovered.`);
  }
  await db.$disconnect();
}

await main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : "Setup verification failed.");
  process.exit(1);
});
