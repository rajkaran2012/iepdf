import { describe, expect, it } from "vitest";
import { getUniqueArchiveFileName } from "./DocumentConversionWorkspace";

describe("getUniqueArchiveFileName", () => {
  it("preserves the first filename and suffixes exact duplicates", () => {
    const usedNames = new Set<string>();

    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report.pdf");
    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report (2).pdf");
    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report (3).pdf");
  });

  it("detects collisions without regard to filename case", () => {
    const usedNames = new Set<string>();

    expect(getUniqueArchiveFileName("Report.PDF", usedNames)).toBe("Report.PDF");
    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report (2).pdf");
  });

  it("continues suffixing when a suffixed filename already exists", () => {
    const usedNames = new Set<string>();

    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report.pdf");
    expect(getUniqueArchiveFileName("report (2).pdf", usedNames)).toBe("report (2).pdf");
    expect(getUniqueArchiveFileName("report.pdf", usedNames)).toBe("report (3).pdf");
  });

  it("sanitizes path separators and supplies a fallback for blank names", () => {
    const usedNames = new Set<string>();

    expect(getUniqueArchiveFileName("../folder\\report.pdf", usedNames)).toBe(".._folder_report.pdf");
    expect(getUniqueArchiveFileName("   ", usedNames)).toBe("converted-file");
  });
});
