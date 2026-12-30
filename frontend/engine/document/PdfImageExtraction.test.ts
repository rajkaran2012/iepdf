import { describe, expect, it, vi } from "vitest";
import { decodePdfImageData, extractPageImageResources } from "./PdfImageExtraction";

function cache(values: Record<string, unknown> = {}) {
  return {
    get: vi.fn((id: string, callback?: (value: unknown) => void, onError?: (error: unknown) => void) => {
      if (!callback) return values[id];
      queueMicrotask(() => {
        if (Object.prototype.hasOwnProperty.call(values, id)) callback(values[id]);
        else onError?.(new Error(`Missing object: ${id}`));
      });
      return null;
    }),
  };
}

const operators = {
  paintImageXObject: 10,
  paintJpegXObject: 11,
  paintInlineImageXObject: 12,
  paintInlineImageXObjectGroup: 13,
  paintImageXObjectRepeat: 14,
  save: 15,
  restore: 16,
  transform: 17,
};

describe("decodePdfImageData", () => {
  it("decodes packed 1-bit grayscale pixels, including row padding", () => {
    const result = decodePdfImageData({
      width: 3,
      height: 2,
      kind: 1,
      data: new Uint8Array([0b10100000, 0b01000000]),
    });
    expect(result).toEqual(new Uint8Array([
      255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255,
      0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255,
    ]));
  });

  it("expands RGB pixels to opaque RGBA", () => {
    const result = decodePdfImageData({
      width: 2,
      height: 1,
      kind: 2,
      data: new Uint8Array([255, 0, 10, 20, 30, 40]),
    });
    expect(result).toEqual(new Uint8Array([
      255, 0, 10, 255, 20, 30, 40, 255,
    ]));
  });

  it("preserves RGBA pixels and alpha values", () => {
    const pixels = new Uint8Array([10, 20, 30, 0, 40, 50, 60, 128]);
    const result = decodePdfImageData({
      width: 2,
      height: 1,
      kind: 3,
      data: pixels,
    });
    expect(result).toEqual(pixels);
    expect(result).not.toBe(pixels);
  });

  it("rejects unsupported formats, truncated buffers and unsafe dimensions", () => {
    expect(decodePdfImageData({ width: 1, height: 1, kind: 99, data: new Uint8Array(4) })).toBeNull();
    expect(decodePdfImageData({ width: 2, height: 1, kind: 2, data: new Uint8Array(5) })).toBeNull();
    expect(decodePdfImageData({ width: 9, height: 1, kind: 1, data: new Uint8Array(1) })).toBeNull();
    expect(decodePdfImageData({ width: 0, height: 1, kind: 3, data: new Uint8Array(4) })).toBeNull();
    expect(decodePdfImageData(null)).toBeNull();
  });
});


