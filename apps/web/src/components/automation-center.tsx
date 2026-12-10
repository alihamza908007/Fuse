"use client";

import { useEffect, useState } from "react";

type ScheduleRow = { id: string; name: string; cron: string; enabled: boolean };
type ReminderRow = { id: string; kind: string; status: string };
type StandingRow = { path: string; content: string };
type SystemEventRow = { id: string; sourceType: string; sourceId: string; status: string };
type NotificationRow = { id: string; dedupeKey: string; severity: string; title: string };
type RuleRow = { id: string; name: string; action: string; priority: number };

export default function AutomationCenter() {
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [standing, setStanding] = useState<StandingRow[]>([]);
  const [events, setEvents] = useState<SystemEventRow[]>([]);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const [s, r, st, e, n, g] = await Promise.all([
          fetch("/api/v1/proactivity/schedules", { cache: "no-store" }),
          fetch("/api/v1/proactivity/reminders", { cache: "no-store" }),
          fetch("/api/v1/proactivity/standing-instructions", { cache: "no-store" }),
          fetch("/api/v1/proactivity/system-events", { cache: "no-store" }),
          fetch("/api/v1/proactivity/notifications", { cache: "no-store" }),
          fetch("/api/v1/proactivity/rules", { cache: "no-store" })
        ]);
        if (!s.ok || !r.ok || !st.ok || !e.ok || !n.ok || !g.ok) throw new Error("Automation data unavailable.");
        setSchedules(await s.json());
        setReminders(await r.json());
        setStanding(await st.json());
        setEvents(await e.json());
        setNotifications(await n.json());
        setRules(await g.json());
      } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to load automation data."); }
    })();
  }, []);

  return <main className="command-page"><header className="memory-header"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div><a href="/">Chat</a><a href="/tasks">Tasks</a><a href="/memory">Memory</a><a href="/automation">Automation</a><a href="/setup">Setup</a></div></header>
    <section className="command-content">
      <p className="setup-eyebrow">AUTOMATION CENTER</p>
      <h1>Automation</h1>
      {error && <p className="setup-alert" role="alert">{error}</p>}
      <h2>Schedules ({schedules.length})</h2>
      <ul>{schedules.map((row) => <li key={row.id}>{row.name} — cron {row.cron}</li>)}</ul>
      <h2>Reminders ({reminders.length})</h2>
      <ul>{reminders.map((row) => <li key={row.id}>{row.kind} · {row.status}</li>)}</ul>
      <h2>Standing instructions ({standing.length})</h2>
      <ul>{standing.map((row) => <li key={row.path}>{row.path}</li>)}</ul>
      <h2>System events ({events.length})</h2>
      <ul>{events.map((row) => <li key={row.id}>{row.sourceType}/{row.sourceId} · {row.status}</li>)}</ul>
      <h2>Notifications ({notifications.length})</h2>
      <ul>{notifications.map((row) => <li key={row.id}>{row.severity} — {row.title}</li>)}</ul>
      <h2>Automation rules ({rules.length})</h2>
      <ul>{rules.map((row) => <li key={row.id}>{row.name} → {row.action} (priority {row.priority})</li>)}</ul>
    </section>
  </main>;
}
