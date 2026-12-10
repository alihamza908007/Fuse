"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

type MemoryFile = { path: string; size: number; mtimeMs: number };
type Citation = { path: string; startLine: number; endLine: number; headingPath: string[]; content: string; score: number };
type Proposal = { id: string; operation: string; targetPath: string; rationale: string; confidence: number; proposedContent: string | null; status: string; dreamRunId?: string | null };
type Version = { id: string; version: number; reason: string | null; createdAt: string };
type Conflict = { id: string; topic: string; paths: string[]; statements: unknown; createdAt: string };
type DreamRun = { id: string; status: string; trigger: string; windowStart: string; windowEnd: string; summary: string | null; statistics: unknown; error: string | null; createdAt: string; completedAt: string | null; proposalCount?: number; conflictCount?: number; versionCount?: number; rollbackStatus?: string | null };
type RollbackItem = { proposalId: string; operation: string; targetPath: string; outcome: string; reason?: string };
type RollbackManifest = { status: string; createdAt: string; summary: { restored: number; removed: number; skipped: number; failed: number }; items: RollbackItem[] };
type DreamRunDetail = DreamRun & { proposals: Proposal[]; conflicts: Conflict[]; versions: (Version & { relativePath: string })[]; rollbackManifest?: RollbackManifest | null };
type DreamSchedule = { enabled: boolean; intervalHours: number; lookbackDays: number; batchLimit: number };
type ScheduledRun = { id: string; status: string; summary: string | null; error: string | null; createdAt: string; completedAt: string | null } | null;
type ActiveRun = { id: string; status: string; trigger: string; createdAt: string } | null;

