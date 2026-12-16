"use client";

import { useCallback, useEffect, useState } from "react";
import SiteHeader from "./site-header";

type ScheduleRow = { id: string; name: string; cron: string; enabled: boolean };
type ReminderRow = { id: string; kind: string; title: string; message: string | null; status: string };
type StandingInstructions = { content: string | null };
type SystemEventRow = { id: string; sourceType: string; sourceId: string; status: string };
type NotificationRow = { id: string; dedupeKey: string; severity: string; title: string; read?: boolean };
type RuleRow = { id: string; name: string; action: string; priority: number };
type FindingRow = { id: string; condition: string; sourceType: string; sourceId: string; message: string; state: string };
type QuietHours = { enabled: boolean; start: string; end: string };

function titleCase(value: string): string {
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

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
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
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
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Failed to load automation data.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function saveQuietHours() {
    setBusy("quiet"); setNotice(""); setError("");
    try {
      const response = await fetch("/api/v1/proactivity/quiet-hours", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(quietHours)
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Quiet hours unavailable.");
      setQuietHours(body);
      setNotice("Quiet hours saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to save quiet hours."); }
    finally { setBusy(null); }
  }

  async function saveStanding() {
    setBusy("standing"); setNotice(""); setError("");
    try {
      const response = await fetch("/api/v1/proactivity/standing-instructions", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content: draft })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Standing instructions unavailable.");
      setStanding({ content: body.content });
      setNotice("Standing instructions saved.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Failed to save standing instructions."); }
    finally { setBusy(null); }
  }

  const activeReminders = reminders.filter((row) => row.status === "ACTIVE").length;
  const enabledSchedules = schedules.filter((row) => row.enabled).length;

  return (
    <main className="command-page automation-page">
      <SiteHeader active="/automation" />
      <section className="command-content automation-content">
        <div className="automation-heading">
          <div>
            <p className="setup-eyebrow">AUTOMATION CENTER</p>
            <h1>Automation</h1>
            <p className="command-intro">Quiet hours, standing instructions, rules and recent proactive activity.</p>
          </div>
          <button type="button" className="subtle-button" onClick={() => void refresh()} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        <div className="automation-stats" aria-label="Automation summary">
          <span><strong>{enabledSchedules}</strong> schedules enabled</span>
          <span><strong>{activeReminders}</strong> active reminders</span>
          <span><strong>{findings.length}</strong> open findings</span>
          <span><strong>{notifications.length}</strong> notifications</span>
        </div>

        {notice && <p className="skills-notice" role="status">{notice}</p>}
        {error && <p className="setup-alert" role="alert">{error}</p>}

        <div className="automation-grid">
          <section className="setup-card automation-card" aria-labelledby="quiet-hours-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">DELIVERY</p><h2 id="quiet-hours-heading">Quiet hours</h2></div>
              <label className="automation-switch">
                <input
                  type="checkbox"
                  checked={quietHours.enabled}
                  onChange={(event) => setQuietHours({ ...quietHours, enabled: event.target.checked })}
                />
                <span>{quietHours.enabled ? "Enabled" : "Disabled"}</span>
              </label>
            </div>
            <p className="automation-hint">Suppress notifications and proactive delivery during this window.</p>
            <div className="automation-time-row">
              <label>Start
                <input type="time" value={quietHours.start} onChange={(event) => setQuietHours({ ...quietHours, start: event.target.value })} />
              </label>
              <label>End
                <input type="time" value={quietHours.end} onChange={(event) => setQuietHours({ ...quietHours, end: event.target.value })} />
              </label>
            </div>
            <div className="automation-actions">
              <button type="button" className="primary-button" onClick={() => void saveQuietHours()} disabled={busy === "quiet"}>
                {busy === "quiet" ? "Saving…" : "Save quiet hours"}
              </button>
            </div>
          </section>

          <section className="setup-card automation-card" aria-labelledby="standing-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">GUIDANCE</p><h2 id="standing-heading">Standing instructions</h2></div>
              <span className="model-count">{draft.length.toLocaleString()} chars</span>
            </div>
            <textarea
              className="automation-textarea"
              aria-label="Standing instructions"
              placeholder="Tell FUSE how to behave across proactive checks and scheduled work…"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              rows={8}
            />
            <div className="automation-actions automation-actions-between">
              <span className="automation-hint">{standing.content ? "Instructions saved." : "No standing instructions saved yet."}</span>
              <button type="button" className="primary-button" onClick={() => void saveStanding()} disabled={busy === "standing"}>
                {busy === "standing" ? "Saving…" : "Save instructions"}
              </button>
            </div>
          </section>
        </div>

        <div className="automation-grid">
          <section className="setup-card automation-card" aria-labelledby="findings-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">ATTENTION</p><h2 id="findings-heading">Open findings</h2></div>
              <span className="model-count">{findings.length}</span>
            </div>
            {findings.length === 0 ? <p className="setup-empty">Nothing needs attention right now.</p> : (
              <ul className="automation-list">
                {findings.map((row) => (
                  <li key={row.id}>
                    <span className="automation-tag">{titleCase(row.condition)}</span>
                    <div>
                      <strong>{row.message}</strong>
                      <small>{row.sourceType} / {row.sourceId}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="setup-card automation-card" aria-labelledby="rules-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">BEHAVIOUR</p><h2 id="rules-heading">Automation rules</h2></div>
              <span className="model-count">{rules.length}</span>
            </div>
            {rules.length === 0 ? <p className="setup-empty">No automation rules configured.</p> : (
              <ul className="automation-list">
                {rules.map((row) => (
                  <li key={row.id}>
                    <span className="automation-tag">{titleCase(row.action)}</span>
                    <div>
                      <strong>{row.name}</strong>
                      <small>Priority {row.priority}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="automation-grid">
          <section className="setup-card automation-card" aria-labelledby="schedules-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">SCHEDULES</p><h2 id="schedules-heading">Schedules</h2></div>
              <span className="model-count">{schedules.length}</span>
            </div>
            {schedules.length === 0 ? <p className="setup-empty">No schedules configured.</p> : (
              <ul className="automation-list">
                {schedules.map((row) => (
                  <li key={row.id}>
                    <span className={row.enabled ? "skill-state on" : "skill-state"}>{row.enabled ? "Enabled" : "Disabled"}</span>
                    <div>
                      <strong>{row.name}</strong>
                      <small><code>{row.cron}</code></small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="setup-card automation-card" aria-labelledby="reminders-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">REMINDERS</p><h2 id="reminders-heading">Reminders</h2></div>
              <span className="model-count">{reminders.length}</span>
            </div>
            {reminders.length === 0 ? <p className="setup-empty">No reminders yet.</p> : (
              <ul className="automation-list">
                {reminders.map((row) => (
                  <li key={row.id}>
                    <span className="automation-tag">{titleCase(row.status)}</span>
                    <div>
                      <strong>{row.title}</strong>
                      <small>{titleCase(row.kind)}{row.message ? ` — ${row.message}` : ""}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <div className="automation-grid">
          <section className="setup-card automation-card" aria-labelledby="notifications-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">INBOX</p><h2 id="notifications-heading">Notifications</h2></div>
              <span className="model-count">{notifications.length}</span>
            </div>
            {notifications.length === 0 ? <p className="setup-empty">No notifications.</p> : (
              <ul className="automation-list">
                {notifications.map((row) => (
                  <li key={row.id}>
                    <span className={`skill-usage-outcome severity-${row.severity.toLowerCase()}`}>{row.severity}</span>
                    <div>
                      <strong>{row.title}</strong>
                      <small>{row.dedupeKey}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="setup-card automation-card" aria-labelledby="events-heading">
            <div className="setup-card-heading">
              <div><p className="setup-eyebrow">EVENTS</p><h2 id="events-heading">System events</h2></div>
              <span className="model-count">{events.length}</span>
            </div>
            {events.length === 0 ? <p className="setup-empty">No system events.</p> : (
              <ul className="automation-list">
                {events.map((row) => (
                  <li key={row.id}>
                    <span className="automation-tag">{titleCase(row.status)}</span>
                    <div>
                      <strong>{row.sourceType}</strong>
                      <small>{row.sourceId}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </section>
    </main>
  );
}
