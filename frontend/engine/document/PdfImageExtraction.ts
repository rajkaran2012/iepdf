export type PdfImageResource = {
  id: string;
  width: number;
  height: number;
  data: unknown;
  source: "page" | "shared" | "inline" | "inline-group" | "repeat";
  placements?: Array<{
    x: number;
    y: number;
    width: number;
    height: number;
    transform?: number[];
  }>;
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
  paintInlineImageXObjectGroup?: number;
  paintImageXObjectRepeat?: number;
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

    if (operator === operators.paintInlineImageXObjectGroup) {
      const image = args[0] as { width?: unknown; height?: unknown } | undefined;
      const map = args[1];
      if (!image || !validDimensions(image.width, image.height) || !Array.isArray(map)) continue;
      const placements = map.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const item = entry as {
          x?: unknown; y?: unknown; w?: unknown; h?: unknown; transform?: unknown;
        };
        const transform = Array.isArray(item.transform) ? item.transform : undefined;
        if (
          ![item.x, item.y, item.w, item.h].every((value) =>
            typeof value === "number" && Number.isFinite(value),
          ) ||
          !validDimensions(item.w, item.h) ||
          (transform && (transform.length !== 6 || !transform.every(
            (value) => typeof value === "number" && Number.isFinite(value),
          )))
        ) return [];
        return [{
          x: item.x as number,
          y: item.y as number,
          width: item.w,
          height: item.h as number,
          ...(transform ? { transform: transform as number[] } : {}),
        }];
      });
      if (placements.length) {
        resources.push({
          id: `inline-group:${index}`,
          width: image.width,
          height: image.height as number,
          data: image,
          source: "inline-group",
          placements,
        });
      }
      continue;
    }

    if (operator === operators.paintImageXObjectRepeat) {
      const id = args[0];
      const scaleX = args[1];
      const scaleY = args[2];
      const positions = args[3];
      if (
        typeof id !== "string" || !id || seen.has(id) ||
        typeof scaleX !== "number" || !Number.isFinite(scaleX) ||
        typeof scaleY !== "number" || !Number.isFinite(scaleY) ||
        !(positions instanceof Float32Array) || positions.length < 2 ||
        positions.length % 2 !== 0
      ) continue;
      seen.add(id);
      const shared = id.startsWith("g_");
      let data: unknown;
      try {
        data = await readPdfObject(shared ? caches.commonObjs : caches.objs, id);
      } catch {
        continue;
      }
      if (!data || typeof data !== "object") continue;
      const image = data as { width?: unknown; height?: unknown };
      if (!validDimensions(image.width, image.height)) continue;
      const placements = [];
      for (let position = 0; position < positions.length; position += 2) {
        const x = positions[position];
        const y = positions[position + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        placements.push({
          x,
          y,
          width: image.width * Math.abs(scaleX),
          height: (image.height as number) * Math.abs(scaleY),
        });
      }
      if (placements.length) {
        resources.push({
          id,
          width: image.width,
          height: image.height as number,
          data,
          source: "repeat",
          placements,
        });
      }
      continue;
    }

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
