import { describe, expect, it } from "vitest";

import {
  MAX_PDF_CONTENT_OBJECTS,
  validatePdfContent,
} from "@/lib/server/api/pdf-content-validation";
import { POST as uploadPost } from "@/app/api/temp-jobs/upload/route";

function makeUploadRequest(file: File): Request {
  const form = new FormData();
  form.append("file", file);
  return new Request("http://localhost/api/temp-jobs/upload", {
    method: "POST",
    body: form,
    headers: { "x-forwarded-for": "198.51.100.20" },
  });
}

const VALID_PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
  "latin1",
);

describe("PDF content validation", () => {
  it("accepts a minimal well-formed PDF", () => {
    expect(validatePdfContent(VALID_PDF)).toEqual({ ok: true });
  });

  it("rejects content without a %PDF- magic header", () => {
    const result = validatePdfContent(Buffer.from("this is not a pdf"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("%PDF-");
    }
  });

  it("rejects encrypted PDFs by /Encrypt marker", () => {
    const result = validatePdfContent(
      Buffer.from(
        "%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF\n",
        "latin1",
      ),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.toLowerCase()).toContain("encrypted");
    }
  });

  it("rejects truncated documents without %%EOF", () => {
    const result = validatePdfContent(Buffer.from("%PDF-1.4\n1 0 obj\n", "latin1"));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.toLowerCase()).toContain("truncated");
    }
  });

  it("rejects documents above the object cap", () => {
    const body = "1 0 obj\n".repeat(MAX_PDF_CONTENT_OBJECTS + 1);
    const result = validatePdfContent(
      Buffer.from(`%PDF-1.4\n${body}%%EOF\n`, "latin1"),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message.toLowerCase()).toContain("too many objects");
    }
  });

  it("upload route rejects a renamed non-PDF with 400", async () => {
    const response = await uploadPost(
      makeUploadRequest(
        new File([Buffer.from("plain text")], "renamed.pdf", {
          type: "application/pdf",
        }),
      ),
    );
    const body = (await response.json()) as {
      success: boolean;
      errorCode?: string;
      message: string;
    };
    expect(response.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.errorCode).toBe("validation_error");
    expect(body.message).toContain("%PDF-");
  });
});