export default function MemoryWorkspace() {
  const [files, setFiles] = useState<MemoryFile[]>([]);
  const [selectedPath, setSelectedPath] = useState("");
  const [content, setContent] = useState("");
  const [versions, setVersions] = useState<Version[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [dreamRuns, setDreamRuns] = useState<DreamRun[]>([]);
  const [selectedDream, setSelectedDream] = useState<DreamRunDetail | null>(null);
  const [schedule, setSchedule] = useState<DreamSchedule | null>(null);
  const [latestScheduled, setLatestScheduled] = useState<ScheduledRun>(null);
  const [activeRun, setActiveRun] = useState<ActiveRun>(null);
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Citation[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [treeResponse, proposalResponse, conflictResponse, dreamResponse, scheduleResponse] = await Promise.all([
        fetch("/api/v1/memory/tree", { cache: "no-store" }),
        fetch("/api/v1/memory/proposals", { cache: "no-store" }),
        fetch("/api/v1/memory/conflicts", { cache: "no-store" }),
        fetch("/api/v1/memory/dream?limit=20", { cache: "no-store" }),
        fetch("/api/v1/memory/dream/schedule", { cache: "no-store" })
      ]);
      if (!treeResponse.ok) throw new Error("Initialize the memory directory from Setup before opening Memory.");
      const [tree, pending, openConflicts, runs, scheduleBody] = await Promise.all([treeResponse.json(), proposalResponse.json(), conflictResponse.json(), dreamResponse.ok ? dreamResponse.json() : [], scheduleResponse.ok ? scheduleResponse.json() : null]);
      setFiles(tree); setProposals(pending); setConflicts(openConflicts); setDreamRuns(runs);
      if (scheduleBody?.schedule) { setSchedule(scheduleBody.schedule); setLatestScheduled(scheduleBody.latestScheduledRun ?? null); setActiveRun(scheduleBody.activeRun ?? null); }
      if (!selectedPath && tree.length) setSelectedPath(tree[0].path);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load memory."); }
  }, [selectedPath]);

  const loadFile = useCallback(async (filePath: string) => {
    if (!filePath) return;
    setSelectedPath(filePath);
    try {
      const [fileResponse, versionsResponse] = await Promise.all([
        fetch(`/api/v1/memory/file?path=${encodeURIComponent(filePath)}`, { cache: "no-store" }),
        fetch(`/api/v1/memory/versions?path=${encodeURIComponent(filePath)}`, { cache: "no-store" })
      ]);
      const file = await fileResponse.json();
      if (!fileResponse.ok) throw new Error(file.error?.message ?? "Could not open this memory file.");
      setContent(file.content);
      setVersions(versionsResponse.ok ? await versionsResponse.json() : []);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not open this memory file."); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { if (selectedPath) void loadFile(selectedPath); }, [selectedPath, loadFile]);

  async function saveFile() {
    if (!selectedPath) return;
    setBusy(true); setNotice(""); setError("");
    try {
      const response = await fetch("/api/v1/memory/file", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: selectedPath, content, reason: "edited in Memory Explorer" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Could not save memory file.");
      setNotice(body.version ? `Saved. Previous content is version ${body.version}.` : "Saved.");
      await refresh(); await loadFile(selectedPath);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save memory file."); }
    finally { setBusy(false); }
  }

  async function searchMemory(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch("/api/v1/memory/search", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query, limit: 12, tokenBudget: 2_000 }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Memory search failed.");
      setResults(body); setNotice(`${body.length} citation${body.length === 1 ? "" : "s"} found.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Memory search failed."); }
    finally { setBusy(false); }
  }

  async function reindex() {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/v1/memory/reindex", { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Memory reindex failed.");
      setNotice(`Index complete: ${body.indexed} indexed, ${body.skipped} unchanged, ${body.errors.length} issue(s).`);
      if (body.errors.length) setError(body.errors.map((item: { path: string; message: string }) => `${item.path}: ${item.message}`).join("\n"));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Memory reindex failed."); }
    finally { setBusy(false); }
  }

  async function reviewProposal(id: string, action: "approve" | "reject") {
    const response = await fetch(`/api/v1/memory/proposals/${id}/review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
    const body = await response.json();
    if (!response.ok) { setError(body.error?.message ?? "Proposal review failed."); return; }
    setNotice(`Proposal ${action === "approve" ? "approved" : "rejected"}.`);
    await refresh();
    if (selectedDream) await openDream(selectedDream.id);
  }

  async function openDream(id: string) {
    try {
      const response = await fetch(`/api/v1/memory/dream/${encodeURIComponent(id)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Could not load this dream run.");
      setSelectedDream(body.run);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not load this dream run."); }
  }

  async function rollbackDream(id: string) {
    if (!window.confirm("Roll back this dream run? Approved changes are restored where safe and recorded as new versions.")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`/api/v1/memory/dream/${encodeURIComponent(id)}/rollback`, { method: "POST" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Could not roll back this dream run.");
      const summary = body.manifest?.summary;
      setNotice(body.alreadyRolledBack
        ? "This run was already rolled back; no further changes were made."
        : `Rollback ${String(body.manifest?.status ?? "").toLowerCase()}: ${summary?.restored ?? 0} restored, ${summary?.removed ?? 0} removed, ${summary?.skipped ?? 0} skipped, ${summary?.failed ?? 0} failed.`);
      await refresh(); await openDream(id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not roll back this dream run."); }
    finally { setBusy(false); }
  }

  async function saveSchedule() {
    if (!schedule) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/v1/memory/dream/schedule", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(schedule) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Could not save the dream schedule.");
      setSchedule(body.schedule);
      setNotice(body.schedule.enabled ? "Scheduled dreaming enabled. Manual runs remain available." : "Scheduled dreaming disabled. Manual runs remain available.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save the dream schedule."); }
    finally { setBusy(false); }
  }

  async function startDream() {
    setBusy(true); setError(""); setNotice("");
    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - 7 * 24 * 60 * 60 * 1000);
    try {
      const response = await fetch("/api/v1/memory/dream", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ windowStart: windowStart.toISOString(), windowEnd: windowEnd.toISOString() }) });
      const body = await response.json();
      if (!response.ok && !body.run) throw new Error(body.error?.message ?? "Could not start a dream run.");
      setNotice(body.run?.status === "FAILED" ? "Dream run failed. Inspect its recorded details below." : "Dream run recorded. Review its proposals before approval.");
      await refresh();
      if (body.run?.id) await openDream(body.run.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start a dream run."); }
    finally { setBusy(false); }
  }

  async function restoreVersion(versionId: string) {
    if (!selectedPath) return;
    const response = await fetch("/api/v1/memory/versions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: selectedPath, versionId }) });
    const body = await response.json();
    if (!response.ok) { setError(body.error?.message ?? "Could not restore version."); return; }
    setNotice("Version restored and the previous file was retained.");
    await loadFile(selectedPath); await refresh();
  }

  async function resolveConflict(id: string) {
    const response = await fetch(`/api/v1/memory/conflicts/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ resolution: resolutions[id] ?? "" }) });
    const body = await response.json();
    if (!response.ok) { setError(body.error?.message ?? "Could not resolve conflict."); return; }
    setResolutions((current) => ({ ...current, [id]: "" }));
    setNotice("Conflict resolution recorded.");
    await refresh();
  }

  return (
    <main className="memory-page">
      <header className="memory-header"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div><a href="/">Workspace</a><a href="/tasks">Tasks</a><a href="/setup">Setup</a></div></header>
      <div className="memory-heading"><div><p className="setup-eyebrow">CANONICAL MARKDOWN · LOCAL INDEX</p><h1>Memory</h1><p>Files remain readable on disk. Search results include the source file and line range.</p></div><div className="memory-actions"><button className="subtle-button" onClick={() => void startDream()} disabled={busy}>Dream over last 7 days</button><button className="primary-button" onClick={() => void reindex()} disabled={busy}>Reindex memory</button></div></div>
      {(error || notice) && <div className={error ? "memory-alert" : "memory-notice"} role={error ? "alert" : "status"}>{error || notice}</div>}
      <div className="memory-grid">
        <aside className="memory-panel memory-tree"><h2>Files <span>{files.length}</span></h2>{files.map((file) => <button key={file.path} className={selectedPath === file.path ? "active" : ""} onClick={() => void loadFile(file.path)}>{file.path}</button>)}</aside>
        <section className="memory-panel memory-editor"><div className="memory-panel-title"><h2>{selectedPath || "Select a memory file"}</h2><button className="subtle-button" onClick={() => void saveFile()} disabled={busy || !selectedPath}>Save changes</button></div><textarea aria-label="Memory Markdown content" value={content} onChange={(event) => setContent(event.target.value)} spellCheck={false} /><div className="memory-versions"><h3>Versions</h3>{versions.map((version) => <div key={version.id}><span>v{version.version} · {new Date(version.createdAt).toLocaleString()}</span><button onClick={() => void restoreVersion(version.id)}>Restore</button></div>)}{!versions.length && <p>No previous versions yet.</p>}</div></section>
      </div>
      <div className="memory-lower-grid">
        <section className="memory-panel"><div className="memory-panel-title"><h2>Dream runs</h2><span>{dreamRuns.length} recent</span></div>{dreamRuns.map((run) => <button className={`dream-run-row${selectedDream?.id === run.id ? " active" : ""}`} key={run.id} onClick={() => void openDream(run.id)}><strong>{run.status} · {new Date(run.createdAt).toLocaleString()}</strong><small>{new Date(run.windowStart).toLocaleDateString()} – {new Date(run.windowEnd).toLocaleDateString()}</small><small>{run.proposalCount ?? 0} proposals · {run.conflictCount ?? 0} conflicts · {run.versionCount ?? 0} versions{run.rollbackStatus ? ` · rolled back ${run.rollbackStatus}` : ""}</small></button>)}{!dreamRuns.length && <p className="memory-empty">No dream runs yet. Start a manual run to propose evidence-backed changes.</p>}{selectedDream && <div className="dream-detail"><h3>Run details</h3><p><strong>{selectedDream.trigger}</strong> · {selectedDream.status}</p><p>Window: {new Date(selectedDream.windowStart).toLocaleString()} – {new Date(selectedDream.windowEnd).toLocaleString()}</p>{selectedDream.summary && <p>{selectedDream.summary}</p>}{selectedDream.error && <p className="dream-error">{selectedDream.error}</p>}<pre>{JSON.stringify(selectedDream.statistics ?? {}, null, 2)}</pre><h3>Generated proposals · {selectedDream.proposals.length}</h3>{selectedDream.proposals.map((proposal) => <article className="proposal-row" key={proposal.id}><strong>{proposal.operation} · {proposal.targetPath}</strong><p>{proposal.rationale}</p>{proposal.proposedContent && <pre>{proposal.proposedContent}</pre>}{proposal.status === "PENDING" ? <div><button onClick={() => void reviewProposal(proposal.id, "approve")}>Approve</button><button onClick={() => void reviewProposal(proposal.id, "reject")}>Reject</button></div> : <small>{proposal.status}{proposal.dreamRunId ? ` · run ${proposal.dreamRunId}` : ""}</small>}</article>)}<h3>Conflicts · {selectedDream.conflicts.length}</h3>{selectedDream.conflicts.map((conflict) => <article className="dream-list-item" key={conflict.id}><strong>{conflict.topic}</strong><p>{conflict.paths.join(", ")}</p><pre>{JSON.stringify(conflict.statements, null, 2)}</pre></article>)}<h3>Version snapshots · {selectedDream.versions.length}</h3>{selectedDream.versions.map((version) => <button className="dream-version" key={version.id} onClick={() => void loadFile(version.relativePath)}>{version.relativePath} · v{version.version} · {new Date(version.createdAt).toLocaleString()}</button>)}<h3>Rollback</h3>{selectedDream.rollbackManifest ? <div className="dream-rollback"><p><strong>{selectedDream.rollbackManifest.status}</strong> · {new Date(selectedDream.rollbackManifest.createdAt).toLocaleString()}</p><p>{selectedDream.rollbackManifest.summary.restored} restored · {selectedDream.rollbackManifest.summary.removed} removed · {selectedDream.rollbackManifest.summary.skipped} skipped · {selectedDream.rollbackManifest.summary.failed} failed</p>{selectedDream.rollbackManifest.items.map((item) => <article className="dream-list-item" key={`${item.proposalId}-${item.outcome}`}><strong>{item.outcome} · {item.operation} · {item.targetPath}</strong>{item.reason && <p>{item.reason}</p>}</article>)}</div> : selectedDream.proposals.some((proposal) => proposal.status === "PENDING") ? <p>Review the run's pending proposals before rolling back.</p> : (selectedDream.status === "COMPLETED" || selectedDream.status === "FAILED") ? <button className="subtle-button" onClick={() => void rollbackDream(selectedDream.id)} disabled={busy}>Roll back this run</button> : <p>Rollback is available after the run finishes.</p>}</div>}<div className="dream-schedule"><h3>Scheduled dreaming</h3>{schedule ? <><label><input type="checkbox" checked={schedule.enabled} onChange={(event) => setSchedule({ ...schedule, enabled: event.target.checked })} /> Enable scheduled runs</label><label>Every <input type="number" min={1} max={720} value={schedule.intervalHours} onChange={(event) => setSchedule({ ...schedule, intervalHours: Number(event.target.value) })} /> hours</label><label>Look back <input type="number" min={1} max={31} value={schedule.lookbackDays} onChange={(event) => setSchedule({ ...schedule, lookbackDays: Number(event.target.value) })} /> days</label><label>Recovery batch <input type="number" min={1} max={20} value={schedule.batchLimit} onChange={(event) => setSchedule({ ...schedule, batchLimit: Number(event.target.value) })} /></label><button className="subtle-button" onClick={() => void saveSchedule()} disabled={busy}>Save schedule</button><p>{latestScheduled ? `Latest scheduled run: ${latestScheduled.status} · ${new Date(latestScheduled.createdAt).toLocaleString()}${latestScheduled.error ? ` · ${latestScheduled.error}` : ""}` : "No scheduled runs yet."}{activeRun ? ` · Active run: ${activeRun.status}` : ""}</p></> : <p>Loading schedule…</p>}</div></section>
        <section className="memory-panel"><div className="memory-panel-title"><h2>Search memory</h2></div><form className="memory-search-form" onSubmit={searchMemory}><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search indexed Markdown…" aria-label="Search indexed memory"/><button className="subtle-button" type="submit" disabled={busy || !query.trim()}>Search</button></form><div className="citation-list">{results.map((item, index) => <article key={`${item.path}:${item.startLine}:${index}`}><button onClick={() => void loadFile(item.path)}>{item.path} · lines {item.startLine}–{item.endLine}</button><p>{item.content}</p></article>)}{!results.length && <p className="memory-empty">Search returns citations after an embedding model is assigned and the index is built.</p>}</div></section>
        <section className="memory-panel"><div className="memory-panel-title"><h2>Pending proposals</h2><span>{proposals.length}</span></div>{proposals.map((proposal) => <article className="proposal-row" key={proposal.id}><strong>{proposal.operation} · {proposal.targetPath}</strong><p>{proposal.rationale}</p><small>{Math.round(proposal.confidence * 100)}% confidence</small><div><button onClick={() => void reviewProposal(proposal.id, "approve")}>Approve</button><button onClick={() => void reviewProposal(proposal.id, "reject")}>Reject</button></div></article>)}{!proposals.length && <p className="memory-empty">There are no pending memory proposals.</p>}<div className="conflict-list"><h3>Open conflicts · {conflicts.length}</h3>{conflicts.map((conflict) => <article key={conflict.id}><strong>{conflict.topic}</strong><p>{conflict.paths.join(", ")}</p><input aria-label={`Resolution for ${conflict.topic}`} value={resolutions[conflict.id] ?? ""} onChange={(event) => setResolutions((current) => ({ ...current, [conflict.id]: event.target.value }))} placeholder="Record how this conflict was resolved"/><button onClick={() => void resolveConflict(conflict.id)} disabled={!resolutions[conflict.id]?.trim()}>Resolve</button></article>)}</div>{!conflicts.length && <p className="memory-empty">No unresolved conflicts.</p>}</section>
      </div>
    </main>
  );
}
