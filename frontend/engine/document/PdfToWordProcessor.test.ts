import { describe, expect, it } from "vitest";
import { groupTextIntoLines } from "./PdfToWordProcessor";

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
