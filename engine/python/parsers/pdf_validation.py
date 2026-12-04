"""Input validation for untrusted PDFs before analysis or apply.

Cheap metadata checks live in the Node upload route; this module is the
authoritative structural gate that runs inside the isolated Python subprocess.
It rejects encrypted, malformed, and out-of-limit documents before any parsing
work begins.
"""

from __future__ import annotations

from pathlib import Path

import fitz  # PyMuPDF

MAX_PDF_PAGES = 500
MAX_PDF_XREF_OBJECTS = 200_000
PDF_HEADER = b"%PDF-"


class PdfValidationError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def validate_pdf_input(path: Path) -> None:
    try:
        with open(path, "rb") as handle:
            header = handle.read(len(PDF_HEADER))
    except OSError:
        raise PdfValidationError("unreadable", "input file could not be read")

    if header != PDF_HEADER:
        raise PdfValidationError("magic", "missing %PDF- header")

    try:
        document = fitz.open(path)
    except Exception:
        raise PdfValidationError("malformed", "PDF could not be parsed")

    try:
        if document.needs_pass or document.is_encrypted:
            raise PdfValidationError("encrypted", "encrypted PDF is not supported")

        try:
            page_count = document.page_count
        except Exception:
            raise PdfValidationError("malformed", "PDF page structure is unreadable")

        if page_count <= 0:
            raise PdfValidationError("malformed", "PDF has no pages")
        if page_count > MAX_PDF_PAGES:
            raise PdfValidationError(
                "page_limit",
                f"page count {page_count} exceeds limit {MAX_PDF_PAGES}",
            )

        try:
            xref_length = document.xref_length()
        except Exception:
            xref_length = 0
        if xref_length > MAX_PDF_XREF_OBJECTS:
            raise PdfValidationError(
                "object_limit",
                f"object count {xref_length} exceeds limit {MAX_PDF_XREF_OBJECTS}",
            )
    finally:
        document.close()
