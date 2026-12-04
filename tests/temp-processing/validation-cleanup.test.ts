import { execFileSync } from "node:child_process";
import { stat } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { POST as analyzePost } from "@/app/api/temp-jobs/[jobId]/analyze/route";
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

describe.skipIf(!pythonAvailable)("invalid PDF analyze cleanup", () => {
  it("rejects a malformed PDF inside the Python gate and removes the job", async () => {
    // Passes the cheap Node content checks (header + %%EOF) but is structurally
    // invalid, so the isolated PyMuPDF validator must reject it.
    const form = new FormData();
    form.append(
      "file",
      new File([Buffer.from("%PDF-1.4\n%%EOF\n", "latin1")], "broken.pdf", {
        type: "application/pdf",
      }),
    );
    const uploadResponse = await uploadPost(
      new Request("http://localhost/api/temp-jobs/upload", {
        method: "POST",
        body: form,
        headers: { "x-forwarded-for": "198.51.100.40" },
      }),
    );
    expect(uploadResponse.status).toBe(200);
    const uploadBody = (await uploadResponse.json()) as { data?: { jobId: string } };
    const jobId = uploadBody.data?.jobId ?? "";
    expect(jobId).toBeTruthy();

    const analyzeResponse = await analyzePost(
      new Request(`http://localhost/api/temp-jobs/${jobId}/analyze`, {
        method: "POST",
        headers: { "x-forwarded-for": "198.51.100.40" },
      }),
      { params: Promise.resolve({ jobId }) },
    );
    const analyzeBody = (await analyzeResponse.json()) as {
      errorCode?: string;
      message: string;
    };
    expect(analyzeResponse.status).toBe(400);
    expect(analyzeBody.errorCode).toBe("validation_error");
    expect(analyzeBody.message.toLowerCase()).toContain("failed validation");

    const paths = resolveJobPaths(jobId);
    await expect(stat(paths.jobDir)).rejects.toThrow();
  });
});
