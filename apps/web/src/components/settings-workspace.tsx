"use client";

import AppShell from "./app-shell";
import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { EmptyState, ErrorNotice, LoadingBlock } from "./ui-states";

type QuietHours = { enabled: boolean; start: string; end: string };
type DreamSchedule = { enabled: boolean; intervalHours: number; lookbackDays: number; batchLimit: number };
type SettingsRoot = { id: string; path: string; label: string; mode: string; updatedAt: string };
type BackupSummary = {
  id: string;
  createdAt: string;
  includeWorkspace: boolean;
  fileCount: number;
  totalBytes: number;
  latestMigration: string | null;
  migrationCount: number;
  backupDir: string;
};
type RestoreResult = {
  ok: true;
  backupId: string;
  restoredMemory: boolean;
  restoredWorkspace: boolean;
  restoredDatabase: boolean;
  switchedDatabase: boolean;
  restartRequired: boolean;
  preRestorePaths: { memory: string | null; workspace: string | null };
};
type LatestScheduledRun = {
  id: string;
  status: string;
  summary: string | null;
  error: string | null;
  createdAt: string;
};
type ActiveDreamRun = { id: string; status: string; trigger: string; createdAt: string };
type Settings = {
  directories: { memory: string; workspace: string };
  limits: {
    workerConcurrency: number;
    maxAgentSteps: number;
    contextTokenBudget: number;
    artifactRetentionDays: number;
    approvalTtlHours: number;
    webPort: number;
    dbPort: number;
    ollamaEndpoint: string;
  };
  roots: SettingsRoot[];
  quietHours: QuietHours;
  dreamSchedule: DreamSchedule;
  latestScheduledRun: LatestScheduledRun | null;
  activeDreamRun: ActiveDreamRun | null;
  updatedAt: string | null;
};

type SettingsPatchBody =
  | Settings
  | {
      saved?: { quietHours?: QuietHours; dreamSchedule?: DreamSchedule };
      warning?: string;
    };

