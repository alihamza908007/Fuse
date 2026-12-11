"use client";

import { useEffect, useState } from "react";

type ScheduleRow = { id: string; name: string; cron: string; enabled: boolean };
type ReminderRow = { id: string; kind: string; title: string; message: string | null; status: string };
type StandingInstructions = { content: string | null };
type SystemEventRow = { id: string; sourceType: string; sourceId: string; status: string };
type NotificationRow = { id: string; dedupeKey: string; severity: string; title: string };
type RuleRow = { id: string; name: string; action: string; priority: number };
type FindingRow = { id: string; condition: string; sourceType: string; sourceId: string; message: string; state: string };
type QuietHours = { enabled: boolean; start: string; end: string };

export default function AutomationCenter() {
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [standing, setStanding] = useState<StandingInstructions>({ content: null });
  const [draft, setDraft] = useState("");
  const [events, setEvents] = useState<SystemEventRow[]>([]);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [findings, setFindings] = useState<FindingRow[]>([]);
  const [quietHours, setQuietHours] = useState<QuietHours>({ enabled: false, start: "22:00", end: "07:00" });
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [s, r, st, e, n, g, q, f] = await Promise.all([
          fetch("/api/v1/proactivity/schedules", { cache: "no-store" }),
          fetch("/api/v1/proactivity/reminders", { cache: "no-store" }),
          fetch("/api/v1/proactivity/standing-instructions", { cache: "no-store" }),
          fetch("/api/v1/proactivity/system-events", { cache: "no-store" }),
          fetch("/api/v1/proactivity/notifications", { cache: "no-store" }),
          fetch("/api/v1/proactivity/rules", { cache: "no-store" }),
          fetch("/api/v1/proactivity/quiet-hours", { cache: "no-store" }),
          fetch("/api/v1/proactivity/findings?state=OPEN", { cache: "no-store" })
        ]);
        if (!s.ok || !r.ok || !st.ok || !e.ok || !n.ok || !g.ok || !q.ok || !f.ok) throw new Error("Automation data unavailable.");
        const standingBody: StandingInstructions = await st.json();
        setSchedules(await s.json());
        setReminders(await r.json());
        setStanding(standingBody);
        setDraft(standingBody.content ?? "");
        setEvents(await e.json());
        setNotifications(await n.json());
        setRules(await g.json());
        setQuietHours(await q.json());
        setFindings(await f.json());
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to load automation data."); }
    })();
  }, []);

  async function saveQuietHours() {
    try {
      const response = await fetch("/api/v1/proactivity/quiet-hours", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(quietHours)
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Quiet hours unavailable.");
      setQuietHours(body);
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to save quiet hours."); }
  }

  async function saveStanding() {
    try {
      const response = await fetch("/api/v1/proactivity/standing-instructions", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: draft })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Standing instructions unavailable.");
      setStanding({ content: body.content });
      setError("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to save standing instructions."); }
  }

  return <main className="command-page"><header className="memory-header"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div><a href="/">Chat</a><a href="/tasks">Tasks</a><a href="/memory">Memory</a><a href="/automation">Automation</a><a href="/setup">Setup</a></div></header>
    <section className="command-content">
      <p className="setup-eyebrow">AUTOMATION CENTER</p>
      <h1>Automation</h1>
      {error && <p className="setup-alert" role="alert">{error}</p>}

      <h2>Quiet hours</h2>
      <div className="audit-row">
        <label><input type="checkbox" checked={quietHours.enabled} onChange={(event) => setQuietHours({ ...quietHours, enabled: event.target.checked })} /> Enabled</label>
        <label>Start <input type="time" value={quietHours.start} onChange={(event) => setQuietHours({ ...quietHours, start: event.target.value })} /></label>
        <label>End <input type="time" value={quietHours.end} onChange={(event) => setQuietHours({ ...quietHours, end: event.target.value })} /></label>
        <button type="button" onClick={() => void saveQuietHours()}>Save quiet hours</button>
      </div>

      <h2>Open findings ({findings.length})</h2>
      <ul>{findings.map((row) => <li key={row.id}>{row.condition} · {row.sourceType}/{row.sourceId} — {row.message}</li>)}</ul>

      <h2>Schedules ({schedules.length})</h2>
      <ul>{schedules.map((row) => <li key={row.id}>{row.name} — cron {row.cron}</li>)}</ul>
      <h2>Reminders ({reminders.length})</h2>
      <ul>{reminders.map((row) => <li key={row.id}>{row.title} · {row.kind} · {row.status}{row.message ? ` — ${row.message}` : ""}</li>)}</ul>

      <h2>Standing instructions</h2>
      <textarea aria-label="Standing instructions" value={draft} onChange={(event) => setDraft(event.target.value)} rows={8} />
      <button type="button" onClick={() => void saveStanding()}>Save standing instructions</button>
      {!standing.content && <p>No standing instructions saved yet.</p>}

      <h2>System events ({events.length})</h2>
      <ul>{events.map((row) => <li key={row.id}>{row.sourceType}/{row.sourceId} · {row.status}</li>)}</ul>
      <h2>Notifications ({notifications.length})</h2>
      <ul>{notifications.map((row) => <li key={row.id}>{row.severity} — {row.title}</li>)}</ul>
      <h2>Automation rules ({rules.length})</h2>
      <ul>{rules.map((row) => <li key={row.id}>{row.name} → {row.action} (priority {row.priority})</li>)}</ul>
    </section>
  </main>;
}
