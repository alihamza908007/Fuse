// tests/setup-unit.ts
import { loadEnvFile } from "node:process";

try {
  loadEnvFile();
} catch {
  // .env is created by scripts/init-env.ts in Task 3; unit tests before that do not need it.
}
