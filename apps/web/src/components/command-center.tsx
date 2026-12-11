"use client";

import { useEffect, useState } from "react";

type Status = {
  ollamaReachable: boolean; models: Array<{ name: string }>; missingRoles: string[];
  memoryReady: boolean; workspaceReady: boolean; workerOnline: boolean; databaseReady: boolean;
  memoryFileCount: number; recentAudit: Array<{ id: string; action: string; targetType: string; createdAt: string }>;
};

type AutomationSummary = { schedules: number; activeReminders: number; unreadNotifications: number };

export default function CommandCenter() {
  const [status, setStatus] = useState<Status | null>(null);
  const [automation, setAutomation] = useState<AutomationSummary | null>(null);
  const [error, setError] = useState("");
  async function refresh() {
    try {
      const response = await fetch("/api/v1/status", { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Status unavailable.");
      setStatus(body); setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Status unavailable."); }
    try {
      const [schedules, reminders, notifications] = await Promise.all([
        fetch("/api/v1/proactivity/schedules", { cache: "no-store" }),
        fetch("/api/v1/proactivity/reminders", { cache: "no-store" }),
        fetch("/api/v1/proactivity/notifications", { cache: "no-store" })
      ]);
      if (!schedules.ok || !reminders.ok || !notifications.ok) return;
      const [scheduleRows, reminderRows, notificationRows] = await Promise.all([
        schedules.json(), reminders.json(), notifications.json()
      ]);
      setAutomation({
        schedules: scheduleRows.length,
        activeReminders: reminderRows.filter((row: { status: string }) => row.status === "ACTIVE").length,
        unreadNotifications: notificationRows.filter((row: { read: boolean }) => !row.read).length
      });
    } catch { setAutomation(null); }
  }
  useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 10_000); return () => clearInterval(timer); }, []);

  const items = status ? [
    ["Database", status.databaseReady], ["Ollama", status.ollamaReachable], ["Worker", status.workerOnline],
    ["Memory directory", status.memoryReady], ["Workspace", status.workspaceReady]
  ] as const : [];
  return <main className="command-page">
    <header className="memory-header"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div><a href="/">Chat</a><a href="/tasks">Tasks</a><a href="/memory">Memory</a><a href="/setup">Setup</a></div></header>
    <section className="command-content"><p className="setup-eyebrow">SYSTEM OVERVIEW</p><h1>Command Center</h1><p className="command-intro">Live local service status and recent FUSE activity.</p>
      {error && <p className="setup-alert" role="alert">{error}</p>}
      {!status && !error && <p className="setup-status" role="status">Loading system status…</p>}
      {status && <><div className="command-grid">{items.map(([label, ready]) => <article className="command-card" key={label}><span className={`readiness-dot ${ready ? "ready" : "missing"}`} /><h2>{label}</h2><p>{ready ? "Ready" : "Needs attention"}</p></article>)}<article className="command-card"><span className="readiness-dot ready" /><h2>Installed models</h2><p>{status.models.length} discovered</p></article><article className="command-card"><span className="readiness-dot ready" /><h2>Memory files</h2><p>{status.memoryFileCount} in memory directory</p></article></div>
      {status.missingRoles.length > 0 && <p className="setup-alert">Model roles awaiting assignment: {status.missingRoles.join(", ")}. <a href="/setup">Configure models</a></p>}
      {automation && <section className="setup-card command-audit"><div className="setup-card-heading"><div><p className="setup-eyebrow">AUTOMATION</p><h2>Proactivity</h2></div><a href="/automation">Open Automation Center</a></div><div className="audit-row"><span>{automation.schedules} schedules</span><span>{automation.activeReminders} active reminders</span><span>{automation.unreadNotifications} unread notifications</span></div></section>}
      <section className="setup-card command-audit"><div className="setup-card-heading"><div><p className="setup-eyebrow">AUDIT</p><h2>Recent activity</h2></div><button className="subtle-button" onClick={() => void refresh()}>Refresh</button></div>{status.recentAudit.length ? status.recentAudit.map((event) => <div className="audit-row" key={event.id}><span>{event.action.replaceAll("_", " ")}</span><span>{event.targetType}</span><time>{new Date(event.createdAt).toLocaleString()}</time></div>) : <p className="setup-empty">No audit events yet.</p>}</section></>}
    </section>
  </main>;
}