describe("encodePdfImageAsPng", () => {
  it("encodes decoded RGBA pixels as a real PNG and preserves dimensions", async () => {
    const originalDocument = globalThis.document;
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const context = {
      createImageData: vi.fn((width: number, height: number) => ({
        data: new Uint8ClampedArray(width * height * 4),
      })),
      putImageData: vi.fn(),
    };
    const canvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => context),
      toBlob: vi.fn((callback: BlobCallback) => callback(new Blob([pngBytes], { type: "image/png" }))),
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => canvas),
    });
    try {
      const { encodePdfImageAsPng } = await import("./PdfImageExtraction");
      const result = await encodePdfImageAsPng({
        width: 1,
        height: 1,
        kind: 3,
        data: new Uint8Array([10, 20, 30, 0]),
      });
      expect(result).toEqual({ data: pngBytes, width: 1, height: 1 });
      expect(context.createImageData).toHaveBeenCalledWith(1, 1);
      expect(context.putImageData).toHaveBeenCalledOnce();
      expect(canvas.toBlob).toHaveBeenCalledOnce();
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      if (originalDocument) vi.stubGlobal("document", originalDocument);
    }
  });

  it("returns null for unsupported image data without creating a canvas", async () => {
    const createElement = vi.fn();
    vi.stubGlobal("document", { createElement });
    try {
      const { encodePdfImageAsPng } = await import("./PdfImageExtraction");
      await expect(encodePdfImageAsPng({
        width: 1,
        height: 1,
        kind: 99,
        data: new Uint8Array([1, 2, 3, 4]),
      })).resolves.toBeNull();
      expect(createElement).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("extractPageImageResources", () => {
  it("retrieves page-local resources from objs asynchronously", async () => {
    const image = { width: 200, height: 100, data: new Uint8Array(8) };
    const objs = cache({ img_page: image });
    const commonObjs = cache();

    const result = await extractPageImageResources(
      { fnArray: [10], argsArray: [["img_page", 200, 100]] },
      { objs, commonObjs },
      operators,
    );

    expect(result).toEqual([{
      id: "img_page",
      width: 200,
      height: 100,
      data: image,
      source: "page",
      placements: [{ x: 0, y: 0, width: 1, height: 1, transform: [1, 0, 0, 1, 0, 0] }],
    }]);
    expect(objs.get).toHaveBeenCalledWith("img_page", expect.any(Function), expect.any(Function));
    expect(commonObjs.get).not.toHaveBeenCalled();
  });

  it("retrieves JPEG XObject resources and preserves their page placement", async () => {
    const image = { width: 241, height: 105, kind: 2, data: new Uint8Array(241 * 105 * 3) };
    const objs = cache({ img_jpeg: image });
    const result = await extractPageImageResources(
      {
        fnArray: [17, 11],
        argsArray: [
          [120, 0, 0, 52, 72, 770],
          ["img_jpeg", 241, 105],
        ],
      },
      { objs, commonObjs: cache() },
      operators,
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "img_jpeg",
      width: 241,
      height: 105,
      placements: [{ x: 72, y: 770, width: 120, height: 52 }],
    });
  });

  it("retrieves g_-prefixed shared resources from commonObjs", async () => {
    const image = { width: 32, height: 24, data: new Uint8Array(8) };
    const objs = cache();
    const commonObjs = cache({ "g_logo": image });

    const result = await extractPageImageResources(
      { fnArray: [10], argsArray: [["g_logo", 32, 24]] },
      { objs, commonObjs },
      operators,
    );

    expect(result[0]).toMatchObject({
      id: "g_logo", source: "shared", data: image,
      placements: [{ x: 0, y: 0, width: 1, height: 1, transform: [1, 0, 0, 1, 0, 0] }],
    });
    expect(commonObjs.get).toHaveBeenCalledOnce();
    expect(objs.get).not.toHaveBeenCalled();
  });

  it("applies PDF.js transform operands supplied as six direct arguments", async () => {
    const image = { width: 241, height: 105, kind: 2, data: new Uint8Array(241 * 105 * 3) };
    const objs = cache({ img_logo: image });
    const result = await extractPageImageResources(
      {
        fnArray: [17, 10],
        argsArray: [
          [120, 0, 0, 52, 72, 770],
          ["img_logo", 241, 105],
        ],
      },
      { objs, commonObjs: cache() },
      operators,
    );

    expect(result[0].placements).toEqual([
      { x: 72, y: 770, width: 120, height: 52, transform: [120, 0, 0, 52, 72, 770] },
    ]);
  });

  it("deduplicates image bytes while retaining every painted placement", async () => {
    const image = { width: 10, height: 10, data: new Uint8Array(4) };
    const objs = cache({ img_repeat: image });

    const result = await extractPageImageResources(
      {
        fnArray: [10, 10, 11],
        argsArray: [
          ["img_repeat", 10, 10],
          ["img_repeat", 10, 10],
          ["img_repeat", 10, 10],
        ],
      },
      { objs, commonObjs: cache() },
      operators,
    );

    expect(result).toHaveLength(1);
    expect(result[0].placements).toHaveLength(3);
    expect(objs.get).toHaveBeenCalledOnce();
  });

  it("includes inline image data directly from the operator arguments", async () => {
    const inline = { width: 4, height: 3, kind: 2, data: new Uint8Array(48) };

    const result = await extractPageImageResources(
      { fnArray: [12], argsArray: [[inline]] },
      { objs: cache(), commonObjs: cache() },
      operators,
    );

    expect(result).toEqual([{
      id: "inline:0",
      width: 4,
      height: 3,
      data: inline,
      source: "inline",
      placements: [{ x: 0, y: 0, width: 1, height: 1, transform: [1, 0, 0, 1, 0, 0] }],
    }]);
  });

  it("preserves placement maps for optimized inline image groups", async () => {
    const atlas = { width: 40, height: 20, kind: 2, data: new Uint8Array(40 * 20 * 4) };
    const map = [
      { x: 1, y: 1, w: 8, h: 6, transform: [1, 0, 0, 1, 12, 18] },
      { x: 12, y: 1, w: 10, h: 7, transform: [1, 0, 0, 1, 30, 18] },
    ];

    const result = await extractPageImageResources(
      { fnArray: [13], argsArray: [[atlas, map]] },
      { objs: cache(), commonObjs: cache() },
      operators,
    );

    expect(result).toEqual([{
      id: "inline-group:0",
      width: 40,
      height: 20,
      data: atlas,
      source: "inline-group",
      placements: [
        { x: 1, y: 1, width: 8, height: 6, transform: [1, 0, 0, 1, 12, 18] },
        { x: 12, y: 1, width: 10, height: 7, transform: [1, 0, 0, 1, 30, 18] },
      ],
    }]);
  });

  it("retrieves repeated image resources and preserves every placement", async () => {
    const image = { width: 12, height: 8, data: new Uint8Array(12 * 8 * 4) };
    const objs = cache({ img_repeat: image });
    const positions = new Float32Array([10, 20, 40, 60]);

    const result = await extractPageImageResources(
      { fnArray: [14], argsArray: [["img_repeat", 2, 3, positions]] },
      { objs, commonObjs: cache() },
      operators,
    );

    expect(result).toEqual([{
      id: "img_repeat",
      width: 12,
      height: 8,
      data: image,
      source: "repeat",
      placements: [
        { x: 10, y: 20, width: 24, height: 24, transform: [2, 0, 0, 3, 10, 20] },
        { x: 40, y: 60, width: 24, height: 24, transform: [2, 0, 0, 3, 40, 60] },
      ],
    }]);
    expect(objs.get).toHaveBeenCalledOnce();
  });

  it("skips invalid, excessive, missing and unsupported image arguments", async () => {
    const result = await extractPageImageResources(
      {
        fnArray: [10, 10, 10, 10, 99],
        argsArray: [
          ["bad_width", 0, 20],
          ["too_large", 32768, 32768],
          ["missing_id", 10, 10],
          [42, 10, 10],
          ["ignored", 10, 10],
        ],
      },
      { objs: cache(), commonObjs: cache() },
      operators,
    );

    expect(result).toEqual([]);
  });

  it("skips an image when PDF.js reports that its resource is unavailable", async () => {
    const objs = {
      get: vi.fn((_id: string, _callback?: (value: unknown) => void, onError?: (error: unknown) => void) => {
        queueMicrotask(() => onError?.(new Error("resource failed")));
        return null;
      }),
    };

    await expect(extractPageImageResources(
      { fnArray: [10], argsArray: [["img_missing", 20, 20]] },
      { objs, commonObjs: cache() },
      operators,
    )).resolves.toEqual([]);
  });
});
