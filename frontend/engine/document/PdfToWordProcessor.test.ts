import { describe, expect, it, vi } from "vitest";
import { PdfToWordProcessor } from "./PdfToWordProcessor";

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  GlobalWorkerOptions: {},
  getDocument: vi.fn(),
  OPS: { paintImageXObject: 1, paintInlineImageXObject: 2 },
}));

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createWorker } from "tesseract.js";
import { encodePdfImageAsPng, extractPageImageResources } from "./PdfImageExtraction";

vi.mock("tesseract.js", () => ({ createWorker: vi.fn() }));
vi.mock("./PdfImageExtraction", () => ({
  encodePdfImageAsPng: vi.fn(),
  extractPageImageResources: vi.fn(async () => []),
}));

import { Packer, Paragraph, TextRun } from "docx";
import { unzipSync } from "fflate";
import { buildPdfWordDocument, getSafeOcrCanvasDimensions, groupTextIntoLines, groupLinesIntoParagraphs, inferParagraphSpacingBeforeTwips, inferPdfLineIndentTwips, inferPdfParagraphIndentTwips, inferPdfListHangingIndentTwips, inferPdfLineAlignment, inferPdfPageMargins, estimatePdfTextFrameHeightPoints, needsSpaceBetweenTextItems, pdfPointsToDocxTwips, shouldUseOcrForPage, splitLineAtColumnGaps, detectTwoColumnLayout } from "./PdfToWordProcessor";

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



describe("PDF semantic paragraph grouping", () => {
  const line = (text: string, x: number, y: number, size = 11, fontName = "Arial") => [
    { str: text, transform: [1, 0, 0, size, x, y], fontName, width: text.length * size * 0.5 },
  ];

  it("joins adjacent body lines with matching geometry and typography", () => {
    const groups = groupLinesIntoParagraphs([
      line("This is the first line", 40, 700),
      line("and this continues the same paragraph.", 40, 687),
      line("A separate paragraph starts here.", 40, 650),
    ], 612);
    expect(groups.map((group) => group.length)).toEqual([2, 1]);
  });

  it("groups equivalent PDF font resources using resolved font styles", () => {
    const groups = groupLinesIntoParagraphs([
      line("The first source line continues", 40, 700, 11, "g_d0_f1"),
      line("on the next line with another resource key.", 40, 687, 11, "g_d0_f2"),
      line("A bold heading remains separate.", 40, 660, 11, "g_d0_f3"),
    ], 612, {
      g_d0_f1: { fontFamily: "Arial", fontWeight: 400 },
      g_d0_f2: { fontFamily: "Arial", fontWeight: 400 },
      g_d0_f3: { fontFamily: "Arial", fontWeight: 700 },
    });
    expect(groups.map((group) => group.length)).toEqual([2, 1]);
  });

  it("does not merge distinct font resources when family metadata is missing", () => {
    const groups = groupLinesIntoParagraphs([
      line("First line uses an unresolved family", 40, 700, 11, "g_d0_f1"),
      line("Second line uses another unresolved family", 40, 687, 11, "g_d0_f2"),
    ], 612, {
      g_d0_f1: { fontWeight: 400 },
      g_d0_f2: { fontWeight: 400 },
    });
    expect(groups.map((group) => group.length)).toEqual([1, 1]);
  });

  it("joins wrapped continuation lines with a hanging indent when the previous line reaches the text edge", () => {
    const groups = groupLinesIntoParagraphs([
      [{ str: "Numbered clause begins and wraps at the right text edge", transform: [1, 0, 0, 11, 108, 700], width: 412 }],
      [{ str: "the continuation line is indented", transform: [1, 0, 0, 11, 126, 687], width: 395 }],
      [{ str: "A new indented clause starts here", transform: [1, 0, 0, 11, 108, 660], width: 180 }],
    ], 595);
    expect(groups.map((group) => group.length)).toEqual([2, 1]);
  });
  it("reconstructs the MCX clause first-line and hanging continuation indents", () => {
    const lines = [
      [{ str: "Clause first line", transform: [1, 0, 0, 11, 108, 700], width: 180 }],
      [{ str: "Indented continuation", transform: [1, 0, 0, 11, 126, 687], width: 160 }],
    ];
    expect(inferPdfParagraphIndentTwips(lines, 595, 1440)).toEqual({ left: 1080, hanging: 360 });
  });

  it("preserves a normal paragraph start without inventing a hanging indent", () => {
    const lines = [
      [{ str: "First line", transform: [1, 0, 0, 11, 108, 700], width: 80 }],
      [{ str: "Continuation", transform: [1, 0, 0, 11, 108, 687], width: 90 }],
    ];
    expect(inferPdfParagraphIndentTwips(lines, 595, 1440)).toEqual({ left: 720, hanging: 0 });
  });

  it("keeps headings, list items, and changed typography separate", () => {
    const groups = groupLinesIntoParagraphs([
      line("Heading", 40, 740, 18, "Arial-Bold"),
      line("Body line one", 40, 700),
      line("Body line two", 40, 687),
      line("• List item", 40, 660),
      line("Another heading", 40, 620, 16, "Arial-Bold"),
    ], 612);
    expect(groups.map((group) => group.length)).toEqual([1, 2, 1, 1]);
  });

  it("keeps lines separate when indentation or vertical spacing changes", () => {
    const groups = groupLinesIntoParagraphs([
      line("First body line", 40, 700),
      line("Indented next paragraph", 70, 687),
      line("Large vertical gap", 40, 640),
    ], 612);
    expect(groups.map((group) => group.length)).toEqual([1, 1, 1]);
  });
});

