import { randomUUID } from "node:crypto";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { classifyApiError } from "@/lib/server/api/classify-error";
import {
  InvalidJobIdError,
  assertPathWithinTempJobs,
  getTempJobsRoot,
  isValidJobId,
  resolveJobPaths,
} from "@/lib/server/temp-storage/paths";
import { GET as artifactGet } from "@/app/api/temp-jobs/[jobId]/artifacts/[artifact]/route";

describe("jobId UUID and temp-path constraints", () => {
  it("accepts canonical UUIDs only", () => {
    expect(isValidJobId(randomUUID())).toBe(true);
    expect(isValidJobId("../etc/passwd")).toBe(false);
    expect(isValidJobId("job-a")).toBe(false);
    expect(isValidJobId("550e8400-e29b-41d4-a716-446655440000/../x")).toBe(false);
    expect(isValidJobId("")).toBe(false);
  });

  it("rejects traversal jobIds before building paths", () => {
    expect(() => resolveJobPaths("../../etc")).toThrow(InvalidJobIdError);
    expect(() => resolveJobPaths("job-a")).toThrow(InvalidJobIdError);
  });

  it("keeps resolved job paths inside the temp jobs root", () => {
    const root = getTempJobsRoot();
    const paths = resolveJobPaths(randomUUID());
    expect(paths.jobDir.startsWith(`${root}${path.sep}`)).toBe(true);
    expect(paths.sourcePdfPath.startsWith(`${root}${path.sep}`)).toBe(true);
  });

  it("asserts joined paths cannot escape the root", () => {
    expect(() =>
      assertPathWithinTempJobs(path.join(getTempJobsRoot(), "..", "..", "etc")),
    ).toThrow(InvalidJobIdError);
  });

  it("maps invalid jobId to HTTP 400 instead of 500", () => {
    const classified = classifyApiError(new InvalidJobIdError());
    expect(classified.httpStatus).toBe(400);
    expect(classified.code).toBe("validation_error");
  });

  it("download route rejects traversal jobId with 400", async () => {
    const response = await artifactGet(
      new Request("http://localhost/api/temp-jobs/../etc/artifacts/cleaned"),
      { params: Promise.resolve({ jobId: "../../etc", artifact: "cleaned" }) },
    );
    const body = (await response.json()) as { success: boolean; errorCode?: string };
    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe("validation_error");
  });
});
