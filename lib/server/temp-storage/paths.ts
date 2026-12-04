import "server-only";

import path from "node:path";

import type { TempJobPaths } from "@/lib/server/jobs/types";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Raised when a caller supplies a jobId that is not a UUID or when a derived
 * path would escape the temporary jobs root. Mapped to HTTP 400 by
 * classifyApiError.
 */
export class InvalidJobIdError extends Error {
  readonly code = "validation_error" as const;

  constructor(message = "Invalid jobId.") {
    super(message);
    this.name = "InvalidJobIdError";
  }
}

export function isValidJobId(jobId: unknown): jobId is string {
  return typeof jobId === "string" && UUID_PATTERN.test(jobId);
}

export function assertSafeJobId(jobId: string): string {
  if (!isValidJobId(jobId)) {
    throw new InvalidJobIdError();
  }
  return jobId;
}

export function getTempJobsRoot(): string {
  return path.resolve(process.cwd(), "temp", "jobs");
}

/**
 * Assert that an already-joined path resolves to an entry inside the temporary
 * jobs root. Guards against traversal and absolute-path injection before any
 * filesystem read or destructive delete.
 */
export function assertPathWithinTempJobs(target: string): string {
  const root = getTempJobsRoot();
  const resolved = path.resolve(target);
  const rootWithSeparator = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  if (resolved !== root && !resolved.startsWith(rootWithSeparator)) {
    throw new InvalidJobIdError("Resolved path escapes the temporary jobs root.");
  }
  return resolved;
}

export function resolveJobPaths(jobId: string): TempJobPaths {
  assertSafeJobId(jobId);
  const root = getTempJobsRoot();
  const jobDir = assertPathWithinTempJobs(path.join(root, jobId));
  return {
    jobDir,
    metadataPath: assertPathWithinTempJobs(path.join(jobDir, "job.json")),
    sourcePdfPath: assertPathWithinTempJobs(path.join(jobDir, "source.pdf")),
    analysisJsonPath: assertPathWithinTempJobs(path.join(jobDir, "analysis.json")),
    cleanedPdfPath: assertPathWithinTempJobs(path.join(jobDir, "cleaned.pdf")),
    reportJsonPath: assertPathWithinTempJobs(path.join(jobDir, "report.json")),
    planJsonPath: assertPathWithinTempJobs(path.join(jobDir, "plan.json")),
  };
}