describe("PDF column gap detection", () => {
  it("splits text fragments into columns when the horizontal gutter is wide", () => {
    const line = [
      { str: "Right", transform: [1, 0, 0, 12, 360, 700], width: 40 },
      { str: "Left", transform: [1, 0, 0, 12, 40, 700], width: 35 },
      { str: "column", transform: [1, 0, 0, 12, 80, 700], width: 45 },
    ];

    const columns = splitLineAtColumnGaps(line, 612);
    expect(columns).toHaveLength(2);
    expect(columns.map((column) => column.map((item) => item.str))).toEqual([
      ["Left", "column"],
      ["Right"],
    ]);
  });

  it("keeps ordinary sentence spacing in a single column", () => {
    const line = [
      { str: "Hello", transform: [1, 0, 0, 12, 40, 700], width: 30 },
      { str: "world", transform: [1, 0, 0, 12, 75, 700], width: 35 },
    ];

    expect(splitLineAtColumnGaps(line, 612).map((column) => column.map((item) => item.str)))
      .toEqual([["Hello", "world"]]);
  });

  it("does not split when page width is invalid or fragments are insufficient", () => {
    const one = [{ str: "Only", transform: [1, 0, 0, 12, 40, 700], width: 30 }];
    expect(splitLineAtColumnGaps(one, 612)).toEqual([one]);
    expect(splitLineAtColumnGaps([
      ...one,
      { str: "Next", transform: [1, 0, 0, 12, 80, 700], width: 30 },
    ], Number.NaN)).toHaveLength(1);
  });
});


describe("PDF page-level column layout detection", () => {
  const makeLine = (label: string, x: number, y: number) => [
    { str: label, transform: [1, 0, 0, 12, x, y], width: 60 },
  ];

  it("detects two columns when several lines form a stable wide gutter", () => {
    const layout = detectTwoColumnLayout([
      makeLine("Left one", 40, 740),
      makeLine("Right one", 340, 740),
      makeLine("Left two", 40, 710),
      makeLine("Right two", 340, 710),
      makeLine("Left three", 40, 680),
      makeLine("Right three", 340, 680),
    ], 612);

    expect(layout?.columnCount).toBe(2);
    expect(layout?.splitX).toBe(190);
  });

  it("rejects ordinary paragraph indents and insufficient line evidence", () => {
    expect(detectTwoColumnLayout([
      makeLine("First", 40, 740),
      makeLine("Indented", 70, 710),
      makeLine("Third", 40, 680),
      makeLine("Fourth", 70, 650),
    ], 612)).toBeNull();

    expect(detectTwoColumnLayout([
      makeLine("Left", 40, 740),
      makeLine("Right", 340, 740),
      makeLine("Left two", 40, 710),
    ], 612)).toBeNull();
  });

  it("rejects invalid page widths", () => {
    const lines = [
      makeLine("Left one", 40, 740),
      makeLine("Right one", 340, 740),
      makeLine("Left two", 40, 710),
      makeLine("Right two", 340, 710),
    ];
    expect(detectTwoColumnLayout(lines, 0)).toBeNull();
    expect(detectTwoColumnLayout(lines, Number.NaN)).toBeNull();
  });
});

