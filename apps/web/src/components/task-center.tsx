"use client";

import { useCallback, useEffect, useState } from "react";

type TaskStatus = "PENDING" | "RUNNING" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";
type Task = {
  id: string;
  title: string | null;
  instruction: string;
  status: TaskStatus;
  priority: number;
  error: string | null;
  result: string | null;
  createdAt: string;
  workerId: string | null;
};
type Step = { id: string; ordinal: number; title: string; instruction: string; status: string; output: string | null; error: string | null };
type Checkpoint = { id: string; sequence: number; createdAt: string; state: unknown };
type Log = { id: string; sequence: number; level: string; type: string; message: string; createdAt: string };
type Artifact = { id: string; relativePath: string; size: number; sha256: string; mimeType: string; createdAt: string };
type Approval = { id: string; status: string; kind: string; createdAt: string; payload: unknown };
type Detail = { task: Task; steps: Step[]; checkpoints: Checkpoint[]; logs: Log[]; artifacts: Artifact[]; approvals: Approval[] };

const LANES: Array<{ label: string; status: TaskStatus | "ALL" }> = [
  { label: "All", status: "ALL" },
  { label: "Pending", status: "PENDING" },
  { label: "Running", status: "RUNNING" },
  { label: "Paused", status: "PAUSED" },
  { label: "Completed", status: "COMPLETED" },
  { label: "Failed", status: "FAILED" },
  { label: "Cancelled", status: "CANCELLED" }
];

