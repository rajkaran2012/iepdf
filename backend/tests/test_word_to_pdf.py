import sys
import tempfile
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND_DIR))

from pypdf import PdfWriter
from fastapi import HTTPException
from routers.word_to_pdf import DOC_OLE_SIGNATURE, _validate_doc_signature, _validate_pdf_output


class LegacyWordValidationTests(unittest.TestCase):
    def test_accepts_ole_compound_doc_signature(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample.doc"
            path.write_bytes(DOC_OLE_SIGNATURE + b"\x00" * 32)
            _validate_doc_signature(str(path))

    def test_rejects_non_doc_signature(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "sample.doc"
            path.write_bytes(b"not-a-doc")
            with self.assertRaises(HTTPException) as raised:
                _validate_doc_signature(str(path))
            self.assertEqual(raised.exception.status_code, 400)

    def test_accepts_readable_pdf_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "output.pdf"
            writer = PdfWriter()
            writer.add_blank_page(width=612, height=792)
            with path.open("wb") as output:
                writer.write(output)
            _validate_pdf_output(str(path))

    def test_rejects_invalid_pdf_output(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "output.pdf"
            path.write_bytes(b"not a PDF")
            with self.assertRaises(HTTPException) as raised:
                _validate_pdf_output(str(path))
            self.assertEqual(raised.exception.status_code, 500)


if __name__ == "__main__":
    unittest.main(verbosity=2)
