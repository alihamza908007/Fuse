export type BranchMessage = {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  createdAt: Date;
  regenerationChildren: Array<{ id: string }>;
};

/** Return the visible conversation branch, stopping before a regenerated answer. */
export function visibleBranch(messages: BranchMessage[], regeneratesFromId: string | null | undefined): BranchMessage[] {
  const visible = messages.filter((message) => message.regenerationChildren.length === 0);
  if (!regeneratesFromId) return visible;
  const index = visible.findIndex((message) => message.id === regeneratesFromId);
  return index >= 0 ? visible.slice(0, index) : visible;
}
