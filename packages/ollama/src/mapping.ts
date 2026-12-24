import * as z from "zod";
import { ModelInfoSchema, type ModelInfo } from "@fuse/contracts";

export const INVALID_RESPONSE_MESSAGE = "Ollama returned an invalid response.";

export const OllamaTagSchema = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  modified_at: z.union([z.string().min(1), z.number().int().nonnegative()]),
  details: z
    .object({
      parameter_size: z.string().nullable().optional(),
      quantization_level: z.string().nullable().optional()
    })
    .optional()
});

export const OllamaShowSchema = z.object({
  capabilities: z.array(z.string()).optional(),
  model_info: z.record(z.string(), z.unknown()).optional(),
  details: z
    .object({
      parameter_size: z.string().nullable().optional(),
      quantization_level: z.string().nullable().optional(),
      context_length: z.number().int().positive().nullable().optional()
    })
    .optional()
});

export const OllamaVersionSchema = z.object({
  version: z.string().min(1)
});

export const OllamaTagsResponseSchema = z.object({
  models: z.array(OllamaTagSchema)
});

export const OllamaRunningModelSchema = z.object({
  name: z.string().min(1),
  size: z.number().int().nonnegative(),
  size_vram: z.number().int().nonnegative().optional().default(0),
  digest: z.string().optional().nullable(),
  expires_at: z.union([z.string().min(1), z.number().finite().nonnegative()]).optional().nullable(),
  details: z
    .object({
      parameter_size: z.string().nullable().optional(),
      quantization_level: z.string().nullable().optional()
    })
    .optional()
});

export const OllamaPsResponseSchema = z.object({
  models: z.array(OllamaRunningModelSchema)
});

export interface RunningModel {
  name: string;
  sizeBytes: number;
  sizeVramBytes: number;
  digest: string | null;
  expiresAt: string | null;
  parameterSize: string | null;
  quantization: string | null;
}

export interface OllamaTag {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  parameterSize: string | null;
  quantization: string | null;
}

export interface OllamaShowModel {
  capabilities: string[];
  contextLength: number | null;
  parameterSize: string | null;
  quantization: string | null;
}

export function parseModelInfo(input: unknown): ModelInfo {
  const result = ModelInfoSchema.safeParse(input);
  if (!result.success) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  return result.data;
}

export function parseOllamaVersion(input: unknown): { version: string } {
  const result = OllamaVersionSchema.safeParse(input);
  if (!result.success) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  return result.data;
}

function normalizeTimestamp(value: string | number): string {
  if (typeof value === "number") {
    // Ollama timestamps may be unix seconds; accept ms-sized values too.
    const ms = value > 1_000_000_000_000 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) {
      throw new Error(INVALID_RESPONSE_MESSAGE);
    }
    return date.toISOString();
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  return date.toISOString();
}

function normalizeOptionalString(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const STRICT_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function normalizeStrictTimestamp(value: string | number): string {
  if (typeof value === "number") {
    return normalizeTimestamp(value);
  }
  const match = value.match(STRICT_TIMESTAMP_PATTERN);
  if (!match) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fraction = match[7] ?? "";
  const zone = match[8] ?? "";
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(0, 0, 0, 0);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMins = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetMins > 59) {
      throw new Error(INVALID_RESPONSE_MESSAGE);
    }
    offsetMinutes = sign * (offsetHours * 60 + offsetMins);
  }
  const milliseconds = Number(fraction.padEnd(3, "0").slice(0, 3));
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, milliseconds);
  const timestamp = local.getTime() - offsetMinutes * 60_000;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  return date.toISOString();
}

export function parseOllamaPsResponse(input: unknown): RunningModel[] {
  try {
    const response = OllamaPsResponseSchema.safeParse(input);
    if (!response.success) {
      throw new Error(INVALID_RESPONSE_MESSAGE);
    }
    return response.data.models.map((model) => ({
      name: model.name,
      sizeBytes: model.size,
      sizeVramBytes: model.size_vram,
      digest: normalizeOptionalString(model.digest),
      expiresAt:
        model.expires_at === null || model.expires_at === undefined
          ? null
          : normalizeStrictTimestamp(model.expires_at),
      parameterSize: normalizeOptionalString(model.details?.parameter_size),
      quantization: normalizeOptionalString(model.details?.quantization_level)
    }));
  } catch {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
}

export function parseOllamaTagsResponse(input: unknown): OllamaTag[] {
  const response = OllamaTagsResponseSchema.safeParse(input);
  if (!response.success || !Array.isArray(response.data.models)) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  return response.data.models.map((tag) => ({
    name: tag.name,
    sizeBytes: tag.size,
    modifiedAt: normalizeTimestamp(tag.modified_at),
    parameterSize: normalizeOptionalString(tag.details?.parameter_size),
    quantization: normalizeOptionalString(tag.details?.quantization_level)
  }));
}

function normalizeContextLength(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return null;
  }
  return value;
}

function extractContextLength(
  modelInfo: Record<string, unknown> | undefined,
  details: { context_length?: number | null | undefined } | undefined
): number | null {
  const fromDetails = normalizeContextLength(details?.context_length);
  if (fromDetails !== null) {
    return fromDetails;
  }
  if (!modelInfo) {
    return null;
  }
  const preferredKeys = ["general.context_length"];
  for (const key of preferredKeys) {
    const value = normalizeContextLength(modelInfo[key]);
    if (value !== null) {
      return value;
    }
  }
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith(".context_length")) {
      const normalized = normalizeContextLength(value);
      if (normalized !== null) {
        return normalized;
      }
    }
  }
  return null;
}

export function toOllamaShowModel(input: unknown): OllamaShowModel {
  const show = OllamaShowSchema.safeParse(input);
  if (!show.success) {
    throw new Error(INVALID_RESPONSE_MESSAGE);
  }
  const contextLength = extractContextLength(show.data.model_info, show.data.details);
  return {
    capabilities: show.data.capabilities ?? [],
    contextLength,
    parameterSize: normalizeOptionalString(show.data.details?.parameter_size),
    quantization: normalizeOptionalString(show.data.details?.quantization_level)
  };
}

export function toModelInfo(tag: OllamaTag, show: OllamaShowModel): ModelInfo {
  return parseModelInfo({
    name: tag.name,
    sizeBytes: tag.sizeBytes,
    modifiedAt: tag.modifiedAt,
    capabilities: show.capabilities,
    contextLength: show.contextLength,
    parameterSize: show.parameterSize ?? tag.parameterSize,
    quantization: show.quantization ?? tag.quantization
  });
}
