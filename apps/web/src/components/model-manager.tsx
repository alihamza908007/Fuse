"use client";

import AppShell from "./app-shell";
import { useCallback, useEffect, useState } from "react";
import {
  MODEL_ROLE_LABELS,
  MODEL_ROLE_NAMES,
  MODEL_ROLE_REQUIRED_CAPABILITIES,
  supportsRoleCapabilities,
  type ModelRoleName
} from "@fuse/contracts/roles";
import { sortInstalledModels } from "../lib/model-health";
import { EmptyState, ErrorNotice, LoadingBlock } from "./ui-states";

type RoleName = ModelRoleName;
type ModelInfo = {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  capabilities: string[];
  contextLength: number | null;
  parameterSize: string | null;
  quantization: string | null;
};
type Role = { role: RoleName; modelName: string | null; enabled: boolean; requiredCapabilities: string[] };
type RunningModel = {
  name: string;
  sizeBytes: number;
  sizeVramBytes: number;
  digest: string | null;
  expiresAt: string | null;
  parameterSize: string | null;
  quantization: string | null;
};
type PsResponse = {
  models: RunningModel[];
  totalSizeBytes: number;
  totalVramBytes: number;
  systemMemoryBytes: number;
  pressure: "low" | "elevated" | "high";
  warnings: string[];
};
type Status = {
  ollamaReachable: boolean;
  workerOnline: boolean;
  databaseReady: boolean;
  missingRoles: RoleName[];
};
type TestResult = { ok: true; model: string; role?: RoleName; latencyMs: number; reply: string };
type RoleFeedback = { saving: boolean; notice: string; error: string };

const TEST_ROLES: RoleName[] = MODEL_ROLE_NAMES.filter((role) =>
  MODEL_ROLE_REQUIRED_CAPABILITIES[role].includes("completion")
);

function defaultRoles(): Role[] {
  return MODEL_ROLE_NAMES.map((role) => ({
    role,
    modelName: null,
    enabled: true,
    requiredCapabilities: [...MODEL_ROLE_REQUIRED_CAPABILITIES[role]]
  }));
}

function emptyRoleFeedback(): Record<RoleName, RoleFeedback> {
  return Object.fromEntries(
    MODEL_ROLE_NAMES.map((role) => [role, { saving: false, notice: "", error: "" }])
  ) as Record<RoleName, RoleFeedback>;
}

function normalizeRoles(input: unknown): Role[] {
  const loaded = Array.isArray(input) ? (input as Partial<Role>[]) : [];
  return MODEL_ROLE_NAMES.map((role) => {
    const match = loaded.find((item) => item.role === role);
    if (!match) {
      return {
        role,
        modelName: null,
        enabled: true,
        requiredCapabilities: [...MODEL_ROLE_REQUIRED_CAPABILITIES[role]]
      };
    }
    return {
      role,
      modelName: typeof match.modelName === "string" && match.modelName.length > 0 ? match.modelName : null,
      enabled: Boolean(match.enabled),
      requiredCapabilities: Array.isArray(match.requiredCapabilities)
        ? match.requiredCapabilities.filter((capability): capability is string => typeof capability === "string")
        : [...MODEL_ROLE_REQUIRED_CAPABILITIES[role]]
    };
  });
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null);
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  return typeof message === "string" && message.length > 0 ? message : fallback;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

function formatContext(contextLength: number | null): string {
  return contextLength === null ? "Context unknown" : `${contextLength.toLocaleString("en-US")} tokens`;
}

function formatExpiry(expiresAt: string | null): string {
  if (!expiresAt) return "No expiry reported";
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return "No expiry reported";
  return `Expires ${date.toLocaleString()}`;
}

function pressureLabel(pressure: PsResponse["pressure"]): string {
  return pressure[0]!.toUpperCase() + pressure.slice(1);
}

