import { describe, expect, it, vi } from "vitest";
import { extractPageImageResources } from "./PdfImageExtraction";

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
};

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
    }]);
    expect(objs.get).toHaveBeenCalledWith("img_page", expect.any(Function), expect.any(Function));
    expect(commonObjs.get).not.toHaveBeenCalled();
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

    expect(result[0]).toMatchObject({ id: "g_logo", source: "shared", data: image });
    expect(commonObjs.get).toHaveBeenCalledOnce();
    expect(objs.get).not.toHaveBeenCalled();
  });

  it("deduplicates repeated references to the same image resource", async () => {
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
        { x: 10, y: 20, width: 24, height: 24 },
        { x: 40, y: 60, width: 24, height: 24 },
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
