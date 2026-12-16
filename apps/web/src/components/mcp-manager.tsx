"use client";

import SiteHeader from "./site-header";

import { useCallback, useEffect, useMemo, useState } from "react";

type SecretEntry = { key: string; value?: string };
type McpTool = {
  id: string;
  serverId: string;
  name: string;
  exposedName: string;
  description: string;
  inputSchema: unknown;
  enabled: boolean;
  exposable: boolean;
  blockedReason?: string | null;
  definitionHash: string;
  permissionVersion: number;
  discoveredAt: string;
};
type McpServer = {
  id: string;
  slug: string;
  name: string;
  transport: "STDIO" | "HTTP";
  command?: string | null;
  args: string[];
  env: SecretEntry[];
  url?: string | null;
  headers: SecretEntry[];
  enabled: boolean;
  authorizedAt?: string | null;
  allowPrivateNetwork?: boolean;
  status: "UNKNOWN" | "TEST_SUCCEEDED" | "ERROR";
  lastError?: string | null;
  lastCheckedAt?: string | null;
  toolsComplete: boolean;
  tools: McpTool[];
};
type PreviewResponse = {
  previewToken: string;
  expiresAt: string;
  revision: number;
  config: {
    transport: "STDIO" | "HTTP";
    command?: string | null;
    args: string[];
    env: SecretEntry[];
    url?: string | null;
    headers: SecretEntry[];
    allowPrivateNetwork: boolean;
  };
};
type KeyValueRow = { key: string; value: string };
type EditorState = {
  id: string | null;
  name: string;
  transport: "STDIO" | "HTTP";
  command: string;
  argsText: string;
  envRows: KeyValueRow[];
  url: string;
  headerRows: KeyValueRow[];
  allowPrivateNetwork: boolean;
  clearEnv: boolean;
  clearHeaders: boolean;
};

const EMPTY_EDITOR: EditorState = {
  id: null,
  name: "",
  transport: "STDIO",
  command: "",
  argsText: "",
  envRows: [{ key: "", value: "" }],
  url: "",
  headerRows: [{ key: "", value: "" }],
  allowPrivateNetwork: false,
  clearEnv: false,
  clearHeaders: false
};

function errorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "error" in body) {
    const error = (body as { error?: { message?: unknown } }).error;
    if (error && typeof error.message === "string") return error.message;
  }
  return fallback;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function rowsToObject(rows: KeyValueRow[], preserveEmpty: boolean): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    if (!preserveEmpty && row.value.length === 0) continue;
    if (row.value === "<redacted>") continue;
    result[key] = row.value;
  }
  return result;
}

