import { describe, expect, it } from "vitest";
import { Packer, Paragraph, TextRun } from "docx";
import { unzipSync } from "fflate";
import { buildPdfWordDocument, groupTextIntoLines, needsSpaceBetweenTextItems, pdfPointsToDocxTwips } from "./PdfToWordProcessor";

describe("groupTextIntoLines", () => {
  it("groups fragments on the same baseline and orders them from left to right", () => {
    const lines = groupTextIntoLines([
      { str: "world", transform: [1, 0, 0, 12, 40, 100], fontName: "Regular" },
      { str: "Hello", transform: [1, 0, 0, 12, 10, 100.4], fontName: "Regular" },
      { str: "Next line", transform: [1, 0, 0, 12, 10, 80], fontName: "Regular" },
    ]);

    expect(lines).toHaveLength(2);
    expect(lines[0].map((item) => item.str)).toEqual(["Hello", "world"]);
    expect(lines[1].map((item) => item.str)).toEqual(["Next line"]);
  });

  it("ignores empty text and fragments without positional transforms", () => {
    const lines = groupTextIntoLines([
      { str: "  ", transform: [1, 0, 0, 12, 0, 100] },
      { str: "unpositioned" },
      { str: "visible", transform: [1, 0, 0, 12, 0, 80] },
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0].map((item) => item.str)).toEqual(["visible"]);
  });
});


describe("PDF text spacing reconstruction", () => {
  it("inserts a space when positioned text fragments have a visible gap", () => {
    expect(needsSpaceBetweenTextItems(
      { str: "Hello", transform: [1, 0, 0, 12, 10, 100], width: 25 },
      { str: "world", transform: [1, 0, 0, 12, 40, 100], width: 28 },
    )).toBe(true);
  });

  it("does not insert a space before punctuation", () => {
    expect(needsSpaceBetweenTextItems(
      { str: "Hello", transform: [1, 0, 0, 12, 10, 100], width: 25 },
      { str: ",", transform: [1, 0, 0, 12, 40, 100], width: 3 },
    )).toBe(false);
  });

  it("does not insert a space when fragments touch", () => {
    expect(needsSpaceBetweenTextItems(
      { str: "Hello", transform: [1, 0, 0, 12, 10, 100], width: 25 },
      { str: "world", transform: [1, 0, 0, 12, 35.5, 100], width: 28 },
    )).toBe(false);
  });
});


describe("PDF page dimension conversion", () => {
  it("converts PDF points to Word twips", () => {
    expect(pdfPointsToDocxTwips(612)).toBe(12240);
    expect(pdfPointsToDocxTwips(792)).toBe(15840);
  });

  it("uses safe bounds for unusually small or large page dimensions", () => {
    expect(pdfPointsToDocxTwips(0)).toBe(12240);
    expect(pdfPointsToDocxTwips(10)).toBe(1440);
    expect(pdfPointsToDocxTwips(5000)).toBe(31680);
  });
});

describe("PDF-to-Word DOCX output", () => {
  it("writes editable text and the source page dimensions into the DOCX package", async () => {
    const document = buildPdfWordDocument("fixture", [{
      properties: {
        page: {
          size: { width: 12240, height: 15840 },
          margin: { top: 720, right: 720, bottom: 720, left: 720 },
        },
      },
      children: [new Paragraph({ children: [new TextRun({ text: "Editable fixture text" })] })],
    }]);
    const buffer = await Packer.toBuffer(document);
    const entries = unzipSync(new Uint8Array(buffer));
    const xml = new TextDecoder().decode(entries["word/document.xml"]);

    expect(xml).toContain("Editable fixture text");
    expect(xml).toMatch(/<w:pgSz[^>]*w:w="12240"[^>]*w:h="15840"/);
  });
});
