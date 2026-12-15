import { QUEUE_NAMES } from "./names";

export interface QueuePolicyOptions {
  policy: "short" | "standard";
  retryLimit: number;
  retryDelay: number;
  retryBackoff: boolean;
  expireInSeconds: number;
  heartbeatSeconds: number;
  deadLetter?: string;
  notify: boolean;
}

export const QUEUE_OPTIONS: Record<string, QueuePolicyOptions> = {
  [QUEUE_NAMES.taskExecute]: {
    policy: "short",
    retryLimit: 3,
    retryDelay: 15,
    retryBackoff: true,
    expireInSeconds: 3600,
    heartbeatSeconds: 30,
    deadLetter: QUEUE_NAMES.taskExecuteDlq,
    notify: true
  },
  [QUEUE_NAMES.agentRun]: {
    policy: "short",
    retryLimit: 2,
    retryDelay: 10,
    retryBackoff: true,
    expireInSeconds: 1800,
    heartbeatSeconds: 30,
    deadLetter: QUEUE_NAMES.agentRunDlq,
    notify: true
  },
  [QUEUE_NAMES.memoryDream]: {
    policy: "short",
    retryLimit: 2,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 3600,
    heartbeatSeconds: 60,
    deadLetter: QUEUE_NAMES.memoryDreamDlq,
    notify: true
  },
  [QUEUE_NAMES.agentRunDlq]: {
    policy: "short",
    retryLimit: 0,
    retryDelay: 0,
    retryBackoff: false,
    expireInSeconds: 900,
    heartbeatSeconds: 30,
    notify: true
  },
  [QUEUE_NAMES.taskExecuteDlq]: {
    policy: "short",
    retryLimit: 0,
    retryDelay: 0,
    retryBackoff: false,
    expireInSeconds: 900,
    heartbeatSeconds: 30,
    notify: true
  },
  [QUEUE_NAMES.memoryDreamDlq]: {
    policy: "short",
    retryLimit: 0,
    retryDelay: 0,
    retryBackoff: false,
    expireInSeconds: 900,
    heartbeatSeconds: 30,
    notify: true
  },
  [QUEUE_NAMES.proactivity]: {
    policy: "short",
    retryLimit: 2,
    retryDelay: 30,
    retryBackoff: true,
    expireInSeconds: 3600,
    heartbeatSeconds: 60,
    deadLetter: QUEUE_NAMES.proactivityDlq,
    notify: true
  },
  [QUEUE_NAMES.proactivityDlq]: {
    policy: "short",
    retryLimit: 0,
    retryDelay: 0,
    retryBackoff: false,
    expireInSeconds: 900,
    heartbeatSeconds: 30,
    notify: true
  },
  [QUEUE_NAMES.extensions]: {
    policy: "short",
    retryLimit: 3,
    retryDelay: 10,
    retryBackoff: true,
    expireInSeconds: 3600,
    heartbeatSeconds: 30,
    deadLetter: QUEUE_NAMES.extensionsDlq,
    notify: true
  },
  [QUEUE_NAMES.extensionsDlq]: {
    policy: "short",
    retryLimit: 0,
    retryDelay: 0,
    retryBackoff: false,
    expireInSeconds: 900,
    heartbeatSeconds: 30,
    notify: true
  }
};
