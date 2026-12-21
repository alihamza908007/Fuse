import { type ModelInfo } from "@fuse/contracts";
import {
  parseOllamaPsResponse,
  parseOllamaTagsResponse,
  parseOllamaVersion,
  toModelInfo,
  toOllamaShowModel,
  type OllamaShowModel,
  type OllamaTag,
  type RunningModel
} from "./mapping";

export const DEFAULT_OLLAMA_TIMEOUT_MS = 5000;
const RETRY_LIMIT = 2;
const DISCOVERY_CONCURRENCY = 4;

export interface FetchInit {
  method?: string;
  body?: string;
  signal?: AbortSignal;
}

export type FetchLike = (input: string, init?: FetchInit) => Promise<Response>;

export interface OllamaClientOptions {
  baseUrl: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export interface CheckConnectionResult {
  status: "ok" | "offline";
  version: string | null;
  modelCount: number;
  latencyMs: number | null;
  message?: string;
}

export interface InspectModelResult {
  name: string;
  capabilities: string[];
  contextLength: number | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ChatToolCall[];
  tool_name?: string;
}

export interface ChatToolCall {
  id?: string;
  type?: "function";
  function: { name: string; arguments: Record<string, unknown> | string };
}

export interface OllamaToolDefinition {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  content: string;
  promptTokens: number | null;
  completionTokens: number | null;
  toolCalls: ChatToolCall[];
}

export interface EmbeddingResult {
  embeddings: number[][];
  promptTokens: number | null;
}

const OFFLINE_MESSAGE = "Ollama is unreachable at the configured local endpoint.";

export class OllamaClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: OllamaClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? ((input: string, init?: FetchInit) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? DEFAULT_OLLAMA_TIMEOUT_MS;
  }

  async checkConnection(): Promise<CheckConnectionResult> {
    const startedAt = Date.now();
    try {
      const version = parseOllamaVersion(await this.fetchJson("/api/version"));
      const tagsResponse = await this.fetchJson<{ models?: unknown }>("/api/tags");
      const tags = parseOllamaTagsResponse(tagsResponse);
      return {
        status: "ok",
        version: version.version,
        modelCount: tags.length,
        latencyMs: Date.now() - startedAt
      };
    } catch {
      return {
        status: "offline",
        version: null,
        modelCount: 0,
        latencyMs: null,
        message: OFFLINE_MESSAGE
      };
    }
  }

  async listModels(): Promise<ModelInfo[]> {
    const tagsResponse = await this.fetchJson<{ models?: unknown }>("/api/tags");
    const tags = parseOllamaTagsResponse(tagsResponse);
    const models = await this.mapWithConcurrency(
      tags,
      DISCOVERY_CONCURRENCY,
      async (tag: OllamaTag) => {
        let show: OllamaShowModel = {
          capabilities: [],
          contextLength: null,
          parameterSize: tag.parameterSize,
          quantization: tag.quantization
        };
        try {
          const showResponse = await this.fetchJson<unknown>("/api/show", {
            method: "POST",
            body: JSON.stringify({ model: tag.name })
          });
          show = toOllamaShowModel(showResponse);
        } catch {
          // Discovery must not invent capabilities when a single model cannot be inspected.
        }
        return toModelInfo(tag, show);
      }
    );
    return models;
  }

  async listRunning(): Promise<RunningModel[]> {
    const psResponse = await this.fetchJson<unknown>("/api/ps");
    return parseOllamaPsResponse(psResponse);
  }

  async inspectModel(name: string): Promise<InspectModelResult> {
    const showResponse = await this.fetchJson<unknown>("/api/show", {
      method: "POST",
      body: JSON.stringify({ model: name })
    });
    const show = toOllamaShowModel(showResponse);
    return { name, capabilities: show.capabilities, contextLength: show.contextLength };
  }