describe("PDF line alignment inference", () => {
  it("keeps wide body lines left-aligned even when their midpoint is near page centre", () => {
    expect(inferPdfLineAlignment([
      { str: "A long body line", transform: [1, 0, 0, 12, 35, 700], width: 525 },
    ], 595)).toBe("left");
  });

  it("keeps the MCX circular 69-percent-width clause line left-aligned", () => {
    expect(inferPdfLineAlignment([
      { str: "Numbered clause begins and wraps at the right text edge", transform: [1, 0, 0, 11, 108, 700], width: 412 },
    ], 595)).toBe("left");
  });

  it("recognizes a short centred heading", () => {
    expect(inferPdfLineAlignment([
      { str: "Guidelines on Clubbing of Open Positions", transform: [1, 0, 0, 12, 190, 700], width: 215 },
    ], 595)).toBe("center");
  });

  it("recognizes a short right-edge signature line", () => {
    expect(inferPdfLineAlignment([
      { str: "August 23, 2017", transform: [1, 0, 0, 12, 470, 700], width: 100 },
    ], 595)).toBe("right");
  });

  it("defaults to left alignment for invalid geometry", () => {
    expect(inferPdfLineAlignment([], 595)).toBe("left");
    expect(inferPdfLineAlignment([{ str: "text", width: 20 }], 0)).toBe("left");
  });
});

describe("PDF page margin reconstruction", () => {
  it("infers narrow source margins instead of imposing a fixed 36pt inset", () => {
    const margins = inferPdfPageMargins([
      { str: "Left body", transform: [1, 0, 0, 12, 14, 700], width: 120 },
      { str: "Right body", transform: [1, 0, 0, 12, 440, 700], width: 140 },
      { str: "Footer", transform: [1, 0, 0, 10, 24, 30], width: 560 },
    ], 612);

    expect(margins.left).toBe(280);
    expect(margins.right).toBe(640);
    expect(margins.top).toBe(280);
    expect(margins.bottom).toBe(280);
  });

  it("infers the original top and bottom text bands from PDF baselines", () => {
    const margins = inferPdfPageMargins([
      { str: "Header", transform: [1, 0, 0, 12, 72, 728], width: 120 },
      { str: "Body", transform: [1, 0, 0, 12, 72, 500], width: 180 },
      { str: "Footer", transform: [1, 0, 0, 10, 72, 63], width: 440 },
    ], 595, 842);

    expect(margins.top).toBe(2280);
    expect(margins.bottom).toBe(1260);
  });

  it("uses safe defaults when page geometry or text bounds are unavailable", () => {
    expect(inferPdfPageMargins([], 612)).toEqual({
      top: 360, right: 360, bottom: 360, left: 360,
    });
    expect(inferPdfPageMargins([{ str: "x", transform: [1, 0, 0, 12, 10, 10] }], 0))
      .toEqual({ top: 360, right: 360, bottom: 360, left: 360 });
  });
});

describe("PDF list hanging indentation reconstruction", () => {
  it("recognizes bullet, numbered and lettered list markers", () => {
    expect(inferPdfListHangingIndentTwips("• First item", 11)).toBe(220);
    expect(inferPdfListHangingIndentTwips("2. Second item", 11)).toBe(220);
    expect(inferPdfListHangingIndentTwips("(a) Third item", 11)).toBe(220);
  });

  it("does not apply list indentation to ordinary prose", () => {
    expect(inferPdfListHangingIndentTwips("This is a normal paragraph", 11)).toBe(0);
  });

  it("bounds hanging indentation for unusually large font sizes", () => {
    expect(inferPdfListHangingIndentTwips("- List item", 100)).toBe(360);
  });
});

