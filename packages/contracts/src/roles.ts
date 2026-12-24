export const MODEL_ROLE_NAMES = ["primary", "fast", "memory", "embedding", "vision"] as const;

export type ModelRoleName = (typeof MODEL_ROLE_NAMES)[number];

export const MODEL_ROLE_LABELS: Record<ModelRoleName, string> = {
  primary: "Primary agent model",
  fast: "Fast model",
  memory: "Memory model",
  embedding: "Embedding model",
  vision: "Vision model"
};

export const MODEL_ROLE_REQUIRED_CAPABILITIES: Record<ModelRoleName, string[]> = {
  primary: ["completion", "tools"],
  fast: ["completion"],
  memory: ["completion"],
  embedding: ["embedding"],
  vision: ["vision"]
};

export function supportsRoleCapabilities(role: ModelRoleName, capabilities: readonly string[]): boolean {
  return MODEL_ROLE_REQUIRED_CAPABILITIES[role].every((capability) => capabilities.includes(capability));
}
