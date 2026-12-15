export const QUEUE_NAMES = {
  agentRun: "agent-run",
  taskExecute: "task-execute",
  memoryDream: "memory-dream",
  agentRunDlq: "agent-run-dlq",
  taskExecuteDlq: "task-execute-dlq",
  memoryDreamDlq: "memory-dream-dlq",
  proactivity: "proactivity",
  proactivityDlq: "proactivity-dlq",
  extensions: "extensions",
  extensionsDlq: "extensions-dlq"
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
