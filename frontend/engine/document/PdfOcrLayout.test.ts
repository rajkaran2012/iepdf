import { describe, expect, it } from "vitest";
import { groupOcrWordsIntoLines, type OcrWordBox } from "./PdfOcrLayout";

const word = (
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  confidence = 95,
): OcrWordBox => ({ text, bbox: { x0, y0, x1, y1 }, confidence });

describe("groupOcrWordsIntoLines", () => {
  it("groups words on the same baseline and restores left-to-right spacing", () => {
    const lines = groupOcrWordsIntoLines([
      word("world", 72, 20, 110, 32),
      word("Hello", 10, 20, 55, 32),
      word("again", 116, 20, 155, 32),
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      text: "Hello world again",
      left: 10,
      top: 20,
      width: 145,
      height: 12,
    });
  });

  it("orders separate lines from top to bottom regardless of input order", () => {
    const lines = groupOcrWordsIntoLines([
      word("Second", 10, 50, 55, 62),
      word("First", 10, 15, 40, 27),
      word("line", 45, 15, 70, 27),
    ]);

    expect(lines.map((line) => line.text)).toEqual(["First line", "Second"]);
    expect(lines.map((line) => line.top)).toEqual([15, 50]);
  });

  it("does not insert a space when adjacent word boxes touch", () => {
    const lines = groupOcrWordsIntoLines([
      word("micro", 10, 10, 40, 22),
      word("scope", 40.5, 10, 75, 22),
    ]);

    expect(lines[0].text).toBe("microscope");
  });

  it("keeps vertically distinct lines separate", () => {
    const lines = groupOcrWordsIntoLines([
      word("Top", 10, 10, 30, 22),
      word("Bottom", 10, 30, 55, 42),
    ]);

    expect(lines.map((line) => line.text)).toEqual(["Top", "Bottom"]);
  });

  it("ignores empty, malformed, zero-area, and negative-confidence boxes", () => {
    const lines = groupOcrWordsIntoLines([
      word("  ", 10, 10, 30, 22),
      word("bad-x", 30, 10, 20, 22),
      word("bad-y", 10, 10, 30, 10),
      word("bad-confidence", 10, 10, 30, 22, -1),
      { text: "bad-number", bbox: { x0: Number.NaN, y0: 10, x1: 30, y1: 22 } },
      word("Valid", 10, 40, 40, 52),
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0].text).toBe("Valid");
  });

  it("returns an empty array when no usable words are supplied", () => {
    expect(groupOcrWordsIntoLines([])).toEqual([]);
    expect(groupOcrWordsIntoLines([word("", 0, 0, 10, 10)])).toEqual([]);
  });
});
