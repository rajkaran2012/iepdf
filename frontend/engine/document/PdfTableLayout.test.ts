import { describe, expect, it } from "vitest";
import { detectSimpleTextTable, type PositionedTextFragment } from "./PdfTableLayout";

const makeCell = (
  text: string,
  x: number,
  y: number,
  width = 40,
): PositionedTextFragment => ({ text, x, y, width });

describe("detectSimpleTextTable", () => {
  it("detects a table with repeated column alignment across at least three rows", () => {
    const fragments = [
      makeCell("Name", 40, 100),
      makeCell("Score", 220, 100),
      makeCell("Asha", 40, 120),
      makeCell("85", 220, 120),
      makeCell("Ravi", 40, 140),
      makeCell("92", 220, 140),
      makeCell("Meera", 40, 160),
      makeCell("88", 220, 160),
    ];

    expect(detectSimpleTextTable(fragments, 600)).toEqual({
      columnStarts: [40, 220],
      rows: [
        ["Name", "Score"],
        ["Asha", "85"],
        ["Ravi", "92"],
        ["Meera", "88"],
      ],
    });
  });

  it("preserves Devanagari matras and conjuncts in table cells", () => {
    const fragments = [
      makeCell("शब्द", 40, 100),
      makeCell("अर्थ", 220, 100),
      makeCell("क्ष", 40, 120),
      makeCell("त्र", 220, 120),
      makeCell("ज्ञ", 40, 140),
      makeCell("कि", 220, 140),
      makeCell("भारत", 40, 160),
      makeCell("विद्यालय", 220, 160),
    ];

    const result = detectSimpleTextTable(fragments, 600);
    expect(result?.rows).toEqual([
      ["शब्द", "अर्थ"],
      ["क्ष", "त्र"],
      ["ज्ञ", "कि"],
      ["भारत", "विद्यालय"],
    ]);
  });

  it("preserves mixed Hindi-English cell text", () => {
    const fragments = [
      makeCell("विषय", 40, 100),
      makeCell("Marks", 220, 100),
      makeCell("गणित", 40, 120),
      makeCell("Math - 95", 220, 120),
      makeCell("विज्ञान", 40, 140),
      makeCell("Science - 91", 220, 140),
    ];

    expect(detectSimpleTextTable(fragments, 600)?.rows).toEqual([
      ["विषय", "Marks"],
      ["गणित", "Math - 95"],
      ["विज्ञान", "Science - 91"],
    ]);
  });

  it("rejects paragraph-like fragments without repeated column alignment", () => {
    const fragments = [
      makeCell("This is the beginning of a paragraph", 40, 100, 250),
      makeCell("and this line continues the thought", 75, 120, 240),
      makeCell("with another line below it", 112, 140, 220),
      makeCell("the final line has a different indent", 150, 160, 210),
    ];

    expect(detectSimpleTextTable(fragments, 600)).toBeNull();
  });

  it("rejects layouts with fewer than three qualifying rows", () => {
    const fragments = [
      makeCell("Name", 40, 100),
      makeCell("Score", 220, 100),
      makeCell("Asha", 40, 120),
      makeCell("85", 220, 120),
    ];

    expect(detectSimpleTextTable(fragments, 600)).toBeNull();
  });

  it("rejects invalid page widths and malformed fragment geometry", () => {
    const fragments = [
      makeCell("A", 40, 100),
      makeCell("1", 220, 100),
      makeCell("B", 40, 120),
      makeCell("2", 220, 120),
      makeCell("C", 40, 140),
      makeCell("3", 220, 140),
    ];

    expect(detectSimpleTextTable(fragments, 0)).toBeNull();
    expect(detectSimpleTextTable(fragments, Number.NaN)).toBeNull();
    expect(
      detectSimpleTextTable(
        [
          ...fragments,
          makeCell("bad-x", Number.NaN, 160),
          makeCell("bad-y", 220, Number.POSITIVE_INFINITY),
          makeCell("bad-width", 40, 180, -1),
        ],
        600,
      ),
    ).toEqual({
      columnStarts: [40, 220],
      rows: [
        ["A", "1"],
        ["B", "2"],
        ["C", "3"],
      ],
    });
  });
});
