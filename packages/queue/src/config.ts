import type { Queue as PgBossQueue } from "pg-boss";
import type { QueueName } from "./names";
import { QUEUE_NAMES } from "./names";

export const QUEUE_OPTIONS = {
  [QUEUE_NAMES.agentRun]: {
    policy: "short",
    retryLimit: 2,
    retryDelay: 10,
    retryBackoff: true,
    retryDelayMax: 120,
    expireInSeconds: 1800,
    heartbeatSeconds: 30,
    deadLetter: QUEUE_NAMES.agentRunDlq,
    notify: true
  },
  [QUEUE_NAMES.taskExecute]: {
    policy: "short",
    retryLimit: 3,
    retryDelay: 15,
    retryBackoff: true,
    retryDelayMax: 300,
    expireInSeconds: 3600,
    heartbeatSeconds: 30,
    deadLetter: QUEUE_NAMES.taskExecuteDlq,
    notify: true
  },
  [QUEUE_NAMES.agentRunDlq]: {
    policy: "standard",
    retryLimit: 0,
    expireInSeconds: 900
  },
  [QUEUE_NAMES.taskExecuteDlq]: {
    policy: "standard",
    retryLimit: 0,
    expireInSeconds: 900
  }
} as const satisfies Record<QueueName, Omit<PgBossQueue, "name">>;
