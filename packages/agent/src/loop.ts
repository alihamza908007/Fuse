import { createLogger, type LogLevel } from "@fuse/observability";
import { z } from "zod";
import type { Checkpoint } from "./checkpoint";
import { setCheckpoint, getCheckpoint } from "./checkpoint";
import * as cancelModule from "./cancel";
import { v4 as uuidv4 } from "uuid";

const logger = createLogger("loop");

// Types

const AgentStatusSchema = z.enum(["idle", "running", "completed", "failed"]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

// Interface

export interface AgentLoopInterface {
  runOnce(): Promise<AgentStatus>;
  start(): void;
  stop(): void;
  cancel(taskId: string): void;
  resume(taskId: string): void;
  getCheckpoint(taskId: string): Checkpoint | null;
  setCheckpoint(taskId: string, data: Partial<Checkpoint>): void;
}

// Constants

const DEFAULT_INTERVAL = 5000;

// State

export type LoopStatus = "idle" | "running" | "completed" | "failed";

interface LoopContext {
  status: LoopStatus;
  intervalId: NodeJS.Timeout | null;
  runningTasks: Map<string, boolean>;
}

let context: LoopContext | null = null;

function getInterval(): number {
  return parseInt(process.env.FUSE_AGENT_INTERVAL || String(DEFAULT_INTERVAL), 10);
}

// Implementation

function createLoop(): AgentLoopInterface {
  const interval = getInterval();

  async function runOnce(): Promise<AgentStatus> {
    if (cancelModule.isTaskCancelled("agent-loop-main")) {
      logger.info("Agent loop runOnce cancelled, returning idle");
      return "idle" as AgentStatus;
    }

    const now = new Date().toISOString();

    if (context?.status === "idle") {
      context!.status = "running";
      logger.info("Agent loop starting runOnce, status: running");
    }

    setCheckpoint("agent-loop-main", {
      status: "completed",
      data: { iteration: 1, completedAt: now },
    });

    logger.info("Agent loop runOnce iteration completed");
    context!.status = "completed";
    return "completed" as AgentStatus;
  }

  function start(): void {
    if (context?.status === "running") {
      logger.info("Agent loop already running");
      return;
    }

    context = {
      status: "idle",
      intervalId: null,
      runningTasks: new Map(),
    };

    if (context?.intervalId !== null) {
      clearInterval(context!.intervalId);
    }

    context!.intervalId = setInterval(async () => {
      try {
        await runOnce();
      } catch (err) {
        logger.error("Agent loop iteration error", { err });
      }
    }, interval);

    logger.info(`Agent loop started with interval ${interval}ms`);
  }

  function stop(): void {
    if (context?.intervalId !== null) {
      clearInterval(context!.intervalId);
      context!.intervalId = null;
      logger.info("Agent loop stopped");
    }
    context = null;
  }

  function cancel(taskId: string): void {
    if (!context?.runningTasks.has(taskId)) {
      logger.warn(`Task ${taskId} is not in progress, cannot cancel`);
      return;
    }

    cancelModule.cancelTask(taskId);
    context!.runningTasks.delete(taskId);
    context!.status = "idle";
    logger.info(`Task ${taskId} cancelled`);
  }

  function resume(taskId: string): void {
    const result = cancelModule.resumeTask(taskId);
    if (result.resumed) {
      context!.runningTasks.set(taskId, true);
      context!.status = "running";
      logger.info(`Task ${taskId} resumed`);
    }
  }

  function getCheckpoint(taskId: string): Checkpoint | null {
    return getCheckpoint(taskId);
  }

  function setCheckpoint(taskId: string, data: Partial<Checkpoint>): void {
    setCheckpoint(taskId, data);
  }

  return {
    runOnce,
    start,
    stop,
    cancel,
    resume,
    getCheckpoint,
    setCheckpoint,
  };
}

// Export the loop instance - default export only, no named 'loop' export
export default createLoop();
export { AgentLoopInterface, AgentStatus, LoopStatus };
