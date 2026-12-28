from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from database import engine
from utils import ensure_directories
from security.origin_verification import OriginVerificationMiddleware

from routers.merge import router as merge_router
from routers.split import router as split_router
from routers.pdf_to_jpg import router as pdf_to_jpg_router
from routers.jpg_to_pdf import router as jpg_to_pdf_router
from routers.compress import router as compress_router
from routers.accounts import router as accounts_router
from routers.word_to_pdf import router as word_to_pdf_router

# ==========================================
# CREATE FASTAPI APP
# ==========================================

app = FastAPI()

# ==========================================
# CREATE REQUIRED FOLDERS
# ==========================================

ensure_directories()

# ==========================================
# CORS

app.add_middleware(OriginVerificationMiddleware)
# ==========================================

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "https://iepdf-web.vercel.app",
        "https://iepdf-6xzrnq0wd-rajkaran-7531s-projects.vercel.app",
        "https://iepdf-e51jhpqi2-rajkaran-7531s-projects.vercel.app",
        "https://iepdf-web-git-fix-server-process-7f6f90-rajkaran-7531s-projects.vercel.app",
        "https://iepdf.vercel.app",
        "https://iepdf.com",
        "https://www.iepdf.com",
        "https://iepdf-web-git-feat-pdf-word-converters-rajkaran-7531s-projects.vercel.app",
        "https://iepdf-web-git-fix-pdf-to-word-la-d68544-rajkaran-7531s-projects.vercel.app",
        "https://preview.iepdf.com",
        "http://localhost:3000",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ==========================================
# ROUTERS
# ==========================================

app.include_router(merge_router)
app.include_router(split_router)
app.include_router(pdf_to_jpg_router)
app.include_router(jpg_to_pdf_router)
app.include_router(compress_router)
app.include_router(accounts_router)
app.include_router(word_to_pdf_router)

# ==========================================
# HEALTH CHECKS
# ==========================================

@app.get("/health/database")
def database_health():
    """Verify database connectivity with a read-only query."""
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1")).scalar_one()
    except SQLAlchemyError:
        raise HTTPException(
            status_code=503,
            detail="Database is temporarily unavailable.",
        ) from None

    return {"status": "healthy", "database": "connected"}

# ==========================================
# ROOT
# ==========================================

@app.get("/")
def home():
    return {"status": "Backend Running"}
