import "server-only";

import os from "node:os";
import path from "node:path";

import { getTempJobsRoot } from "@/lib/server/temp-storage/paths";

/**
 * Defense-in-depth: remove server absolute paths from any JSON payload that
 * leaves the API (analysis results, verification reports, legacy artifacts).
 * Absolute paths are collapsed to their basename; relative names stay intact.
 */
export function stripServerPaths<T>(value: T): T {
  return walk(value) as T;
}

function walk(value: unknown): unknown {
  if (typeof value === "string") {
    return sanitizePathString(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => walk(item));
  }
  if (value && typeof value === "object") {
    if (value instanceof Date || Buffer.isBuffer(value)) {
      return value;
    }
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      result[key] = walk(entry);
    }
    return result;
  }
  return value;
}

function sanitizePathString(value: string): string {
  let result = value;
  for (const root of [getTempJobsRoot(), process.cwd(), os.tmpdir()]) {
    if (root && root !== "/" && result.includes(root)) {
      result = result.split(root).join("");
    }
  }
  if (path.isAbsolute(result)) {
    return path.basename(result);
  }
  return result;
}

/**
 * Sanitize a JSON artifact on its way out of the download route. Returns null
 * when the buffer is not valid JSON, so callers can fall back to the raw bytes.
 */
export function sanitizeJsonBuffer(input: Buffer): Buffer | null {
  try {
    const parsed = JSON.parse(input.toString("utf-8")) as unknown;
    const sanitized = stripServerPaths(parsed);
    return Buffer.from(JSON.stringify(sanitized, null, 2), "utf-8");
  } catch {
    return null;
  }
}
