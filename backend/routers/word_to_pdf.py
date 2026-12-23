"""Secure legacy Word (.doc) to PDF conversion using isolated LibreOffice."""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pypdf import PdfReader
from pypdf.errors import PdfReadError

from config import TEMP_FOLDER
from security.tool_access import (
    VisitorContext,
    effective_visitor_tool_limit,
    enforce_tool_access_for_visitor,
    require_tool_access,
)

router = APIRouter()

DOC_OLE_SIGNATURE = bytes.fromhex("D0CF11E0A1B11AE1")
CONVERSION_TIMEOUT_SECONDS = 90


def _cleanup_workspace(path: str) -> None:
    shutil.rmtree(path, ignore_errors=True)


def _validate_doc_signature(path: str) -> None:
    with open(path, "rb") as source:
        signature = source.read(8)
    if signature != DOC_OLE_SIGNATURE:
        raise HTTPException(
            status_code=400,
            detail="The file is not a valid legacy Word DOC document.",
        )


def _validate_pdf_output(path: str) -> None:
    if not os.path.isfile(path) or os.path.getsize(path) < 8:
        raise HTTPException(status_code=500, detail="Word conversion did not produce a PDF.")
    try:
        with open(path, "rb") as output:
            if output.read(5) != b"%PDF-":
                raise HTTPException(status_code=500, detail="Word conversion produced an invalid PDF.")
        reader = PdfReader(path, strict=True)
        if len(reader.pages) < 1:
            raise HTTPException(status_code=500, detail="The converted PDF contains no pages.")
    except HTTPException:
        raise
    except (PdfReadError, OSError, ValueError):
        raise HTTPException(status_code=500, detail="Word conversion produced an unreadable PDF.") from None


@router.post("/word-to-pdf")
async def convert_legacy_word_to_pdf(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    visitor: VisitorContext = Depends(require_tool_access),
):
    """Convert legacy DOC files; DOCX conversion remains browser-local."""
    filename = Path(file.filename or "").name
    if Path(filename).suffix.lower() != ".doc":
        raise HTTPException(
            status_code=400,
            detail="This secure server endpoint accepts legacy DOC files only. DOCX files are converted locally in your browser.",
        )

    await enforce_tool_access_for_visitor(visitor, "word-to-pdf", [file])
    limits = effective_visitor_tool_limit(visitor, "word-to-pdf")
    os.makedirs(TEMP_FOLDER, exist_ok=True)
    workspace = tempfile.mkdtemp(prefix="word-to-pdf-", dir=TEMP_FOLDER)
    input_path = os.path.join(workspace, f"{uuid.uuid4().hex}.doc")
    output_dir = os.path.join(workspace, "output")
    profile_dir = os.path.join(workspace, "profile")
    os.makedirs(output_dir, exist_ok=True)

    response_created = False
    try:
        total = 0
        with open(input_path, "xb") as destination:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limits.max_file_size_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail="The DOC file exceeds your plan's per-file size limit.",
                    )
                destination.write(chunk)

        if total == 0:
            raise HTTPException(status_code=400, detail="The selected DOC file is empty.")
        _validate_doc_signature(input_path)

        soffice = shutil.which("soffice") or shutil.which("libreoffice")
        sandbox = shutil.which("bwrap")
        if not soffice or not sandbox:
            raise HTTPException(
                status_code=503,
                detail="Legacy DOC conversion is temporarily unavailable. Please try again later.",
            )

        command = [
            sandbox,
            "--unshare-net",
            "--ro-bind", "/", "/",
            "--dev", "/dev",
            "--proc", "/proc",
            "--tmpfs", "/tmp",
            "--bind", workspace, workspace,
            "--chdir", workspace,
            soffice,
            "--headless",
            "--nologo",
            "--nodefault",
            "--nolockcheck",
            "--norestore",
            f"-env:UserInstallation={Path(profile_dir).as_uri()}",
            "--convert-to",
            "pdf:writer_pdf_Export",
            "--outdir",
            output_dir,
            input_path,
        ]

        safe_env = {
            "PATH": os.environ.get("PATH", ""),
            "HOME": workspace,
            "TMPDIR": "/tmp",
            "SAL_USE_VCLPLUGIN": "svp",
            "LANG": "C.UTF-8",
            "LC_ALL": "C.UTF-8",
        }

        try:
            completed = subprocess.run(
                command,
                cwd=workspace,
                env=safe_env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=CONVERSION_TIMEOUT_SECONDS,
                check=False,
                shell=False,
            )
        except subprocess.TimeoutExpired:
            raise HTTPException(
                status_code=504,
                detail="DOC conversion exceeded the processing time limit.",
            ) from None
        except OSError:
            raise HTTPException(
                status_code=503,
                detail="Legacy DOC conversion is temporarily unavailable.",
            ) from None

        if completed.returncode != 0:
            raise HTTPException(
                status_code=400,
                detail="LibreOffice could not read this DOC file. The document may be damaged or unsupported.",
            )

        output_path = os.path.join(output_dir, Path(filename).stem + ".pdf")
        if not os.path.isfile(output_path):
            # LibreOffice may normalize unusual filenames; accept only one PDF in
            # the isolated output directory.
            candidates = [
                os.path.join(output_dir, name)
                for name in os.listdir(output_dir)
                if name.lower().endswith(".pdf")
            ]
            if len(candidates) != 1:
                raise HTTPException(status_code=500, detail="Word conversion did not produce a PDF.")
            output_path = candidates[0]

        _validate_pdf_output(output_path)
        background_tasks.add_task(_cleanup_workspace, workspace)
        response_created = True
        return FileResponse(
            path=output_path,
            media_type="application/pdf",
            filename=Path(filename).stem + ".pdf",
            background=background_tasks,
        )
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Unable to convert this DOC document.",
        ) from None
    finally:
        if not response_created:
            _cleanup_workspace(workspace)
