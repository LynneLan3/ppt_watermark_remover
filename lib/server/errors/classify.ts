import "server-only";

import os from "node:os";
import path from "node:path";

import type { PythonRunnerResult } from "@/lib/server/python-runner/types";
import type { TempJobErrorCode } from "@/lib/server/jobs/types";

export function classifyRunnerFailure(result: PythonRunnerResult): {
  code: TempJobErrorCode;
  message: string;
} {
  if (result.timedOut) {
    return {
      code: "runner_timeout",
      message: "Processing timed out. Please retry with a smaller or simpler file.",
    };
  }

  const stderr = result.stderr.toLowerCase();
  if (stderr.includes("[pdf-validation]")) {
    return {
      code: "validation_error",
      message: extractPdfValidationMessage(result.stderr),
    };
  }
  if (
    stderr.includes("not marked supported") ||
    stderr.includes("unsupported") ||
    stderr.includes("fail-safe abort")
  ) {
    return {
      code: "unsupported_structure",
      message: "The selected structure is currently unsupported for safe cleanup.",
    };
  }

  return {
    code: "runner_crash",
    message: "Processing failed unexpectedly in the cleanup runner.",
  };
}

export function toInternalErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return sanitizeErrorMessage(error.message);
  }
  return "Internal server error";
}

/**
 * Remove server absolute-path prefixes from an error string before it can be
 * echoed to a client. Paths are collapsed toward their basename / relative
 * remainder rather than surfaced verbatim.
 */
export function sanitizeErrorMessage(message: string): string {
  const roots = [
    path.join(process.cwd(), "temp", "jobs"),
    process.cwd(),
    os.tmpdir(),
    "/private/var/folders",
    "/var/folders",
    "/var/tmp",
    "/tmp",
    "/Users",
    "/home",
    "/root",
    "/opt",
    "/app",
    "/workspace",
  ].filter((root) => root && root !== "/");

  let result = message;
  for (const root of roots) {
    if (result.includes(root)) {
      result = result.split(root).join("");
    }
  }
  return result.replace(/\/{2,}/g, "/").trim() || "Internal server error";
}

function extractPdfValidationMessage(stderr: string): string {
  const markerLine = stderr
    .split(/\r?\n/)
    .find((line) => line.includes("[pdf-validation]"));
  const detail = markerLine?.replace(/^.*?\[pdf-validation\]\s*/i, "").trim();
  const base = "Uploaded PDF failed validation.";
  if (!detail) {
    return base;
  }
  // The Python validator only emits fixed reason codes and numeric limits; never
  // surface raw paths or tracebacks through the API response.
  const safe = detail.replace(/[^\w .,:;=<>-]/g, " ").replace(/\s+/g, " ").trim();
  return safe ? `${base} ${safe}` : base;
}
