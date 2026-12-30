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
  save?: number;
  restore?: number;
  transform?: number;
};

type PdfMatrix = [number, number, number, number, number, number];

function multiplyPdfMatrices(left: PdfMatrix, right: PdfMatrix): PdfMatrix {
  const [a, b, c, d, e, f] = left;
  const [g, h, i, j, k, l] = right;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f,
  ];
}

function readMatrix(value: unknown): PdfMatrix | null {
  if (!Array.isArray(value) || value.length !== 6 ||
      !value.every((entry) => typeof entry === "number" && Number.isFinite(entry))) {
    return null;
  }
  return value as PdfMatrix;
}

function placementFromMatrix(matrix: PdfMatrix, imageWidth = 1, imageHeight = 1) {
  const [a, b, c, d, e, f] = matrix;
  const corners = [[0, 0], [imageWidth, 0], [0, imageHeight], [imageWidth, imageHeight]].map(([x, y]) => ({
    x: a * x + c * y + e,
    y: b * x + d * y + f,
  }));
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  return {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    transform: [...matrix],
  };
}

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
  const resourcesById = new Map<string, PdfImageResource>();
  const argsArray = Array.isArray(operatorList.argsArray) ? operatorList.argsArray : [];
  const count = Math.min(operatorList.fnArray.length, argsArray.length);
  let ctm: PdfMatrix = [1, 0, 0, 1, 0, 0];
  const stateStack: PdfMatrix[] = [];

  const addPlacement = (resource: PdfImageResource, placement: NonNullable<PdfImageResource["placements"]>[number]) => {
    resource.placements ??= [];
    resource.placements.push(placement);
  };

  const loadResource = async (id: string, width: number, height: number) => {
    const existing = resourcesById.get(id);
    if (existing) return existing;
    const shared = id.startsWith("g_");
    let data: unknown;
    try {
      data = await readPdfObject(shared ? caches.commonObjs : caches.objs, id);
    } catch {
      return null;
    }
    if (!data || typeof data !== "object") return null;
    const image = data as { width?: unknown; height?: unknown };
    if (!validDimensions(image.width, image.height)) return null;
    const resource: PdfImageResource = {
      id,
      width: validDimensions(width, height) ? width : image.width,
      height: validDimensions(width, height) ? height : image.height as number,
      data,
      source: shared ? "shared" : "page",
      placements: [],
    };
    resourcesById.set(id, resource);
    resources.push(resource);
    return resource;
  };

  for (let index = 0; index < count; index += 1) {
    const operator = operatorList.fnArray[index];
    const args = operatorList.argsArray[index] ?? [];

    // PDF.js executes these operations using CanvasRenderingContext2D semantics:
    // transform() post-multiplies the current CTM, while save/restore snapshot it.
    if (operator === operators.save) {
      stateStack.push([...ctm] as PdfMatrix);
      continue;
    }
    if (operator === operators.restore) {
      if (stateStack.length) ctm = stateStack.pop()!;
      continue;
    }
    if (operator === operators.transform) {
      // PDF.js stores transform operands directly in argsArray as six
      // numbers ([a, b, c, d, e, f]); tolerate a nested matrix as well.
      const matrix = readMatrix(args.length === 1 ? args[0] : args);
      if (matrix) ctm = multiplyPdfMatrices(ctm, matrix);
      continue;
    }

    if (operator === operators.paintInlineImageXObjectGroup) {
      const image = args[0] as { width?: unknown; height?: unknown } | undefined;
      const map = args[1];
      if (!image || !validDimensions(image.width, image.height) || !Array.isArray(map)) continue;
      const placements = map.flatMap((entry) => {
        if (!entry || typeof entry !== "object") return [];
        const item = entry as { x?: unknown; y?: unknown; w?: unknown; h?: unknown; transform?: unknown };
        const transform = readMatrix(item.transform);
        if (
          ![item.x, item.y, item.w, item.h].every((value) =>
            typeof value === "number" && Number.isFinite(value),
          ) ||
          !validDimensions(item.w, item.h) || !transform
        ) return [];
        const combined = multiplyPdfMatrices(ctm, transform);
        return [{
          x: item.x as number,
          y: item.y as number,
          width: item.w as number,
          height: item.h as number,
          transform: combined,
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
        typeof id !== "string" || !id ||
        typeof scaleX !== "number" || !Number.isFinite(scaleX) ||
        typeof scaleY !== "number" || !Number.isFinite(scaleY) ||
        !(positions instanceof Float32Array) || positions.length < 2 ||
        positions.length % 2 !== 0
      ) continue;
      const resource = await loadResource(id, 0, 0);
      if (!resource) continue;
      for (let position = 0; position < positions.length; position += 2) {
        const x = positions[position];
        const y = positions[position + 1];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const repeatMatrix: PdfMatrix = [scaleX, 0, 0, scaleY, x, y];
        addPlacement(resource, placementFromMatrix(multiplyPdfMatrices(ctm, repeatMatrix), resource.width, resource.height));
      }
      resource.source = "repeat";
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
        placements: [placementFromMatrix(ctm)],
      });
      continue;
    }

    if (operator !== operators.paintImageXObject && operator !== operators.paintJpegXObject) continue;
    const id = args[0];
    const width = args[1];
    const height = args[2];
    if (typeof id !== "string" || !id || !validDimensions(width, height)) continue;
    const resource = await loadResource(id, width, height as number);
    if (resource) addPlacement(resource, placementFromMatrix(ctm));
  }
  return resources;
}

