"use client";

import AppShell from "./app-shell";
import { Badge, EmptyState, ErrorNotice, LoadingBlock } from "./ui-states";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { NAV_ITEMS } from "../lib/navigation";

type Status = {
  ollamaReachable: boolean;
  models: Array<{ name: string }>;
  missingRoles: string[];
  memoryReady: boolean;
  workspaceReady: boolean;
  workerOnline: boolean;
  databaseReady: boolean;
  memoryFileCount: number;
  recentAudit: Array<{ id: string; action: string; targetType: string; createdAt: string }>;
};

type Task = {
  id: string;
  title: string | null;
  instruction: string;
  status: string;
  priority: number;
  createdAt: string;
  updatedAt?: string;
};

type Reminder = {
  id: string;
  kind: string;
  title: string;
  message: string | null;
  dueAt: string | null;
  status: string;
  createdAt: string;
};

type Notification = {
  id: string;
  severity: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
};

type DreamRunSummary = {
  id: string;
  status: string;
  summary?: string | null;
  error?: string | null;
  createdAt: string;
  completedAt?: string | null;
};

type DreamResponse = {
  latestScheduledRun?: DreamRunSummary | null;
  activeRun?: { id: string; status: string; trigger: string; createdAt: string } | null;
};

const QUICK_ACTION_HREFS = ["/", "/tasks", "/memory", "/automation", "/models", "/settings"];

function extractErrorMessage(body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string" && error.length > 0) return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) return message;
  }
  return fallback;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function timestamp(value: string | undefined): number {
  if (!value) return 0;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? 0 : time;
}

