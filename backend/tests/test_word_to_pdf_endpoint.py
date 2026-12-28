import asyncio
import io
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
from pypdf import PdfWriter

from main import app
import routers.word_to_pdf as word_to_pdf


class WordToPdfEndpointTests(unittest.TestCase):
    def setUp(self):
        self.workspace = tempfile.TemporaryDirectory()
        self.temp_folder_patch = patch.object(word_to_pdf, "TEMP_FOLDER", self.workspace.name)
        self.temp_folder_patch.start()
        self.previous_overrides = dict(app.dependency_overrides)
        app.dependency_overrides[word_to_pdf.require_tool_access] = lambda: object()
        self.client = TestClient(app, raise_server_exceptions=False)

    def tearDown(self):
        app.dependency_overrides.clear()
        app.dependency_overrides.update(self.previous_overrides)
        self.temp_folder_patch.stop()
        self.workspace.cleanup()

    @staticmethod
    def make_pdf():
        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        output = io.BytesIO()
        writer.write(output)
        return output.getvalue()

    def _post_with_mocked_converter(self, converter_result, *, filename="sample.doc"):
        valid_doc = word_to_pdf.DOC_OLE_SIGNATURE + b"test-data"
        tool_paths = {
            "soffice": "/usr/bin/soffice",
            "bwrap": "/usr/bin/bwrap",
            "prlimit": "/usr/bin/prlimit",
        }

        async def converter(command, *, cwd, env):
            output_dir = Path(command[command.index("--outdir") + 1])
            output_dir.mkdir(parents=True, exist_ok=True)
            if isinstance(converter_result, bytes):
                (output_dir / (Path(filename).stem + ".pdf")).write_bytes(converter_result)
            return converter_result if isinstance(converter_result, int) else 0

        with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
            with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=1024)):
                with patch.object(word_to_pdf.shutil, "which", side_effect=tool_paths.get):
                    with patch.object(word_to_pdf, "_run_bounded_conversion", new=AsyncMock(side_effect=converter)):
                        return self.client.post(
                            "/word-to-pdf",
                            files={"file": (filename, io.BytesIO(valid_doc), "application/msword")},
                        )

    def test_rejects_docx_on_legacy_doc_endpoint(self):
        response = self.client.post(
            "/word-to-pdf",
            files={"file": ("document.docx", io.BytesIO(b"PK\\x03\\x04"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("legacy DOC files only", response.json()["detail"])

    def test_rejects_invalid_legacy_doc_signature(self):
        with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
            with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=1024)):
                response = self.client.post(
                    "/word-to-pdf",
                    files={"file": ("fake.doc", io.BytesIO(b"not-a-doc"), "application/msword")},
                )
        self.assertEqual(response.status_code, 400)
        self.assertIn("valid legacy Word DOC", response.json()["detail"])

    def test_rejects_doc_exceeding_plan_file_size_and_cleans_workspace(self):
        valid_doc = word_to_pdf.DOC_OLE_SIGNATURE + b"x"
        with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
            with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=8)):
                response = self.client.post(
                    "/word-to-pdf",
                    files={"file": ("sample.doc", io.BytesIO(valid_doc), "application/msword")},
                )

        self.assertEqual(response.status_code, 413)
        self.assertIn("per-file size limit", response.json()["detail"])
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_returns_controlled_unavailable_when_sandbox_is_missing(self):
        valid_doc = word_to_pdf.DOC_OLE_SIGNATURE + b"test-data"
        with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
            with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=1024)):
                with patch.object(word_to_pdf.shutil, "which", side_effect=lambda name: "/usr/bin/soffice" if name == "soffice" else None):
                    response = self.client.post(
                        "/word-to-pdf",
                        files={"file": ("sample.doc", io.BytesIO(valid_doc), "application/msword")},
                    )
        self.assertEqual(response.status_code, 503)
        self.assertIn("temporarily unavailable", response.json()["detail"])
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_conversion_timeout_kills_process_group_and_returns_504(self):
        class HangingProcess:
            pid = 424242
            returncode = -9

            def __init__(self):
                self.wait_calls = 0

            async def wait(self):
                self.wait_calls += 1
                if self.wait_calls == 1:
                    await asyncio.sleep(1)

        process = HangingProcess()
        with patch.object(word_to_pdf, "CONVERSION_TIMEOUT_SECONDS", 0.001):
            with patch.object(word_to_pdf.asyncio, "create_subprocess_exec", new=AsyncMock(return_value=process)):
                with patch.object(word_to_pdf.os, "killpg") as killpg:
                    with self.assertRaises(word_to_pdf.HTTPException) as raised:
                        asyncio.run(
                            word_to_pdf._run_bounded_conversion(
                                ["converter"], cwd=self.workspace.name, env={}
                            )
                        )

        self.assertEqual(raised.exception.status_code, 504)
        killpg.assert_called_once_with(process.pid, word_to_pdf.signal.SIGKILL)
        self.assertEqual(process.wait_calls, 2)

    def test_nonzero_converter_exit_returns_controlled_error_and_cleans_workspace(self):
        response = self._post_with_mocked_converter(1)
        self.assertEqual(response.status_code, 400)
        self.assertIn("could not read this DOC", response.json()["detail"])
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_successful_conversion_returns_pdf_and_cleans_workspace(self):
        valid_doc = word_to_pdf.DOC_OLE_SIGNATURE + b"test-data"
        expected_pdf = self.make_pdf()

        async def create_conversion_output(command, *, cwd, env):
            output_dir = Path(command[command.index("--outdir") + 1])
            output_dir.mkdir(parents=True, exist_ok=True)
            (output_dir / "sample.pdf").write_bytes(expected_pdf)
            return 0

        tool_paths = {
            "soffice": "/usr/bin/soffice",
            "bwrap": "/usr/bin/bwrap",
            "prlimit": "/usr/bin/prlimit",
        }
        with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
            with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=1024)):
                with patch.object(word_to_pdf.shutil, "which", side_effect=tool_paths.get):
                    with patch.object(word_to_pdf, "_run_bounded_conversion", new=AsyncMock(side_effect=create_conversion_output)):
                        response = self.client.post(
                            "/word-to-pdf",
                            files={"file": ("sample.doc", io.BytesIO(valid_doc), "application/msword")},
                        )

        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["content-type"], "application/pdf")
        self.assertIn('filename="sample.pdf"', response.headers["content-disposition"])
        self.assertEqual(response.content, expected_pdf)
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_rejects_converted_pdf_over_output_limit_and_cleans_workspace(self):
        valid_doc = word_to_pdf.DOC_OLE_SIGNATURE + b"test-data"

        async def create_oversized_output(command, *, cwd, env):
            output_dir = Path(command[command.index("--outdir") + 1])
            output_dir.mkdir(parents=True, exist_ok=True)
            (output_dir / "sample.pdf").write_bytes(b"%PDF-" + b"x" * 32)
            return 0

        tool_paths = {
            "soffice": "/usr/bin/soffice",
            "bwrap": "/usr/bin/bwrap",
            "prlimit": "/usr/bin/prlimit",
        }
        with patch.object(word_to_pdf, "MAX_OUTPUT_PDF_BYTES", 16):
            with patch.object(word_to_pdf, "enforce_tool_access_for_visitor", new=AsyncMock()):
                with patch.object(word_to_pdf, "effective_visitor_tool_limit", return_value=SimpleNamespace(max_file_size_bytes=1024)):
                    with patch.object(word_to_pdf.shutil, "which", side_effect=tool_paths.get):
                        with patch.object(word_to_pdf, "_run_bounded_conversion", new=AsyncMock(side_effect=create_oversized_output)):
                            response = self.client.post(
                                "/word-to-pdf",
                                files={"file": ("sample.doc", io.BytesIO(valid_doc), "application/msword")},
                            )

        self.assertEqual(response.status_code, 413)
        self.assertIn("output limit", response.json()["detail"])
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_rejects_malformed_pdf_output_and_cleans_workspace(self):
        response = self._post_with_mocked_converter(b"%PDF-not-a-readable-document")
        self.assertEqual(response.status_code, 500)
        self.assertIn("unreadable PDF", response.json()["detail"])
        self.assertEqual(list(Path(self.workspace.name).iterdir()), [])

    def test_pdf_output_validator_accepts_readable_pdf(self):
        output_path = Path(self.workspace.name) / "output.pdf"
        output_path.write_bytes(self.make_pdf())
        word_to_pdf._validate_pdf_output(str(output_path))

    def test_pdf_output_validator_rejects_invalid_pdf(self):
        output_path = Path(self.workspace.name) / "invalid.pdf"
        output_path.write_bytes(b"%PDF-not-a-real-document")
        with self.assertRaises(Exception):
            word_to_pdf._validate_pdf_output(str(output_path))


if __name__ == "__main__":
    unittest.main()
