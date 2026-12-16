import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as dnsPromises } from "node:dns";
import { Agent, fetch as undiciFetch } from "undici";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { classifyIp, isBlockedIp } from "./ip";
import { isLoopbackHost, validateHttpUrl } from "./config";

export const ALLOWED_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM"
] as const;

const MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const STDERR_RING_BYTES = 32 * 1024;
const RESPONSE_SIZE_CAP = 2 * 1024 * 1024;

/** Build a child environment containing only the baseline allowlist plus configured vars. */
export function buildChildEnv(configured: Record<string, string>, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ALLOWED_ENV_KEYS) {
    const value = base[key];
    if (typeof value === "string") env[key] = value;
  }
  for (const [key, value] of Object.entries(configured)) {
    if (key.trim().length > 0) env[key] = value;
  }
  return env;
}

function terminateProcessGroup(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): void {
  const pid = child.pid;
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    try { child.kill(signal); } catch { /* already gone */ }
  }
}

/** Custom stdio transport giving us explicit env, process-group and output controls. */
export class McpStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private stderrBuffer = Buffer.alloc(0);
  private closed = false;

  constructor(private readonly options: {
    command: string;
    args: string[];
    env: Record<string, string>;
    cwd?: string;
  }) {}

  get pid(): number | null {
    return this.child?.pid ?? null;
  }

  getStderrTail(maxChars = 2000): string {
    const text = this.stderrBuffer.toString("utf8");
    return text.length > maxChars ? text.slice(-maxChars) : text;
  }

  async start(): Promise<void> {
    if (this.child) throw new Error("MCP stdio transport already started.");
    const child = spawn(this.options.command, this.options.args, {
      shell: false,
      detached: true,
      stdio: "pipe",
      env: buildChildEnv(this.options.env) as NodeJS.ProcessEnv,
      cwd: this.options.cwd,
      windowsHide: true
    });
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => this.handleStdout(chunk));
    child.stderr.on("data", (chunk: Buffer) => this.handleStderr(chunk));
    child.stdin.on("error", (error) => this.emitError(error));
    child.on("error", (error) => {
      this.emitError(error);
      this.finish();
    });
    child.on("close", () => this.finish());
    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        child.off("error", onError);
        resolve();
      };
      const onError = (error: Error) => {
        child.off("spawn", onSpawn);
        reject(error);
      };
      child.once("spawn", onSpawn);
      child.once("error", onError);
    });
  }

  private handleStderr(chunk: Buffer): void {
    const combined = Buffer.concat([this.stderrBuffer, chunk]);
    this.stderrBuffer = combined.length > STDERR_RING_BYTES ? combined.subarray(combined.length - STDERR_RING_BYTES) : combined;
  }

  private handleStdout(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_MESSAGE_BYTES && !this.buffer.includes("\n")) {
      this.emitError(new Error("MCP protocol message exceeded 2 MB."));
      void this.close();
      return;
    }
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) {
        if (Buffer.byteLength(line, "utf8") > MAX_MESSAGE_BYTES) {
          this.emitError(new Error("MCP protocol message exceeded 2 MB."));
          void this.close();
          return;
        }
        try {
          this.onmessage?.(JSON.parse(line) as JSONRPCMessage);
        } catch (error) {
          this.emitError(error instanceof Error ? error : new Error("Invalid MCP protocol message."));
        }
      }
      newline = this.buffer.indexOf("\n");
    }
  }

  private emitError(error: Error): void {
    try { this.onerror?.(error); } catch { /* ignore listener errors */ }
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.child = null;
    try { this.onclose?.(); } catch { /* ignore */ }
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const child = this.child;
    if (!child || child.stdin.destroyed) throw new Error("MCP stdio transport is not connected.");
    const json = `${JSON.stringify(message)}\n`;
    if (Buffer.byteLength(json, "utf8") > MAX_MESSAGE_BYTES) {
      throw new Error("MCP protocol message exceeded 2 MB.");
    }
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(json, (error) => error ? reject(error) : resolve());
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child) {
      this.finish();
      return;
    }
    const exited = new Promise<void>((resolve) => {
      if (child.exitCode !== null) resolve();
      else child.once("close", () => resolve());
    });
    try { child.stdin.end(); } catch { /* ignore */ }
    const graceful = await Promise.race([
      exited.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000))
    ]);
    if (!graceful) {
      terminateProcessGroup(child, "SIGTERM");
      const term = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2_000))
      ]);
      if (!term) terminateProcessGroup(child, "SIGKILL");
    }
    this.finish();
  }
}

export interface PinnedAddress {
  address: string;
  family: 4 | 6;
}

export interface ValidatedHttpTarget {
  url: URL;
  addresses: PinnedAddress[];
}

