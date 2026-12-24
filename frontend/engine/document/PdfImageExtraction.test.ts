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

  it("rejects a resource lookup when PDF.js reports an unresolved object", async () => {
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
    )).rejects.toThrow("resource failed");
  });
});
