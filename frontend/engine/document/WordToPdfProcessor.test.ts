import { describe, expect, it } from "vitest";
import { zipSync } from "fflate";
import { validateDocxArchive } from "./WordToPdfProcessor";

const validParts = {
  "[Content_Types].xml": new TextEncoder().encode("<Types/>"),
  "word/document.xml": new TextEncoder().encode("<document/>"),
};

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

  it("rejects highly compressed archive entries", () => {
    const bytes = zipSync({
      ...validParts,
      "word/large.xml": new TextEncoder().encode("A".repeat(400_000)),
    });
    expect(() => validateDocxArchive(bytes)).toThrow(/safe processing limit/);
  });
});
