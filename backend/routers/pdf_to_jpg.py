import os
import platform
import shutil
import tempfile
import zipfile
from pathlib import Path

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    HTTPException,
    UploadFile,
)
from fastapi.responses import FileResponse
from pdf2image import convert_from_path

from config import MAX_FILE_SIZE, POPPLER_PATH, TEMP_FOLDER
from security.tool_access import (
    VisitorContext,
    enforce_tool_access_for_visitor,
    effective_visitor_tool_limit,
    require_tool_access,
)
from utils import save_upload_file, unique_filename, validate_upload

router = APIRouter()


def cleanup_workspace(workspace: str) -> None:
    shutil.rmtree(workspace, ignore_errors=True)


@router.post("/pdf-to-jpg")
async def pdf_to_jpg(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    visitor: VisitorContext = Depends(require_tool_access),
):
    limits = effective_visitor_tool_limit(visitor, "pdf-to-jpg")
    await enforce_tool_access_for_visitor(visitor, "pdf-to-jpg", [file])
    await validate_upload(file)

    os.makedirs(TEMP_FOLDER, exist_ok=True)
    workspace = tempfile.mkdtemp(prefix="pdf-to-jpg-", dir=TEMP_FOLDER)

    pdf_path = str(Path(workspace) / Path(unique_filename("input.pdf")).name)
    zip_path = str(Path(workspace) / "jpg_pages.zip")
    images = []
    response_created = False

    try:
        save_upload_file(file, pdf_path, max_bytes=limits.max_file_size_bytes)

        if platform.system() == "Windows":
            images = convert_from_path(pdf_path, poppler_path=POPPLER_PATH)
        else:
            images = convert_from_path(pdf_path)

        if not images:
            raise HTTPException(
                status_code=422,
                detail="The PDF contains no pages to convert.",
            )

        with zipfile.ZipFile(
            zip_path,
            "w",
            compression=zipfile.ZIP_DEFLATED,
        ) as zipf:
            for index, image in enumerate(images, start=1):
                image_path = Path(workspace) / f"page_{index}.jpg"
                image.save(str(image_path), "JPEG")
                zipf.write(str(image_path), arcname=f"page_{index}.jpg")

        for image in images:
            image.close()
        images.clear()

        background_tasks.add_task(cleanup_workspace, workspace)

        response = FileResponse(
            path=zip_path,
            media_type="application/zip",
            filename="jpg_pages.zip",
            background=background_tasks,
        )
        response_created = True
        return response

    except HTTPException:
        raise

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="PDF to JPG conversion failed. Please check the PDF and try again.",
        ) from None

    finally:
        for image in images:
            try:
                image.close()
            except Exception:
                pass

        if not response_created:
            cleanup_workspace(workspace)