export default function CommandCenter() {
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState("");
  const [tasks, setTasks] = useState<{ pending: Task[]; running: Task[] } | null>(null);
  const [tasksError, setTasksError] = useState("");
  const [reminders, setReminders] = useState<Reminder[] | null>(null);
  const [remindersError, setRemindersError] = useState("");
  const [notifications, setNotifications] = useState<Notification[] | null>(null);
  const [notificationsError, setNotificationsError] = useState("");
  const [notificationActionError, setNotificationActionError] = useState("");
  const [markingIds, setMarkingIds] = useState<string[]>([]);
  const [dream, setDream] = useState<DreamResponse | null>(null);
  const [dreamError, setDreamError] = useState("");
  const [composer, setComposer] = useState("");
  const [composerPending, setComposerPending] = useState(false);
  const [composerError, setComposerError] = useState("");
  const [createdConversationId, setCreatedConversationId] = useState<string | null>(null);
  const [greeting, setGreeting] = useState("");
  const [todayLabel, setTodayLabel] = useState("");

  useEffect(() => {
    const now = new Date();
    const hour = now.getHours();
    setGreeting(hour < 12 ? "Good morning." : hour < 18 ? "Good afternoon." : "Good evening.");
    setTodayLabel(now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }));
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/status", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body, "Status unavailable."));
      setStatus(body as Status);
      setStatusError("");
    } catch (cause) {
      setStatusError(cause instanceof Error ? cause.message : "Status unavailable.");
    }
  }, []);

  const loadTasks = useCallback(async () => {
    try {
      const [pendingResponse, runningResponse] = await Promise.all([
        fetch("/api/v1/tasks?status=PENDING", { cache: "no-store" }),
        fetch("/api/v1/tasks?status=RUNNING", { cache: "no-store" })
      ]);
      const [pendingBody, runningBody] = await Promise.all([
        pendingResponse.json().catch(() => null),
        runningResponse.json().catch(() => null)
      ]);
      if (!pendingResponse.ok) throw new Error(extractErrorMessage(pendingBody, "Active tasks are unavailable."));
      if (!runningResponse.ok) throw new Error(extractErrorMessage(runningBody, "Active tasks are unavailable."));
      setTasks({
        pending: Array.isArray(pendingBody?.tasks) ? (pendingBody.tasks as Task[]) : [],
        running: Array.isArray(runningBody?.tasks) ? (runningBody.tasks as Task[]) : []
      });
      setTasksError("");
    } catch (cause) {
      setTasksError(cause instanceof Error ? cause.message : "Active tasks are unavailable.");
    }
  }, []);

  const loadReminders = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/proactivity/reminders", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body, "Reminders are unavailable."));
      setReminders(Array.isArray(body) ? (body as Reminder[]) : []);
      setRemindersError("");
    } catch (cause) {
      setRemindersError(cause instanceof Error ? cause.message : "Reminders are unavailable.");
    }
  }, []);

  const loadNotifications = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/proactivity/notifications", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body, "Notifications are unavailable."));
      setNotifications(Array.isArray(body) ? (body as Notification[]) : []);
      setNotificationsError("");
      setNotificationActionError("");
    } catch (cause) {
      setNotificationsError(cause instanceof Error ? cause.message : "Notifications are unavailable.");
    }
  }, []);

  const loadDream = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/memory/dream/schedule", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body, "Dream status is unavailable."));
      setDream(body as DreamResponse);
      setDreamError("");
    } catch (cause) {
      setDreamError(cause instanceof Error ? cause.message : "Dream status is unavailable.");
    }
  }, []);

  const refresh = useCallback(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    void Promise.all([loadStatus(), loadTasks(), loadReminders(), loadNotifications(), loadDream()]);
  }, [loadStatus, loadTasks, loadReminders, loadNotifications, loadDream]);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 10_000);
    const onVisibilityChange = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [refresh]);

  async function submitComposer(event: FormEvent) {
    event.preventDefault();
    const content = composer.trim();
    if (!content || composerPending) return;
    setComposerPending(true);
    setComposerError("");
    setCreatedConversationId(null);
    try {
      const conversationResponse = await fetch("/api/v1/conversations", { method: "POST" });
      const conversationBody = await conversationResponse.json().catch(() => null);
      if (!conversationResponse.ok) {
        throw new Error(extractErrorMessage(conversationBody, "Could not create a conversation."));
      }
      const conversationId = (conversationBody as { id?: unknown } | null)?.id;
      if (typeof conversationId !== "string" || conversationId.length === 0) {
        throw new Error("Could not create a conversation.");
      }
      setCreatedConversationId(conversationId);

      const messageResponse = await fetch(
        `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content })
        }
      );
      const messageBody = await messageResponse.json().catch(() => null);
      if (!messageResponse.ok) {
        throw new Error(extractErrorMessage(messageBody, "Could not send this message."));
      }
      window.location.assign(`/?conversation=${encodeURIComponent(conversationId)}`);
    } catch (cause) {
      setComposerError(cause instanceof Error ? cause.message : "Could not send your message.");
    } finally {
      setComposerPending(false);
    }
  }

  async function markNotificationRead(id: string) {
    setNotificationActionError("");
    setMarkingIds((current) => current.includes(id) ? current : [...current, id]);
    try {
      const response = await fetch("/api/v1/proactivity/notifications", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, read: true })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(extractErrorMessage(body, "Could not mark the notification as read."));
      setNotificationActionError("");
      setNotifications((current) =>
        current ? current.map((item) => (item.id === id ? { ...item, read: true } : item)) : current
      );
    } catch (cause) {
      setNotificationActionError(cause instanceof Error ? cause.message : "Could not mark the notification as read.");
    } finally {
      setMarkingIds((current) => current.filter((item) => item !== id));
    }
  }

  const activeTasks = useMemo(() => {
    if (!tasks) return [];
    return [...tasks.running, ...tasks.pending]
      .sort((left, right) => timestamp(right.updatedAt ?? right.createdAt) - timestamp(left.updatedAt ?? left.createdAt))
      .slice(0, 5);
  }, [tasks]);

  const activeReminders = useMemo(() => {
    if (!reminders) return [];
    return reminders
      .filter((reminder) => reminder.status === "ACTIVE")
      .sort((left, right) => {
        const leftDue = left.dueAt ? timestamp(left.dueAt) : Number.POSITIVE_INFINITY;
        const rightDue = right.dueAt ? timestamp(right.dueAt) : Number.POSITIVE_INFINITY;
        if (leftDue !== rightDue) return leftDue - rightDue;
        return timestamp(left.createdAt) - timestamp(right.createdAt);
      })
      .slice(0, 5);
  }, [reminders]);

  const unreadNotifications = useMemo(
    () => (notifications ?? []).filter((notification) => !notification.read).slice(0, 5),
    [notifications]
  );

  const checks = status
    ? ([
        ["Database", status.databaseReady, "PostgreSQL connection"],
        ["Ollama", status.ollamaReachable, "Local model service"],
        ["Worker", status.workerOnline, "Background task worker"],
        ["Memory directory", status.memoryReady, "Memory root readiness"],
        ["Workspace", status.workspaceReady, "Workspace root readiness"]
      ] as const)
    : [];

  const quickActions = [
    ...NAV_ITEMS.filter((item) => QUICK_ACTION_HREFS.includes(item.href)).map((item) => ({
      href: item.href,
      label: item.href === "/" ? "New chat" : item.label
    })),
    { href: "/tasks", label: "New task" }
  ];

  const severityTone = (severity: string): "info" | "warning" | "danger" => {
    if (severity === "ERROR") return "danger";
    if (severity === "WARNING") return "warning";
    return "info";
  };

  return (
    <AppShell active="/command-center" className="command-page">
      <section className="command-content">
        <div className="command-hero-row">
          <div className="command-hero">
            <p className="setup-eyebrow">SYSTEM OVERVIEW</p>
            <h1>Command Center</h1>
            {(greeting || todayLabel) && (
              <p className="command-greeting">{greeting} {todayLabel}</p>
            )}
            <p className="command-intro">Live local service status, conversation entry point and recent FUSE activity.</p>
          </div>
          <button type="button" className="subtle-button" onClick={refresh}>
            Refresh
          </button>
        </div>

        <section className="command-panel command-composer-panel" aria-labelledby="ask-fuse-heading">
          <div className="setup-card-heading">
            <div>
              <p className="setup-eyebrow">COMPOSER</p>
              <h2 id="ask-fuse-heading">Ask FUSE</h2>
            </div>
          </div>
          <form className="command-composer" onSubmit={(event) => void submitComposer(event)}>
            <label className="command-composer-label" htmlFor="command-composer">
              Ask FUSE anything
            </label>
            <textarea
              id="command-composer"
              placeholder="Ask FUSE anything…"
              value={composer}
              maxLength={20_000}
              rows={3}
              onChange={(event) => setComposer(event.target.value)}
            />
            <div className="command-composer-footer">
              <span className="command-composer-hint">Starts a new conversation and opens it in chat.</span>
              <button type="submit" className="primary-button" disabled={composerPending || !composer.trim()}>
                {composerPending ? "Sending…" : "Send to chat"}
              </button>
            </div>
            {composerError && (
              <div role="alert" className="setup-alert command-composer-error">
                <p>{composerError}</p>
                {createdConversationId && (
                  <a href={`/?conversation=${encodeURIComponent(createdConversationId)}`}>Open the conversation</a>
                )}
              </div>
            )}
          </form>
        </section>

        <div className="command-sections">
          <section className="command-panel" aria-labelledby="health-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">READINESS</p>
                <h2 id="health-heading">System health</h2>
              </div>
              <a href="/setup">Open Setup</a>
            </div>
            {status === null && !statusError && <LoadingBlock label="Loading system health…" />}
            {statusError && <ErrorNotice message={statusError} onRetry={() => void loadStatus()} />}
            {status && (
              <>
                <div className="health-grid">
                  {checks.map(([label, ready, detail]) => (
                    <article className="health-card" key={label}>
                      <div className="health-card-top">
                        <span className={`readiness-dot ${ready ? "ready" : "missing"}`} aria-hidden="true" />
                        <Badge tone={ready ? "success" : "warning"}>{ready ? "Ready" : "Needs attention"}</Badge>
                      </div>
                      <h3>{label}</h3>
                      <p>{detail}</p>
                    </article>
                  ))}
                  <article className="health-card">
                    <div className="health-card-top">
                      <span className={`readiness-dot ${status.models.length > 0 ? "ready" : "missing"}`} aria-hidden="true" />
                      <Badge tone={status.models.length > 0 ? "success" : "warning"}>
                        {status.models.length > 0 ? "Ready" : "Needs attention"}
                      </Badge>
                    </div>
                    <h3>Installed models</h3>
                    <p>{status.models.length} discovered</p>
                  </article>
                  <article className="health-card">
                    <div className="health-card-top">
                      <span className={`readiness-dot ${status.memoryReady ? "ready" : "missing"}`} aria-hidden="true" />
                      <Badge tone={status.memoryReady ? "success" : "warning"}>
                        {status.memoryReady ? "Ready" : "Needs attention"}
                      </Badge>
                    </div>
                    <h3>Memory files</h3>
                    <p>{status.memoryFileCount} in memory directory</p>
                  </article>
                </div>
                {status.missingRoles.length > 0 && (
                  <p className="setup-alert command-roles-alert">
                    Model roles awaiting assignment: {status.missingRoles.join(", ")}.{" "}
                    <a href="/setup">Configure models</a> or <a href="/models">manage roles</a>.
                  </p>
                )}
                <p className="command-links"><a href="/models">Manage model roles</a></p>
              </>
            )}
          </section>

          <section className="command-panel" aria-labelledby="tasks-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">QUEUE</p>
                <h2 id="tasks-heading">Active tasks</h2>
              </div>
              <a href="/tasks">Open Tasks</a>
            </div>
            {tasks === null && !tasksError && <LoadingBlock label="Loading active tasks…" />}
            {tasksError && <ErrorNotice message={tasksError} onRetry={() => void loadTasks()} />}
            {tasks && activeTasks.length === 0 && (
              <EmptyState title="No active tasks." detail="Create a task from Tasks when you want FUSE to work on something." />
            )}
            {tasks && activeTasks.length > 0 && (
              <ul className="command-list">
                {activeTasks.map((task) => (
                  <li key={task.id} className="command-list-item">
                    <div>
                      <strong>{task.title || `${task.instruction.slice(0, 80)}${task.instruction.length > 80 ? "…" : ""}`}</strong>
                      <p className="command-list-meta">Priority {task.priority}</p>
                    </div>
                    <Badge tone={task.status === "RUNNING" ? "info" : "neutral"}>{task.status}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="command-panel" aria-labelledby="reminders-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">PROACTIVITY</p>
                <h2 id="reminders-heading">Reminders</h2>
              </div>
              <a href="/automation">Open Automation</a>
            </div>
            {reminders === null && !remindersError && <LoadingBlock label="Loading reminders…" />}
            {remindersError && <ErrorNotice message={remindersError} onRetry={() => void loadReminders()} />}
            {reminders && activeReminders.length === 0 && (
              <EmptyState title="No active reminders." detail="Add a reminder in Automation Center." />
            )}
            {reminders && activeReminders.length > 0 && (
              <ul className="command-list">
                {activeReminders.map((reminder) => (
                  <li key={reminder.id} className="command-list-item">
                    <div>
                      <strong>{reminder.title}</strong>
                      <p className="command-list-meta">
                        {reminder.dueAt
                          ? `Due ${formatDate(reminder.dueAt)}`
                          : reminder.kind === "RECURRING"
                            ? "Recurring reminder"
                            : "No due date"}
                        {reminder.message ? ` · ${reminder.message}` : ""}
                      </p>
                    </div>
                    <Badge tone="info">{reminder.kind === "RECURRING" ? "Recurring" : "One-time"}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="command-panel" aria-labelledby="notifications-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">INBOX</p>
                <h2 id="notifications-heading">Notifications</h2>
              </div>
              <a href="/automation">Open Automation</a>
            </div>
            {notifications === null && !notificationsError && <LoadingBlock label="Loading notifications…" />}
            {notificationsError && <ErrorNotice message={notificationsError} onRetry={() => void loadNotifications()} />}
            {notificationActionError && <p role="alert" className="ui-partial">{notificationActionError}</p>}
            {notifications && unreadNotifications.length === 0 && (
              <EmptyState title="No unread notifications." detail="New proactivity alerts will appear here." />
            )}
            {notifications && unreadNotifications.length > 0 && (
              <ul className="command-list">
                {unreadNotifications.map((notification) => (
                  <li key={notification.id} className="command-list-item">
                    <div>
                      <div className="command-notification-title">
                        <Badge tone={severityTone(notification.severity)}>{notification.severity}</Badge>
                        <strong>{notification.title}</strong>
                      </div>
                      <p className="command-list-meta">{notification.message}</p>
                      <time className="command-list-time" dateTime={notification.createdAt}>
                        {formatDate(notification.createdAt)}
                      </time>
                    </div>
                    <button
                      type="button"
                      className="subtle-button"
                      onClick={() => void markNotificationRead(notification.id)}
                      disabled={markingIds.includes(notification.id)}
                    >
                      {markingIds.includes(notification.id) ? "Marking…" : "Mark read"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="command-panel" aria-labelledby="memory-activity-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">MEMORY</p>
                <h2 id="memory-activity-heading">Recent memory activity</h2>
              </div>
              <a href="/memory">Open Memory</a>
            </div>
            {status === null && !statusError && <LoadingBlock label="Loading memory activity…" />}
            {statusError && <ErrorNotice message={statusError} onRetry={() => void loadStatus()} />}
            {status && (
              <div className="memory-activity-summary">
                <p>
                  <strong>{status.memoryFileCount}</strong> memory file{status.memoryFileCount === 1 ? "" : "s"} in the memory directory.
                </p>
              </div>
            )}
            {dream === null && !dreamError && <LoadingBlock label="Loading dream activity…" />}
            {dreamError && <ErrorNotice message={dreamError} onRetry={() => void loadDream()} />}
            {dream && (
              <p className="memory-dream-state">
                {dream.activeRun
                  ? `Dream run in progress: ${dream.activeRun.status} (${formatDate(dream.activeRun.createdAt)}).`
                  : dream.latestScheduledRun
                    ? `Latest scheduled dream run: ${dream.latestScheduledRun.status} · ${formatDate(dream.latestScheduledRun.completedAt ?? dream.latestScheduledRun.createdAt)}${dream.latestScheduledRun.error ? ` — ${dream.latestScheduledRun.error}` : ""}.`
                    : "No scheduled dream run yet."}
              </p>
            )}
            {status && (
              status.recentAudit.length > 0 ? (
                <div className="command-audit-list">
                  {status.recentAudit.map((event) => (
                    <div className="audit-row" key={event.id}>
                      <span>{event.action.replaceAll("_", " ")}</span>
                      <span>{event.targetType}</span>
                      <time dateTime={event.createdAt}>{formatDate(event.createdAt)}</time>
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState title="No audit events yet." />
              )
            )}
          </section>

          <section className="command-panel" aria-labelledby="quick-actions-heading">
            <div className="command-section-head">
              <div>
                <p className="setup-eyebrow">SHORTCUTS</p>
                <h2 id="quick-actions-heading">Quick actions</h2>
              </div>
            </div>
            <div className="command-quick-actions">
              {quickActions.map((action) => (
                <a key={`${action.href}-${action.label}`} className="command-quick-link" href={action.href}>
                  {action.label}
                </a>
              ))}
            </div>
          </section>
        </div>
      </section>
    </AppShell>
  );
}