describe("PDF horizontal indentation reconstruction", () => {
  it("preserves a line's offset from the inferred left page margin", () => {
    expect(inferPdfLineIndentTwips([
      { str: "Indented", transform: [1, 0, 0, 12, 54, 700], width: 50 },
    ], 612, 720)).toBe(360);
  });

  it("does not add indentation to centered or right-aligned lines", () => {
    expect(inferPdfLineIndentTwips([
      { str: "Centered heading", transform: [1, 0, 0, 12, 200, 700], width: 210 },
    ], 612, 720)).toBe(0);
  });

  it("returns safe zero indentation for invalid coordinates and page geometry", () => {
    expect(inferPdfLineIndentTwips([{ str: "No x coordinate" }], 612, 720)).toBe(0);
    expect(inferPdfLineIndentTwips([
      { str: "Invalid page", transform: [1, 0, 0, 12, 54, 700] },
    ], Number.NaN, 720)).toBe(0);
  });

  it("caps extreme indentation to half the page width", () => {
    expect(inferPdfLineIndentTwips([
      { str: "Far away", transform: [1, 0, 0, 12, 1000, 700] },
    ], 612, 720)).toBe(6120);
  });
});

describe("PDF vertical paragraph spacing reconstruction", () => {
  const line = (text: string, y?: number, size = 10) => ({
    str: text,
    ...(y === undefined ? {} : { transform: [1, 0, 0, size, 40, y] }),
  });

  it("does not add paragraph spacing for normal single-spaced baselines", () => {
    expect(inferParagraphSpacingBeforeTwips([line("First", 700)], [line("Second", 688)]))
      .toBe(0);
  });

  it("preserves additional vertical space between paragraphs", () => {
    expect(inferParagraphSpacingBeforeTwips([line("First", 700)], [line("Second", 660)]))
      .toBe(560);
  });

  it("returns zero when either line has no usable baseline coordinate", () => {
    expect(inferParagraphSpacingBeforeTwips([line("First")], [line("Second", 660)]))
      .toBe(0);
    expect(inferParagraphSpacingBeforeTwips([line("First", 700)], [line("Second")]))
      .toBe(0);
  });

  it("caps extreme gaps to avoid oversized blank regions", () => {
    expect(inferParagraphSpacingBeforeTwips([line("First", 700)], [line("Second", 100)]))
      .toBe(720);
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


describe("OCR canvas resource limits", () => {
  it("accepts page dimensions within the safe pixel budget", () => {
    expect(getSafeOcrCanvasDimensions(2000.2, 3000.1)).toEqual({
      width: 2001,
      height: 3001,
    });
  });

  it("rejects pages exceeding the maximum canvas dimension", () => {
    expect(() => getSafeOcrCanvasDimensions(9000, 1000)).toThrow(/too large for safe browser OCR/);
  });

  it("rejects pages exceeding the maximum total pixel budget", () => {
    expect(() => getSafeOcrCanvasDimensions(5000, 4000)).toThrow(/too large for safe browser OCR/);
  });

  it("rejects invalid or non-positive dimensions", () => {
    expect(() => getSafeOcrCanvasDimensions(Number.NaN, 100)).toThrow(/too large for safe browser OCR/);
    expect(() => getSafeOcrCanvasDimensions(100, 0)).toThrow(/too large for safe browser OCR/);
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

describe("PDF positioned text frame sizing", () => {
  it("allocates additional height when source text needs multiple wrapped lines", () => {
    const short = [[
      { str: "Short", transform: [1, 0, 0, 11, 40, 700], width: 25 },
    ]];
    const long = [[
      { str: "A long sentence that must wrap inside a narrow positioned frame", transform: [1, 0, 0, 11, 40, 700], width: 300 },
    ]];

    const shortHeight = estimatePdfTextFrameHeightPoints(short, 400, 11);
    const longHeight = estimatePdfTextFrameHeightPoints(long, 100, 11);
    expect(longHeight).toBeGreaterThan(shortHeight);
    expect(longHeight).toBeGreaterThanOrEqual(11 * 1.35 * 3);
  });

  it("reserves vertical space for each original source line in a grouped paragraph", () => {
    const lines = [
      [{ str: "First line", transform: [1, 0, 0, 11, 40, 700], width: 70 }],
      [{ str: "Second line", transform: [1, 0, 0, 11, 40, 687], width: 80 }],
      [{ str: "Third line", transform: [1, 0, 0, 11, 40, 674], width: 75 }],
    ];
    expect(estimatePdfTextFrameHeightPoints(lines, 400, 11)).toBeGreaterThanOrEqual(3 * 11 * 1.35);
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

describe("PDF input and password handling", () => {
  it("rejects a file without a PDF signature before loading the parser", async () => {
    const file = new File([new Uint8Array([1, 2, 3, 4, 5])], "broken.pdf");
    await expect(new PdfToWordProcessor().convert(file)).rejects.toThrow(/valid PDF signature/);
    expect(getDocument).not.toHaveBeenCalled();
  });

  it("returns a clear message when the supplied PDF password is incorrect", async () => {
    const passwordError = Object.assign(new Error("Password required"), {
      name: "PasswordException",
      code: 2,
    });
    vi.mocked(getDocument).mockReturnValueOnce({
      promise: Promise.reject(passwordError),
    } as never);
    const file = new File(["%PDF-1.7"], "protected.pdf");

    await expect(new PdfToWordProcessor().convert(file, { password: "wrong" }))
      .rejects.toThrow(/password is incorrect/);
  });
});

describe("selectable PDF text conversion", () => {
  it("extracts positioned text without starting OCR and cleans up the PDF", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [
          { str: "Invoice", transform: [1, 0, 0, 20, 40, 740], fontName: "Arial-Bold", width: 65 },
          { str: "Number 1042", transform: [1, 0, 0, 12, 40, 710], fontName: "Arial", width: 80 },
        ],
      })),
      getOperatorList: vi.fn(async () => ({ fnArray: [] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);

    const result = await new PdfToWordProcessor().convert(
      new File(["%PDF-1.7 fixture"], "invoice.pdf"),
    );
    const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    const xml = new TextDecoder().decode(entries["word/document.xml"]);

    expect(xml).toContain("Invoice");
    expect(xml).toContain("Number 1042");
    expect(xml).not.toContain("<w:framePr");
    expect(xml).toContain("<w:p");
    expect(xml).toContain("<w:r");
    expect(result.ocrPages).toEqual([]);
    expect(createWorker).not.toHaveBeenCalled();
    expect(pdf.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("two-column PDF-to-Word conversion", () => {
  it("writes two-column section properties and preserves left-column then right-column reading order", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [
          { str: "Right one", transform: [1, 0, 0, 12, 340, 740], fontName: "Arial", width: 60 },
          { str: "Left one", transform: [1, 0, 0, 12, 40, 740], fontName: "Arial", width: 60 },
          { str: "Right two", transform: [1, 0, 0, 12, 340, 710], fontName: "Arial", width: 60 },
          { str: "Left two", transform: [1, 0, 0, 12, 40, 710], fontName: "Arial", width: 60 },
          { str: "Right three", transform: [1, 0, 0, 12, 340, 680], fontName: "Arial", width: 60 },
          { str: "Left three", transform: [1, 0, 0, 12, 40, 680], fontName: "Arial", width: 60 },
        ],
      })),
      getOperatorList: vi.fn(async () => ({ fnArray: [] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);

    const result = await new PdfToWordProcessor().convert(
      new File(["%PDF-1.7 fixture"], "two-column.pdf"),
      { enableOcr: false },
    );
    const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
    const xml = new TextDecoder().decode(entries["word/document.xml"]);

    const framedParagraphs = (xml.match(/<w:p\b[\s\S]*?<w:framePr\b[\s\S]*?<\/w:p>/g) ?? []);
    expect(framedParagraphs.length).toBeGreaterThanOrEqual(6);
    expect(framedParagraphs.every((paragraph) => !paragraph.includes("<w:ind"))).toBe(true);
    const orderedText = [
      "Left one", "Left two", "Left three",
      "Right one", "Right two", "Right three",
    ];
    const positions = orderedText.map((value) => xml.indexOf(value));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(result.pages).toBe(1);
    expect(result.ocrPages).toEqual([]);
    expect(pdf.destroy).toHaveBeenCalledOnce();
  });
});

describe("scanned PDF OCR conversion", () => {
  it("recognizes a page with no selectable text and includes OCR text in the DOCX", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({ items: [] })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [1] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "Scanned invoice text", words: [{ text: "Scanned", bbox: { x0: 48, y0: 80, x1: 105, y1: 98 }, confidence: 96 }, { text: "invoice", bbox: { x0: 112, y0: 80, x1: 174, y1: 98 }, confidence: 96 }, { text: "text", bbox: { x0: 181, y0: 80, x1: 218, y1: 98 }, confidence: 96 }] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      const file = new File(["%PDF-1.7 fixture"], "scan.pdf");
      const result = await new PdfToWordProcessor().convert(file, { ocrLanguage: "eng" });
      const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
      const xml = new TextDecoder().decode(entries["word/document.xml"]);

      expect(result.ocrPages).toEqual([1]);
      expect(xml).toContain("Scanned invoice text");
      expect(worker.recognize).toHaveBeenCalledTimes(1);
      expect(worker.terminate).toHaveBeenCalledTimes(1);
      expect(pdf.destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Hindi scanned PDF OCR conversion", () => {
  it("loads the Hindi language pack and preserves recognized Devanagari text", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({ items: [] })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "नमस्ते भारत", words: [{ text: "नमस्ते", bbox: { x0: 48, y0: 80, x1: 112, y1: 102 }, confidence: 94 }, { text: "भारत", bbox: { x0: 120, y0: 80, x1: 166, y1: 102 }, confidence: 94 }] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      const result = await new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "hindi-scan.pdf"),
        { ocrLanguage: "hin" },
      );
      const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
      const xml = new TextDecoder().decode(entries["word/document.xml"]);

      expect(createWorker).toHaveBeenLastCalledWith("hin", 1, expect.objectContaining({
        workerPath: "/tesseract/worker.min.js",
        langPath: "/tesseract/lang",
      }));
      expect(result.ocrPages).toEqual([1]);
      expect(xml).toContain("नमस्ते भारत");
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(pdf.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("mixed scanned page OCR extraction", () => {
  it("preserves selectable text and supplements it with OCR text without exact duplicates", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [
          { str: "Invoice Number 1042", transform: [1, 0, 0, 12, 40, 740], fontName: "Arial", width: 120 },
        ],
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [1] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "Invoice Number 1042\\nPayment Received", words: [{ text: "Invoice", bbox: { x0: 64, y0: 80, x1: 120, y1: 98 }, confidence: 96 }, { text: "Number", bbox: { x0: 128, y0: 80, x1: 184, y1: 98 }, confidence: 96 }, { text: "1042", bbox: { x0: 192, y0: 80, x1: 228, y1: 98 }, confidence: 96 }, { text: "Payment", bbox: { x0: 64, y0: 130, x1: 128, y1: 148 }, confidence: 96 }, { text: "Received", bbox: { x0: 136, y0: 130, x1: 204, y1: 148 }, confidence: 96 }] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      const result = await new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "mixed-page.pdf"),
      );
      const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
      const xml = new TextDecoder().decode(entries["word/document.xml"]);

      expect(result.ocrPages).toEqual([1]);
      expect(xml).toContain("Invoice Number 1042");
      expect(xml).toContain("Payment Received");
      expect((xml.match(/Invoice Number 1042/g) ?? [])).toHaveLength(1);
      expect(worker.recognize).toHaveBeenCalledOnce();
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(pdf.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("mixed scanned page OCR detection", () => {
  it("uses OCR when a page has a large image and only sparse selectable text", () => {
    expect(shouldUseOcrForPage([{ str: "Page 1", transform: [1, 0, 0, 12, 10, 10] }], true)).toBe(true);
  });

  it("uses OCR when a mixed scanned page contains an image operator", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [
          { str: "Page 1", transform: [1, 0, 0, 12, 10, 740], fontName: "Arial", width: 40 },
        ],
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [1] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "Scanned JPEG content", words: [{ text: "Scanned", bbox: { x0: 48, y0: 80, x1: 105, y1: 98 }, confidence: 96 }, { text: "JPEG", bbox: { x0: 112, y0: 80, x1: 154, y1: 98 }, confidence: 96 }, { text: "content", bbox: { x0: 161, y0: 80, x1: 216, y1: 98 }, confidence: 96 }] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      const result = await new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "jpeg-mixed-page.pdf"),
      );
      const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
      const xml = new TextDecoder().decode(entries["word/document.xml"]);

      expect(result.ocrPages).toEqual([1]);
      expect(xml).toContain("Page 1");
      expect(xml).toContain("Scanned JPEG content");
      expect(worker.recognize).toHaveBeenCalledOnce();
      expect(worker.terminate).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps selectable text when a page has no image content", () => {
    expect(shouldUseOcrForPage([{ str: "A".repeat(100), transform: [1, 0, 0, 12, 10, 10] }], false)).toBe(false);
  });

  it("uses OCR when no selectable text exists", () => {
    expect(shouldUseOcrForPage([], false)).toBe(true);
  });
});


describe("OCR warning accuracy", () => {
  it("does not report a page as unreadable when selectable text exists but supplementary OCR finds no words", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [{ str: "Title", transform: [1, 0, 0, 18, 40, 740], fontName: "Arial-Bold", width: 35 }],
      })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [1] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "", words: [] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      const result = await new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "cover-with-logo.pdf"),
      );
      const entries = unzipSync(new Uint8Array(await result.file.arrayBuffer()));
      const xml = new TextDecoder().decode(entries["word/document.xml"]);

      expect(xml).toContain("Title");
      expect(result.warnings).not.toContain("Page 1 did not contain recognizable text.");
      expect(result.ocrPages).toEqual([]);
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(pdf.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("reports a page as unreadable when it has no selectable text and OCR finds no words", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({ items: [] })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "", words: [] } })),
      terminate: vi.fn(async () => undefined),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      await expect(new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "blank-scan.pdf"),
      )).rejects.toThrow("No readable text was found in this PDF.");

      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(pdf.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("PDF and OCR cleanup failure handling", () => {
  it("destroys the PDF even if OCR worker termination rejects", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({ items: [] })),
      render: vi.fn(() => ({ promise: Promise.resolve() })),
      getOperatorList: vi.fn(async () => ({ fnArray: [] })),
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    const worker = {
      recognize: vi.fn(async () => ({ data: { text: "Scanned text", words: [{ text: "Scanned", bbox: { x0: 48, y0: 80, x1: 105, y1: 98 }, confidence: 96 }, { text: "text", bbox: { x0: 112, y0: 80, x1: 149, y1: 98 }, confidence: 96 }] } })),
      terminate: vi.fn(async () => { throw new Error("worker termination failed"); }),
    };
    vi.mocked(createWorker).mockResolvedValueOnce(worker as never);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => ({
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({})),
      })),
    });

    try {
      await expect(new PdfToWordProcessor().convert(
        new File(["%PDF-1.7 fixture"], "cleanup.pdf"),
      )).rejects.toThrow("worker termination failed");
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(pdf.destroy).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});


describe("PDF image memory budget", () => {
  it("rejects an image above the cumulative pixel budget before PNG encoding", async () => {
    const page = {
      getViewport: vi.fn(() => ({ width: 612, height: 792 })),
      getTextContent: vi.fn(async () => ({
        items: [{ str: "Readable text", transform: [1, 0, 0, 12, 40, 740], fontName: "Arial", width: 80 }],
      })),
      getOperatorList: vi.fn(async () => ({ fnArray: [1], argsArray: [[]] })),
      objs: { get: vi.fn() },
      commonObjs: { get: vi.fn() },
    };
    const pdf = {
      numPages: 1,
      getPage: vi.fn(async () => page),
      destroy: vi.fn(async () => undefined),
    };
    vi.mocked(getDocument).mockReturnValueOnce({ promise: Promise.resolve(pdf) } as never);
    vi.mocked(extractPageImageResources).mockResolvedValueOnce([{
      id: "oversized",
      width: 3000,
      height: 3000,
      data: { width: 3000, height: 3000 },
      source: "page",
    }]);

    const result = await new PdfToWordProcessor().convert(
      new File(["%PDF-1.7 fixture"], "large-image.pdf"),
      { enableOcr: false },
    );

    expect(encodePdfImageAsPng).not.toHaveBeenCalled();
    expect(result.warnings.some((warning) => /decoded-image memory budget/.test(warning))).toBe(true);
    expect(pdf.destroy).toHaveBeenCalledOnce();
  });
});
