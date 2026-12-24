export type PdfImageResource = {
  id: string;
  width: number;
  height: number;
  data: unknown;
  source: "page" | "shared" | "inline";
};

type PdfObjectCache = {
  get(
    id: string,
    callback?: (value: unknown) => void,
    errorCallback?: (error: unknown) => void,
  ): unknown;
};

type PdfImageOperatorList = {
  fnArray: number[];
  argsArray: unknown[][];
};

export type PdfImageOperators = {
  paintImageXObject?: number;
  paintJpegXObject?: number;
  paintInlineImageXObject?: number;
};

function validDimensions(width: unknown, height: unknown): width is number {
  return (
    typeof width === "number" &&
    typeof height === "number" &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0 &&
    width <= 32768 &&
    height <= 32768 &&
    width * height <= 64 * 1024 * 1024
  );
}

function readPdfObject(cache: PdfObjectCache, id: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    try {
      cache.get(id, resolve, reject);
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Collects image resources referenced by a completed PDF.js operator list.
 * PDF.js stores g_-prefixed resources in commonObjs and page-local resources
 * in objs. Inline image operators carry their image data directly in argsArray.
 *
 * This helper deliberately returns decoded PDF.js resources without converting
 * their pixel formats. Decoding is handled separately so unsupported formats
 * can be skipped without corrupting the source document's text extraction.
 */
export async function extractPageImageResources(
  operatorList: PdfImageOperatorList,
  caches: { objs: PdfObjectCache; commonObjs: PdfObjectCache },
  operators: PdfImageOperators,
): Promise<PdfImageResource[]> {
  const resources: PdfImageResource[] = [];
  const seen = new Set<string>();
  const count = Math.min(operatorList.fnArray.length, operatorList.argsArray.length);

  for (let index = 0; index < count; index += 1) {
    const operator = operatorList.fnArray[index];
    const args = operatorList.argsArray[index] ?? [];

    if (operator === operators.paintInlineImageXObject) {
      const image = args[0] as { width?: unknown; height?: unknown } | undefined;
      if (!image || !validDimensions(image.width, image.height)) continue;
      resources.push({
        id: `inline:${index}`,
        width: image.width,
        height: image.height as number,
        data: image,
        source: "inline",
      });
      continue;
    }

    if (
      operator !== operators.paintImageXObject &&
      operator !== operators.paintJpegXObject
    ) {
      continue;
    }

    const id = args[0];
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    const width = args[1];
    const height = args[2];
    if (!validDimensions(width, height)) continue;
    seen.add(id);

    const shared = id.startsWith("g_");
    let data: unknown;
    try {
      data = await readPdfObject(shared ? caches.commonObjs : caches.objs, id);
    } catch {
      // A missing image must not prevent extraction of the PDF's readable text.
      continue;
    }
    if (!data || typeof data !== "object") continue;

    resources.push({
      id,
      width,
      height: height as number,
      data,
      source: shared ? "shared" : "page",
    });
  }

  return resources;
}
