// =====================================================
// iePDF Frontend Constants
// =====================================================

// Free-plan fallback only. Signed-in and anonymous workflows use server-returned limits.
export const MAX_FILE_SIZE = 25 * 1024 * 1024;

// Maximum files allowed
export const MAX_MERGE_FILES = 20;
export const MAX_IMAGE_FILES = 50;

// Supported MIME types
export const PDF_MIME = "application/pdf";

export const IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
];

// Supported extensions
export const PDF_EXTENSIONS = [".pdf"];

export const IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
];

// Toast duration
export const TOAST_DURATION = 4000;