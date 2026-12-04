from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

import fitz  # PyMuPDF

from cli import run_analyze
from parsers import pdf_validation
from parsers.pdf_validation import PdfValidationError, validate_pdf_input


def _write_pdf(path: Path, pages: int = 1) -> None:
    document = fitz.open()
    for index in range(pages):
        page = document.new_page()
        page.insert_text((72, 72), f"synthetic page {index}")
    document.save(path)
    document.close()


def _write_encrypted_pdf(path: Path) -> None:
    document = fitz.open()
    page = document.new_page()
    page.insert_text((72, 72), "secret")
    document.save(
        path,
        encryption=fitz.PDF_ENCRYPT_AES_256,
        owner_pw="owner-pass",
        user_pw="user-pass",
    )
    document.close()


class PdfValidationTests(unittest.TestCase):
    def test_valid_pdf_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "valid.pdf"
            _write_pdf(path)
            validate_pdf_input(path)

    def test_missing_magic_header_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "fake.pdf"
            path.write_bytes(b"this is not a pdf")
            with self.assertRaises(PdfValidationError) as ctx:
                validate_pdf_input(path)
            self.assertEqual(ctx.exception.code, "magic")

    def test_encrypted_pdf_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "encrypted.pdf"
            _write_encrypted_pdf(path)
            with self.assertRaises(PdfValidationError) as ctx:
                validate_pdf_input(path)
            self.assertEqual(ctx.exception.code, "encrypted")

    def test_page_limit_enforced(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "two-pages.pdf"
            _write_pdf(path, pages=2)
            with mock.patch.object(pdf_validation, "MAX_PDF_PAGES", 1):
                with self.assertRaises(PdfValidationError) as ctx:
                    validate_pdf_input(path)
            self.assertEqual(ctx.exception.code, "page_limit")

    def test_object_limit_enforced(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "objects.pdf"
            _write_pdf(path)
            with mock.patch.object(pdf_validation, "MAX_PDF_XREF_OBJECTS", 1):
                with self.assertRaises(PdfValidationError) as ctx:
                    validate_pdf_input(path)
            self.assertEqual(ctx.exception.code, "object_limit")

    def test_run_analyze_rejects_encrypted_without_residue(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            input_path = Path(tmpdir) / "encrypted.pdf"
            output_path = Path(tmpdir) / "analysis.json"
            _write_encrypted_pdf(input_path)

            return_code = run_analyze(input_path, output_path)

            self.assertEqual(return_code, 2)
            self.assertFalse(output_path.exists())


if __name__ == "__main__":
    unittest.main()