export default function ModelManager() {
  const [installed, setInstalled] = useState<ModelInfo[] | null>(null);
  const [installedError, setInstalledError] = useState("");
  const [roles, setRoles] = useState<Role[]>(() => defaultRoles());
  const [rolesError, setRolesError] = useState("");
  const [roleFeedback, setRoleFeedback] = useState<Record<RoleName, RoleFeedback>>(() => emptyRoleFeedback());
  const [running, setRunning] = useState<PsResponse | null>(null);
  const [runningError, setRunningError] = useState("");
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState("");
  const [testTarget, setTestTarget] = useState("role:primary");
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [testError, setTestError] = useState("");
  const [pending, setPending] = useState(false);

  const loadInstalled = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/models", { cache: "no-store" });
      if (!response.ok) {
        setInstalledError(await readErrorMessage(response, "Could not load installed models."));
        return;
      }
      setInstalled(sortInstalledModels((await response.json()) as ModelInfo[]));
      setInstalledError("");
    } catch {
      setInstalledError("Could not load installed models.");
    }
  }, []);

  const loadRoles = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/models/roles", { cache: "no-store" });
      if (!response.ok) {
        setRolesError(await readErrorMessage(response, "Could not load model roles."));
        return;
      }
      setRoles(normalizeRoles(await response.json()));
      setRolesError("");
    } catch {
      setRolesError("Could not load model roles.");
    }
  }, []);

  const loadRunning = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/models/ps", { cache: "no-store" });
      if (!response.ok) {
        setRunningError(await readErrorMessage(response, "Could not load running models."));
        return;
      }
      setRunning((await response.json()) as PsResponse);
      setRunningError("");
    } catch {
      setRunningError("Could not load running models.");
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/status", { cache: "no-store" });
      if (!response.ok) {
        setStatusError(await readErrorMessage(response, "Could not load connection status."));
        return;
      }
      setStatus((await response.json()) as Status);
      setStatusError("");
    } catch {
      setStatusError("Could not load connection status.");
    }
  }, []);

  const refresh = useCallback(() => {
    void Promise.all([loadInstalled(), loadRoles(), loadRunning(), loadStatus()]);
  }, [loadInstalled, loadRoles, loadRunning, loadStatus]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function saveRole(roleName: RoleName) {
    const role = roles.find((item) => item.role === roleName);
    if (!role) return;
    setRoleFeedback((current) => ({
      ...current,
      [roleName]: { saving: true, notice: "", error: "" }
    }));
    try {
      const response = await fetch("/api/v1/models/roles", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roles: [{ role: role.role, modelName: role.modelName, enabled: role.enabled }]
        })
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
        throw new Error(typeof message === "string" && message.length > 0 ? message : "Could not save model roles.");
      }
      const saved = normalizeRoles(body).find((item) => item.role === roleName);
      if (saved) {
        setRoles((current) =>
          current.map((item) =>
            item.role === roleName
              ? { ...item, modelName: saved.modelName, enabled: saved.enabled }
              : item
          )
        );
      }
      setRoleFeedback((current) => ({
        ...current,
        [roleName]: { saving: false, notice: `${MODEL_ROLE_LABELS[roleName]} saved.`, error: "" }
      }));
      void loadStatus();
    } catch (cause) {
      setRoleFeedback((current) => ({
        ...current,
        [roleName]: {
          saving: false,
          notice: "",
          error: cause instanceof Error ? cause.message : "Could not save model roles."
        }
      }));
    }
  }

  function clearRoleFeedback(role: RoleName) {
    setRoleFeedback((current) => {
      const existing = current[role];
      if (!existing.notice && !existing.error) return current;
      return { ...current, [role]: { ...existing, notice: "", error: "" } };
    });
  }

  function setRoleModel(role: RoleName, modelName: string) {
    clearRoleFeedback(role);
    setRoles((current) =>
      current.map((item) => (item.role === role ? { ...item, modelName: modelName || null } : item))
    );
  }

  function setRoleEnabled(role: RoleName, enabled: boolean) {
    clearRoleFeedback(role);
    setRoles((current) => current.map((item) => (item.role === role ? { ...item, enabled } : item)));
  }

  async function runTest() {
    setPending(true);
    setTestResult(null);
    setTestError("");
    try {
      const separator = testTarget.indexOf(":");
      const kind = testTarget.slice(0, separator);
      const value = testTarget.slice(separator + 1);
      const requestBody = kind === "role" ? { role: value } : { model: value };
      const response = await fetch("/api/v1/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody)
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
        throw new Error(typeof message === "string" && message.length > 0 ? message : "The model test failed.");
      }
      setTestResult(body as TestResult);
    } catch (cause) {
      setTestError(cause instanceof Error ? cause.message : "The model test failed.");
    } finally {
      setPending(false);
    }
  }

  const primaryRole = roles.find((role) => role.role === "primary");
  const primaryModel = installed?.find((model) => model.name === primaryRole?.modelName);
  const primaryLacksTools = Boolean(
    status?.missingRoles.includes("primary") ||
      (primaryModel && !primaryModel.capabilities.includes("tools"))
  );

  return (
    <AppShell active="/models" className="models-page">
      <section className="models-content">
        <div className="models-heading">
          <div>
            <p className="setup-eyebrow">MODEL OPERATIONS</p>
            <h1>Model Management</h1>
            <p>Inspect installed and running models, assign roles, and send a test request.</p>
          </div>
          <button type="button" className="subtle-button" onClick={refresh}>
            Refresh
          </button>
        </div>

        <div className="models-grid">
          <section className="model-card" aria-labelledby="connection-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">RUNTIME</p>
                <h2 id="connection-heading">Connection</h2>
              </div>
            </div>
            {status === null && !statusError && <LoadingBlock label="Checking connections…" />}
            {statusError && <ErrorNotice message={statusError} onRetry={() => void loadStatus()} />}
            {status && (
              <ul className="readiness-list">
                <li>
                  <span className={`readiness-dot ${status.ollamaReachable ? "ready" : "missing"}`} aria-hidden="true" />
                  <span>Ollama</span>
                  <strong>{status.ollamaReachable ? "Connected" : "Offline"}</strong>
                </li>
                <li>
                  <span className={`readiness-dot ${status.workerOnline ? "ready" : "missing"}`} aria-hidden="true" />
                  <span>Worker</span>
                  <strong>{status.workerOnline ? "Online" : "Offline"}</strong>
                </li>
                <li>
                  <span className={`readiness-dot ${status.databaseReady ? "ready" : "missing"}`} aria-hidden="true" />
                  <span>Database</span>
                  <strong>{status.databaseReady ? "Ready" : "Unavailable"}</strong>
                </li>
              </ul>
            )}
          </section>

          <section className="model-card" aria-labelledby="running-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">MEMORY PRESSURE</p>
                <h2 id="running-heading">Running models</h2>
              </div>
              {running && (
                <span className={`model-badge pressure-${running.pressure}`}>{pressureLabel(running.pressure)}</span>
              )}
            </div>
            {running === null && !runningError && <LoadingBlock label="Loading running models…" />}
            {runningError && <ErrorNotice message={runningError} onRetry={() => void loadRunning()} />}
            {running && (
              <>
                <p className="model-summary">
                  {running.models.length} loaded · {formatSize(running.totalSizeBytes)} total ·{" "}
                  {formatSize(running.totalVramBytes)} VRAM · {formatSize(running.systemMemoryBytes)} system memory
                </p>
                {running.models.length === 0 ? (
                  <EmptyState title="No models are currently loaded in Ollama." />
                ) : (
                  <ul className="model-list">
                    {running.models.map((model) => (
                      <li key={model.name} className="model-item">
                        <div className="model-item-head">
                          <strong>{model.name}</strong>
                          {model.parameterSize && <span className="model-badge">{model.parameterSize}</span>}
                        </div>
                        <p className="model-meta">
                          {formatSize(model.sizeBytes)} · {formatSize(model.sizeVramBytes)} VRAM
                          {model.quantization ? ` · ${model.quantization}` : ""}
                        </p>
                        <p className="model-meta">{formatExpiry(model.expiresAt)}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {running.warnings.length > 0 && (
                  <div className="model-warnings" role="status">
                    {running.warnings.map((warning) => (
                      <p key={warning} className="model-warning">{warning}</p>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          <section className="model-card" aria-labelledby="installed-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">OLLAMA LIBRARY</p>
                <h2 id="installed-heading">Installed models</h2>
              </div>
              {installed && <span className="model-count">{installed.length} installed</span>}
            </div>
            {installed === null && !installedError && <LoadingBlock label="Loading installed models…" />}
            {installedError && <ErrorNotice message={installedError} onRetry={() => void loadInstalled()} />}
            {installed && installed.length === 0 && (
              <EmptyState title="No models are installed in Ollama." />
            )}
            {installed && installed.length > 0 && (
              <ul className="model-list">
                {installed.map((model) => (
                  <li key={model.name} className="model-item">
                    <div className="model-item-head">
                      <strong>{model.name}</strong>
                      <span className="model-meta">{formatSize(model.sizeBytes)}</span>
                    </div>
                    <p className="model-meta">
                      {model.parameterSize ?? "Unknown size"}
                      {model.quantization ? ` · ${model.quantization}` : ""} · {formatContext(model.contextLength)}
                    </p>
                    <div className="model-badges">
                      {model.capabilities.length === 0 ? (
                        <span className="model-badge">No capabilities reported</span>
                      ) : (
                        model.capabilities.map((capability) => (
                          <span key={capability} className="model-badge">{capability}</span>
                        ))
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="model-card" aria-labelledby="roles-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">ROUTING</p>
                <h2 id="roles-heading">Model roles</h2>
              </div>
            </div>
            {status && status.missingRoles.length > 0 && (
              <p className="model-warning">
                Missing model roles: {status.missingRoles.join(", ")}.{" "}
                {primaryLacksTools ? "Without a tool-capable primary model, chat runs in chat-only mode." : "Assign models below to complete routing."}
              </p>
            )}
            {rolesError && <p role="alert" className="setup-alert">{rolesError}</p>}
            <div className="role-grid">
              {roles.map((role) => {
                const selected = role.modelName ?? "";
                const feedback = roleFeedback[role.role];
                const compatible = (installed ?? []).filter((model) =>
                  supportsRoleCapabilities(role.role, model.capabilities)
                );
                const currentIncompatible = selected !== "" && !compatible.some((model) => model.name === selected);
                return (
                  <div className="role-field" key={role.role}>
                    <div className="role-field-head">
                      <label htmlFor={`role-${role.role}`}>{MODEL_ROLE_LABELS[role.role]}</label>
                      <label className="role-enabled">
                        <input
                          type="checkbox"
                          checked={role.enabled}
                          aria-label={`Enable ${MODEL_ROLE_LABELS[role.role]}`}
                          onChange={(event) => setRoleEnabled(role.role, event.target.checked)}
                        />
                        <span>Enabled</span>
                      </label>
                    </div>
                    <select
                      id={`role-${role.role}`}
                      aria-label={MODEL_ROLE_LABELS[role.role]}
                      value={selected}
                      onChange={(event) => setRoleModel(role.role, event.target.value)}
                    >
                      <option value="">Not assigned</option>
                      {currentIncompatible && (
                        <option value={selected}>{selected} (incompatible)</option>
                      )}
                      {compatible.map((model) => (
                        <option key={model.name} value={model.name}>
                          {model.name}
                          {model.parameterSize ? ` · ${model.parameterSize}` : ""}
                        </option>
                      ))}
                    </select>
                    <small>
                      {compatible.length > 0
                        ? `${compatible.length} compatible model${compatible.length === 1 ? "" : "s"}`
                        : `No models with ${MODEL_ROLE_REQUIRED_CAPABILITIES[role.role].join(" + ")} capability`}
                    </small>
                    <div className="role-save-row">
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => void saveRole(role.role)}
                        disabled={feedback.saving}
                        aria-label={`Save ${MODEL_ROLE_LABELS[role.role]}`}
                      >
                        {feedback.saving ? "Saving…" : "Save role"}
                      </button>
                      {feedback.notice && (
                        <span role="status" className="role-feedback role-feedback-ok">{feedback.notice}</span>
                      )}
                      {feedback.error && (
                        <span role="alert" className="role-feedback role-feedback-error">{feedback.error}</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="model-card" aria-labelledby="test-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">SMOKE TEST</p>
                <h2 id="test-heading">Test request</h2>
              </div>
            </div>
            <p className="setup-empty">Send a short completion request through a role or a specific model.</p>
            <div className="test-controls">
              <select aria-label="Test target" value={testTarget} onChange={(event) => setTestTarget(event.target.value)}>
                <optgroup label="Roles">
                  {TEST_ROLES.map((role) => (
                    <option key={`role:${role}`} value={`role:${role}`}>
                      {MODEL_ROLE_LABELS[role]}
                    </option>
                  ))}
                </optgroup>
                {installed && installed.length > 0 && (
                  <optgroup label="Models">
                    {installed.map((model) => (
                      <option key={`model:${model.name}`} value={`model:${model.name}`}>
                        {model.name}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              <button
                type="button"
                className="primary-button"
                onClick={() => void runTest()}
                disabled={pending}
              >
                {pending ? "Testing…" : "Run test"}
              </button>
            </div>
            {testError && <p role="alert" className="setup-alert">{testError}</p>}
            {testResult && (
              <div className="test-result" role="status">
                <p>
                  <strong>{testResult.model}</strong>
                  {testResult.role ? ` (${testResult.role})` : ""} replied in {testResult.latencyMs} ms
                </p>
                <p className="test-reply">{testResult.reply || "(empty reply)"}</p>
              </div>
            )}
          </section>
        </div>
      </section>
    </AppShell>
  );
}
