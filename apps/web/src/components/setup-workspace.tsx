"use client";

import { useCallback, useEffect, useState } from "react";

type RoleName = "primary" | "fast" | "memory" | "embedding" | "vision";
type Model = { name: string; capabilities: string[]; parameterSize: string | null; contextLength: number | null };
type Role = { role: RoleName; modelName: string | null; enabled: boolean; requiredCapabilities: string[] };
type Status = { ollamaReachable: boolean; models: Model[]; roles: Role[]; missingRoles: RoleName[]; memoryReady: boolean; workspaceReady: boolean; workerOnline: boolean; databaseReady: boolean };
const roleNames: RoleName[] = ["primary", "fast", "memory", "embedding", "vision"];
const capabilityMap: Record<RoleName, string[]> = { primary: ["completion", "tools"], fast: ["completion"], memory: ["completion"], embedding: ["embedding"], vision: ["vision"] };
const labelMap: Record<RoleName, string> = { primary: "Primary agent model", fast: "Fast model", memory: "Memory model", embedding: "Embedding model", vision: "Vision model" };

export default function SetupWorkspace() {
  const [status, setStatus] = useState<Status | null>(null);
  const [roles, setRoles] = useState<Role[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [statusResponse, rolesResponse] = await Promise.all([
        fetch("/api/v1/status", { cache: "no-store" }),
        fetch("/api/v1/models/roles", { cache: "no-store" })
      ]);
      const [statusBody, rolesBody] = await Promise.all([statusResponse.json(), rolesResponse.json()]);
      if (!statusResponse.ok) throw new Error(statusBody.error?.message ?? "Could not load system status.");
      const loaded = rolesResponse.ok ? rolesBody as Role[] : [];
      const normalized = roleNames.map((role) => loaded.find((item) => item.role === role) ?? ({ role, modelName: null, enabled: true, requiredCapabilities: capabilityMap[role] }));
      setStatus(statusBody);
      setRoles(normalized);
      if (!statusBody.ollamaReachable) setMessage("Ollama is not reachable. Start Ollama to discover installed models.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load setup status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function bootstrap(target: "memory" | "workspace") {
    setMessage(""); setError("");
    try {
      const response = await fetch("/api/v1/setup/bootstrap", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Directory setup failed.");
      setMessage(`${target === "memory" ? "Memory" : "Workspace"} directory is ready.`);
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Directory setup failed."); }
  }

  async function saveRoles() {
    setSaving(true); setMessage(""); setError("");
    try {
      const response = await fetch("/api/v1/models/roles", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ roles }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? "Could not save model roles.");
      setRoles(body);
      setMessage("Model roles saved.");
      await refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not save model roles."); }
    finally { setSaving(false); }
  }

  function setRoleModel(role: RoleName, modelName: string) {
    setRoles((current) => current.map((item) => item.role === role ? { ...item, modelName: modelName || null, enabled: Boolean(modelName) } : item));
  }

  const checks = status ? [
    ["PostgreSQL database", status.databaseReady], ["Ollama service", status.ollamaReachable],
    ["Memory directory", status.memoryReady], ["Workspace directory", status.workspaceReady], ["Worker heartbeat", status.workerOnline]
  ] as const : [];

  return (
    <main className="setup-page">
      <header className="setup-top"><a href="/" className="setup-brand"><span>F</span> FUSE</a><div style={{ display: "flex", gap: 18 }}><a href="/tasks">Tasks</a><a href="/">Back to workspace <span aria-hidden="true">↗</span></a></div></header>
      <section className="setup-content">
        <p className="setup-eyebrow">LOCAL SYSTEM CONFIGURATION</p>
        <h1>Make FUSE yours.</h1>
        <p className="setup-intro">Connect your local services, choose installed models, and prepare the directories FUSE uses.</p>
        {loading && <p role="status" className="setup-status">Checking your system…</p>}
        {error && <p role="alert" className="setup-alert">{error}</p>}
        {message && <p role="status" className="setup-message">{message}</p>}

        {status && <section className="setup-card" aria-labelledby="readiness-heading">
          <div className="setup-card-heading"><div><p className="setup-eyebrow">READINESS</p><h2 id="readiness-heading">System checklist</h2></div><button className="subtle-button" onClick={() => void refresh()}>Refresh</button></div>
          <ul className="readiness-list">{checks.map(([label, ready]) => <li key={label}><span className={`readiness-dot ${ready ? "ready" : "missing"}`} aria-hidden="true" /><span>{label}</span><strong>{ready ? "Ready" : "Needs setup"}</strong></li>)}</ul>
          {!status.memoryReady && <button className="setup-action" onClick={() => void bootstrap("memory")}>Create memory directory</button>}
          {!status.workspaceReady && <button className="setup-action" onClick={() => void bootstrap("workspace")}>Create workspace directory</button>}
        </section>}

        {status && <section className="setup-card" aria-labelledby="models-heading">
          <div className="setup-card-heading"><div><p className="setup-eyebrow">MODEL ROUTING</p><h2 id="models-heading">Choose installed models</h2></div><span className="model-count">{status.models.length} discovered</span></div>
          {!status.ollamaReachable ? <p className="setup-empty">Ollama is not reachable. No models are assumed or downloaded by FUSE.</p> : status.models.length === 0 ? <p className="setup-empty">Ollama is online, but it has no installed models.</p> : <div className="role-grid">{roleNames.map((role) => {
            const options = status.models.filter((model) => capabilityMap[role].every((capability) => model.capabilities.includes(capability)));
            const selected = roles.find((item) => item.role === role)?.modelName ?? "";
            return <label className="role-field" key={role}><span>{labelMap[role]}</span><select aria-label={labelMap[role]} value={selected} onChange={(event) => setRoleModel(role, event.target.value)}><option value="">Not assigned</option>{options.map((model) => <option value={model.name} key={model.name}>{model.name}{model.parameterSize ? ` · ${model.parameterSize}` : ""}</option>)}</select><small>{options.length ? `${options.length} compatible model${options.length === 1 ? "" : "s"}` : `No models with ${capabilityMap[role].join(" + ")} capability`}</small></label>;
          })}</div>}
          <button className="primary-button" onClick={() => void saveRoles()} disabled={saving || !status.ollamaReachable || !roles.some((role) => role.modelName)}>{saving ? "Saving…" : "Save model roles"}</button>
        </section>}
      </section>
    </main>
  );
}
