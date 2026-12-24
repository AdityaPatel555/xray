import { redactText } from "../store/redact.js";

export const MAX_PARAM_TYPES = 50;
export const MAX_PARAM_KEY_LEN = 32;
export const MAX_PARAM_TAG_LEN = 48;
export const MAX_SQL_LEN = 2000;
export const MAX_DB_ERROR_LEN = 1000;
export const MAX_ERROR_CODE_LEN = 40;
export const MAX_PRISMA_META_LEN = 80;

const MAX_PRISMA_ARG_ENTRIES = 20;
const ARRAY_SAMPLE_LIMIT = 5;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function describeScalarType(value: unknown): string {
  if (value === null) {
    return "null";
  }
  switch (typeof value) {
    case "undefined":
      return "undefined";
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    case "bigint":
      return "bigint";
    case "symbol":
      return "symbol";
    case "function":
      return "function";
    case "number":
      if (Number.isNaN(value)) {
        return "nan";
      }
      if (!Number.isFinite(value)) {
        return "number";
      }
      return Number.isInteger(value) ? "int" : "float";
    case "object":
      if (value instanceof Date) {
        return "date";
      }
      if (
        Buffer.isBuffer(value) ||
        ArrayBuffer.isView(value) ||
        value instanceof ArrayBuffer
      ) {
        return "buffer";
      }
      if (value instanceof RegExp) {
        return "regexp";
      }
      if (value instanceof Map) {
        return "map";
      }
      if (value instanceof Set) {
        return "set";
      }
      if (Array.isArray(value)) {
        return "array";
      }
      return "object";
    default:
      return "object";
  }
}

export function describeParamType(value: unknown): string {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return "array";
    }
    const sampleCount = Math.min(value.length, ARRAY_SAMPLE_LIMIT);
    const firstType = describeScalarType(value[0]);
    if (
      firstType === "string" ||
      firstType === "int" ||
      firstType === "float" ||
      firstType === "boolean" ||
      firstType === "bigint" ||
      firstType === "null" ||
      firstType === "date" ||
      firstType === "buffer"
    ) {
      let homogeneous = true;
      for (let i = 1; i < sampleCount; i += 1) {
        if (describeScalarType(value[i]) !== firstType) {
          homogeneous = false;
          break;
        }
      }
      if (homogeneous) {
        return `array<${firstType}>`;
      }
    }
    return "array";
  }

  return describeScalarType(value);
}

function sanitizeParamKey(key: string): string {
  const cleaned = key.replace(/[^A-Za-z0-9_.$:@-]/g, "").slice(0, MAX_PARAM_KEY_LEN);
  return cleaned.length > 0 ? cleaned : "param";
}

function clampTag(tag: string): string {
  return tag.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_PARAM_TAG_LEN);
}

export function extractParamTypes(params: unknown): string[] | undefined {
  if (params === null || params === undefined) {
    return undefined;
  }

  if (Array.isArray(params)) {
    if (params.length === 0) {
      return undefined;
    }
    const count = Math.min(params.length, MAX_PARAM_TYPES);
    const out: string[] = [];
    for (let i = 0; i < count; i += 1) {
      out.push(clampTag(describeParamType(params[i])));
    }
    if (params.length > MAX_PARAM_TYPES) {
      out.push(`...(+${params.length - MAX_PARAM_TYPES})`);
    }
    return out;
  }

  if (isPlainObject(params)) {
    const keys = Object.keys(params);
    if (keys.length === 0) {
      return undefined;
    }
    const count = Math.min(keys.length, MAX_PARAM_TYPES);
    const out: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const key = keys[i];
      if (key === undefined) {
        continue;
      }
      out.push(clampTag(`${sanitizeParamKey(key)}:${describeParamType(params[key])}`));
    }
    if (keys.length > MAX_PARAM_TYPES) {
      out.push(`...(+${keys.length - MAX_PARAM_TYPES})`);
    }
    return out.length > 0 ? out : undefined;
  }

  return [clampTag(describeParamType(params))];
}

export function extractPrismaParamsTypes(rawParams: unknown): string[] | undefined {
  if (Array.isArray(rawParams)) {
    return extractParamTypes(rawParams);
  }
  if (typeof rawParams === "string") {
    const trimmed = rawParams.trim();
    if (trimmed.length === 0 || trimmed === "[]") {
      return undefined;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return extractParamTypes(parsed);
    } catch {
      return ["unparsed"];
    }
  }
  return undefined;
}

export function extractPrismaArgsTypes(args: unknown): string[] | undefined {
  if (!isPlainObject(args)) {
    return undefined;
  }

  const out: string[] = [];
  const topKeys = Object.keys(args);

  for (const key of topKeys) {
    if (out.length >= MAX_PRISMA_ARG_ENTRIES) {
      break;
    }
    const val = args[key];
    if (val === undefined) {
      continue;
    }
    const safeKey = sanitizeParamKey(key);

    if (isPlainObject(val)) {
      const innerKeys = Object.keys(val);
      if (innerKeys.length === 0) {
        out.push(clampTag(`${safeKey}:object`));
        continue;
      }
      for (const innerKey of innerKeys) {
        if (out.length >= MAX_PRISMA_ARG_ENTRIES) {
          break;
        }
        const innerVal = val[innerKey];
        if (innerVal === undefined) {
          continue;
        }
        const safeInnerKey = sanitizeParamKey(innerKey);
        out.push(clampTag(`${safeKey}.${safeInnerKey}:${describeParamType(innerVal)}`));
      }
      continue;
    }

    out.push(clampTag(`${safeKey}:${describeParamType(val)}`));
  }

  return out.length > 0 ? out : undefined;
}

export function sanitizeErrorCode(code: unknown): string | undefined {
  if (typeof code === "number" && Number.isFinite(code)) {
    return String(code).slice(0, MAX_ERROR_CODE_LEN);
  }
  if (typeof code === "string") {
    const cleaned = code.replace(/[\r\n]+/g, " ").trim().slice(0, MAX_ERROR_CODE_LEN);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return undefined;
}

export function extractDbError(err: unknown): { message: string; code?: string } {
  let rawMessage: string;
  let code: string | undefined;

  if (err instanceof Error) {
    rawMessage = err.message || err.name || "Database error";
    const errRecord = err as unknown as Record<string, unknown>;
    code = sanitizeErrorCode(errRecord["code"]);
    const errstr = errRecord["errstr"];
    if (
      typeof errstr === "string" &&
      errstr.trim().length > 0 &&
      !rawMessage.toLowerCase().includes(errstr.trim().toLowerCase())
    ) {
      rawMessage = `${rawMessage} (${errstr.trim()})`;
    }
  } else if (err !== null && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    rawMessage =
      typeof obj["message"] === "string" && obj["message"].trim().length > 0
        ? obj["message"]
        : "Database error";
    code = sanitizeErrorCode(obj["code"]);
    const errstr = obj["errstr"];
    if (
      typeof errstr === "string" &&
      errstr.trim().length > 0 &&
      !rawMessage.toLowerCase().includes(errstr.trim().toLowerCase())
    ) {
      rawMessage = `${rawMessage} (${errstr.trim()})`;
    }
  } else {
    rawMessage = String(err);
  }

  const message = redactText(rawMessage.trim()).slice(0, MAX_DB_ERROR_LEN);
  return {
    message: message.length > 0 ? message : "Database error",
    ...(code !== undefined ? { code: redactText(code) } : {}),
  };
}