function secretSummary(entries: SecretEntry[]): string {
  if (entries.length === 0) return "None";
  return entries.map((entry) => entry.key).join(", ");
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export default function McpManager() {
  const [servers, setServers] = useState<McpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyServerId, setBusyServerId] = useState<string | null>(null);
  const [busyToolId, setBusyToolId] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewServerId, setPreviewServerId] = useState<string | null>(null);
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [confirmAuth, setConfirmAuth] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const selectedServer = useMemo(
    () => servers.find((server) => server.id === editor.id) ?? null,
    [servers, editor.id]
  );
  const configuredCount = servers.length;
  const enabledCount = servers.filter((server) => server.enabled).length;
  const enabledToolCount = servers.reduce((total, server) => total + server.tools.filter((tool) => tool.enabled).length, 0);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      const response = await fetch("/api/v1/mcp/servers", { cache: "no-store" });
      const body = (await response.json().catch(() => null)) as { servers?: McpServer[] } | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not load MCP servers."));
      setServers(body?.servers ?? []);
    } catch (cause) {
      if (!quiet) setError(cause instanceof Error ? cause.message : "Could not load MCP servers.");
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const openCreate = () => {
    setEditor({ ...EMPTY_EDITOR, envRows: [{ key: "", value: "" }], headerRows: [{ key: "", value: "" }] });
    setFormOpen(true);
    setPreview(null);
    setPreviewServerId(null);
    setConfirmAuth(false);
    setError("");
    setNotice("");
  };

  const openEdit = (server: McpServer) => {
    setEditor({
      id: server.id,
      name: server.name,
      transport: server.transport,
      command: server.command ?? "",
      argsText: server.args.join("\n"),
      envRows: server.env.length > 0 ? server.env.map((entry) => ({ key: entry.key, value: "" })) : [{ key: "", value: "" }],
      url: server.url ?? "",
      headerRows: server.headers.length > 0 ? server.headers.map((entry) => ({ key: entry.key, value: "" })) : [{ key: "", value: "" }],
      allowPrivateNetwork: Boolean(server.allowPrivateNetwork),
      clearEnv: false,
      clearHeaders: false
    });
    setFormOpen(true);
    setPreview(null);
    setPreviewServerId(null);
    setConfirmAuth(false);
    setError("");
    setNotice("");
  };

  const updateRow = (kind: "envRows" | "headerRows", index: number, field: "key" | "value", value: string) => {
    setEditor((current) => ({
      ...current,
      [kind]: current[kind].map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row)
    }));
  };

  const addRow = (kind: "envRows" | "headerRows") => {
    setEditor((current) => ({ ...current, [kind]: [...current[kind], { key: "", value: "" }] }));
  };

  const removeRow = (kind: "envRows" | "headerRows", index: number) => {
    setEditor((current) => {
      const next = current[kind].filter((_row, rowIndex) => rowIndex !== index);
      return { ...current, [kind]: next.length > 0 ? next : [{ key: "", value: "" }] };
    });
  };

  const save = async () => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const editing = Boolean(editor.id);
      const args = editor.argsText.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
      const payload: Record<string, unknown> = {
        name: editor.name.trim(),
        transport: editor.transport,
        allowPrivateNetwork: editor.allowPrivateNetwork
      };
      if (editor.transport === "STDIO") {
        payload.command = editor.command.trim();
        payload.args = args;
        payload.env = rowsToObject(editor.envRows, !editing);
        if (editing) payload.clearEnv = editor.clearEnv;
      } else {
        payload.url = editor.url.trim();
        payload.headers = rowsToObject(editor.headerRows, !editing);
        if (editing) payload.clearHeaders = editor.clearHeaders;
      }
      const response = await fetch(editing ? `/api/v1/mcp/servers/${editor.id}` : "/api/v1/mcp/servers", {
        method: editing ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload)
      });
      const body = (await response.json().catch(() => null)) as { server?: McpServer } | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not save the MCP server."));
      setPreview(null);
      setPreviewServerId(null);
      setConfirmAuth(false);
      await refresh(true);
      setNotice(editing
        ? "Configuration saved. Any configuration change cleared authorisation and disabled the server and its tool grants."
        : "Server saved in a disabled, unauthorised state. Preview and authorise it before any connection is made.");
      if (!editing) setFormOpen(false);
      else if (body?.server) {
        setEditor((current) => ({ ...current, clearEnv: false, clearHeaders: false }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the MCP server.");
    } finally {
      setSaving(false);
    }
  };

  const startPreview = async (server: McpServer) => {
    setPreviewingId(server.id);
    setError("");
    setNotice("");
    setConfirmAuth(false);
    try {
      const response = await fetch(`/api/v1/mcp/servers/${server.id}/preview`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as PreviewResponse | { error?: { message?: string } } | null;
      if (!response.ok) throw new Error(errorMessage(body, "Could not preview the MCP server."));
      setPreview(body as PreviewResponse);
      setPreviewServerId(server.id);
      setNotice("Review the exact configuration below. Nothing is contacted until you explicitly authorise it.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not preview the MCP server.");
    } finally {
      setPreviewingId(null);
    }
  };

  const authorize = async (serverId: string) => {
    if (!preview || previewServerId !== serverId) return;
    setBusyServerId(serverId);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/mcp/servers/${serverId}/authorize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: true, previewToken: preview.previewToken })
      });
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) throw new Error(errorMessage(body, "Could not authorise the MCP server."));
      setPreview(null);
      setPreviewServerId(null);
      setConfirmAuth(false);
      await refresh(true);
      setNotice("Authorisation recorded for this exact configuration. You can now test the connection, then enable the server and individual tools.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not authorise the MCP server.");
    } finally {
      setBusyServerId(null);
    }
  };

  const testServer = async (server: McpServer) => {
    setBusyServerId(server.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/mcp/servers/${server.id}/test`, { method: "POST" });
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) throw new Error(errorMessage(body, "Could not queue the MCP test."));
      setNotice("Connection test queued. Waiting for the worker to discover tools…");
      const previousChecked = server.lastCheckedAt;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await wait(1000);
        const listResponse = await fetch("/api/v1/mcp/servers", { cache: "no-store" });
        if (!listResponse.ok) continue;
        const listBody = (await listResponse.json()) as { servers?: McpServer[] };
        const list = listBody.servers ?? [];
        setServers(list);
        const current = list.find((entry) => entry.id === server.id);
        if (!current) break;
        if (current.lastCheckedAt && current.lastCheckedAt !== previousChecked) {
          setNotice(current.status === "TEST_SUCCEEDED"
            ? `Test completed: ${current.tools.length} tool${current.tools.length === 1 ? "" : "s"} discovered. Tools remain disabled until you enable them individually.`
            : `Test failed: ${current.lastError ?? "connection error"}`);
          break;
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not queue the MCP test.");
    } finally {
      setBusyServerId(null);
    }
  };

  const toggleServerEnabled = async (server: McpServer) => {
    setBusyServerId(server.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/mcp/servers/${server.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !server.enabled })
      });
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) throw new Error(errorMessage(body, "Could not update the MCP server."));
      await refresh(true);
      setNotice(server.enabled ? "Server disabled. Tools are no longer exposed to runs." : "Server enabled. Only individually enabled tools are exposed.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the MCP server.");
    } finally {
      setBusyServerId(null);
    }
  };

  const toggleTool = async (tool: McpTool) => {
    setBusyToolId(tool.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/mcp/tools/${tool.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: !tool.enabled })
      });
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) throw new Error(errorMessage(body, "Could not update the MCP tool."));
      await refresh(true);
      setNotice(tool.enabled ? `Disabled ${tool.exposedName}.` : `Enabled ${tool.exposedName}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update the MCP tool.");
    } finally {
      setBusyToolId(null);
    }
  };

  const removeServer = async (server: McpServer) => {
    setBusyServerId(server.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/v1/mcp/servers/${server.id}`, { method: "DELETE" });
      const body = (await response.json().catch(() => null)) as unknown;
      if (!response.ok) throw new Error(errorMessage(body, "Could not delete the MCP server."));
      setConfirmDeleteId(null);
      if (editor.id === server.id) {
        setFormOpen(false);
        setEditor(EMPTY_EDITOR);
      }
      if (previewServerId === server.id) setPreview(null);
      await refresh(true);
      setNotice(`Deleted ${server.name} and its tool grants. Connections will be closed by the worker.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete the MCP server.");
    } finally {
      setBusyServerId(null);
    }
  };

  return (
    <main className="mcp-page">
      <SiteHeader active="/mcp" />
      <section className="mcp-content">
        <div className="mcp-heading">
          <div>
            <p className="setup-eyebrow">MODEL CONTEXT PROTOCOL</p>
            <h1>Connect MCP servers.</h1>
            <p className="skills-intro">MCP servers stay inert until you preview and authorise their exact configuration. Server authorisation, server enablement, and per-tool enablement are three separate, revocable permissions.</p>
          </div>
          <div className="skills-actions">
            <button className="subtle-button" onClick={() => void refresh()} disabled={loading}>Refresh</button>
            <button className="primary-button" onClick={openCreate}>Add server</button>
          </div>
        </div>

        <div className="skills-stats">
          <span><strong>{configuredCount}</strong> / 8 configured</span>
          <span><strong>{enabledCount}</strong> enabled</span>
          <span><strong>{enabledToolCount}</strong> tools enabled</span>
        </div>

        <div className="mcp-warning">
          MCP stdio servers run with the worker user&apos;s privileges and are not OS-sandboxed. Remote endpoints must use HTTPS (loopback HTTP is allowed only with explicit private-network acknowledgement); link-local and cloud metadata destinations are always blocked. There is no per-call approval prompt — authorisation and per-tool grants are the approval boundary.
        </div>

        {error && <p role="alert" className="skills-alert">{error}</p>}
        {notice && <p role="status" className="skills-notice">{notice}</p>}
        {loading && <p className="skills-empty" role="status">Loading MCP servers…</p>}

        {formOpen && (
          <section className="mcp-card mcp-form" aria-labelledby="mcp-form-heading">
            <div className="setup-card-heading">
              <div>
                <p className="setup-eyebrow">{editor.id ? "EDIT SERVER" : "NEW SERVER"}</p>
                <h2 id="mcp-form-heading">{editor.id ? selectedServer?.name ?? "Edit MCP server" : "Configure MCP server"}</h2>
              </div>
              <button className="subtle-button" onClick={() => { setFormOpen(false); setEditor(EMPTY_EDITOR); }}>Close</button>
            </div>
            {editor.id && selectedServer && !selectedServer.authorizedAt && (
              <p className="mcp-inline-warning">This configuration is not authorised. Editing any transport, command, argument, environment variable, URL, header or private-network setting resets authorisation and revokes every tool grant.</p>
            )}
            <div className="mcp-form-grid">
              <label>
                <span>Name</span>
                <input value={editor.name} onChange={(event) => setEditor((current) => ({ ...current, name: event.target.value }))} placeholder="Filesystem tools" maxLength={500} />
              </label>
              <label>
                <span>Transport</span>
                <select value={editor.transport} onChange={(event) => setEditor((current) => ({ ...current, transport: event.target.value as "STDIO" | "HTTP" }))}>
                  <option value="STDIO">STDIO (local process)</option>
                  <option value="HTTP">Streamable HTTP (remote endpoint)</option>
                </select>
              </label>
            </div>

            {editor.transport === "STDIO" ? (
              <>
                <div className="mcp-form-grid">
                  <label>
                    <span>Command</span>
                    <input value={editor.command} onChange={(event) => setEditor((current) => ({ ...current, command: event.target.value }))} placeholder="npx" maxLength={1000} />
                  </label>
                  <label>
                    <span>Arguments (one per line)</span>
                    <textarea value={editor.argsText} onChange={(event) => setEditor((current) => ({ ...current, argsText: event.target.value }))} placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/path/to/workspace"} rows={3} />
                  </label>
                </div>
                <div className="mcp-secret-block">
                  <div className="mcp-secret-head">
                    <div>
                      <strong>Environment variables</strong>
                      <p>Children inherit only the baseline allowlist (PATH, HOME, USER, LOGNAME, SHELL, TMPDIR, TMP, LANG, LC_ALL, LC_CTYPE, TERM) plus the variables you declare. Worker secrets such as DATABASE_URL and proxy variables are never inherited.</p>
                    </div>
                    <button className="subtle-button" type="button" onClick={() => addRow("envRows")}>Add variable</button>
                  </div>
                  {editor.envRows.map((row, index) => (
                    <div className="mcp-key-row" key={index}>
                      <input aria-label={`Environment variable key ${index + 1}`} value={row.key} onChange={(event) => updateRow("envRows", index, "key", event.target.value)} placeholder="KEY" />
                      <input aria-label={`Environment variable value ${index + 1}`} value={row.value} onChange={(event) => updateRow("envRows", index, "value", event.target.value)} placeholder={editor.id && row.key ? "Stored value kept unless replaced" : "Value"} autoComplete="off" />
                      <button className="subtle-button" type="button" onClick={() => removeRow("envRows", index)} aria-label="Remove environment variable">Remove</button>
                    </div>
                  ))}
                  {editor.id && (
                    <label className="mcp-check">
                      <input type="checkbox" checked={editor.clearEnv} onChange={(event) => setEditor((current) => ({ ...current, clearEnv: event.target.checked }))} />
                      Remove all stored environment variables
                    </label>
                  )}
                </div>
              </>
            ) : (
              <>
                <label className="mcp-wide-field">
                  <span>Endpoint URL</span>
                  <input value={editor.url} onChange={(event) => setEditor((current) => ({ ...current, url: event.target.value }))} placeholder="https://example.com/mcp" maxLength={1000} />
                </label>
                <div className="mcp-secret-block">
                  <div className="mcp-secret-head">
                    <div>
                      <strong>Request headers</strong>
                      <p>Header values are stored server-side and returned only as &lt;redacted&gt;. Redirects are not followed and proxy environment variables are ignored.</p>
                    </div>
                    <button className="subtle-button" type="button" onClick={() => addRow("headerRows")}>Add header</button>
                  </div>
                  {editor.headerRows.map((row, index) => (
                    <div className="mcp-key-row" key={index}>
                      <input aria-label={`Header name ${index + 1}`} value={row.key} onChange={(event) => updateRow("headerRows", index, "key", event.target.value)} placeholder="Authorization" />
                      <input aria-label={`Header value ${index + 1}`} value={row.value} onChange={(event) => updateRow("headerRows", index, "value", event.target.value)} placeholder={editor.id && row.key ? "Stored value kept unless replaced" : "Value"} autoComplete="off" />
                      <button className="subtle-button" type="button" onClick={() => removeRow("headerRows", index)} aria-label="Remove header">Remove</button>
                    </div>
                  ))}
                  {editor.id && (
                    <label className="mcp-check">
                      <input type="checkbox" checked={editor.clearHeaders} onChange={(event) => setEditor((current) => ({ ...current, clearHeaders: event.target.checked }))} />
                      Remove all stored headers
                    </label>
                  )}
                </div>
                <label className="mcp-check mcp-private-check">
                  <input type="checkbox" checked={editor.allowPrivateNetwork} onChange={(event) => setEditor((current) => ({ ...current, allowPrivateNetwork: event.target.checked }))} />
                  Allow private-network destinations (loopback, RFC1918, CGNAT/Tailscale, IPv6 ULA). Link-local and cloud metadata endpoints remain always blocked.
                </label>
              </>
            )}

            <div className="mcp-form-actions">
              <button className="subtle-button" type="button" onClick={() => { setFormOpen(false); setEditor(EMPTY_EDITOR); }}>Cancel</button>
              <button className="primary-button" type="button" onClick={() => void save()} disabled={saving || !editor.name.trim()}>
                {saving ? "Saving…" : "Save configuration"}
              </button>
            </div>
          </section>
        )}

        {!loading && servers.length === 0 && !formOpen && (
          <section className="mcp-empty">
            <h2>No MCP servers configured</h2>
            <p>Add a stdio server or a Streamable HTTP endpoint. New servers are always created disabled and unauthorised and contact nothing.</p>
            <button className="primary-button" onClick={openCreate}>Add your first server</button>
          </section>
        )}

        <div className="mcp-list">
          {servers.map((server) => {
            const authorized = Boolean(server.authorizedAt);
            const tested = server.status === "TEST_SUCCEEDED";
            const enabledTools = server.tools.filter((tool) => tool.enabled).length;
            const busy = busyServerId === server.id;
            const showPreview = preview && previewServerId === server.id;
            return (
              <article className="mcp-card" key={server.id} aria-labelledby={`mcp-${server.id}`}>
                <div className="mcp-server-head">
                  <div>
                    <div className="mcp-title-row">
                      <h2 id={`mcp-${server.id}`}>{server.name}</h2>
                      <span className={`mcp-badge transport-${server.transport.toLowerCase()}`}>{server.transport}</span>
                      <span className={`mcp-badge status-${server.status.toLowerCase()}`}>{server.status === "TEST_SUCCEEDED" ? "Test succeeded" : server.status === "ERROR" ? "Error" : "Not tested"}</span>
                      <span className={`mcp-badge ${server.enabled ? "enabled-on" : "enabled-off"}`}>{server.enabled ? "Server enabled" : "Server disabled"}</span>
                      <span className={`mcp-badge ${authorized ? "auth-on" : "auth-off"}`}>{authorized ? "Authorised" : "Not authorised"}</span>
                    </div>
                    <p className="mcp-server-meta">
                      <code>mcp__{server.slug}__</code> · {server.tools.length} tool{server.tools.length === 1 ? "" : "s"} discovered ({enabledTools} enabled) · Last checked {formatDate(server.lastCheckedAt)}
                      {server.lastCheckedAt ? ` (${server.status})` : ""}
                    </p>
                  </div>
                  <div className="mcp-server-actions">
                    <button className="subtle-button" onClick={() => openEdit(server)} disabled={busy}>Edit</button>
                    <button className="subtle-button" onClick={() => void startPreview(server)} disabled={busy || previewingId === server.id}>
                      {previewingId === server.id ? "Preparing preview…" : "Preview"}
                    </button>
                    <button
                      className="subtle-button"
                      onClick={() => void testServer(server)}
                      disabled={busy || !authorized}
                      title={authorized ? "Connect and discover tools" : "Authorise the current configuration before testing."}
                    >
                      {busy ? "Working…" : "Test connection"}
                    </button>
                    <button
                      className="subtle-button"
                      onClick={() => void toggleServerEnabled(server)}
                      disabled={busy || (!server.enabled && !authorized)}
                      title={!server.enabled && !authorized ? "Authorise the current configuration before enabling this server." : undefined}
                    >
                      {server.enabled ? "Disable server" : "Enable server"}
                    </button>
                    {confirmDeleteId === server.id ? (
                      <span className="mcp-confirm">
                        <button className="mcp-danger" onClick={() => void removeServer(server)} disabled={busy}>Confirm delete</button>
                        <button className="subtle-button" onClick={() => setConfirmDeleteId(null)} disabled={busy}>Cancel</button>
                      </span>
                    ) : (
                      <button className="subtle-button" onClick={() => setConfirmDeleteId(server.id)} disabled={busy}>Delete</button>
                    )}
                  </div>
                </div>

                {!authorized && !server.enabled && (
                  <p className="mcp-inline-hint">Not authorised. Preview the exact configuration and explicitly authorise it before testing, enabling the server, or enabling tools.</p>
                )}
                {!authorized && server.enabled && (
                  <p className="mcp-inline-warning">This server cannot be enabled without current authorisation. Preview and authorise it again.</p>
                )}
                {authorized && (
                  <p className="mcp-inline-hint">Test connection is unlocked because this exact configuration is authorised. Enabling the server does not enable any tools.</p>
                )}
                {server.lastError && <p className="mcp-error" role="alert">{server.lastError}</p>}
                {!server.toolsComplete && server.lastCheckedAt && server.status === "TEST_SUCCEEDED" && (
                  <p className="mcp-inline-warning">Tool discovery was incomplete. Existing tools were kept and nothing was deleted.</p>
                )}

                <div className="mcp-config-summary">
                  {server.transport === "STDIO" ? (
                    <>
                      <div><span>Command</span><code>{server.command}</code></div>
                      <div><span>Arguments</span><code>{server.args.length ? server.args.join(" ") : "(none)"}</code></div>
                      <div><span>Environment names</span><code>{secretSummary(server.env)}</code></div>
                    </>
                  ) : (
                    <>
                      <div><span>URL</span><code>{server.url}</code></div>
                      <div><span>Header names</span><code>{secretSummary(server.headers)}</code></div>
                      <div><span>Private network</span><code>{server.allowPrivateNetwork ? "Acknowledged" : "Not allowed"}</code></div>
                    </>
                  )}
                </div>

                {showPreview && preview && (
                  <section className="mcp-preview" aria-labelledby={`preview-${server.id}`}>
                    <h3 id={`preview-${server.id}`}>Authorise this exact configuration</h3>
                    <p className="mcp-preview-warning">
                      MCP servers run with the worker user&apos;s privileges and are not sandboxed. You are granting this configuration permission to be spawned or contacted, tested, and later enabled. Link-local and cloud metadata destinations are always blocked. Preview token expires {formatDate(preview.expiresAt)} (revision {preview.revision}).
                    </p>
                    <dl className="mcp-preview-grid">
                      <div><dt>Transport</dt><dd>{preview.config.transport}</dd></div>
                      {preview.config.transport === "STDIO" ? (
                        <>
                          <div><dt>Executable</dt><dd><code>{preview.config.command}</code></dd></div>
                          <div><dt>Arguments</dt><dd><code>{preview.config.args.length ? preview.config.args.join(" ") : "(none)"}</code></dd></div>
                          <div><dt>Environment variables</dt><dd>{preview.config.env.length ? preview.config.env.map((entry) => `${entry.key}=<redacted>`).join(", ") : "None"}</dd></div>
                        </>
                      ) : (
                        <>
                          <div><dt>Endpoint URL</dt><dd><code>{preview.config.url}</code></dd></div>
                          <div><dt>Request headers</dt><dd>{preview.config.headers.length ? preview.config.headers.map((entry) => `${entry.key}: <redacted>`).join(", ") : "None"}</dd></div>
                          <div><dt>Private network</dt><dd>{preview.config.allowPrivateNetwork ? "Allowed with explicit acknowledgement" : "Blocked"}</dd></div>
                        </>
                      )}
                    </dl>
                    <label className="mcp-check mcp-auth-check">
                      <input type="checkbox" checked={confirmAuth} onChange={(event) => setConfirmAuth(event.target.checked)} />
                      I have reviewed the command or endpoint above and authorise this exact configuration.
                    </label>
                    <div className="mcp-form-actions">
                      <button className="subtle-button" onClick={() => { setPreview(null); setPreviewServerId(null); setConfirmAuth(false); }}>Cancel</button>
                      <button className="primary-button" onClick={() => void authorize(server.id)} disabled={!confirmAuth || busy}>
                        {busy ? "Authorising…" : "Authorise configuration"}
                      </button>
                    </div>
                  </section>
                )}

                <details className="mcp-tools" open={server.tools.length > 0 && server.tools.length <= 8}>
                  <summary>
                    Discovered tools <span>{server.tools.length}</span>
                  </summary>
                  {server.tools.length === 0 ? (
                    <p className="skills-empty">No tools discovered yet. Authorise this configuration and run Test connection. Discovered tools are always created disabled.</p>
                  ) : (
                    <div className="mcp-tool-list">
                      {server.tools.map((tool) => (
                        <div className={`mcp-tool ${tool.enabled ? "tool-on" : ""}`} key={tool.id}>
                          <div className="mcp-tool-main">
                            <div className="mcp-tool-title">
                              <strong>{tool.exposedName}</strong>
                              <span className={`mcp-badge ${tool.exposable ? "schema-ok" : "schema-bad"}`}>{tool.exposable ? "Schema valid" : "Not exposable"}</span>
                              {tool.enabled && <span className="mcp-badge enabled-on">Enabled</span>}
                            </div>
                            <p>{tool.description || "No description provided."}</p>
                            <small>Remote name <code>{tool.name}</code> · permission version {tool.permissionVersion} · discovered {formatDate(tool.discoveredAt)}</small>
                            {!tool.exposable && <p className="mcp-error">{tool.blockedReason ?? "This tool schema cannot be exposed to models."}</p>}
                            <details className="mcp-schema">
                              <summary>Input schema</summary>
                              <pre>{JSON.stringify(tool.inputSchema, null, 2)}</pre>
                            </details>
                          </div>
                          <button
                            className={`skill-toggle ${tool.enabled ? "on" : ""}`}
                            onClick={() => void toggleTool(tool)}
                            disabled={busyToolId === tool.id || !tool.exposable || (!tool.enabled && !authorized)}
                            title={!authorized && !tool.enabled ? "Authorise the server before enabling tools." : !tool.exposable ? "This schema is not exposable." : undefined}
                          >
                            {busyToolId === tool.id ? "Working…" : tool.enabled ? "Disable" : "Enable"}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </details>
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
