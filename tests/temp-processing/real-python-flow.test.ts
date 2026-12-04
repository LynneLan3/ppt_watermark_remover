import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { GET as artifactGet } from "@/app/api/temp-jobs/[jobId]/artifacts/[artifact]/route";
import { POST as analyzePost } from "@/app/api/temp-jobs/[jobId]/analyze/route";
import { POST as applyPost } from "@/app/api/temp-jobs/[jobId]/apply/route";
import { POST as uploadPost } from "@/app/api/temp-jobs/upload/route";
import { resolveJobPaths } from "@/lib/server/temp-storage/paths";

function pythonEngineAvailable(): boolean {
  try {
    execFileSync("python3", ["-c", "import fitz, pikepdf"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const pythonAvailable = pythonEngineAvailable();
const fixturePath = path.join(
  process.cwd(),
  "engine",
  "python",
  "tests",
  "fixtures",
  "repeated_header_text.pdf",
);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe.skipIf(!pythonAvailable)("real Python isolation flow", () => {
  beforeAll(async () => {
    await rm(path.join(process.cwd(), "temp", "jobs"), {
      recursive: true,
      force: true,
    });
  });

  it("runs upload -> analyze -> apply -> download with the real engine and cleans up", async () => {
    expect(existsSync(fixturePath)).toBe(true);
    const fixtureBytes = await readFile(fixturePath);

    const form = new FormData();
    form.append(
      "file",
      new File([fixtureBytes], "synthetic-owned.pdf", { type: "application/pdf" }),
    );
    const uploadResponse = await uploadPost(
      new Request("http://localhost/api/temp-jobs/upload", {
        method: "POST",
        body: form,
        headers: { "x-forwarded-for": "198.51.100.30" },
      }),
    );
    const uploadBody = (await uploadResponse.json()) as {
      success: boolean;
      data?: { jobId: string };
    };
    expect(uploadResponse.status).toBe(200);
    expect(uploadBody.success).toBe(true);
    const jobId = uploadBody.data?.jobId ?? "";
    expect(jobId).toMatch(UUID_PATTERN);
    expect(JSON.stringify(uploadBody)).not.toContain(process.cwd());

    const analyzeResponse = await analyzePost(
      new Request(`http://localhost/api/temp-jobs/${jobId}/analyze`, {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.30" },
      }),
      { params: Promise.resolve({ jobId }) },
    );
    const analyzeBody = (await analyzeResponse.json()) as {
      success: boolean;
      data?: {
        supportedCandidateCount: number;
        analysis: { totalPages: number; candidatesByPage: Record<string, unknown[]> };
        recommendedCandidate: { id: string } | null;
      };
    };
    expect(analyzeResponse.status).toBe(200);
    expect(analyzeBody.success).toBe(true);
    expect(analyzeBody.data?.supportedCandidateCount ?? 0).toBeGreaterThan(0);
    expect(JSON.stringify(analyzeBody)).not.toContain(process.cwd());

    const candidateId = analyzeBody.data?.recommendedCandidate?.id;
    expect(candidateId).toBeTruthy();
    const pageCount = analyzeBody.data?.analysis.totalPages ?? 1;

    const applyResponse = await applyPost(
      new Request(`http://localhost/api/temp-jobs/${jobId}/apply`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.30",
        },
        body: JSON.stringify({
          selectedCandidateId: candidateId,
          scope: "all",
          currentPage: 1,
          pageCount,
        }),
      }),
      { params: Promise.resolve({ jobId }) },
    );
    const applyBody = (await applyResponse.json()) as {
      success: boolean;
      data?: { report?: { success: boolean } };
    };
    expect(applyResponse.status).toBe(200);
    expect(applyBody.success).toBe(true);
    expect(applyBody.data?.report?.success).toBe(true);
    expect(JSON.stringify(applyBody)).not.toContain(process.cwd());
    expect(JSON.stringify(applyBody)).not.toContain("temp/jobs");

    const cleanedResponse = await artifactGet(
      new Request(`http://localhost/api/temp-jobs/${jobId}/artifacts/cleaned`, {
        headers: { "x-forwarded-for": "198.51.100.30" },
      }),
      { params: Promise.resolve({ jobId, artifact: "cleaned" }) },
    );
    expect(cleanedResponse.status).toBe(200);
    expect(cleanedResponse.headers.get("content-type")).toContain("application/pdf");

    const reportResponse = await artifactGet(
      new Request(`http://localhost/api/temp-jobs/${jobId}/artifacts/report`, {
        headers: { "x-forwarded-for": "198.51.100.30" },
      }),
      { params: Promise.resolve({ jobId, artifact: "report" }) },
    );
    expect(reportResponse.status).toBe(200);
    const reportText = await reportResponse.text();
    expect(reportText).not.toContain(process.cwd());
    expect(reportText).not.toContain("temp/jobs");

    const paths = resolveJobPaths(jobId);
    await expect(stat(paths.jobDir)).rejects.toThrow();
  });
});