const HHMM_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function errorMessage(body: unknown, fallback: string): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message.length > 0 ? message : fallback;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function SettingsWorkspace() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [quietForm, setQuietForm] = useState<QuietHours>({ enabled: false, start: "00:00", end: "00:00" });
  const [quietSaving, setQuietSaving] = useState(false);
  const [quietNotice, setQuietNotice] = useState("");
  const [quietError, setQuietError] = useState("");

  const [dreamForm, setDreamForm] = useState<DreamSchedule>({
    enabled: false,
    intervalHours: 24,
    lookbackDays: 7,
    batchLimit: 5
  });
  const [dreamSaving, setDreamSaving] = useState(false);
  const [dreamNotice, setDreamNotice] = useState("");
  const [dreamError, setDreamError] = useState("");

  const [rootForm, setRootForm] = useState({ path: "", label: "", mode: "READ_ONLY" });
  const [rootSaving, setRootSaving] = useState(false);
  const [rootNotice, setRootNotice] = useState("");
  const [rootError, setRootError] = useState("");

  const [backups, setBackups] = useState<BackupSummary[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [backupsLoadError, setBackupsLoadError] = useState("");
  const [backupForm, setBackupForm] = useState({ includeWorkspace: false });
  const [backupSaving, setBackupSaving] = useState(false);
  const [backupNotice, setBackupNotice] = useState("");
  const [backupError, setBackupError] = useState("");
  const [restoreForm, setRestoreForm] = useState({
    backupId: "",
    restoreWorkspace: false,
    restoreDatabase: false,
    switchConnection: false,
    confirmation: ""
  });
  const [restoreSaving, setRestoreSaving] = useState(false);
  const [restoreNotice, setRestoreNotice] = useState("");
  const [restoreError, setRestoreError] = useState("");
  const [restorePaths, setRestorePaths] = useState<{ memory: string | null; workspace: string | null }>({
    memory: null,
    workspace: null
  });

  const applySettings = useCallback((next: Settings, forms: { quiet?: boolean; dream?: boolean } = { quiet: true, dream: true }) => {
    setSettings(next);
    if (forms.quiet) setQuietForm(next.quietHours);
    if (forms.dream) setDreamForm(next.dreamSchedule);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch("/api/v1/settings", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(body, "Could not load settings."));
      applySettings(body as Settings);
    } catch (cause) {
      setLoadError(cause instanceof Error ? cause.message : "Could not load settings.");
    } finally {
      setLoading(false);
    }
  }, [applySettings]);

  const loadBackups = useCallback(async () => {
    setBackupsLoading(true);
    setBackupsLoadError("");
    try {
      const response = await fetch("/api/v1/settings/backups", { cache: "no-store" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(body, "Could not load backups."));
      setBackups(Array.isArray(body) ? (body as BackupSummary[]) : []);
    } catch (cause) {
      setBackupsLoadError(cause instanceof Error ? cause.message : "Could not load backups.");
    } finally {
      setBackupsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    void loadBackups();
  }, [load, loadBackups]);

  async function saveQuietHours(event: FormEvent) {
    event.preventDefault();
    setQuietNotice("");
    setQuietError("");
    if (!HHMM_PATTERN.test(quietForm.start) || !HHMM_PATTERN.test(quietForm.end)) {
      setQuietError("Quiet hours require start and end in HH:mm.");
      return;
    }
    setQuietSaving(true);
    try {
      const response = await fetch("/api/v1/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quietHours: quietForm })
      });
      const body = (await response.json().catch(() => null)) as SettingsPatchBody | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not save quiet hours."));
      if (body && "warning" in body && body.warning) {
        const savedQuietHours = body.saved?.quietHours;
        if (savedQuietHours) {
          setSettings((current) => (current ? { ...current, quietHours: savedQuietHours } : current));
        }
        setQuietNotice(body.warning);
        return;
      }
      applySettings(body as Settings, { quiet: true });
      setQuietNotice("Quiet hours saved.");
    } catch (cause) {
      setQuietError(cause instanceof Error ? cause.message : "Could not save quiet hours.");
    } finally {
      setQuietSaving(false);
    }
  }

  async function saveDreamSchedule(event: FormEvent) {
    event.preventDefault();
    setDreamNotice("");
    setDreamError("");
    if (
      !Number.isInteger(dreamForm.intervalHours) ||
      dreamForm.intervalHours < 1 ||
      dreamForm.intervalHours > 720 ||
      !Number.isInteger(dreamForm.lookbackDays) ||
      dreamForm.lookbackDays < 1 ||
      dreamForm.lookbackDays > 31 ||
      !Number.isInteger(dreamForm.batchLimit) ||
      dreamForm.batchLimit < 1 ||
      dreamForm.batchLimit > 20
    ) {
      setDreamError("Choose an interval of 1–720 hours, a lookback of 1–31 days and a batch limit of 1–20.");
      return;
    }
    setDreamSaving(true);
    try {
      const response = await fetch("/api/v1/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dreamSchedule: dreamForm })
      });
      const body = (await response.json().catch(() => null)) as SettingsPatchBody | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not save dream schedule."));
      if (body && "warning" in body && body.warning) {
        const savedDreamSchedule = body.saved?.dreamSchedule;
        if (savedDreamSchedule) {
          setSettings((current) => (current ? { ...current, dreamSchedule: savedDreamSchedule } : current));
        }
        setDreamNotice(body.warning);
        return;
      }
      applySettings(body as Settings, { dream: true });
      setDreamNotice("Dream schedule saved.");
    } catch (cause) {
      setDreamError(cause instanceof Error ? cause.message : "Could not save dream schedule.");
    } finally {
      setDreamSaving(false);
    }
  }

  async function addApprovedRoot(event: FormEvent) {
    event.preventDefault();
    setRootNotice("");
    setRootError("");
    const pathValue = rootForm.path.trim();
    const labelValue = rootForm.label.trim();
    if (!pathValue || !labelValue) {
      setRootError("Provide a directory path and a label.");
      return;
    }
    setRootSaving(true);
    try {
      const response = await fetch("/api/v1/settings/roots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: pathValue, label: labelValue, mode: rootForm.mode })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(body, "Could not add the approved root."));
      setRootForm({ path: "", label: "", mode: "READ_ONLY" });
      setRootNotice("Approved root added.");
      await load();
    } catch (cause) {
      setRootError(cause instanceof Error ? cause.message : "Could not add the approved root.");
    } finally {
      setRootSaving(false);
    }
  }

  const selectedBackupId = restoreForm.backupId || backups[0]?.id || "";
  const selectedBackup = backups.find((backup) => backup.id === selectedBackupId) ?? null;

  async function createBackup(event: FormEvent) {
    event.preventDefault();
    setBackupNotice("");
    setBackupError("");
    setBackupSaving(true);
    try {
      const response = await fetch("/api/v1/settings/backup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeWorkspace: backupForm.includeWorkspace })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(errorMessage(body, "Could not create a backup."));
      setBackupNotice("Backup created.");
      await Promise.all([load(), loadBackups()]);
    } catch (cause) {
      setBackupError(cause instanceof Error ? cause.message : "Could not create a backup.");
    } finally {
      setBackupSaving(false);
    }
  }

  async function restoreBackup(event: FormEvent) {
    event.preventDefault();
    setRestoreNotice("");
    setRestoreError("");
    setRestorePaths({ memory: null, workspace: null });
    if (!selectedBackupId) {
      setRestoreError("Select a backup to restore.");
      return;
    }
    if (restoreForm.confirmation !== "RESTORE") {
      setRestoreError("Type RESTORE to confirm the restore.");
      return;
    }
    const restoreWorkspace = restoreForm.restoreWorkspace && Boolean(selectedBackup?.includeWorkspace);
    const restoreDatabase = restoreForm.restoreDatabase;
    const switchConnection = restoreDatabase && restoreForm.switchConnection;
    setRestoreSaving(true);
    try {
      const response = await fetch("/api/v1/settings/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          backupId: selectedBackupId,
          confirmation: "RESTORE",
          restoreWorkspace,
          restoreDatabase,
          switchConnection
        })
      });
      const body = (await response.json().catch(() => null)) as RestoreResult | { error?: { message?: string } } | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not restore the backup."));
      const result = body as RestoreResult;
      setRestoreNotice(
        result.restartRequired
          ? "Restore completed. Restart Fuse to use the restored database connection."
          : "Restore completed."
      );
      setRestorePaths(result.preRestorePaths);
      setRestoreForm((current) => ({ ...current, confirmation: "" }));
      await Promise.all([load(), loadBackups()]);
    } catch (cause) {
      setRestoreError(cause instanceof Error ? cause.message : "Could not restore the backup.");
    } finally {
      setRestoreSaving(false);
    }
  }

  return (
    <AppShell active="/settings" className="settings-page">
      <section className="settings-content">
        <div className="settings-heading">
          <div>
            <p className="setup-eyebrow">LOCAL PREFERENCES</p>
            <h1>Settings</h1>
            <p>Review local directories and limits, approved roots, quiet hours and the dream schedule.</p>
          </div>
          <button
            type="button"
            className="subtle-button"
            onClick={() => {
              void load();
              void loadBackups();
            }}
            disabled={loading}
          >
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>

        {loading && settings === null && <LoadingBlock label="Loading settings…" />}
        {loadError && <ErrorNotice message={loadError} onRetry={() => void load()} />}

        {settings && (
          <div className="settings-grid">
            <section className="settings-card" aria-labelledby="directories-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">FILESYSTEM</p>
                  <h2 id="directories-heading">Directories</h2>
                </div>
              </div>
              <dl className="settings-kv">
                <div>
                  <dt>Memory directory</dt>
                  <dd><code>{settings.directories.memory}</code></dd>
                </div>
                <div>
                  <dt>Workspace directory</dt>
                  <dd><code>{settings.directories.workspace}</code></dd>
                </div>
              </dl>
              <p className="settings-note">Set in <code>.env</code>, read-only here. <a href="/setup">Open Setup</a> to check directory readiness and initialisation.</p>
            </section>

            <section className="settings-card" aria-labelledby="roots-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">DATABASE METADATA</p>
                  <h2 id="roots-heading">Approved roots</h2>
                </div>
                <span className="model-count">{settings.roots.length} recorded</span>
              </div>
              {settings.roots.length === 0 ? (
                <EmptyState title="No approved roots are recorded yet." />
              ) : (
                <div className="settings-table-wrap">
                  <table className="settings-table">
                    <thead>
                      <tr>
                        <th scope="col">Label</th>
                        <th scope="col">Path</th>
                        <th scope="col">Mode</th>
                        <th scope="col">Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {settings.roots.map((root) => (
                        <tr key={root.id}>
                          <td>{root.label}</td>
                          <td><code>{root.path}</code></td>
                          <td><span className="model-badge">{root.mode}</span></td>
                          <td>{formatDate(root.updatedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <form className="settings-form" onSubmit={(event) => void addApprovedRoot(event)}>
                <div className="settings-form-row">
                  <label className="settings-field" htmlFor="root-path">
                    Directory path
                    <input
                      id="root-path"
                      type="text"
                      placeholder="/Users/you/Projects"
                      value={rootForm.path}
                      onChange={(event) => setRootForm((current) => ({ ...current, path: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="root-label">
                    Label
                    <input
                      id="root-label"
                      type="text"
                      maxLength={80}
                      value={rootForm.label}
                      onChange={(event) => setRootForm((current) => ({ ...current, label: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="root-mode">
                    Mode
                    <select
                      id="root-mode"
                      value={rootForm.mode}
                      onChange={(event) => setRootForm((current) => ({ ...current, mode: event.target.value }))}
                    >
                      <option value="READ_ONLY">Read-only</option>
                      <option value="READ_WRITE">Read/write</option>
                      <option value="ARTIFACT_WRITE">Artifact write</option>
                    </select>
                  </label>
                  <button type="submit" className="primary-button" disabled={rootSaving}>
                    {rootSaving ? "Adding…" : "Add approved root"}
                  </button>
                </div>
                {rootNotice && <p role="status" className="setup-message">{rootNotice}</p>}
                {rootError && <p role="alert" className="setup-alert">{rootError}</p>}
              </form>
              <p className="settings-note">Directory readiness is also managed in <a href="/setup">Setup</a>.</p>
            </section>

            <section className="settings-card" aria-labelledby="backup-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">SYSTEM</p>
                  <h2 id="backup-heading">Backup and restore</h2>
                </div>
                <span className="model-count">{backups.length} backups</span>
              </div>
              <form className="settings-form" onSubmit={(event) => void createBackup(event)}>
                <label className="settings-check" htmlFor="backup-include-workspace">
                  <input
                    id="backup-include-workspace"
                    type="checkbox"
                    checked={backupForm.includeWorkspace}
                    onChange={(event) => setBackupForm({ includeWorkspace: event.target.checked })}
                  />
                  Include workspace files
                </label>
                <div className="settings-form-actions">
                  <button type="submit" className="primary-button" disabled={backupSaving}>
                    {backupSaving ? "Creating…" : "Create backup"}
                  </button>
                </div>
                {backupNotice && <p role="status" className="setup-message">{backupNotice}</p>}
                {backupError && <p role="alert" className="setup-alert">{backupError}</p>}
              </form>

              <div className="settings-run-status">
                {backupsLoading && backups.length === 0 ? (
                  <LoadingBlock label="Loading backups…" />
                ) : backupsLoadError ? (
                  <ErrorNotice message={backupsLoadError} onRetry={() => void loadBackups()} />
                ) : backups.length === 0 ? (
                  <EmptyState title="No system backups are recorded yet." />
                ) : (
                  <div className="settings-table-wrap">
                    <table className="settings-table">
                      <thead>
                        <tr>
                          <th scope="col">Backup</th>
                          <th scope="col">Created</th>
                          <th scope="col">Includes</th>
                          <th scope="col">Files</th>
                        </tr>
                      </thead>
                      <tbody>
                        {backups.map((backup) => (
                          <tr key={backup.id}>
                            <td><code>{backup.id}</code></td>
                            <td>{formatDate(backup.createdAt)}</td>
                            <td>{backup.includeWorkspace ? "Memory + workspace" : "Memory"}</td>
                            <td>{backup.fileCount} files · {backup.totalBytes} bytes</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {backups.length > 0 && (
                <form className="settings-form" onSubmit={(event) => void restoreBackup(event)}>
                  <div className="settings-form-row">
                    <label className="settings-field" htmlFor="restore-backup">
                      Backup
                      <select
                        id="restore-backup"
                        value={selectedBackupId}
                        onChange={(event) =>
                          setRestoreForm((current) => ({
                            ...current,
                            backupId: event.target.value,
                            restoreWorkspace: false
                          }))
                        }
                      >
                        {backups.map((backup) => (
                          <option key={backup.id} value={backup.id}>
                            {backup.id} ({backup.includeWorkspace ? "memory + workspace" : "memory"})
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="submit"
                      className="primary-button"
                      disabled={restoreSaving || restoreForm.confirmation !== "RESTORE" || !selectedBackupId}
                    >
                      {restoreSaving ? "Restoring…" : "Restore selected backup"}
                    </button>
                  </div>
                  <label className="settings-check" htmlFor="restore-workspace">
                    <input
                      id="restore-workspace"
                      type="checkbox"
                      disabled={!selectedBackup?.includeWorkspace}
                      checked={restoreForm.restoreWorkspace && Boolean(selectedBackup?.includeWorkspace)}
                      onChange={(event) =>
                        setRestoreForm((current) => ({ ...current, restoreWorkspace: event.target.checked }))
                      }
                    />
                    Restore workspace files
                  </label>
                  <label className="settings-check" htmlFor="restore-database">
                    <input
                      id="restore-database"
                      type="checkbox"
                      checked={restoreForm.restoreDatabase}
                      onChange={(event) =>
                        setRestoreForm((current) => ({
                          ...current,
                          restoreDatabase: event.target.checked,
                          switchConnection: event.target.checked ? current.switchConnection : false
                        }))
                      }
                    />
                    Restore database into a fresh fuse_restore database
                  </label>
                  <label className="settings-check" htmlFor="restore-switch">
                    <input
                      id="restore-switch"
                      type="checkbox"
                      disabled={!restoreForm.restoreDatabase}
                      checked={restoreForm.restoreDatabase && restoreForm.switchConnection}
                      onChange={(event) =>
                        setRestoreForm((current) => ({ ...current, switchConnection: event.target.checked }))
                      }
                    />
                    Switch the .env database connection after restore (requires restart)
                  </label>
                  <label className="settings-field" htmlFor="restore-confirmation">
                    Type RESTORE to confirm
                    <input
                      id="restore-confirmation"
                      type="text"
                      autoComplete="off"
                      value={restoreForm.confirmation}
                      onChange={(event) =>
                        setRestoreForm((current) => ({ ...current, confirmation: event.target.value }))
                      }
                    />
                  </label>
                  <p className="settings-note">
                    Restoring replaces the memory directory (and workspace if selected) and keeps the previous copy beside it. Existing backups are never deleted.
                  </p>
                  {restoreNotice && <p role="status" className="setup-message">{restoreNotice}</p>}
                  {restoreError && <p role="alert" className="setup-alert">{restoreError}</p>}
                  {restorePaths.memory && (
                    <p role="status" className="settings-note">
                      Previous memory retained at <code>{restorePaths.memory}</code>
                    </p>
                  )}
                  {restorePaths.workspace && (
                    <p role="status" className="settings-note">
                      Previous workspace retained at <code>{restorePaths.workspace}</code>
                    </p>
                  )}
                </form>
              )}
              <p className="settings-note">System backups are stored under <code>backups/system</code> in the configured memory folder.</p>
            </section>

            <section className="settings-card" aria-labelledby="limits-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">ENVIRONMENT</p>
                  <h2 id="limits-heading">Agent limits</h2>
                </div>
              </div>
              <dl className="settings-kv">
                <div><dt>Worker concurrency</dt><dd>{settings.limits.workerConcurrency}</dd></div>
                <div><dt>Max agent steps</dt><dd>{settings.limits.maxAgentSteps}</dd></div>
                <div><dt>Context token budget</dt><dd>{settings.limits.contextTokenBudget.toLocaleString("en-US")}</dd></div>
                <div><dt>Artifact retention days</dt><dd>{settings.limits.artifactRetentionDays}</dd></div>
                <div><dt>Approval TTL hours</dt><dd>{settings.limits.approvalTtlHours}</dd></div>
                <div><dt>Web port</dt><dd>{settings.limits.webPort}</dd></div>
                <div><dt>Database port</dt><dd>{settings.limits.dbPort}</dd></div>
                <div><dt>Ollama endpoint</dt><dd><code>{settings.limits.ollamaEndpoint}</code></dd></div>
              </dl>
              <p className="settings-note">Environment values; edit <code>.env</code> and restart FUSE to change them.</p>
            </section>

            <section className="settings-card" aria-labelledby="quiet-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">PROACTIVITY</p>
                  <h2 id="quiet-heading">Quiet hours</h2>
                </div>
              </div>
              <form className="settings-form" onSubmit={(event) => void saveQuietHours(event)}>
                <label className="settings-check" htmlFor="quiet-enabled">
                  <input
                    id="quiet-enabled"
                    type="checkbox"
                    checked={quietForm.enabled}
                    onChange={(event) => setQuietForm((current) => ({ ...current, enabled: event.target.checked }))}
                  />
                  Enable quiet hours
                </label>
                <div className="settings-form-row">
                  <label className="settings-field" htmlFor="quiet-start">
                    Start
                    <input
                      id="quiet-start"
                      type="time"
                      value={quietForm.start}
                      onChange={(event) => setQuietForm((current) => ({ ...current, start: event.target.value }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="quiet-end">
                    End
                    <input
                      id="quiet-end"
                      type="time"
                      value={quietForm.end}
                      onChange={(event) => setQuietForm((current) => ({ ...current, end: event.target.value }))}
                    />
                  </label>
                  <button type="submit" className="primary-button" disabled={quietSaving}>
                    {quietSaving ? "Saving…" : "Save quiet hours"}
                  </button>
                </div>
                {quietNotice && <p role="status" className="setup-message">{quietNotice}</p>}
                {quietError && <p role="alert" className="setup-alert">{quietError}</p>}
              </form>
            </section>

            <section className="settings-card" aria-labelledby="dream-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">MEMORY DREAMING</p>
                  <h2 id="dream-heading">Dream schedule</h2>
                </div>
              </div>
              <form className="settings-form" onSubmit={(event) => void saveDreamSchedule(event)}>
                <label className="settings-check" htmlFor="dream-enabled">
                  <input
                    id="dream-enabled"
                    type="checkbox"
                    checked={dreamForm.enabled}
                    onChange={(event) => setDreamForm((current) => ({ ...current, enabled: event.target.checked }))}
                  />
                  Enable dream schedule
                </label>
                <div className="settings-form-row">
                  <label className="settings-field" htmlFor="dream-interval">
                    Interval (hours)
                    <input
                      id="dream-interval"
                      type="number"
                      min={1}
                      max={720}
                      step={1}
                      value={dreamForm.intervalHours}
                      onChange={(event) => setDreamForm((current) => ({ ...current, intervalHours: Number(event.target.value) }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="dream-lookback">
                    Lookback (days)
                    <input
                      id="dream-lookback"
                      type="number"
                      min={1}
                      max={31}
                      step={1}
                      value={dreamForm.lookbackDays}
                      onChange={(event) => setDreamForm((current) => ({ ...current, lookbackDays: Number(event.target.value) }))}
                    />
                  </label>
                  <label className="settings-field" htmlFor="dream-batch">
                    Batch limit (1–20)
                    <input
                      id="dream-batch"
                      type="number"
                      min={1}
                      max={20}
                      step={1}
                      value={dreamForm.batchLimit}
                      onChange={(event) => setDreamForm((current) => ({ ...current, batchLimit: Number(event.target.value) }))}
                    />
                  </label>
                </div>
                <div className="settings-form-actions">
                  <button type="submit" className="primary-button" disabled={dreamSaving}>
                    {dreamSaving ? "Saving…" : "Save dream schedule"}
                  </button>
                  <a className="subtle-button settings-link-button" href="/memory">Open Memory</a>
                </div>
                {dreamNotice && <p role="status" className="setup-message">{dreamNotice}</p>}
                {dreamError && <p role="alert" className="setup-alert">{dreamError}</p>}
              </form>
              <div className="settings-run-status">
                {settings.latestScheduledRun ? (
                  <p className="settings-note">
                    Latest scheduled run: <strong>{settings.latestScheduledRun.status}</strong> · {formatDate(settings.latestScheduledRun.createdAt)}
                    {settings.latestScheduledRun.summary ? ` — ${settings.latestScheduledRun.summary}` : ""}
                    {settings.latestScheduledRun.error ? ` — ${settings.latestScheduledRun.error}` : ""}
                  </p>
                ) : (
                  <p className="settings-note">No scheduled dream run yet.</p>
                )}
                {settings.activeDreamRun && (
                  <p className="settings-note">
                    Dream run in progress: <strong>{settings.activeDreamRun.status}</strong> since {formatDate(settings.activeDreamRun.createdAt)}.
                  </p>
                )}
              </div>
            </section>

            <section className="settings-card" aria-labelledby="models-link-heading">
              <div className="setup-card-heading">
                <div>
                  <p className="setup-eyebrow">ROUTING</p>
                  <h2 id="models-link-heading">Models</h2>
                </div>
              </div>
              <p className="settings-note">Inspect installed and running models, assign roles and run a test request.</p>
              <a className="primary-button settings-action-link" href="/models">Manage model roles</a>
            </section>
          </div>
        )}
      </section>
    </AppShell>
  );
}
