export const QUEUE_NAMES = {
  agentRun: "agent-run",
  taskExecute: "task-execute",
  agentRunDlq: "agent-run-dlq",
  taskExecuteDlq: "task-execute-dlq"
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
