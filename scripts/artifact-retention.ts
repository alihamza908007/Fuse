import { pathToFileURL } from "node:url";

export interface RetentionArgs {
  confirm: boolean;
}

/** Parses CLI flags. Only `--confirm` is accepted; anything else is rejected. */
export function parseArgs(argv: string[]): RetentionArgs {
  let confirm = false;
  for (const argument of argv) {
    if (argument === "--confirm") {
      confirm = true;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  return { confirm };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile();
  } catch {
    /* rely on the ambient environment */
  }
  const args = parseArgs(process.argv.slice(2));
  const { deleteExpiredArtifacts, planArtifactCleanup } = await import("@fuse/artifacts");
  const preview = await planArtifactCleanup();
  console.log(`Expired artifacts: ${preview.count} (${formatBytes(preview.bytes)})`);
  for (const item of preview.items.slice(0, 10)) {
    console.log(`  ${item.taskId}/${item.relativePath} — ${formatBytes(item.size)} (expired ${item.expiresAt ?? "unknown"})`);
  }
  if (preview.count > preview.items.length) {
    console.log(`  …and ${preview.count - preview.items.length} more`);
  }

  if (!args.confirm) {
    console.log("Dry run. Re-run with --confirm to delete expired artifacts.");
    return;
  }

  const result = await deleteExpiredArtifacts({ confirm: true });
  console.log(`Deleted ${result.deleted} artifact${result.deleted === 1 ? "" : "s"} (${formatBytes(result.bytes)}).`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main()
    .then(async () => {
      const { db } = await import("@fuse/database");
      await db.$disconnect();
    })
    .catch(async (error: unknown) => {
      console.error(`✗ ${error instanceof Error ? error.message : "Artifact retention failed."}`);
      const { db } = await import("@fuse/database");
      await db.$disconnect().catch(() => undefined);
      process.exit(1);
    });
}
