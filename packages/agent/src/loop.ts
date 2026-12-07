import { createLogger } from "@fuse/observability";
import * as z from "zod";
import type { Checkpoint } from "./checkpoint";
import { getCheckpoint as readCheckpoint, setCheckpoint as saveCheckpoint } from "./checkpoint";
import { cancelTask as persistCancellation, isTaskCancelled, resumeTask as clearCancellation } from "./cancel";

const logger = createLogger("agent-loop");
const AgentStatusSchema = z.enum(["idle", "running", "completed", "failed"]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export interface AgentRunResult { status: AgentStatus }
export interface LoopStatus { isRunning: boolean; activeTaskCount: number; runningTasks: string[] }

export interface AgentLoopInterface {
  runOnce(): Promise<AgentRunResult>;
  start(): void;
  stop(): void;
  cancel(taskId: string): void;
  resume(taskId: string): void;
  getCheckpoint(taskId: string): Checkpoint | null;
  setCheckpoint(taskId: string, data: Partial<Checkpoint> | string): void;
  getStatus(): LoopStatus;
}

const DEFAULT_INTERVAL = 5_000;
interface LoopContext { status: AgentStatus; intervalId: NodeJS.Timeout | null; runningTasks: Set<string> }
let context: LoopContext = { status: "idle", intervalId: null, runningTasks: new Set() };

function getInterval(): number {
  const value = Number.parseInt(process.env.FUSE_AGENT_INTERVAL ?? String(DEFAULT_INTERVAL), 10);
  return Number.isFinite(value) && value >= 100 ? value : DEFAULT_INTERVAL;
}

function createLoop(): AgentLoopInterface {
  async function runOnce(): Promise<AgentRunResult> {
    if (isTaskCancelled("agent-loop-main")) return { status: "idle" };
    if (context.status === "running") return { status: "running" };
    context.status = "running";
    try {
      const checkpoint = readCheckpoint("agent-loop-main");
      saveCheckpoint("agent-loop-main", {
        status: "completed",
        data: { iteration: Number(checkpoint?.data?.iteration ?? 0) + 1, completedAt: new Date().toISOString() }
      });
      context.status = "completed";
      return { status: "completed" };
    } catch (error) {
      context.status = "failed";
      logger.error("Agent loop iteration failed", { message: error instanceof Error ? error.message : "Unknown error" });
      return { status: "failed" };
    }
  }

  function start(): void {
    if (context.intervalId) return;
    context.status = "idle";
    context.intervalId = setInterval(() => { void runOnce(); }, getInterval());
    logger.info("Agent loop started");
  }

  function stop(): void {
    if (context.intervalId) clearInterval(context.intervalId);
    context.intervalId = null;
    if (context.status === "running") context.status = "idle";
    logger.info("Agent loop stopped");
  }

  function cancel(taskId: string): void {
    persistCancellation(taskId);
    context.runningTasks.delete(taskId);
    if (context.status === "running") context.status = "idle";
  }

  function resume(taskId: string): void {
    const result = clearCancellation(taskId);
    if (result.resumed) context.runningTasks.add(taskId);
  }

  return {
    runOnce,
    start,
    stop,
    cancel,
    resume,
    getCheckpoint: readCheckpoint,
    setCheckpoint(taskId, data) { saveCheckpoint(taskId, data); },
    getStatus() {
      const runningTasks = [...context.runningTasks];
      return { isRunning: context.intervalId !== null, activeTaskCount: runningTasks.length, runningTasks };
    }
  };
}

const agentLoop = createLoop();
export default agentLoop;
export const runOnce = () => agentLoop.runOnce();
export const startLoop = () => agentLoop.start();
export const stopLoop = () => agentLoop.stop();
export const getStatus = () => agentLoop.getStatus();
export { cancelTask, isTaskCancelled, resumeTask } from "./cancel";
export { getCheckpoint, setCheckpoint, listCheckpoints } from "./checkpoint";
