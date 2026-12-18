import { describe, expect, it } from "vitest";
import { validateArguments, validateInputSchema } from "./schema";

describe("validateInputSchema", () => {
  it("accepts a supported recursive schema", () => {
    const result = validateInputSchema({
      type: "object",
      properties: {
        query: { type: "string", description: "Search text" },
        limit: { type: "integer", default: 5 },
        tags: { type: "array", items: { type: "string" } },
        nested: {
          type: "object",
          properties: { flag: { type: "boolean" } },
          required: ["flag"],
          additionalProperties: false
        },
        mode: { oneOf: [{ type: "string", enum: ["a", "b"] }, { type: "null" }] }
      },
      required: ["query"],
      additionalProperties: false
    });
    expect(result.valid).toBe(true);
  });

  it("rejects $ref at any depth", () => {
    const result = validateInputSchema({
      type: "object",
      properties: { nested: { type: "object", properties: { value: { $ref: "#/definitions/x" } } } }
    });
    expect(result).toMatchObject({ valid: false, reason: expect.stringContaining("$ref") });
  });

  it("rejects unsupported keywords", () => {
    const result = validateInputSchema({ type: "object", properties: { a: { type: "string", pattern: "^x" } } });
    expect(result).toMatchObject({ valid: false, reason: expect.stringContaining("Unsupported") });
  });

  it("rejects required names not declared in properties", () => {
    const result = validateInputSchema({ type: "object", properties: { a: { type: "string" } }, required: ["b"] });
    expect(result.valid).toBe(false);
  });

  it("rejects oversized and overly deep schemas", () => {
    const huge = { type: "object", properties: { a: { type: "string", description: "x".repeat(9000) } } };
    expect(validateInputSchema(huge).valid).toBe(false);
    let deep: Record<string, unknown> = { type: "string" };
    for (let index = 0; index < 14; index += 1) deep = { type: "object", properties: { child: deep } };
    expect(validateInputSchema(deep).valid).toBe(false);
  });
});

describe("validateArguments", () => {
  const schema = {
    type: "object",
    properties: {
      name: { type: "string" },
      mode: { type: "string", enum: ["fast", "slow"] },
      tags: { type: "array", items: { type: "string" } },
      nested: {
        type: "object",
        properties: { count: { type: "integer" } },
        required: ["count"],
        additionalProperties: false
      },
      choice: { oneOf: [{ type: "string" }, { type: "number" }] }
    },
    required: ["name"],
    additionalProperties: false
  };

  it("accepts valid nested arguments and passes oneOf through", () => {
    expect(validateArguments(schema, {
      name: "x",
      mode: "fast",
      tags: ["a", "b"],
      nested: { count: 2 },
      choice: { anything: true }
    })).toEqual({ ok: true, errors: [] });
  });

  it("rejects missing required properties", () => {
    expect(validateArguments(schema, {}).ok).toBe(false);
  });

  it("rejects invalid types and enum values", () => {
    expect(validateArguments(schema, { name: 1 }).ok).toBe(false);
    expect(validateArguments(schema, { name: "x", mode: "other" }).ok).toBe(false);
  });

  it("rejects invalid array items", () => {
    expect(validateArguments(schema, { name: "x", tags: ["a", 3] }).ok).toBe(false);
  });

  it("rejects undeclared properties when additionalProperties is false", () => {
    expect(validateArguments(schema, { name: "x", extra: true }).ok).toBe(false);
    expect(validateArguments(schema, { name: "x", nested: { count: 1, extra: 1 } }).ok).toBe(false);
  });

  it("does not treat prototype keys as declared or as satisfying required", () => {
    expect(validateArguments(schema, { name: "x", toString: 1 }).ok).toBe(false);
    expect(validateArguments(schema, { name: "x", constructor: 1 }).ok).toBe(false);
    const inherited = Object.create({ name: "x" }) as Record<string, unknown>;
    expect(validateArguments(schema, inherited).ok).toBe(false);
  });

  it("rejects enum values nested inside arrays", () => {
    const enumSchema = {
      type: "object",
      properties: { modes: { type: "array", items: { type: "string", enum: ["a", "b"] } } },
      additionalProperties: false
    };
    expect(validateArguments(enumSchema, { modes: ["a"] }).ok).toBe(true);
    expect(validateArguments(enumSchema, { modes: ["c"] }).ok).toBe(false);
  });
});