/**
 * Validate an HTTP MCP destination before every connection: URL rules, all
 * A/AAAA answers classified (any blocked answer fails closed), mixed
 * public/private responses fail closed unless the private acknowledgement is
 * on and the private answer is an allowed private family.
 */
export async function resolveValidatedHttpTarget(rawUrl: string, allowPrivateNetwork: boolean): Promise<ValidatedHttpTarget> {
  const validated = validateHttpUrl(rawUrl);
  if (!validated.ok || !validated.url) throw new Error(validated.reason ?? "Invalid MCP URL.");
  const url = validated.url;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: PinnedAddress[];
  if (isIpLiteral(hostname)) {
    addresses = [{ address: hostname, family: hostname.includes(":") ? 6 : 4 }];
  } else {
    let records: Array<{ address: string; family: number }>;
    try {
      records = await dnsPromises.lookup(hostname, { all: true, verbatim: true });
    } catch {
      throw new Error("MCP server hostname could not be resolved.");
    }
    if (!records.length) throw new Error("MCP server hostname returned no addresses.");
    addresses = records.map((record) => ({ address: record.address, family: record.family === 6 ? 6 as const : 4 as const }));
  }
  let hasPrivate = false;
  for (const entry of addresses) {
    const base = classifyIp(entry.address);
    if (base.action === "block") throw new Error(`Blocked MCP destination: ${base.reason}.`);
    if (base.action === "private") hasPrivate = true;
  }
  if (hasPrivate && !allowPrivateNetwork) {
    throw new Error("MCP destination resolves to a private address; enable private network acknowledgement.");
  }
  if (url.protocol === "http:" && !isLoopbackHost(hostname)) {
    throw new Error("MCP HTTP URLs must use HTTPS outside loopback.");
  }
  return { url, addresses };
}

function isIpLiteral(hostname: string): boolean {
  return classifyIp(hostname).reason !== "unparseable IP address";
}

function createPinnedLookup(target: ValidatedHttpTarget) {
  const targetHost = target.url.hostname.replace(/^\[|\]$/g, "");
  return (hostname: string, options: unknown, callback: (...args: unknown[]) => void): void => {
    if (hostname.replace(/^\[|\]$/g, "").toLowerCase() !== targetHost.toLowerCase()) {
      callback(new Error("Unexpected hostname during pinned connection."));
      return;
    }
    const wantsAll = typeof options === "object" && options !== null && "all" in options && Boolean((options as { all?: unknown }).all);
    if (wantsAll) {
      callback(null, target.addresses);
    } else {
      const first = target.addresses[0];
      if (!first) {
        callback(new Error("No validated MCP destination address is available."));
        return;
      }
      callback(null, first.address, first.family);
    }
  };
}

function limitedResponse(response: Response): Response {
  if (response.status >= 300 && response.status < 400) {
    throw new Error("MCP HTTP redirects are not allowed.");
  }
  const lengthHeader = response.headers.get("content-length");
  if (lengthHeader && Number(lengthHeader) > RESPONSE_SIZE_CAP) {
    throw new Error("MCP HTTP response exceeds the 2 MB cap.");
  }
  if (!response.body) return response;
  let total = 0;
  const source = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await source.read();
      if (done) {
        controller.close();
        return;
      }
      total += value.byteLength;
      if (total > RESPONSE_SIZE_CAP) {
        await source.cancel();
        controller.error(new Error("MCP HTTP response exceeds the 2 MB cap."));
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await source.cancel(reason);
    }
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export interface HttpTransportBundle {
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  close: () => Promise<void>;
}

export async function createValidatedHttpFetch(
  rawUrl: string,
  allowPrivateNetwork: boolean,
  headers: Record<string, string>,
  signal?: AbortSignal
): Promise<HttpTransportBundle> {
  const target = await resolveValidatedHttpTarget(rawUrl, allowPrivateNetwork);
  const agent = new Agent({
    connect: {
      lookup: createPinnedLookup(target),
      timeout: 20_000
    }
  } as never);
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const requestUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(requestUrl);
    if (parsed.origin !== target.url.origin) throw new Error("MCP HTTP request attempted to leave the authorised origin.");
    if (signal?.aborted) throw new Error("MCP request aborted.");
    const combinedSignal = init?.signal ? AbortSignal.any([signal, init.signal].filter(Boolean) as AbortSignal[]) : signal;
    const response = await undiciFetch(parsed, {
      ...(init ?? {}),
      headers: { ...headers, ...(init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : {}) },
      redirect: "manual",
      dispatcher: agent,
      signal: combinedSignal
    } as never);
    return limitedResponse(response as unknown as Response);
  };
  return {
    fetch: fetchImpl,
    close: async () => { await agent.close().catch(() => undefined); }
  };
}
