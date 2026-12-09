import { runMemoryDream, type MemoryDreamDependencies, type MemoryDreamInput } from "@fuse/memory";

let testDependencies: Partial<MemoryDreamDependencies> | null = null;

export function setMemoryDreamDependenciesForTests(dependencies: Partial<MemoryDreamDependencies> | null): void {
  testDependencies = dependencies;
}

export function executeManualMemoryDream(input: MemoryDreamInput) {
  return runMemoryDream(input, testDependencies ?? {});
}