  async chat(model: string, messages: ChatMessage[], signal?: AbortSignal, options: { format?: "json" } = {}): Promise<ChatResult> {
    const { response, cleanup } = await this.fetchWithRetry("/api/chat", {
      method: "POST",
      body: JSON.stringify({ model, messages, stream: false, ...(options.format ? { format: options.format } : {}) }),
      signal
    });
    try {
      const text = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error("Ollama returned an invalid chat response.");
      }
      if (!payload || typeof payload !== "object") throw new Error("Ollama returned an invalid chat response.");
      const result = payload as { message?: { content?: unknown; tool_calls?: unknown }; prompt_eval_count?: unknown; eval_count?: unknown };
      if (typeof result.message?.content !== "string") throw new Error("Ollama returned an invalid chat response.");
      return {
        content: result.message.content,
        promptTokens: typeof result.prompt_eval_count === "number" ? result.prompt_eval_count : null,
        completionTokens: typeof result.eval_count === "number" ? result.eval_count : null,
        toolCalls: parseToolCalls(result.message.tool_calls)
      };
    } catch (error) {
      if (signal?.aborted) throw new Error("Ollama request cancelled.");
      throw error;
    } finally {
      cleanup();
    }
  }

  async chatStream(input: {
    model: string;
    messages: ChatMessage[];
    tools?: OllamaToolDefinition[];
    signal?: AbortSignal;
    onDelta?: (content: string) => void;
  }): Promise<ChatResult> {
    const { response, cleanup } = await this.fetchWithRetry("/api/chat", {
      method: "POST",
      body: JSON.stringify({ model: input.model, messages: input.messages, stream: true, ...(input.tools?.length ? { tools: input.tools } : {}) }),
      signal: input.signal
    });
    try {
      if (!response.body) throw new Error("Ollama returned an empty streaming response.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let content = "";
      let promptTokens: number | null = null;
      let completionTokens: number | null = null;
      let toolCalls: ChatToolCall[] = [];

      const consume = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let item: unknown;
        try { item = JSON.parse(trimmed); }
        catch { throw new Error("Ollama returned an invalid streaming chat response."); }
        if (!item || typeof item !== "object") throw new Error("Ollama returned an invalid streaming chat response.");
        const event = item as { message?: { content?: unknown; tool_calls?: unknown }; prompt_eval_count?: unknown; eval_count?: unknown };
        if (typeof event.message?.content === "string" && event.message.content) {
          content += event.message.content;
          input.onDelta?.(event.message.content);
        }
        const calls = parseToolCalls(event.message?.tool_calls);
        if (calls.length) toolCalls = mergeToolCalls(toolCalls, calls);
        if (typeof event.prompt_eval_count === "number") promptTokens = event.prompt_eval_count;
        if (typeof event.eval_count === "number") completionTokens = event.eval_count;
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          pending += decoder.decode(value, { stream: !done });
          const lines = pending.split("\n");
          pending = lines.pop() ?? "";
          for (const line of lines) consume(line);
          if (done) break;
        }
        if (pending.trim()) consume(pending);
      } catch (error) {
        await reader.cancel().catch(() => undefined);
        if (input.signal?.aborted) throw new Error("Ollama request cancelled.");
        throw error instanceof Error ? error : new Error("Ollama streaming request failed.");
      } finally {
        reader.releaseLock();
      }
      return { content, promptTokens, completionTokens, toolCalls };
    } finally {
      cleanup();
    }
  }

  async embed(model: string, input: string | string[], signal?: AbortSignal): Promise<EmbeddingResult> {
    const { response, cleanup } = await this.fetchWithRetry("/api/embed", {
      method: "POST",
      body: JSON.stringify({ model, input }),
      signal
    });
    try {
      let payload: unknown;
      try { payload = JSON.parse(await response.text()); }
      catch { throw new Error("Ollama returned an invalid embedding response."); }
      if (!payload || typeof payload !== "object") throw new Error("Ollama returned an invalid embedding response.");
      const result = payload as { embeddings?: unknown; prompt_eval_count?: unknown };
      if (!Array.isArray(result.embeddings) || !result.embeddings.every((row) => Array.isArray(row) && row.every((value) => typeof value === "number" && Number.isFinite(value)))) {
        throw new Error("Ollama returned an invalid embedding response.");
      }
      return {
        embeddings: result.embeddings as number[][],
        promptTokens: typeof result.prompt_eval_count === "number" ? result.prompt_eval_count : null
      };
    } catch (error) {
      if (signal?.aborted) throw new Error("Ollama request cancelled.");
      throw error;
    } finally {
      cleanup();
    }
  }

  private async fetchWithRetry(path: string, init?: FetchInit): Promise<{ response: Response; cleanup: () => void }> {
    let lastError: Error = new Error("Ollama request failed.");
    for (let attempt = 0; attempt < RETRY_LIMIT; attempt += 1) {
      if (init?.signal?.aborted) {
        throw new Error("Ollama request cancelled.");
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const abortFromCaller = () => controller.abort();
      const cleanup = () => {
        clearTimeout(timer);
        init?.signal?.removeEventListener("abort", abortFromCaller);
      };
      init?.signal?.addEventListener("abort", abortFromCaller, { once: true });
      try {
        const response = await this.fetchImpl(this.buildUrl(path), {
          ...init,
          signal: controller.signal
        });
        if (response.ok) {
          if (init?.signal?.aborted) {
            cleanup();
            throw new Error("Ollama request cancelled.");
          }
          return { response, cleanup };
        }
        cleanup();
        if (response.status >= 400 && response.status < 500) {
          throw new Error(`Ollama returned status ${response.status}.`);
        }
        lastError = new Error(`Ollama returned status ${response.status}.`);
      } catch (error) {
        cleanup();
        if (init?.signal?.aborted) {
          throw new Error("Ollama request cancelled.");
        }
        if (error instanceof Error && /^Ollama returned status [45]\d\d\.$/.test(error.message)) {
          // Non-retryable client errors (4xx) must fail immediately; 5xx may retry.
          if (/^Ollama returned status 4\d\d\.$/.test(error.message)) {
            throw error;
          }
          lastError = error;
        } else {
          // Sanitize: never leak base URL, headers, or credentials from runtime errors.
          lastError = new Error("Ollama request failed.");
        }
        if (attempt === RETRY_LIMIT - 1) {
          break;
        }
      }
    }
    throw lastError;
  }

  private async fetchJson<T>(path: string, init?: FetchInit): Promise<T> {
    const { response, cleanup } = await this.fetchWithRetry(path, init);
    try {
      const text = await response.text();
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new Error("Ollama returned an invalid response.");
      }
    } finally {
      cleanup();
    }
  }

  private buildUrl(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<R>
  ): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let nextIndex = 0;
    const workerCount = Math.min(limit, items.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex;
        nextIndex += 1;
        results[index] = await fn(items[index] as T);
      }
    });
    await Promise.all(workers);
    return results;
  }
}

function parseToolCalls(value: unknown): ChatToolCall[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): ChatToolCall[] => {
    if (!item || typeof item !== "object") return [];
    const call = item as { id?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } };
    if (typeof call.function?.name !== "string") return [];
    const args = call.function.arguments;
    if (typeof args !== "string" && (!args || typeof args !== "object" || Array.isArray(args))) return [];
    return [{
      ...(typeof call.id === "string" ? { id: call.id } : {}),
      type: "function",
      function: { name: call.function.name, arguments: args as Record<string, unknown> | string }
    }];
  });
}

function mergeToolCalls(previous: ChatToolCall[], next: ChatToolCall[]): ChatToolCall[] {
  const merged = [...previous];
  for (const call of next) {
    const index = call.id ? merged.findIndex((item) => item.id === call.id) : merged.findIndex((item) => item.function.name === call.function.name);
    if (index < 0) merged.push(call);
    else merged[index] = call;
  }
  return merged;
}
