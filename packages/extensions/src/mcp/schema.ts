const SUPPORTED_KEYWORDS = new Set([
  "type",
  "properties",
  "required",
  "description",
  "enum",
  "items",
  "default",
  "additionalProperties",
  "oneOf",
  "anyOf"
]);

const SUPPORTED_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

export type InputSchemaValidation =
  | { valid: true; schema: Record<string, unknown> }
  | { valid: false; reason: string };

const MAX_SCHEMA_BYTES = 8 * 1024;
const MAX_DEPTH = 12;
const MAX_PROPERTIES = 200;
const MAX_ENUM_SIZE = 100;

export function validateInputSchema(input: unknown): InputSchemaValidation {
  if (!isPlainObject(input)) return { valid: false, reason: "Input schema must be a JSON object." };
  let serialized: string;
  try {
    serialized = JSON.stringify(input);
  } catch {
    return { valid: false, reason: "Input schema is not serializable." };
  }
  if (serialized.length > MAX_SCHEMA_BYTES) return { valid: false, reason: `Input schema exceeds ${MAX_SCHEMA_BYTES} bytes.` };
  if (input.type !== undefined && input.type !== "object") {
    return { valid: false, reason: "Input schema root must have type object." };
  }
  if (input.type === undefined && !isPlainObject(input.properties)) {
    return { valid: false, reason: "Input schema root must define properties." };
  }
  let propertyCount = 0;
  const errors: string[] = [];
  const visit = (node: unknown, depth: number, path: string): void => {
    if (errors.length) return;
    if (depth > MAX_DEPTH) {
      errors.push(`Schema exceeds maximum nesting depth of ${MAX_DEPTH} at ${path || "root"}.`);
      return;
    }
    if (!isPlainObject(node)) {
      errors.push(`Schema node at ${path || "root"} must be an object.`);
      return;
    }
    for (const key of Object.keys(node)) {
      if (!SUPPORTED_KEYWORDS.has(key)) {
        errors.push(`Unsupported schema keyword "${key}" at ${path || "root"}.`);
        return;
      }
    }
    if (node.$ref !== undefined) {
      errors.push(`$ref is not allowed at ${path || "root"}.`);
      return;
    }
    if (node.type !== undefined) {
      if (typeof node.type !== "string" || !SUPPORTED_TYPES.has(node.type)) {
        errors.push(`Unsupported type at ${path || "root"}.`);
        return;
      }
    }
    if (node.description !== undefined && typeof node.description !== "string") {
      errors.push(`description at ${path || "root"} must be a string.`);
      return;
    }
    if (node.enum !== undefined) {
      if (!Array.isArray(node.enum) || node.enum.length === 0 || node.enum.length > MAX_ENUM_SIZE) {
        errors.push(`enum at ${path || "root"} must contain between 1 and ${MAX_ENUM_SIZE} values.`);
        return;
      }
    }
    if (node.properties !== undefined) {
      if (!isPlainObject(node.properties)) {
        errors.push(`properties at ${path || "root"} must be an object.`);
        return;
      }
      const entries = Object.entries(node.properties);
      propertyCount += entries.length;
      if (propertyCount > MAX_PROPERTIES) {
        errors.push(`Schema exceeds ${MAX_PROPERTIES} properties.`);
        return;
      }
      for (const [key, value] of entries) {
        if (!isValidPropertyName(key)) {
          errors.push(`Invalid property name "${key}" at ${path || "root"}.`);
          return;
        }
        visit(value, depth + 1, `${path}.${key}`);
        if (errors.length) return;
      }
    }
    if (node.required !== undefined) {
      if (!Array.isArray(node.required) || !node.required.every((entry) => typeof entry === "string")) {
        errors.push(`required at ${path || "root"} must be an array of strings.`);
        return;
      }
      const properties = isPlainObject(node.properties) ? node.properties : {};
      for (const requirement of node.required as string[]) {
        if (!Object.hasOwn(properties, requirement)) {
          errors.push(`required property "${requirement}" is not declared at ${path || "root"}.`);
          return;
        }
      }
    }
    if (node.items !== undefined) {
      visit(node.items, depth + 1, `${path}.items`);
      if (errors.length) return;
    }
    if (node.additionalProperties !== undefined) {
      if (typeof node.additionalProperties !== "boolean") {
        visit(node.additionalProperties, depth + 1, `${path}.additionalProperties`);
        if (errors.length) return;
      }
    }
    for (const combinator of ["oneOf", "anyOf"] as const) {
      if (node[combinator] !== undefined) {
        const variants = node[combinator];
        if (!Array.isArray(variants) || variants.length === 0 || variants.length > 20) {
          errors.push(`${combinator} at ${path || "root"} must contain 1-20 schemas.`);
          return;
        }
        variants.forEach((variant, index) => visit(variant, depth + 1, `${path}.${combinator}[${index}]`));
        if (errors.length) return;
      }
    }
  };
  visit(input, 0, "");
  if (errors.length) return { valid: false, reason: errors[0] ?? "Invalid input schema." };
  return { valid: true, schema: input as Record<string, unknown> };
}

function isValidPropertyName(name: string): boolean {
  return name.length > 0 && name.length <= 200 && !name.includes("\u0000");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface ArgumentValidation {
  ok: boolean;
  errors: string[];
}

/**
 * Locally enforced argument subset: type, required, enum, array items and
 * additionalProperties:false with undeclared keys rejected. oneOf/anyOf are
 * accepted for exposure but remain server-authoritative, so they are not
 * enforced here.
 */
export function validateArguments(schema: unknown, args: unknown): ArgumentValidation {
  const errors: string[] = [];
  const visit = (node: unknown, value: unknown, path: string): void => {
    if (!isPlainObject(node)) return;
    const label = path || "arguments";
    const expectedType = node.type;
    if (expectedType !== undefined && !matchesType(expectedType, value)) {
      // Allow integer values for number checks and vice versa only where schema asks.
      errors.push(`${label}: expected ${String(expectedType)}`);
      return;
    }
    if (Array.isArray(node.enum) && !node.enum.some((candidate) => Object.is(candidate, value))) {
      errors.push(`${label}: value is not in the allowed enum`);
      return;
    }
    if (Array.isArray(value)) {
      if (isPlainObject(node.items)) {
        value.forEach((item, index) => visit(node.items, item, `${path}[${index}]`));
      }
      return;
    }
    if (isPlainObject(value) && (isPlainObject(node.properties) || Array.isArray(node.required) || node.additionalProperties === false)) {
      const properties = isPlainObject(node.properties) ? node.properties : {};
      if (Array.isArray(node.required)) {
        for (const requirement of node.required as unknown[]) {
          if (typeof requirement === "string" && !Object.hasOwn(value, requirement)) {
            errors.push(`${label}: missing required property "${requirement}"`);
          }
        }
      }
      if (node.additionalProperties === false) {
        for (const key of Object.keys(value)) {
          if (!Object.hasOwn(properties, key)) errors.push(`${label}: unexpected property "${key}"`);
        }
      }
      for (const [key, childSchema] of Object.entries(properties)) {
        if (Object.hasOwn(value, key)) visit(childSchema, value[key], path ? `${path}.${key}` : key);
      }
    }
  };
  visit(schema, args, "");
  return { ok: errors.length === 0, errors };
}

function matchesType(expected: unknown, value: unknown): boolean {
  if (Array.isArray(expected)) return expected.some((entry) => matchesType(entry, value));
  switch (expected) {
    case "object": return isPlainObject(value);
    case "array": return Array.isArray(value);
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    default: return true;
  }
}
