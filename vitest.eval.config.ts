import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/evaluations/**/*.eval.test.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30_000,
    setupFiles: ["tests/integration/setup-env.ts"]
  }
});
