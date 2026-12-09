import { db } from "@fuse/database";
import { deleteExpiredArtifacts, planArtifactCleanup } from "@fuse/artifacts";

async function main() {
  const confirm = process.argv.includes("--confirm");
  const dryRun = process.argv.includes("--dry-run") || !confirm;
  if (dryRun) {
    const plan = await planArtifactCleanup();
    console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2));
    return;
  }
  const result = await deleteExpiredArtifacts({ confirm: true });
  console.log(JSON.stringify({ dryRun: false, ...result }, null, 2));
}

try {
  await main();
} finally {
  await db.$disconnect();
}