const ACTIVE = new Set<TaskStatus>(["PENDING", "RUNNING", "PAUSED"]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function actionsFor(status: TaskStatus): string[] {
  switch (status) {
    case "PENDING":
    case "RUNNING":
      return ["pause", "cancel"];
    case "PAUSED":
      return ["resume", "cancel"];
    case "FAILED":
    case "CANCELLED":
      return ["retry"];
    default:
      return [];
  }
}

export default function TaskCenter() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [filter, setFilter] = useState<TaskStatus | "ALL">("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [instruction, setInstruction] = useState("");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(0);
  const [notice, setNotice] = useState("");
  const [setupRequired, setSetupRequired] = useState(false);
  const [creating, setCreating] = useState(false);
  const [retention, setRetention] = useState<{ count: number; bytes: number } | null>(null);

  const refreshTasks = useCallback(async () => {
    const response = await fetch("/api/v1/tasks", { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as { tasks: Task[] };
    setTasks(body.tasks);
    setSelectedId((current) => current ?? body.tasks[0]?.id ?? null);
  }, []);

  const refreshDetail = useCallback(async (taskId: string) => {
    const response = await fetch(`/api/v1/tasks/${taskId}`, { cache: "no-store" });
    if (!response.ok) return;
    setDetail((await response.json()) as Detail);
  }, []);

  const refreshRetention = useCallback(async () => {
    const response = await fetch("/api/v1/artifacts/retention", { cache: "no-store" });
    if (response.ok) setRetention((await response.json()) as { count: number; bytes: number });
  }, []);

  useEffect(() => {
    void refreshTasks();
    void refreshRetention();
    const timer = setInterval(() => void refreshTasks(), 3_000);
    return () => clearInterval(timer);
  }, [refreshTasks, refreshRetention]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void refreshDetail(selectedId);
    const timer = setInterval(() => {
      if (detail && !ACTIVE.has(detail.task.status)) return;
      void refreshDetail(selectedId);
    }, 2_000);
    return () => clearInterval(timer);
  }, [selectedId, detail, refreshDetail]);

  async function createTask(event: React.FormEvent) {
    event.preventDefault();
    const text = instruction.trim();
    if (!text || creating) return;
    setCreating(true);
    setNotice("");
    try {
      const response = await fetch("/api/v1/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instruction: text, ...(title.trim() ? { title: title.trim() } : {}), priority })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const code = body?.error?.code;
        if (response.status === 422 || response.status === 409) setSetupRequired(true);
        setNotice(body?.error?.message ?? "Could not create the task.");
        return;
      }
      setInstruction("");
      setTitle("");
      setPriority(0);
      setSelectedId(body.task.id);
      await refreshTasks();
    } finally {
      setCreating(false);
    }
  }

  async function runAction(taskId: string, action: string) {
    setNotice("");
    const response = await fetch(`/api/v1/tasks/${taskId}/${action}`, { method: "POST" });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setNotice(body?.error?.message ?? `Could not ${action} the task.`);
    }
    await refreshTasks();
    await refreshDetail(taskId);
  }

  async function decide(approvalId: string, decision: "approve" | "reject") {
    setNotice("");
    const response = await fetch(`/api/v1/approvals/${approvalId}/${decision}`, { method: "POST" });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setNotice(body?.error?.message ?? "Could not decide the approval.");
    }
    if (selectedId) await refreshDetail(selectedId);
  }

  async function cleanupArtifacts() {
    const response = await fetch("/api/v1/artifacts/retention", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirm: true })
    });
    if (!response.ok) {
      setNotice("Could not clean up artifacts.");
      return;
    }
    await refreshRetention();
    if (selectedId) await refreshDetail(selectedId);
  }

  const visible = tasks.filter((task) => filter === "ALL" || task.status === filter);

  return (
    <main className="task-page">
      <header className="memory-header">
        <a href="/" className="setup-brand"><span>F</span> FUSE</a>
        <div>
          <a href="/">Chat</a>
          <a href="/memory">Memory</a>
          <a href="/command-center">Command Center</a>
          <a href="/setup">Setup</a>
        </div>
      </header>

      <section className="task-content">
        <div className="memory-heading">
          <p className="setup-eyebrow">DURABLE WORK</p>
          <h1>Tasks</h1>
          <p>Give FUSE a job. It plans, runs step by step, survives restarts, and asks before writing files.</p>
        </div>

        {notice && <p className="setup-alert" role="alert">{notice}</p>}
        {setupRequired && (
          <p className="setup-alert">
            Tasks need a tool-capable primary model. <a href="/setup">Configure models in Setup</a>.
          </p>
        )}

        <form className="setup-card task-form" onSubmit={createTask}>
          <div className="setup-card-heading"><div><p className="setup-eyebrow">NEW TASK</p><h2>What should FUSE do?</h2></div></div>
          <textarea
            aria-label="Task instruction"
            placeholder="For example: research my notes on project X and write a summary to summary.md"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
            rows={3}
          />
          <div className="task-form-row">
            <input aria-label="Task title" placeholder="Optional title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
            <label className="task-priority">
              Priority
              <input type="number" min={-100} max={100} value={priority} onChange={(event) => setPriority(Number(event.target.value) || 0)} />
            </label>
            <button className="task-primary" type="submit" disabled={!instruction.trim() || creating}>
              {creating ? "Creating…" : "Create task"}
            </button>
          </div>
        </form>

        <div className="task-lanes" role="tablist" aria-label="Task filters">
          {LANES.map((lane) => (
            <button
              key={lane.status}
              role="tab"
              aria-selected={filter === lane.status}
              className={`task-lane ${filter === lane.status ? "active" : ""}`}
              onClick={() => setFilter(lane.status)}
            >
              {lane.label}
              <span>{lane.status === "ALL" ? tasks.length : tasks.filter((task) => task.status === lane.status).length}</span>
            </button>
          ))}
        </div>

        <div className="task-layout">
          <section className="task-list" aria-label="Tasks">
            {visible.length === 0 && <p className="setup-empty">No tasks here yet. Create one above.</p>}
            {visible.map((task) => (
              <button
                key={task.id}
                className={`task-card ${task.id === selectedId ? "selected" : ""}`}
                onClick={() => setSelectedId(task.id)}
              >
                <div className="task-card-top">
                  <span className={`task-status status-${task.status.toLowerCase()}`}>{task.status}</span>
                  <time>{new Date(task.createdAt).toLocaleString()}</time>
                </div>
                <strong>{task.title || task.instruction.slice(0, 90)}</strong>
                {task.error && <span className="task-card-error">{task.error}</span>}
              </button>
            ))}
          </section>

          <section className="task-detail" aria-label="Task detail">
            {!detail && <p className="setup-empty">Select a task to inspect it.</p>}
            {detail && (
              <>
                <div className="task-detail-head">
                  <div>
                    <span className={`task-status status-${detail.task.status.toLowerCase()}`}>{detail.task.status}</span>
                    <h2>{detail.task.title || "Untitled task"}</h2>
                  </div>
                  <div className="task-actions">
                    {actionsFor(detail.task.status).map((action) => (
                      <button key={action} className="subtle-button" onClick={() => void runAction(detail.task.id, action)}>
                        {action[0]!.toUpperCase() + action.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="task-instruction">{detail.task.instruction}</p>
                {detail.task.error && (
                  <div className="setup-alert task-error">
                    <span>{detail.task.error}</span>
                    {detail.task.status === "FAILED" && (
                      <button className="subtle-button" onClick={() => void runAction(detail.task.id, "retry")}>Retry</button>
                    )}
                  </div>
                )}

                {detail.approvals.some((approval) => approval.status === "PENDING") && (
                  <div className="setup-card task-approval">
                    <p className="setup-eyebrow">APPROVAL REQUIRED</p>
                    <h3>Allow artifact writes?</h3>
                    <p>This task wants to write files inside its sandbox. Approving grants a 24-hour window; an expired grant is never reused.</p>
                    {detail.approvals
                      .filter((approval) => approval.status === "PENDING")
                      .map((approval) => (
                        <div className="task-approval-row" key={approval.id}>
                          <code>{JSON.stringify(approval.payload)}</code>
                          <div>
                            <button className="task-primary" onClick={() => void decide(approval.id, "approve")}>Approve</button>
                            <button className="subtle-button" onClick={() => void decide(approval.id, "reject")}>Reject</button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}

                <div className="task-section">
                  <h3>Steps</h3>
                  {detail.steps.length === 0 && <p className="setup-empty">The plan appears once the worker starts.</p>}
                  {detail.steps.map((step) => (
                    <article className="task-step" key={step.id}>
                      <div className="task-step-head">
                        <span>{step.ordinal}. {step.title}</span>
                        <span className={`task-status status-${step.status.toLowerCase()}`}>{step.status}</span>
                      </div>
                      <p>{step.instruction}</p>
                      {step.output && <pre>{step.output}</pre>}
                      {step.error && <p className="task-card-error">{step.error}</p>}
                    </article>
                  ))}
                </div>

                <div className="task-section">
                  <h3>Artifacts</h3>
                  {detail.artifacts.length === 0 && <p className="setup-empty">No artifacts yet.</p>}
                  {detail.artifacts.map((artifact) => (
                    <div className="task-artifact" key={artifact.id}>
                      <div>
                        <strong>{artifact.relativePath}</strong>
                        <span>{formatBytes(artifact.size)} · sha256 {artifact.sha256.slice(0, 12)}…</span>
                      </div>
                      <a className="subtle-button" href={`/api/v1/tasks/${detail.task.id}/artifacts/${artifact.id}/download`}>Download</a>
                    </div>
                  ))}
                </div>

                <div className="task-section">
                  <h3>Checkpoints</h3>
                  {detail.checkpoints.length === 0 && <p className="setup-empty">No checkpoints yet.</p>}
                  <ol className="task-timeline">
                    {detail.checkpoints.map((checkpoint) => (
                      <li key={checkpoint.id}>
                        <span>#{checkpoint.sequence}</span> {new Date(checkpoint.createdAt).toLocaleTimeString()}
                        <code>{JSON.stringify(checkpoint.state).slice(0, 120)}</code>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="task-section">
                  <h3>Logs</h3>
                  {detail.logs.length === 0 && <p className="setup-empty">No logs yet.</p>}
                  <div className="task-logs">
                    {detail.logs.slice(-50).map((log) => (
                      <div className={`task-log level-${log.level}`} key={log.id}>
                        <time>{new Date(log.createdAt).toLocaleTimeString()}</time>
                        <span>{log.type}</span>
                        <p>{log.message}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </section>
        </div>

        <section className="setup-card task-retention">
          <div className="setup-card-heading">
            <div><p className="setup-eyebrow">RETENTION</p><h2>Expired artifacts</h2></div>
            <button className="subtle-button" onClick={() => void cleanupArtifacts()}>Clean up expired</button>
          </div>
          <p className="setup-empty">
            {retention ? `${retention.count} expired artifact${retention.count === 1 ? "" : "s"} · ${formatBytes(retention.bytes)}` : "Checking retention…"}
          </p>
        </section>
      </section>
    </main>
  );
}
