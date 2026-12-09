export type BranchMessage = {
  id: string;
  role: "USER" | "ASSISTANT" | "SYSTEM";
  content: string;
  createdAt: Date;
  regenerationChildren: Array<{ id: string }>;
};

/**
 * Returns the messages the agent should see for a run.
 *
 * Superseded assistant messages (those with regeneration children) are hidden,
 * so a conversation only reflects its newest branch. When a run regenerates a
 * specific message, the history stops just before that message so the model
 * does not see the response it is being asked to replace.
 */
export function visibleBranch(
  messages: BranchMessage[],
  regeneratesFromId: string | null | undefined
): BranchMessage[] {
  const visible = messages.filter((message) => message.regenerationChildren.length === 0);
  if (!regeneratesFromId) return visible;
  const index = visible.findIndex((message) => message.id === regeneratesFromId);
  return index >= 0 ? visible.slice(0, index) : visible;
}
