export type MemoryPressure = "low" | "elevated" | "high";

export function classifyMemoryPressure(loadedBytes: number, totalBytes: number): MemoryPressure {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(loadedBytes) || loadedBytes <= 0) return "low";
  const ratio = loadedBytes / totalBytes;
  if (ratio >= 0.7) return "high";
  if (ratio >= 0.4) return "elevated";
  return "low";
}

export function parameterBillions(parameterSize: string | null): number {
  if (!parameterSize) return 0;
  const match = parameterSize.trim().match(/^(\d+(?:\.\d+)?)\s*([MB])$/i);
  if (!match) return 0;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return 0;
  return match[2]!.toUpperCase() === "M" ? value / 1000 : value;
}

export function isLargeModel(model: { parameterSize: string | null; sizeBytes: number }): boolean {
  return parameterBillions(model.parameterSize) >= 13 || model.sizeBytes >= 8 * 1024 ** 3;
}

export function buildModelWarnings(
  running: Array<{ name: string; parameterSize: string | null; sizeBytes: number }>,
  pressure: MemoryPressure
): string[] {
  const warnings: string[] = [];
  const large = running.filter(isLargeModel);
  if (large.length > 2) {
    warnings.push(
      `Multiple large models are loaded (${large.map((model) => model.name).join(", ")}). Unload unused models to reduce memory pressure.`
    );
  }
  if (pressure === "high") {
    warnings.push("High memory pressure detected. Unload unused models or reduce worker concurrency.");
  }
  return warnings;
}

export function sortInstalledModels<T extends { name: string; capabilities: string[] }>(models: readonly T[]): T[] {
  return [...models].sort((left, right) => {
    const leftTools = left.capabilities.includes("tools") ? 0 : 1;
    const rightTools = right.capabilities.includes("tools") ? 0 : 1;
    if (leftTools !== rightTools) return leftTools - rightTools;
    return left.name.localeCompare(right.name);
  });
}
