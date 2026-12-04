import path from "node:path";

import { describe, expect, it } from "vitest";

import { sanitizeJsonBuffer, stripServerPaths } from "@/lib/server/api/sanitize";

describe("API response path sanitization", () => {
  it("collapses absolute server paths to basenames recursively", () => {
    const cwd = process.cwd();
    const payload = {
      inputFile: "/Users/someone/private/temp/jobs/job-id/source.pdf",
      nested: { outputFile: path.join(cwd, "temp", "jobs", "job-id", "cleaned.pdf") },
      originalFilename: "demo.pdf",
      pages: [1, 2, 3],
      sourceFile: "source.pdf",
    };

    const sanitized = stripServerPaths(payload);

    expect(sanitized.inputFile).toBe("source.pdf");
    expect(sanitized.nested.outputFile).toBe("cleaned.pdf");
    expect(sanitized.originalFilename).toBe("demo.pdf");
    expect(sanitized.pages).toEqual([1, 2, 3]);
    expect(sanitized.sourceFile).toBe("source.pdf");
    expect(JSON.stringify(sanitized)).not.toContain(cwd);
    expect(JSON.stringify(sanitized)).not.toContain("/Users/");
  });

  it("sanitizes JSON artifact buffers", () => {
    const raw = Buffer.from(
      JSON.stringify({
        success: true,
        inputFile: "/tmp/temp/jobs/j/source.pdf",
        planFile: "/tmp/temp/jobs/j/plan.json",
      }),
    );
    const sanitized = sanitizeJsonBuffer(raw);
    expect(sanitized).toBeTruthy();
    const text = sanitized?.toString("utf-8") ?? "";
    expect(text).not.toContain("/tmp/temp/jobs");
    expect(text).toContain("source.pdf");
    expect(text).toContain("plan.json");
  });

  it("returns null for non-JSON buffers", () => {
    expect(sanitizeJsonBuffer(Buffer.from("%PDF-1.4\n"))).toBeNull();
  });
});
