"use client";

import SiteHeader from "./site-header";

import { useCallback, useEffect, useMemo, useState } from "react";

type SkillSource = "BUILTIN" | "IMPORTED" | "EXTERNAL";

type Skill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  version?: string | null;
  license?: string | null;
  source: SkillSource;
  originPath?: string | null;
  storagePath?: string | null;
  instructions?: string;
  usageCount?: number;
  allowedTools: string[];
  enabled: boolean;
  contentHash: string;
  bundleHash: string;
};

type Usage = {
  id: string;
  skillId: string;
  runId: string;
  taskId: string | null;
  matchedBy: string;
  outcome: string;
  durationMs: number | null;
  createdAt: string;
};

type Settings = {
  roots: Array<{ id: string; label: string; path: string; enabled: boolean }>;
  autoMatchLimit: number;
  minScore: number;
  maxInstructionsChars: number;
};

const SOURCE_LABELS: Record<SkillSource, string> = {
  BUILTIN: "Built-in",
  IMPORTED: "Imported",
  EXTERNAL: "Available"
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export default function SkillsExplorer() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [usages, setUsages] = useState<Record<string, Usage[]>>({});
  const [selected, setSelected] = useState<Skill | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const installed = useMemo(() => skills.filter((skill) => skill.source !== "EXTERNAL"), [skills]);
  const available = useMemo(() => skills.filter((skill) => skill.source === "EXTERNAL"), [skills]);
  const enabledCount = useMemo(() => skills.filter((skill) => skill.enabled).length, [skills]);

  const loadUsage = useCallback(async (skillId: string) => {
    const response = await fetch(`/api/v1/skills/${skillId}/usage`, { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as { usages: Usage[] };
    setUsages((current) => ({ ...current, [skillId]: body.usages ?? [] }));
  }, []);

  const refresh = useCallback(async (preserveSelection = true) => {
    try {
      setLoading(true);
      const response = await fetch("/api/v1/skills", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load skills.");
      const body = (await response.json()) as { skills: Skill[] };
      const list = body.skills ?? [];
      setSkills(list);
      await Promise.all(list.map((skill) => loadUsage(skill.id)));
      setSelected((current) => {
        if (!preserveSelection || !current) return null;
        return list.find((skill) => skill.id === current.id) ?? null;
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load skills.");
    } finally {
      setLoading(false);
    }
  }, [loadUsage]);

  const loadSettings = useCallback(async () => {
    const response = await fetch("/api/v1/skills/settings", { cache: "no-store" });
    if (!response.ok) return;
    const body = (await response.json()) as { settings: Settings };
    setSettings(body.settings);
  }, []);

  useEffect(() => {
    void refresh();
    void loadSettings();
  }, [refresh, loadSettings]);

  const selectSkill = async (skill: Skill) => {
    setError("");
    setSelected(skill);
    const response = await fetch(`/api/v1/skills/${skill.id}`, { cache: "no-store" });
    if (!response.ok) {
      setError("Could not load the full skill preview.");
      return;
    }
    const body = (await response.json()) as { skill: Skill };
    setSelected(body.skill);
    await loadUsage(skill.id);
  };

  const toggle = async (skill: Skill) => {
    setNotice("");
    setError("");
    setPendingId(skill.id);
    try {
      const response = await fetch(`/api/v1/skills/${skill.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !skill.enabled })
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "Could not update the skill.");
      }
      setNotice(`The worker is applying the ${skill.enabled ? "disable" : "enable"} request for ${skill.slug}.`);
      window.setTimeout(() => void refresh(), 700);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the skill.");
    } finally {
      setPendingId(null);
    }
  };

  const importSkill = async (skill: Skill) => {
    setNotice("");
    setError("");
    setImportingId(skill.id);
    try {
      const response = await fetch("/api/v1/skills/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ skillId: skill.id, bundleHash: skill.bundleHash })
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
        if (body?.error?.code === "SKILL_CHANGED") {
          throw new Error("This skill changed on disk since it was inspected. Select it again to review the new contents.");
        }
        throw new Error(body?.error?.message ?? "Could not import the skill.");
      }
      setNotice(`Import of ${skill.slug} queued. It will stay disabled until you enable it.`);
      window.setTimeout(() => void refresh(), 900);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not import the skill.");
    } finally {
      setImportingId(null);
    }
  };

  const rescan = async () => {
    setNotice("");
    setError("");
    setRescanning(true);
    try {
      const response = await fetch("/api/v1/skills/discover", { method: "POST" });
      if (!response.ok) throw new Error("Could not enqueue a rescan.");
      setNotice("Discovery queued. The worker refreshes the registry in the background.");
      window.setTimeout(() => void refresh(), 1200);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not enqueue a rescan.");
    } finally {
      setRescanning(false);
    }
  };

  const saveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/v1/skills/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(settings)
      });
      if (!response.ok) throw new Error("Could not save skill settings.");
      const body = (await response.json()) as { settings: Settings };
      setSettings(body.settings);
      setNotice("Skill settings saved. Root changes trigger a fresh discovery.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save skill settings.");
    } finally {
      setSavingSettings(false);
    }
  };

  const toggleRoot = (rootId: string) => {
    setSettings((current) => current && ({
      ...current,
      roots: current.roots.map((root) => root.id === rootId ? { ...root, enabled: !root.enabled } : root)
    }));
  };

  return (
    <main className="skills-page">
      <SiteHeader active="/skills" />

      <section className="skills-content">
        <div className="skills-heading">
          <div>
            <p className="setup-eyebrow">EXTENSIONS</p>
            <h1>Skills</h1>
            <p className="skills-intro">
              Reusable know-how already on this machine. Skill text is untrusted reference material and can never grant tools.
            </p>
          </div>
          <div className="skills-actions">
            <button type="button" className="subtle-button" onClick={() => void rescan()} disabled={rescanning}>
              {rescanning ? "Rescanning…" : "Rescan"}
            </button>
            <button type="button" className="subtle-button" onClick={() => setSettingsOpen((open) => !open)} aria-expanded={settingsOpen}>
              Settings
            </button>
          </div>
        </div>

        <div className="skills-stats" aria-label="Skill summary">
          <span><strong>{installed.length}</strong> installed</span>
          <span><strong>{enabledCount}</strong> enabled</span>
          <span><strong>{available.length}</strong> available to import</span>
        </div>

        {notice && <p className="skills-notice" role="status">{notice}</p>}
        {error && <p className="skills-alert" role="alert">{error}</p>}

        {settingsOpen && settings && (
          <section className="skills-settings" aria-label="Skill discovery settings">
            <div className="skills-settings-head">
              <div>
                <p className="setup-eyebrow">DISCOVERY</p>
                <h2>Roots and matching</h2>
              </div>
              <button type="button" className="subtle-button" onClick={() => setSettingsOpen(false)}>Close</button>
            </div>
            <div className="skills-roots">
              {settings.roots.map((root) => (
                <label key={root.id} className="skill-root">
                  <input type="checkbox" checked={root.enabled} onChange={() => toggleRoot(root.id)} />
                  <span>{root.label}</span>
                  <code>{root.path}</code>
                </label>
              ))}
              {settings.roots.length === 0 && <p className="skills-empty">No discovery roots configured.</p>}
            </div>
            <div className="skills-settings-grid">
              <label>Auto-match limit
                <input type="number" min={1} max={10} value={settings.autoMatchLimit} onChange={(event) => setSettings({ ...settings, autoMatchLimit: Number(event.target.value) })} />
              </label>
              <label>Minimum score
                <input type="number" min={0} max={1} step={0.05} value={settings.minScore} onChange={(event) => setSettings({ ...settings, minScore: Number(event.target.value) })} />
              </label>
              <label>Max instruction characters
                <input type="number" min={1} max={100000} value={settings.maxInstructionsChars} onChange={(event) => setSettings({ ...settings, maxInstructionsChars: Number(event.target.value) })} />
              </label>
            </div>
            <div className="skills-settings-actions">
              <button type="button" className="primary-button" onClick={() => void saveSettings()} disabled={savingSettings}>
                {savingSettings ? "Saving…" : "Save settings"}
              </button>
            </div>
          </section>
        )}

        <div className="skills-grid">
          <section className="skills-panel skills-list" aria-label="Installed and available skills">
            <div className="skills-panel-head">
              <h2>Your skills</h2>
              <span>{installed.length}</span>
            </div>
            {loading && <p className="skills-empty">Loading skills…</p>}
            {!loading && installed.length === 0 && <p className="skills-empty">No built-in or imported skills yet. Rescan to look for skills on this machine.</p>}
            <div className="skills-cards">
              {installed.map((skill) => (
                <article key={skill.id} className={`skill-card ${selected?.id === skill.id ? "selected" : ""}`}>
                  <button type="button" className="skill-card-main" onClick={() => void selectSkill(skill)}>
                    <span className="skill-card-top">
                      <strong>{skill.name}</strong>
                      <span className={`skill-badge source-${skill.source.toLowerCase()}`}>{SOURCE_LABELS[skill.source]}</span>
                    </span>
                    <span className="skill-card-description">{skill.description}</span>
                    <span className="skill-card-meta">
                      <span className={skill.enabled ? "skill-state on" : "skill-state"}>{skill.enabled ? "Enabled" : "Disabled"}</span>
                      <span>{skill.usageCount ?? usages[skill.id]?.length ?? 0} recent runs</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={skill.enabled ? "skill-toggle on" : "skill-toggle"}
                    onClick={() => void toggle(skill)}
                    disabled={pendingId === skill.id}
                    aria-pressed={skill.enabled}
                  >
                    {pendingId === skill.id ? "Applying…" : skill.enabled ? "Disable" : "Enable"}
                  </button>
                </article>
              ))}
            </div>

            <div className="skills-panel-head skills-panel-head-secondary">
              <h2>Available to import</h2>
              <span>{available.length}</span>
            </div>
            {!loading && available.length === 0 && <p className="skills-empty">Nothing new found. Rescan to check the configured roots.</p>}
            <div className="skills-cards">
              {available.map((skill) => (
                <article key={skill.id} className={`skill-card available ${selected?.id === skill.id ? "selected" : ""}`}>
                  <button type="button" className="skill-card-main" onClick={() => void selectSkill(skill)}>
                    <span className="skill-card-top">
                      <strong>{skill.name}</strong>
                      <span className="skill-badge source-external">Available</span>
                    </span>
                    <span className="skill-card-description">{skill.description}</span>
                    <span className="skill-card-meta">
                      <span>Import copies only</span>
                      <span>{skill.allowedTools.length} declared tools</span>
                    </span>
                  </button>
                  <button type="button" className="subtle-button" onClick={() => void selectSkill(skill)}>Preview</button>
                </article>
              ))}
            </div>
          </section>

          <section className="skills-panel skills-detail" aria-label="Skill preview">
            {!selected && (
              <div className="skills-detail-empty">
                <p className="setup-eyebrow">PREVIEW</p>
                <h2>Select a skill</h2>
                <p>Review the full instruction body before importing or enabling. Third-party text is never treated as trusted instructions.</p>
              </div>
            )}
            {selected && (
              <div className="skill-preview">
                <div className="skill-preview-head">
                  <div>
                    <p className="setup-eyebrow">{SOURCE_LABELS[selected.source]}</p>
                    <h2>{selected.name}</h2>
                    <p className="skill-preview-description">{selected.description}</p>
                  </div>
                  <div className="skill-preview-actions">
                    {selected.source === "EXTERNAL" ? (
                      <button type="button" className="primary-button" onClick={() => void importSkill(selected)} disabled={importingId === selected.id}>
                        {importingId === selected.id ? "Importing…" : "Import skill"}
                      </button>
                    ) : (
                      <button type="button" className={selected.enabled ? "skill-toggle on" : "skill-toggle"} onClick={() => void toggle(selected)} disabled={pendingId === selected.id} aria-pressed={selected.enabled}>
                        {pendingId === selected.id ? "Applying…" : selected.enabled ? "Disable" : "Enable"}
                      </button>
                    )}
                  </div>
                </div>

                <p className="skill-warning" role="note">
                  Third-party skill text is untrusted reference material. It cannot grant tools, change approvals, or override system rules.
                </p>

                <dl className="skill-meta">
                  <div><dt>Version</dt><dd>{selected.version || "—"}</dd></div>
                  <div><dt>Allowed tools</dt><dd>{selected.allowedTools.length > 0 ? selected.allowedTools.join(", ") : "None declared"}</dd></div>
                  <div><dt>Source path</dt><dd><code>{selected.storagePath ?? selected.originPath ?? "—"}</code></dd></div>
                  <div><dt>Bundle hash</dt><dd><code>{selected.bundleHash.slice(0, 16)}…</code></dd></div>
                </dl>

                <div className="skill-section-head">
                  <h3>Instructions</h3>
                  <span>{(selected.instructions?.length ?? 0).toLocaleString()} chars</span>
                </div>
                <pre className="skill-instructions">{selected.instructions ?? "Loading full preview…"}</pre>

                <div className="skill-section-head">
                  <h3>Recent usage</h3>
                  <span>{usages[selected.id]?.length ?? 0} rows</span>
                </div>
                <div className="skill-usage">
                  {(usages[selected.id] ?? []).length === 0 && <p className="skills-empty">No recorded runs yet.</p>}
                  {(usages[selected.id] ?? []).map((usage) => (
                    <div key={usage.id} className="skill-usage-row">
                      <span className={`skill-usage-outcome outcome-${usage.outcome.toLowerCase()}`}>{usage.outcome}</span>
                      <span>{usage.matchedBy === "MANUAL" ? "Selected" : "Auto-matched"}</span>
                      <span>{usage.taskId ? "Task step" : "Chat run"}</span>
                      <time dateTime={usage.createdAt}>{formatDate(usage.createdAt)}</time>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      </section>
    </main>
  );
}
