import { describe, expect, it, vi } from "vitest";
import { zipSync } from "fflate";

const convertMock = vi.hoisted(() => vi.fn());
vi.mock("docx-to-pdf-wasm", () => ({ convert: convertMock }));

import { WordToPdfProcessor, validateDocxArchive } from "./WordToPdfProcessor";

const validParts = {
  "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
  "word/document.xml": new TextEncoder().encode("<document/>"),
};

function createDocxFile(name = "sample.docx") {
  return new File([zipSync(validParts)], name, {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}

function findSignature(bytes: Uint8Array, signature: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset <= bytes.length - 4; offset += 1) {
    if (view.getUint32(offset, true) === signature) return offset;
  }
  throw new Error("ZIP signature not found");
}

function createDocxWithDataDescriptor(options: { signature?: boolean; crc?: number } = {}) {
  const collisionPayload = new Uint8Array([
    ...new TextEncoder().encode("<Types/>"),
    0x6b, 0x16, 0x6d, 0xe9,
  ]);
  const parts = options.crc === 0x08074b50
    ? { ...validParts, "[Content_Types].xml": collisionPayload }
    : validParts;
  const original = zipSync(parts);
  const originalView = new DataView(original.buffer, original.byteOffset, original.byteLength);
  const endRecord = findSignature(original, 0x06054b50);
  const centralOffset = originalView.getUint32(endRecord + 16, true);
  const localOffset = originalView.getUint32(centralOffset + 42, true);
  const nameLength = originalView.getUint16(localOffset + 26, true);
  const extraLength = originalView.getUint16(localOffset + 28, true);
  const compressed = originalView.getUint32(centralOffset + 20, true);
  const uncompressed = originalView.getUint32(centralOffset + 24, true);
  const crc = originalView.getUint32(centralOffset + 16, true);
  const hasSignature = options.signature ?? true;
  const descriptor = new Uint8Array(hasSignature ? 16 : 12);
  const descriptorView = new DataView(descriptor.buffer);
  let descriptorOffset = 0;
  if (hasSignature) {
    descriptorView.setUint32(0, 0x08074b50, true);
    descriptorOffset = 4;
  }
  descriptorView.setUint32(descriptorOffset, options.crc ?? crc, true);
  descriptorView.setUint32(descriptorOffset + 4, compressed, true);
  descriptorView.setUint32(descriptorOffset + 8, uncompressed, true);

  const dataEnd = localOffset + 30 + nameLength + extraLength + compressed;
  const bytes = new Uint8Array(original.length + descriptor.length);
  bytes.set(original.subarray(0, dataEnd));
  bytes.set(descriptor, dataEnd);
  bytes.set(original.subarray(dataEnd, endRecord), dataEnd + descriptor.length);
  bytes.set(original.subarray(endRecord), endRecord + descriptor.length);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const newEndRecord = endRecord + descriptor.length;
  const newCentralOffset = centralOffset + descriptor.length;
  let central = newCentralOffset;
  const entryCount = view.getUint16(newEndRecord + 10, true);
  for (let index = 0; index < entryCount; index += 1) {
    const entryNameLength = view.getUint16(central + 28, true);
    const entryExtraLength = view.getUint16(central + 30, true);
    const entryCommentLength = view.getUint16(central + 32, true);
    if (index === 0) {
      view.setUint16(central + 8, view.getUint16(central + 8, true) | 0x0008, true);
      if (options.crc === 0x08074b50) view.setUint32(central + 16, options.crc, true);
    } else {
      view.setUint32(central + 42, view.getUint32(central + 42, true) + descriptor.length, true);
    }
    central += 46 + entryNameLength + entryExtraLength + entryCommentLength;
  }
  view.setUint16(localOffset + 6, view.getUint16(localOffset + 6, true) | 0x0008, true);
  view.setUint32(localOffset + 14, 0, true);
  view.setUint32(localOffset + 18, 0, true);
  view.setUint32(localOffset + 22, 0, true);
  view.setUint32(newEndRecord + 16, newCentralOffset, true);
  return bytes;
}

describe("DOCX archive security validation", () => {
  it("accepts a structurally valid DOCX package", () => {
    expect(() => validateDocxArchive(zipSync(validParts))).not.toThrow();
  });

  it("rejects files that are not ZIP containers", () => {
    expect(() => validateDocxArchive(new Uint8Array([1, 2, 3, 4]))).toThrow(/ZIP container/);
  });

  it("rejects ZIP files without a Word document part", () => {
    const bytes = zipSync({ "[Content_Types].xml": new TextEncoder().encode("<Types/>") });
    expect(() => validateDocxArchive(bytes)).toThrow(/not a valid Word DOCX/);
  });

  it("rejects macro-enabled packages", () => {
    const bytes = zipSync({
      ...validParts,
      "word/vbaProject.bin": new TextEncoder().encode("macro payload"),
    });
    expect(() => validateDocxArchive(bytes)).toThrow(/Macro-enabled/);
  });

  it("rejects unsafe archive paths", () => {
    const bytes = zipSync({
      ...validParts,
      "../outside.txt": new TextEncoder().encode("unsafe"),
    });
    expect(() => validateDocxArchive(bytes)).toThrow(/unsafe or duplicate file path/);
  });

  it("rejects Windows-style traversal paths", () => {
    const bytes = zipSync({
      ...validParts,
      "word\\..\\outside.txt": new TextEncoder().encode("unsafe"),
    });
    expect(() => validateDocxArchive(bytes)).toThrow(/unsafe or duplicate file path/);
  });

  it("rejects local ZIP filenames that disagree with the central directory", () => {
    const bytes = zipSync(validParts);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const localNameLength = view.getUint16(26, true);
    expect(localNameLength).toBeGreaterThan(0);
    bytes[30] = bytes[30] === 0x58 ? 0x59 : 0x58;
    expect(() => validateDocxArchive(bytes)).toThrow(/inconsistent ZIP entry filenames/);
  });

  it("rejects ZIP entries that reuse an overlapping local-file range", () => {
    const bytes = zipSync(validParts);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const endRecord = findSignature(bytes, 0x06054b50);
    const entryCount = view.getUint16(endRecord + 10, true);
    const centralOffset = view.getUint32(endRecord + 16, true);
    expect(entryCount).toBeGreaterThanOrEqual(2);

    const firstLocalOffset = view.getUint32(centralOffset + 42, true);
    const firstNameLength = view.getUint16(centralOffset + 28, true);
    const firstExtraLength = view.getUint16(centralOffset + 30, true);
    const secondCentral = centralOffset + 46 + firstNameLength + firstExtraLength +
      view.getUint16(centralOffset + 32, true);
    view.setUint32(secondCentral + 42, firstLocalOffset, true);

    expect(() => validateDocxArchive(bytes)).toThrow(/overlapping ZIP entries/);
  });

  it("accepts signed ZIP data descriptors", () => {
    expect(() => validateDocxArchive(createDocxWithDataDescriptor())).not.toThrow();
  });

  it("accepts ZIP data descriptors without the optional signature", () => {
    expect(() => validateDocxArchive(createDocxWithDataDescriptor({ signature: false }))).not.toThrow();
  });

  it("accepts an unsigned data descriptor when its CRC equals the optional signature value", () => {
    expect(() => validateDocxArchive(
      createDocxWithDataDescriptor({ signature: false, crc: 0x08074b50 }),
    )).not.toThrow();
  });

  it("rejects data descriptors with a CRC that disagrees with the central directory", () => {
    const original = zipSync(validParts);
    const view = new DataView(original.buffer, original.byteOffset, original.byteLength);
    const central = view.getUint32(findSignature(original, 0x06054b50) + 16, true);
    const crc = view.getUint32(central + 16, true);
    const bytes = createDocxWithDataDescriptor({ crc: crc ^ 0xffffffff });
    expect(() => validateDocxArchive(bytes)).toThrow(/data descriptor/i);
  });

  it("rejects highly compressed archive entries", () => {
    const bytes = zipSync({
      ...validParts,
      "word/large.xml": new TextEncoder().encode("A".repeat(400_000)),
    });
    expect(() => validateDocxArchive(bytes)).toThrow(/safe processing limit/);
  });

  it("rejects DEFLATE output that exceeds misleading ZIP size metadata", () => {
    const bytes = zipSync({
      ...validParts,
      "word/large.xml": new TextEncoder().encode("A".repeat(400_000)),
    });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const endRecord = findSignature(bytes, 0x06054b50);
    const entryCount = view.getUint16(endRecord + 10, true);
    let central = view.getUint32(endRecord + 16, true);
    let local = -1;

    for (let index = 0; index < entryCount; index += 1) {
      const nameLength = view.getUint16(central + 28, true);
      const extraLength = view.getUint16(central + 30, true);
      const commentLength = view.getUint16(central + 32, true);
      const name = new TextDecoder().decode(bytes.subarray(central + 46, central + 46 + nameLength));
      if (name === "word/large.xml") {
        local = view.getUint32(central + 42, true);
        break;
      }
      central += 46 + nameLength + extraLength + commentLength;
    }

    expect(local).toBeGreaterThanOrEqual(0);
    view.setUint32(central + 24, 1, true);
    view.setUint32(local + 22, 1, true);
    expect(() => validateDocxArchive(bytes)).toThrow(/safe processing limit/);
  });

  it("rejects a ZIP entry with a corrupted CRC", () => {
    const bytes = zipSync(validParts);
    const central = findSignature(bytes, 0x02014b50);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const corruptedCrc = view.getUint32(central + 16, true) ^ 0xffffffff;
    view.setUint32(central + 16, corruptedCrc, true);
    const local = findSignature(bytes, 0x04034b50);
    view.setUint32(local + 14, corruptedCrc, true);
    expect(() => validateDocxArchive(bytes)).toThrow(/checksum/);
  });

  it("rejects an EOCD comment length that extends beyond the archive", () => {
    const bytes = zipSync(validParts);
    const endRecord = findSignature(bytes, 0x06054b50);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(endRecord + 20, 1, true);
    expect(() => validateDocxArchive(bytes)).toThrow(/end record/);
  });

  it("rejects unsupported ZIP compression methods", () => {
    const bytes = zipSync(validParts);
    const central = findSignature(bytes, 0x02014b50);
    const local = findSignature(bytes, 0x04034b50);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint16(central + 10, 99, true);
    view.setUint16(local + 8, 99, true);
    expect(() => validateDocxArchive(bytes)).toThrow(/unsupported ZIP extensions/);
  });
});

describe("WordToPdfProcessor DOCX conversion pipeline", () => {
  it("loads the local WASM engine and returns a validated PDF", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7\\nfixture");
    convertMock.mockResolvedValueOnce(pdfBytes);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]), { status: 200 }),
    ));

    const result = await new WordToPdfProcessor().convert(createDocxFile("report.docx"));

    expect(convertMock).toHaveBeenCalledOnce();
    expect(result.sourceName).toBe("report.docx");
    expect(result.file.name).toBe("report.pdf");
    expect(result.file.type).toBe("application/pdf");
    expect(new TextDecoder().decode(new Uint8Array(await result.file.arrayBuffer()))).toMatch(/^%PDF-/);
    vi.unstubAllGlobals();
  });

  it("rejects output that does not have a PDF signature", async () => {
    convertMock.mockResolvedValueOnce(new TextEncoder().encode("not a PDF"));
    await expect(new WordToPdfProcessor().convert(createDocxFile("broken.docx")))
      .rejects.toThrow(/did not produce a valid PDF/);
    vi.unstubAllGlobals();
  });

  it("discards the result when cancellation occurs during WASM conversion", async () => {
    let resolveConversion!: (bytes: Uint8Array) => void;
    convertMock.mockImplementationOnce(() => new Promise<Uint8Array>((resolve) => {
      resolveConversion = resolve;
    }));
    convertMock.mockClear();
    const controller = new AbortController();
    const conversion = new WordToPdfProcessor().convert(createDocxFile(), {
      signal: controller.signal,
    });

    await vi.waitFor(() => expect(convertMock).toHaveBeenCalledOnce());
    controller.abort();
    resolveConversion(new TextEncoder().encode("%PDF-1.7\\nfixture"));

    await expect(conversion).rejects.toMatchObject({ name: "AbortError" });
  });
});
