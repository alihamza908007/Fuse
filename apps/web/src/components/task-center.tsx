"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

type TaskStatus = "PENDING" | "RUNNING" | "PAUSED" | "COMPLETED" | "FAILED" | "CANCELLED";
type TaskSummary = { id: string; title: string; instruction: string; status: TaskStatus; priority: number; createdAt: string; conversation?: { id: string; title: string } | null; completedSteps: number; totalSteps: number };
type TaskDetail = TaskSummary & {
  result: string | null;
  error: string | null;
  steps: Array<{ id: string; ordinal: number; title: string; instruction: string; status: string; output: string | null; error: string | null }>;
  logs: Array<{ id: string; sequence: number; type: string; level: string; message: string; createdAt: string }>;
  artifacts: Array<{ id: string; relativePath: string; mimeType: string; size: number; sha256: string; createdAt: string }>;
  approvals: Array<{ id: string; payload: { requestedPaths?: string[] }; expiresAt: string | null }>;
};
type ApprovalSummary = { id: string; taskId: string | null; payload: { requestedPaths?: string[] }; task?: { title: string } | null };
type RetentionPreview = { count: number; bytes: number; items: Array<{ id: string; taskId: string; relativePath: string; size: number }> };
const statuses: TaskStatus[] = ["PENDING", "RUNNING", "PAUSED", "COMPLETED", "FAILED", "CANCELLED"];