/**
 * Converts PDF.js 5.7 image payloads to packed RGBA pixels.
 * ImageKind values are GRAYSCALE_1BPP=1, RGB_24BPP=2 and RGBA_32BPP=3.
 * Returns null for unsupported, incomplete, or excessively large payloads.
 */
export function decodePdfImageData(image: unknown): Uint8Array | null {
  if (!image || typeof image !== "object") return null;
  const value = image as {
    width?: unknown;
    height?: unknown;
    kind?: unknown;
    data?: unknown;
  };
  if (!validDimensions(value.width, value.height)) return null;
  const width = value.width;
  const height = value.height as number;
  const pixels = width * height;
  if (pixels > 16 * 1024 * 1024) return null;
  if (!(value.data instanceof Uint8Array) && !(value.data instanceof Uint8ClampedArray)) {
    return null;
  }
  const source = value.data;
  const rgba = new Uint8Array(pixels * 4);

  if (value.kind === 1) {
    const rowBytes = Math.ceil(width / 8);
    if (source.byteLength < rowBytes * height) return null;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const bit = (source[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
        const shade = bit ? 255 : 0;
        const offset = (y * width + x) * 4;
        rgba[offset] = shade;
        rgba[offset + 1] = shade;
        rgba[offset + 2] = shade;
        rgba[offset + 3] = 255;
      }
    }
    return rgba;
  }

  if (value.kind === 2) {
    if (source.byteLength < pixels * 3) return null;
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const sourceOffset = pixel * 3;
      const targetOffset = pixel * 4;
      rgba[targetOffset] = source[sourceOffset];
      rgba[targetOffset + 1] = source[sourceOffset + 1];
      rgba[targetOffset + 2] = source[sourceOffset + 2];
      rgba[targetOffset + 3] = 255;
    }
    return rgba;
  }

  if (value.kind === 3) {
    if (source.byteLength < pixels * 4) return null;
    rgba.set(source.subarray(0, pixels * 4));
    return rgba;
  }

  return null;
}


/**
 * Encodes a decoded PDF.js image as a real PNG suitable for docx ImageRun.
 * Raw RGBA bytes must never be passed directly to ImageRun as PNG data.
 */
export async function encodePdfImageAsPng(
  image: unknown,
): Promise<{ data: Uint8Array; width: number; height: number } | null> {
  if (typeof document === "undefined") return null;
  if (!image || typeof image !== "object") return null;
  const value = image as { width?: unknown; height?: unknown };
  if (!validDimensions(value.width, value.height)) return null;

  const rgba = decodePdfImageData(image);
  if (!rgba) return null;

  const canvas = document.createElement("canvas");
  canvas.width = value.width;
  canvas.height = value.height as number;
  try {
    const context = canvas.getContext("2d");
    if (!context) return null;
    const pixels = context.createImageData(canvas.width, canvas.height);
    pixels.data.set(rgba);
    context.putImageData(pixels, 0, 0);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error("The browser could not encode this PDF image as PNG."));
      }, "image/png");
    });
    return {
      data: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
