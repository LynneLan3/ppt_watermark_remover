import "server-only";

import type { TempJobErrorCode } from "@/lib/server/jobs/types";

/**
 * Cheap, parse-free content checks run before any Python process is started.
 * Deep structural limits (page count, encryption via PyMuPDF) are enforced again
 * inside the isolated Python runner, which is the authoritative gate.
 */
export const PDF_HEADER = "%PDF-";
export const MAX_PDF_CONTENT_OBJECTS = 100_000;
const MAX_TRAILING_BYTES_AFTER_EOF = 4096;
const ENCRYPT_MARKER = Buffer.from("/Encrypt", "latin1");
const EOF_MARKER = Buffer.from("%%EOF", "latin1");
const OBJECT_TOKEN = /\d+\s+\d+\s+obj\b/g;

export type PdfContentValidationResult =
  | { ok: true }
  | { ok: false; code: TempJobErrorCode; message: string };

export function validatePdfContent(bytes: Uint8Array): PdfContentValidationResult {
  if (bytes.byteLength < PDF_HEADER.length) {
    return invalid("File content is not a valid PDF (missing %PDF- header).");
  }

  const buffer = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (buffer.subarray(0, PDF_HEADER.length).toString("latin1") !== PDF_HEADER) {
    return invalid("File content is not a valid PDF (missing %PDF- header).");
  }

  if (buffer.includes(ENCRYPT_MARKER)) {
    return invalid(
      "Encrypted PDFs are not supported. Please remove the password and retry.",
    );
  }

  const eofIndex = buffer.lastIndexOf(EOF_MARKER);
  if (eofIndex < 0 || buffer.length - eofIndex > MAX_TRAILING_BYTES_AFTER_EOF) {
    return invalid("The PDF appears truncated or malformed.");
  }

  if (countObjectTokens(buffer) > MAX_PDF_CONTENT_OBJECTS) {
    return invalid("The PDF contains too many objects to process safely.");
  }

  return { ok: true };
}

function countObjectTokens(buffer: Buffer): number {
  const text = buffer.toString("latin1");
  OBJECT_TOKEN.lastIndex = 0;
  let count = 0;
  while (OBJECT_TOKEN.exec(text) !== null) {
    count += 1;
    if (count > MAX_PDF_CONTENT_OBJECTS) {
      return count;
    }
  }
  return count;
}

function invalid(message: string): PdfContentValidationResult {
  return { ok: false, code: "validation_error", message };
}