const dateLabel = (value: string) => new Date(value).toLocaleString();
const bytesLabel = (value: number) => value < 1024 ? `${value} B` : value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / (1024 * 1024)).toFixed(1)} MB`;

export default function TaskCenter() {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [approvals, setApprovals] = useState<ApprovalSummary[]>([]);
  const [preview, setPreview] = useState<RetentionPreview | null>(null);
  const [filter, setFilter] = useState<TaskStatus | "ALL">("ALL");
  const [instruction, setInstruction] = useState("");
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshTasks = useCallback(async () => {
    const query = filter === "ALL" ? "" : `?status=${filter}`;
    const [taskResponse, approvalResponse] = await Promise.all([
      fetch(`/api/v1/tasks${query}`, { cache: "no-store" }),
      fetch("/api/v1/approvals?status=PENDING", { cache: "no-store" })
    ]);
    const taskBody = await taskResponse.json();
    const approvalBody = await approvalResponse.json();
    if (!taskResponse.ok) throw new Error(taskBody.error?.message ?? "Could not load tasks.");
    setTasks(taskBody.items ?? []);
    setApprovals(approvalBody.items ?? []);
  }, [filter]);

  const refreshDetail = useCallback(async (id: string) => {
    if (!id) return;
    const response = await fetch(`/api/v1/tasks/${id}`, { cache: "no-store" });
    const body = await response.json();
    if (response.ok) setDetail(body);
  }, []);

  useEffect(() => {
    void refreshTasks().catch((cause) => setError(cause instanceof Error ? cause.message : "Could not load tasks."));
  }, [refreshTasks]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    void refreshDetail(selectedId);
    if (detail && ["COMPLETED", "FAILED", "CANCELLED"].includes(detail.status)) return;
    const timer = setInterval(() => {
      void refreshDetail(selectedId);
      void refreshTasks().catch(() => undefined);
    }, 2_000);
    return () => clearInterval(timer);
  }, [selectedId, detail?.status, refreshDetail, refreshTasks]);

  async function createTask(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/v1/tasks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...(title.trim() ? { title } : {}), instruction, priority })
      });
      const body = await response.json();
      if (!response.ok && response.status !== 503) throw new Error(body.error?.message ?? "Could not create task.");
      setInstruction(""); setTitle("");
      if (body.task?.id) setSelectedId(body.task.id);
      setNotice(response.status === 503 ? "Task saved. The worker will queue it automatically." : "Task created.");
      await refreshTasks();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create task."); }
    finally { setBusy(false); }
  }

  async function taskAction(action: "pause" | "resume" | "cancel" | "retry") {
    if (!selectedId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/v1/tasks/${selectedId}/${action}`, { method: "POST" });
      const body = await response.json();
      if (!response.ok && response.status !== 503) throw new Error(body.error?.message ?? `Could not ${action} task.`);
      setNotice(response.status === 503 ? "Action saved. The worker will retry automatically." : `Task ${action} requested.`);
      await refreshDetail(selectedId); await refreshTasks();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Task action failed."); }
    finally { setBusy(false); }
  }

  async function decideApproval(id: string, decision: "approve" | "reject") {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/v1/approvals/${id}/${decision}`, { method: "POST" });
      const body = await response.json();
      if (!response.ok && response.status !== 503) throw new Error(body.error?.message ?? "Could not update approval.");
      await refreshTasks();
      if (selectedId) await refreshDetail(selectedId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Approval failed."); }
    finally { setBusy(false); }
  }

  async function previewRetention() {
    const response = await fetch("/api/v1/artifacts/retention", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) { setError(body.error?.message ?? "Could not prepare cleanup preview."); return; }
    setPreview(body);
  }

  async function confirmCleanup() {
    if (!preview || !window.confirm(`Delete ${preview.count} expired artifacts (${bytesLabel(preview.bytes)})?`)) return;
    const response = await fetch("/api/v1/artifacts/retention", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirm: true }) });
    const body = await response.json();
    if (!response.ok) { setError(body.error?.message ?? "Artifact cleanup failed."); return; }
    setNotice(`Removed ${body.count} expired artifact${body.count === 1 ? "" : "s"}.`);
    setPreview(null);
    if (selectedId) await refreshDetail(selectedId);
  }

  const actionButtons = detail ? [
    ...(detail.status === "PENDING" || detail.status === "RUNNING" ? [{ action: "pause" as const, label: "Pause" }] : []),
    ...(detail.status === "PAUSED" ? [{ action: "resume" as const, label: "Resume" }] : []),
    ...(detail.status === "PENDING" || detail.status === "RUNNING" || detail.status === "PAUSED" ? [{ action: "cancel" as const, label: "Cancel" }] : []),
    ...(detail.status === "FAILED" || detail.status === "CANCELLED" ? [{ action: "retry" as const, label: "Retry" }] : [])
  ] : [];

  return <main className="memory-page task-center">
    <header className="memory-header"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div><a href="/">Chat</a><a href="/tasks">Tasks</a><a href="/memory">Memory</a><a href="/setup">Setup</a></div></header>
    <div className="memory-heading"><div><p className="setup-eyebrow">DURABLE WORK · APPROVALS · ARTIFACTS</p><h1>Task Center</h1><p>Create tasks from here or from a conversation, then follow each checkpoint.</p></div></div>
    {(error || notice) && <div className={error ? "memory-alert" : "memory-notice"} role={error ? "alert" : "status"}>{error || notice}</div>}
    <div className="task-layout">
      <section className="memory-panel task-create-panel">
        <div className="memory-panel-title"><h2>New task</h2></div>
        <form onSubmit={createTask} className="task-create-form">
          <input aria-label="Task title (optional)" placeholder="Title (optional)" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} />
          <textarea aria-label="Task instruction" placeholder="What should FUSE do?" value={instruction} onChange={(event) => setInstruction(event.target.value)} maxLength={20_000} required />
          <label className="task-priority">Priority <input type="number" min={-100} max={100} value={priority} onChange={(event) => setPriority(Number(event.target.value))} /></label>
          <button className="primary-button" disabled={busy || !instruction.trim()}>{busy ? "Working…" : "Create task"}</button>
        </form>
        <div className="task-filter-row"><h2>Tasks</h2><select aria-label="Filter tasks" value={filter} onChange={(event) => setFilter(event.target.value as TaskStatus | "ALL")}><option value="ALL">All statuses</option>{statuses.map((status) => <option value={status} key={status}>{status}</option>)}</select></div>
        <div className="task-list">{tasks.map((task) => <button className={`task-list-item ${selectedId === task.id ? "selected" : ""}`} key={task.id} onClick={() => setSelectedId(task.id)}>
          <span className={`task-status task-status-${task.status.toLowerCase()}`}>{task.status}</span><strong>{task.title}</strong>
          <small>{task.completedSteps} / {task.totalSteps} steps · {dateLabel(task.createdAt)}</small>
          {task.conversation && <small>↗ {task.conversation.title}</small>}
        </button>)}{!tasks.length && <p className="memory-empty">No tasks yet. Create one here or from a conversation.</p>}</div>
        <section className="task-global-approvals"><div className="memory-panel-title"><h2>Pending approvals</h2><span>{approvals.length}</span></div>
          {approvals.map((approval) => <article className="task-approval" key={approval.id}><strong>{approval.task?.title ?? "Artifact write"}</strong><small>{approval.payload.requestedPaths?.join(", ") ?? "Task workspace"}</small><div><button onClick={() => void decideApproval(approval.id, "approve")} disabled={busy}>Approve</button><button onClick={() => void decideApproval(approval.id, "reject")} disabled={busy}>Reject</button></div></article>)}
          {!approvals.length && <p className="memory-empty">No pending approvals.</p>}
        </section>
      </section>

      <section className="memory-panel task-detail-panel">
        {!detail ? <p className="memory-empty">Select a task to inspect its progress and artifacts.</p> : <>
          <div className="task-detail-heading"><div><span className={`task-status task-status-${detail.status.toLowerCase()}`}>{detail.status}</span><h2>{detail.title}</h2><p>{detail.instruction}</p></div><div className="task-action-row">{actionButtons.map(({ action, label }) => <button className="subtle-button" key={action} onClick={() => void taskAction(action)} disabled={busy}>{label}</button>)}</div></div>
          {detail.error && <p className="task-error">{detail.error}</p>}
          {detail.result && <article className="task-result"><h3>Result</h3><p>{detail.result}</p></article>}
          <section className="task-section"><div className="memory-panel-title"><h3>Steps</h3><span>{detail.completedSteps} / {detail.totalSteps}</span></div>
            {detail.steps.map((step) => <article className="task-step" key={step.id}><div><span className={`task-status task-status-${step.status.toLowerCase()}`}>{step.status.replaceAll("_", " ")}</span><strong>{step.ordinal}. {step.title}</strong></div><p>{step.instruction}</p>{step.output && <details><summary>Step output</summary><pre>{step.output}</pre></details>}{step.error && <p className="task-error">{step.error}</p>}</article>)}
            {!detail.steps.length && <p className="memory-empty">A plan will appear when the worker starts.</p>}
          </section>
          {detail.approvals.map((approval) => <section className="task-section task-approval-card" key={approval.id}><h3>Approval required</h3><p>{approval.payload.requestedPaths?.join(", ") ?? "Task workspace"}</p>{approval.expiresAt && <small>Expires {dateLabel(approval.expiresAt)}</small>}<div><button onClick={() => void decideApproval(approval.id, "approve")} disabled={busy}>Approve</button><button onClick={() => void decideApproval(approval.id, "reject")} disabled={busy}>Reject</button></div></section>)}
          <section className="task-section"><div className="memory-panel-title"><h3>Artifacts</h3><button className="subtle-button" onClick={() => void previewRetention()}>Preview expired cleanup</button></div>
            {detail.artifacts.map((artifact) => <article className="task-artifact" key={artifact.id}><div><a href={`/api/v1/tasks/${detail.id}/artifacts/${artifact.id}/download`}>{artifact.relativePath}</a><small>{bytesLabel(artifact.size)} · SHA-256 {artifact.sha256}</small></div></article>)}
            {!detail.artifacts.length && <p className="memory-empty">No artifacts yet.</p>}
          </section>
          <section className="task-section"><div className="memory-panel-title"><h3>Recent activity</h3><span>{detail.logs.length}</span></div>{detail.logs.slice(-30).map((log) => <article className="task-log" key={log.id}><time>{new Date(log.createdAt).toLocaleTimeString()}</time><span>{log.message}</span></article>)}{!detail.logs.length && <p className="memory-empty">Task events will appear here.</p>}</section>
        </>}
      </section>
    </div>
    {preview && <div className="task-modal-backdrop" role="presentation"><section className="task-modal" role="dialog" aria-modal="true" aria-labelledby="cleanup-title"><h2 id="cleanup-title">Expired artifacts</h2><p>{preview.count} files · {bytesLabel(preview.bytes)}</p><ul>{preview.items.slice(0, 10).map((item) => <li key={item.id}>{item.relativePath} · {bytesLabel(item.size)}</li>)}</ul>{preview.items.length > 10 && <small>and {preview.items.length - 10} more…</small>}<div><button className="subtle-button" onClick={() => setPreview(null)}>Keep files</button><button className="primary-button" onClick={() => void confirmCleanup()} disabled={!preview.count}>Delete expired</button></div></section></div>}
  </main>;
}
