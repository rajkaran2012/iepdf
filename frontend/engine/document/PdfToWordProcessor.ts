import { Document, FrameAnchorType, FrameWrap, HeadingLevel, ImageRun, Packer, Paragraph, TextRun } from "docx";
import { encodePdfImageAsPng, extractPageImageResources } from "./PdfImageExtraction";
import { groupOcrWordsIntoLines, type OcrWordBox } from "./PdfOcrLayout";

export type PdfToWordProgress = {
  phase: "reading" | "ocr" | "generating";
  completed: number;
  total: number;
  message: string;
};

export type PdfToWordOptions = {
  password?: string;
  ocrLanguage?: string;
  enableOcr?: boolean;
  onProgress?: (progress: PdfToWordProgress) => void;
};

export type PdfToWordResult = {
  file: File;
  pages: number;
  ocrPages: number[];
  warnings: string[];
};

type PdfTextStyle = {
  fontFamily?: string;
  fontWeight?: number;
  italic?: boolean;
};

type TextItem = {
  str?: string;
  transform?: number[];
  fontName?: string;
  width?: number;
};

type PdfTextStyles = Record<string, PdfTextStyle>;

type OcrWorker = {
  recognize(image: HTMLCanvasElement): Promise<{ data: { text: string; words?: OcrWordBox[] } }>;
  terminate(): Promise<unknown>;
};

export function pdfPointsToDocxTwips(points: number) {
  if (!Number.isFinite(points) || points <= 0) return 12240;
  return Math.max(1440, Math.min(31680, Math.round(points * 20)));
}

export function groupTextIntoLines(items: TextItem[]) {
  // PDF text baselines are fractional. Rounding to a 2pt grid can merge
  // adjacent lines whose baselines are close, producing overlapping DOCX text.
  // Cluster only items within a sub-point baseline tolerance instead.
  const baselineTolerance = 0.75;
  const lines: Array<{ baseline: number; items: TextItem[] }> = [];
  const positioned = items
    .filter((item) => item.str?.trim() && item.transform && Number.isFinite(item.transform[5]))
    .sort((a, b) => (b.transform?.[5] ?? 0) - (a.transform?.[5] ?? 0));

  for (const item of positioned) {
    const baseline = item.transform?.[5] ?? 0;
    let closest: (typeof lines)[number] | undefined;
    let closestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of lines) {
      const distance = Math.abs(candidate.baseline - baseline);
      if (distance <= baselineTolerance && distance < closestDistance) {
        closest = candidate;
        closestDistance = distance;
      }
    }
    if (closest) {
      closest.items.push(item);
      closest.baseline = closest.items.reduce(
        (sum, current) => sum + (current.transform?.[5] ?? closest.baseline),
        0,
      ) / closest.items.length;
    } else {
      lines.push({ baseline, items: [item] });
    }
  }

  return lines
    .sort((a, b) => b.baseline - a.baseline)
    .map(({ items: line }) =>
      line.sort((a, b) => (a.transform?.[4] ?? 0) - (b.transform?.[4] ?? 0)),
    );
}

/**
 * Groups adjacent source lines into editable Word paragraphs. The heuristics
 * intentionally avoid headings, list items, aligned blocks, and layout changes.
 */
export function groupLinesIntoParagraphs(
  lines: TextItem[][],
  pageWidth: number,
  styles: PdfTextStyles = {},
) {
  const groups: TextItem[][][] = [];
  const textOf = (line: TextItem[]) => line.map((item) => item.str ?? "").join(" ").trim();
  const sizeOf = (line: TextItem[]) => {
    const sizes = line.map((item) => Math.abs(item.transform?.[3] ?? 11)).filter(Number.isFinite);
    return sizes.length ? Math.max(...sizes) : 11;
  };
  const xOf = (line: TextItem[]) => Math.min(...line.map((item) => item.transform?.[4] ?? 0));
  const rightEdge = Math.max(0, ...lines.flatMap((line) => line.map((item) =>
    (item.transform?.[4] ?? 0) + Math.max(0, item.width ?? 0),
  )));
  const reachesRightEdge = (line: TextItem[], size: number) => {
    const lineRight = Math.max(...line.map((item) =>
      (item.transform?.[4] ?? 0) + Math.max(0, item.width ?? 0),
    ));
    return rightEdge > 0 && lineRight >= rightEdge - Math.max(8, size * 0.75);
  };
  // PDF.js fontName values are page-local resource IDs, not stable font
  // identities. Compare resolved font metadata so equivalent Arial runs can
  // continue across different resource keys without joining bold/italic text.
  const styleOf = (line: TextItem[]) => {
    const signatures = line.map((item) => {
      const resolved = item.fontName ? styles[item.fontName] : undefined;
      const family = resolved?.fontFamily?.trim().toLocaleLowerCase();
      const weight = resolved?.fontWeight ?? (/bold|black|demi/i.test(item.fontName ?? "") ? 700 : 400);
      const italic = resolved?.italic ?? /italic|oblique/i.test(item.fontName ?? "");
      return [family || item.fontName || "", weight, italic ? "italic" : "normal"].join(":");
    });
    return [...new Set(signatures)].sort().join("|");
  };
  const isBold = (line: TextItem[]) => line.some((item) => {
    const resolved = item.fontName ? styles[item.fontName] : undefined;
    return (typeof resolved?.fontWeight === "number" && resolved.fontWeight >= 600) ||
      /bold|black|demi/i.test(item.fontName ?? "");
  });
  const standalone = (line: TextItem[]) =>
    sizeOf(line) >= 14 ||
    isBold(line) ||
    /^(?:[•◦▪‣⁃*-]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+/.test(textOf(line)) ||
    inferPdfLineAlignment(line, pageWidth) !== "left";

  for (const line of lines) {
    if (!line.length) continue;
    const previousGroup = groups[groups.length - 1];
    const previous = previousGroup?.[previousGroup.length - 1];
    let join = Boolean(previous) && !standalone(line) && !standalone(previous);
    if (join && previous) {
      const previousSize = sizeOf(previous);
      const currentSize = sizeOf(line);
      const previousY = previous[0]?.transform?.[5];
      const currentY = line[0]?.transform?.[5];
      const gap = Math.abs((previousY ?? 0) - (currentY ?? 0));
      const size = Math.max(previousSize, currentSize, 1);
      join = Number.isFinite(previousY) && Number.isFinite(currentY) &&
        Math.abs(previousSize - currentSize) <= 1.5 &&
        (
          Math.abs(xOf(previous) - xOf(line)) <= Math.max(12, size * 1.25) ||
          (
            xOf(line) > xOf(previous) &&
            xOf(line) - xOf(previous) <= size * 2.5 &&
            reachesRightEdge(previous, size)
          )
        ) &&
        gap >= size * 0.75 && gap <= size * 1.8 &&
        styleOf(previous) === styleOf(line);
    }
    if (join && previousGroup) previousGroup.push(line);
    else groups.push([line]);
  }
  return groups;
}
export function splitLineAtColumnGaps(line: TextItem[], pageWidth: number) {
  const ordered = [...line].sort((a, b) => (a.transform?.[4] ?? 0) - (b.transform?.[4] ?? 0));
  if (ordered.length < 2 || !Number.isFinite(pageWidth) || pageWidth <= 0) return [ordered];

  const minimumGutter = Math.max(36, pageWidth * 0.08);
  const columns: TextItem[][] = [];
  let current: TextItem[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index];
    if (index > 0) {
      const previous = ordered[index - 1];
      const previousEnd = (previous.transform?.[4] ?? 0) + (previous.width ?? 0);
      const currentStart = item.transform?.[4] ?? previousEnd;
      if (currentStart - previousEnd >= minimumGutter && current.length > 0) {
        columns.push(current);
        current = [];
      }
    }
    current.push(item);
  }
  if (current.length) columns.push(current);
  return columns;
}


/**
 * Conservatively detects a stable two-column page from the horizontal
 * starting positions of text lines. Requires multiple lines on both sides
 * and a substantial gutter to avoid treating ordinary paragraph indents
 * as columns.
 */
export function detectTwoColumnLayout(lines: TextItem[][], pageWidth: number) {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) return null;

  // Split same-baseline fragments into independent blocks before evaluating
  // column evidence. A PDF.js line may contain both columns on one baseline.
  const blocks = lines.flatMap((line) =>
    splitLineAtColumnGaps(line, pageWidth)
      .filter((block) => block.length > 0)
      .map((block) => ({
        x: block[0]?.transform?.[4],
        y: block[0]?.transform?.[5],
      }))
      .filter((block): block is { x: number; y: number } =>
        typeof block.x === "number" && Number.isFinite(block.x) &&
        typeof block.y === "number" && Number.isFinite(block.y) &&
        block.x >= pageWidth * 0.04 && block.x <= pageWidth * 0.85,
      ),
  ).sort((a, b) => a.x - b.x);

  if (blocks.length < 6) return null;
  let splitX = 0;
  let largestGap = 0;
  let splitIndex = -1;
  for (let i = 1; i < blocks.length; i += 1) {
    const gap = blocks[i].x - blocks[i - 1].x;
    if (gap > largestGap) {
      largestGap = gap;
      splitX = (blocks[i].x + blocks[i - 1].x) / 2;
      splitIndex = i;
    }
  }
  if (largestGap < Math.max(96, pageWidth * 0.18) ||
      splitIndex < 3 || blocks.length - splitIndex < 3) return null;

  const leftBlocks = blocks.slice(0, splitIndex);
  const rightBlocks = blocks.slice(splitIndex);

  // A single-column page can contain indented clauses, a right-aligned date,
  // or footer fragments that create two apparent x-coordinate clusters.
  // Require repeated same-baseline evidence on both sides before treating
  // those clusters as real columns. Prefer a flowing document over falsely
  // anchoring every line in a single-column page.
  const pairedBaselines = leftBlocks.filter((left) =>
    rightBlocks.some((right) => Math.abs(left.y - right.y) <= 2.5),
  );
  const distinctPairedRows = new Set(pairedBaselines.map((block) => Math.round(block.y / 2.5)));
  if (distinctPairedRows.size < 3) return null;

  const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const leftXs = leftBlocks.map((block) => block.x);
  const rightXs = rightBlocks.map((block) => block.x);
  const leftMedian = median(leftXs);
  const rightMedian = median(rightXs);
  const medianDeviation = (values: number[], center: number) =>
    median(values.map((value) => Math.abs(value - center)));
  // Real columns have a stable text start on each side. Fragments from a
  // single full-width line can create a large x-gap, but their right-hand
  // fragment starts vary with sentence length and are not a column boundary.
  const stableStartTolerance = Math.max(18, pageWidth * 0.035);
  if (
    leftMedian >= pageWidth * 0.35 ||
    rightMedian <= pageWidth * 0.45 ||
    medianDeviation(leftXs, leftMedian) > stableStartTolerance ||
    medianDeviation(rightXs, rightMedian) > stableStartTolerance
  ) return null;

  const leftYs = leftBlocks.map((block) => block.y);
  const rightYs = rightBlocks.map((block) => block.y);
  const span = (ys: number[]) => Math.max(...ys) - Math.min(...ys);
  const minimumVerticalSpan = Math.max(48, pageWidth * 0.08);
  if (Math.min(span(leftYs), span(rightYs)) < minimumVerticalSpan) return null;

  const overlap = Math.min(Math.max(...leftYs), Math.max(...rightYs)) -
    Math.max(Math.min(...leftYs), Math.min(...rightYs));
  if (overlap < Math.max(36, pageWidth * 0.08)) return null;

  return { columnCount: 2 as const, splitX };
}
export function shouldUseOcrForPage(items: TextItem[], hasImageContent: boolean) {
  const textLength = items.reduce((total, item) => total + (item.str?.trim().length ?? 0), 0);
  // A page with a large scanned image and only a few selectable characters is
  // usually a mixed scan; OCR the rendered page to avoid silently losing it.
  return textLength === 0 || (hasImageContent && textLength < 80);
}

/**
 * Infer horizontal page margins from positioned text instead of assuming
 * every PDF uses the same 36pt inset. Percentile bounds reduce the influence
 * of isolated page numbers, signatures, and unusually indented list items.
 */
export function inferPdfPageMargins(items: TextItem[], pageWidth: number, pageHeight?: number) {
  const bounds = items.flatMap((item) => {
    const x = item.transform?.[4];
    const y = item.transform?.[5];
    const width = item.width;
    if (!item.str?.trim() || !Number.isFinite(x) || !Number.isFinite(width) || (width ?? 0) <= 0) return [];
    return [{
      left: Math.max(0, x as number),
      right: Math.min(pageWidth, (x as number) + (width as number)),
      y: Number.isFinite(y) ? y as number : null,
    }];
  }).filter((item) => item.right > item.left);

  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || bounds.length < 2) {
    return { top: 360, right: 360, bottom: 360, left: 360 };
  }

  const lefts = bounds.map((item) => item.left).sort((a, b) => a - b);
  const rights = bounds.map((item) => item.right).sort((a, b) => a - b);
  const percentile = (values: number[], fraction: number) =>
    values[Math.min(values.length - 1, Math.floor((values.length - 1) * fraction))];
  const leftPoints = percentile(lefts, 0.05);
  const rightPoints = pageWidth - percentile(rights, 0.95);
  const toTwips = (points: number, maximum = 1440) =>
    Math.max(120, Math.min(maximum, Math.round(points * 20)));
  const horizontal = {
    left: toTwips(leftPoints),
    right: toTwips(rightPoints),
  };

  // PDF.js text transforms use the baseline as their vertical origin. Matching
  // the highest and lowest baselines reserves the source header and footer
  // bands instead of forcing all text into a generic 14pt top margin.
  const baselines = bounds.map((item) => item.y).filter((value): value is number => value !== null);
  const hasPageHeight = Number.isFinite(pageHeight) && (pageHeight ?? 0) > 0 && baselines.length >= 2;
  const topPoints = hasPageHeight ? (pageHeight as number) - Math.max(...baselines) : 14;
  const bottomPoints = hasPageHeight ? Math.min(...baselines) : 14;
  return {
    top: toTwips(topPoints, 2400),
    right: horizontal.right,
    bottom: toTwips(bottomPoints, 1440),
    left: horizontal.left,
  };
}

export function needsSpaceBetweenTextItems(previous: TextItem, current: TextItem) {
  const previousEnd = (previous.transform?.[4] ?? 0) + (previous.width ?? 0);
  const nextStart = current.transform?.[4] ?? previousEnd;
  const fontSize = Math.abs(current.transform?.[3] ?? 11);
  const value = current.str ?? "";
  return nextStart - previousEnd > Math.max(1, fontSize * 0.15) && !",.;:!?%)]}".includes(value[0] ?? "");
}

/**
 * Converts excess baseline distance into Word paragraph spacing. The normal
 * line-height allowance is subtracted first, so ordinary single-spaced lines
 * do not accumulate artificial gaps. A cap protects against stray PDF text
 * positioned far away from the surrounding body copy.
 */
/**
 * Reconstruct a line's horizontal offset relative to the inferred page margin.
 * Centered and right-aligned lines use Word alignment instead of positional
 * indentation. Clamp extreme coordinates so malformed PDF geometry cannot
 * push editable text outside the page.
 */
export function inferPdfListHangingIndentTwips(text: string, fontSize: number) {
  const isListItem = /^(?:[•◦▪‣⁃*-]|\(?\d{1,3}[.)]|\(?[a-zA-Z][.)])\s+/.test(text.trim());
  return isListItem
    ? Math.min(360, Math.max(180, Math.round(Math.max(1, fontSize) * 20)))
    : 0;
}

export function inferPdfLineIndentTwips(line: TextItem[], pageWidth: number, marginLeftTwips: number) {
  if (!line.length || !Number.isFinite(pageWidth) || pageWidth <= 0) return 0;
  const alignment = inferPdfLineAlignment(line, pageWidth);
  if (alignment !== "left") return 0;
  const x = line[0]?.transform?.[4];
  if (!Number.isFinite(x)) return 0;
  const rawIndent = Math.round((x as number) * 20) - marginLeftTwips;
  return Math.max(0, Math.min(Math.round(pageWidth * 10), rawIndent));
}

export function inferPdfParagraphIndentTwips(
  lines: TextItem[][],
  pageWidth: number,
  marginLeftTwips: number,
) {
  if (!lines.length || !Number.isFinite(pageWidth) || pageWidth <= 0) {
    return { left: 0, hanging: 0 };
  }
  const lineStart = (line: TextItem[]) => line.length
    ? Math.min(...line.map((item) => item.transform?.[4] ?? Number.POSITIVE_INFINITY))
    : Number.NaN;
  const firstX = lineStart(lines[0]);
  if (!Number.isFinite(firstX)) return { left: 0, hanging: 0 };
  const continuationStarts = lines.slice(1).map(lineStart).filter(Number.isFinite);
  const sorted = [...continuationStarts].sort((a, b) => a - b);
  const continuationX = sorted.length ? sorted[Math.floor(sorted.length / 2)] : firstX;
  const hangingPoints = continuationX - firstX;
  const left = Math.max(0, Math.min(Math.round(pageWidth * 10), Math.round(continuationX * 20) - marginLeftTwips));
  const hanging = hangingPoints >= 3 && hangingPoints <= 36
    ? Math.max(0, Math.min(720, Math.round(hangingPoints * 20)))
    : 0;
  return { left: hanging ? left : Math.max(0, Math.min(Math.round(pageWidth * 10), Math.round(firstX * 20) - marginLeftTwips)), hanging };
}

export function inferParagraphSpacingBeforeTwips(previous: TextItem[], current: TextItem[]) {
  const previousY = previous[0]?.transform?.[5];
  const currentY = current[0]?.transform?.[5];
  if (!Number.isFinite(previousY) || !Number.isFinite(currentY)) return 0;

  const previousSize = Math.abs(previous[0]?.transform?.[3] ?? 11);
  const currentSize = Math.abs(current[0]?.transform?.[3] ?? 11);
  const expectedLineHeight = Math.max(previousSize, currentSize, 1) * 1.2;
  const baselineDistance = Math.abs((previousY as number) - (currentY as number));
  const extraGapPoints = Math.max(0, baselineDistance - expectedLineHeight);
  return Math.min(720, Math.round(extraGapPoints * 20));
}

/**
 * Infer alignment only for short, geometrically centred/right-edge text blocks.
 * Full-width body lines often have a centred bounding-box midpoint even when
 * they are ordinary left-aligned prose (especially in justified PDFs).
 */
export function inferPdfLineAlignment(line: TextItem[], pageWidth: number): "left" | "center" | "right" {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0 || line.length === 0) return "left";
  const firstX = line[0]?.transform?.[4];
  const lineWidth = line.reduce((total, item) => total + Math.max(0, item.width ?? 0), 0);
  if (!Number.isFinite(firstX) || lineWidth <= 0) return "left";
  const right = (firstX as number) + lineWidth;
  const center = (firstX as number) + lineWidth / 2;
  // Body text commonly spans most of the printable width; alignment should
  // not be inferred from its midpoint or right edge alone.
  if (lineWidth > pageWidth * 0.65) return "left";
  if (Math.abs(center - pageWidth / 2) <= pageWidth * 0.035) return "center";
  if (Math.abs(right - pageWidth) <= pageWidth * 0.05) return "right";
  return "left";
}

/**
 * Estimate a safe minimum height for an absolutely positioned Word paragraph.
 * A frame sized to one source font line clips whenever Word wraps the text.
 * Estimate wraps from measured PDF fragment widths and retain one line for
 * each original source line, with a small safety allowance for Word metrics.
 */
export function estimatePdfTextFrameHeightPoints(
  lines: TextItem[][],
  frameWidthPoints: number,
  fontSizePoints: number,
) {
  const safeFontSize = Number.isFinite(fontSizePoints) && fontSizePoints > 0 ? fontSizePoints : 11;
  const safeWidth = Number.isFinite(frameWidthPoints) && frameWidthPoints > 0 ? frameWidthPoints : safeFontSize * 1.5;
  const lineHeight = safeFontSize * 1.35;
  const estimatedLines = lines.reduce((total, line) => {
    const textWidth = line.reduce((sum, item) => sum + Math.max(0, item.width ?? 0), 0);
    return total + Math.max(1, Math.ceil((textWidth * 1.12) / safeWidth));
  }, 0);
  return Math.max(lineHeight, estimatedLines * lineHeight + safeFontSize * 0.35);
}

function makeParagraph(
  lines: TextItem[][],
  pageIndex: number,
  lineIndex: number,
  pageWidth: number,
  pageHeight: number,
  marginLeftTwips: number,
  styles: PdfTextStyles,
  spacingBeforeTwips = 0,
  usePositionedFrame = false,
) {
  const line = lines[0] ?? [];
  const lineTexts = lines.map((sourceLine) => sourceLine.reduce((result, item, index) => {
    const value = item.str ?? "";
    if (!value) return result;
    if (index === 0 || !result) return value;
    return result + (needsSpaceBetweenTextItems(sourceLine[index - 1], item) ? " " : "") + value;
  }, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = lineTexts.join(" ").trim();
  if (!text) return null;
  const allItems = lines.flat();
  const sizes = allItems.map((item) => Math.abs(item.transform?.[3] ?? 11)).filter(Number.isFinite);
  const fontSize = sizes.length ? Math.max(...sizes) : 11;
  const heading = fontSize >= 18 ? HeadingLevel.HEADING_1 : fontSize >= 14 ? HeadingLevel.HEADING_2 : undefined;
  const children = lines.flatMap((sourceLine, sourceLineIndex) => {
    const visibleItems = sourceLine.filter((item) => Boolean(item.str));
    return visibleItems.flatMap((item, index) => {
      const itemSize = Math.abs(item.transform?.[3] ?? fontSize);
      const runs: TextRun[] = [];
      if ((sourceLineIndex > 0 && index === 0) ||
          (index > 0 && needsSpaceBetweenTextItems(visibleItems[index - 1], item))) {
        runs.push(new TextRun({ text: " " }));
      }
      const pdfStyle = item.fontName ? styles[item.fontName] : undefined;
      const family = pdfStyle?.fontFamily?.trim();
      const usableFamily = family && !/^(serif|sans-serif|monospace|cursive|fantasy)$/i.test(family)
        ? family
        : undefined;
      const weight = pdfStyle?.fontWeight;
      runs.push(new TextRun({
        text: item.str ?? "",
        ...(usableFamily ? { font: usableFamily } : {}),
        bold: (typeof weight === "number" && weight >= 600) || /bold|black|demi/i.test(item.fontName ?? ""),
        italics: pdfStyle?.italic === true || /italic|oblique/i.test(item.fontName ?? ""),
        size: Math.max(18, Math.min(48, Math.round(itemSize * 2))),
      }));
      return runs;
    });
  });
  const xPoints = Math.max(0, Math.min(pageWidth, Math.min(...line.map((item) => item.transform?.[4] ?? 0))));
  const baseline = line[0]?.transform?.[5] ?? pageHeight - fontSize;
  const topPoints = Math.max(0, Math.min(pageHeight - fontSize, pageHeight - baseline - fontSize * 0.9));
  const frameWidth = Math.max(fontSize * 1.5, pageWidth - xPoints);
  const frameHeight = estimatePdfTextFrameHeightPoints(lines, frameWidth, fontSize);
  // Positioned paragraphs already encode their source x-coordinate in the frame.
  // Applying a second paragraph indent would shift the text twice inside the frame.
  const paragraphIndent = usePositionedFrame
    ? { left: 0, hanging: 0 }
    : inferPdfParagraphIndentTwips(lines, pageWidth, marginLeftTwips);
  return new Paragraph({
    heading,
    indent: paragraphIndent.left > 0 || paragraphIndent.hanging > 0
      ? { left: paragraphIndent.left, ...(paragraphIndent.hanging > 0 ? { hanging: paragraphIndent.hanging } : {}) }
      : undefined,
    spacing: { before: spacingBeforeTwips, after: 0 },
    ...(usePositionedFrame ? {
      frame: {
        type: "absolute" as const,
        position: { x: Math.round(xPoints * 20), y: Math.round(topPoints * 20) },
        width: Math.round(frameWidth * 20),
        height: Math.round(frameHeight * 20),
        anchor: { horizontal: FrameAnchorType.PAGE, vertical: FrameAnchorType.PAGE },
        wrap: FrameWrap.NONE,
        anchorLock: true,
      },
    } : {}),
    children,
    ...(pageIndex > 0 && lineIndex === 0 ? { pageBreakBefore: true } : {}),
  });
}

async function loadPdf(bytes: Uint8Array, password?: string) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  if (typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/legacy/build/pdf.worker.mjs",
      import.meta.url,
    ).toString();
  }
  const task = pdfjs.getDocument({
    data: bytes,
    isOffscreenCanvasSupported: false,
    ...(password ? { password } : {}),
  });
  const pdf = await task.promise;
  return pdf;
}

async function createLocalOcrWorker(language: string): Promise<OcrWorker> {
  const { createWorker } = await import("tesseract.js");
  return await createWorker(language, 1, {
    workerPath: "/tesseract/worker.min.js",
    langPath: "/tesseract/lang",
    corePath: "/tesseract/core",
    workerBlobURL: false,
  }) as unknown as OcrWorker;
}

export function getSafeOcrCanvasDimensions(width: number, height: number) {
  const canvasWidth = Math.ceil(width);
  const canvasHeight = Math.ceil(height);
  const maxDimension = 8192;
  const maxPixels = 16 * 1024 * 1024;
  if (
    !Number.isFinite(canvasWidth) || !Number.isFinite(canvasHeight) ||
    canvasWidth < 1 || canvasHeight < 1 ||
    canvasWidth > maxDimension || canvasHeight > maxDimension ||
    canvasWidth * canvasHeight > maxPixels
  ) {
    throw new Error("This PDF page is too large for safe browser OCR. Try a lower-resolution or smaller page.");
  }
  return { width: canvasWidth, height: canvasHeight };
}

async function recognizePage(
  page: import("pdfjs-dist").PDFPageProxy,
  worker: OcrWorker,
) {
  const viewport = page.getViewport({ scale: 1.6 });
  const dimensions = getSafeOcrCanvasDimensions(viewport.width, viewport.height);
  const canvas = document.createElement("canvas");
  canvas.width = dimensions.width;
  canvas.height = dimensions.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("OCR canvas is unavailable in this browser.");
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  try {
    const result = await worker.recognize(canvas);
    return groupOcrWordsIntoLines(result.data.words ?? []);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

type PdfWordSection = {
  properties: {
    page: {
      size: { width: number; height: number };
      margin: { top: number; right: number; bottom: number; left: number };
    };
    column?: { count: number; space: number };
  };
  children: Paragraph[];
};

export function buildPdfWordDocument(title: string, sections: PdfWordSection[]) {
  return new Document({ creator: "iePDF", title, sections });
}

export class PdfToWordProcessor {
  async convert(file: File, options: PdfToWordOptions = {}): Promise<PdfToWordResult> {
    if (!file.name.toLowerCase().endsWith(".pdf")) throw new Error("Choose a PDF file.");
    if (file.size === 0) throw new Error("The selected PDF is empty.");

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder("ascii").decode(bytes.slice(0, 5)) !== "%PDF-") {
      throw new Error("The selected file does not contain a valid PDF signature.");
    }
    let pdf: Awaited<ReturnType<typeof loadPdf>>;
    try {
      pdf = await loadPdf(bytes, options.password);
    } catch (error) {
      if (error instanceof Error && error.name === "PasswordException") {
        const code = "code" in error && typeof error.code === "number" ? error.code : 0;
        if (code === 1) {
          throw new Error("This PDF is password-protected. Enter its password and try again.");
        }
        if (code === 2) {
          throw new Error("The PDF password is incorrect. Check the password and try again.");
        }
        throw new Error("The PDF is password-protected or the supplied password could not be verified.");
      }
      if (error instanceof Error && /Invalid PDF|InvalidPDFException/i.test(error.name + " " + error.message)) {
        throw new Error("This PDF is damaged or has an unsupported structure.");
      }
      throw error;
    }
    const sections: PdfWordSection[] = [];
    const ocrPages: number[] = [];
    const warnings: string[] = [];
    let ocrWorker: OcrWorker | null = null;
    let embeddedImageBytes = 0;
    let embeddedImagePixels = 0;
    const maxEmbeddedImageBytes = 24 * 1024 * 1024;
    // Bound the temporary RGBA allocation to approximately 24 MiB across
    // the whole document (4 bytes per pixel), before canvas decoding begins.
    const maxEmbeddedImagePixels = 6 * 1024 * 1024;

    try {
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const page = await pdf.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1 });
        const pageChildren: Paragraph[] = [];
        options.onProgress?.({
          phase: "reading",
          completed: pageNumber - 1,
          total: pdf.numPages,
          message: `Reading page ${pageNumber} of ${pdf.numPages}`,
        });

        const content = await page.getTextContent();
        const items = content.items as TextItem[];
        // PDF.js exposes resolved font metadata separately from text items.
        // Resource keys such as "g_d0_f1" are not font names; use the style
        // table to preserve real font families and emphasis in the DOCX.
        const textStyles = (content.styles ?? {}) as PdfTextStyles;
        const textLength = items.reduce((total, item) => total + (item.str?.trim().length ?? 0), 0);
        const lines = groupTextIntoLines(items);
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        const operatorList = await page.getOperatorList();
        const imageOperatorValues = {
          paintImageXObject: pdfjs.OPS.paintImageXObject,
          paintInlineImageXObject: pdfjs.OPS.paintInlineImageXObject,
          paintInlineImageXObjectGroup: pdfjs.OPS.paintInlineImageXObjectGroup,
          paintImageXObjectRepeat: pdfjs.OPS.paintImageXObjectRepeat,
        };
        // Only actual image-paint operators indicate image content. Graphics
        // state and transform operators are common on text-only PDFs and must
        // not trigger a supplementary OCR pass by themselves.
        const imageOperators = new Set(
          Object.values(imageOperatorValues).filter(
            (operator): operator is number => typeof operator === "number",
          ),
        );
        const imageExtractionOperators = {
          ...imageOperatorValues,
          save: pdfjs.OPS.save,
          restore: pdfjs.OPS.restore,
          transform: pdfjs.OPS.transform,
        };
        const hasImageContent = operatorList.fnArray.some((operator) => imageOperators.has(operator));
        const imageCaches = page as unknown as {
          objs: { get(id: string, callback?: (value: unknown) => void, errorCallback?: (error: unknown) => void): unknown };
          commonObjs: { get(id: string, callback?: (value: unknown) => void, errorCallback?: (error: unknown) => void): unknown };
        };
        const imageResources = await extractPageImageResources(
          operatorList,
          { objs: imageCaches.objs, commonObjs: imageCaches.commonObjs },
          imageExtractionOperators,
        );
        const useOcr = shouldUseOcrForPage(items, hasImageContent);

        // Preserve column-first reading order when the page has two-column evidence.
        const columnLayout = detectTwoColumnLayout(lines, viewport.width);

        // OCR is supplementary for mixed pages and primary for scanned pages.
        // Keep word-level bounding boxes, convert their rendered-canvas coordinates
        // back to PDF points, and merge them with selectable text before creating
        // paragraphs so OCR content follows its approximate original page position.
        let ocrLines: TextItem[][] = [];
        if (useOcr && options.enableOcr !== false) {
          options.onProgress?.({
            phase: "ocr",
            completed: ocrPages.length,
            total: pdf.numPages,
            message: `Recognizing scanned page ${pageNumber}`,
          });
          if (!ocrWorker) {
            ocrWorker = await createLocalOcrWorker(options.ocrLanguage ?? "eng");
          }
          const recognized = await recognizePage(page, ocrWorker);
          if (recognized.length > 0) {
            ocrPages.push(pageNumber);
            const scale = 1.6;
            const existingLines = new Set(
              lines.map((line) =>
                line.map((item) => item.str ?? "").join("").replace(/\s+/g, "").toLocaleLowerCase(),
              ),
            );
            ocrLines = recognized
              .filter((line) => {
                const comparable = line.text.replace(/\s+/g, "").toLocaleLowerCase();
                return comparable.length > 0 && !existingLines.has(comparable);
              })
              .map((line) => [{
                str: line.text,
                width: line.width / scale,
                transform: [
                  1, 0, 0, line.height / scale,
                  line.left / scale,
                  viewport.height - (line.top + line.height) / scale,
                ],
                fontName: "OCR",
              }]);
          } else if (textLength === 0) {
            // A sparse but selectable page can be a cover, title page, or
            // image-heavy layout with a small logo. A failed supplementary
            // OCR pass must not label that page as having no recognizable
            // text when PDF.js already extracted real text from it.
            warnings.push(`Page ${pageNumber} did not contain recognizable text.`);
          }
        } else if (useOcr && textLength === 0) {
          warnings.push(`Page ${pageNumber} contains scanned content; OCR was disabled, so some text may be missing.`);
        }

        const pageLines = [...lines, ...ocrLines];
        const pageMargins = inferPdfPageMargins(items, viewport.width, viewport.height);
        const orderedLines = columnLayout
          ? (() => {
              const leftColumn: TextItem[][] = [];
              const rightColumn: TextItem[][] = [];
              for (const line of pageLines) {
                for (const fragmentLine of splitLineAtColumnGaps(line, viewport.width)) {
                  const startX = fragmentLine[0]?.transform?.[4] ?? 0;
                  (startX < columnLayout.splitX ? leftColumn : rightColumn).push(fragmentLine);
                }
              }
              return [...leftColumn, ...rightColumn];
            })()
          : pageLines.sort((a, b) =>
              (b[0]?.transform?.[5] ?? 0) - (a[0]?.transform?.[5] ?? 0),
            );

        // Group only conservative single-column body lines. Keep two-column
        // lines independently anchored so their page-relative geometry survives.
        const paragraphGroups = columnLayout
          ? orderedLines.map((line) => [line])
          : groupLinesIntoParagraphs(orderedLines, viewport.width, textStyles);
        paragraphGroups.forEach((group, index) => {
          const previousGroup = paragraphGroups[index - 1];
          const spacingBefore = previousGroup
            ? inferParagraphSpacingBeforeTwips(previousGroup[previousGroup.length - 1], group[0])
            : 0;
          const paragraph = makeParagraph(
            group, 0, index, viewport.width, viewport.height, pageMargins.left, textStyles, spacingBefore,
            columnLayout !== null,
          );
          if (paragraph) pageChildren.push(paragraph);
        });

        const imageChildren: Paragraph[] = [];
        for (const resource of imageResources) {
          // Inline image groups are cropped atlas draws. Their crop rectangles
          // must be reconstructed before they can be safely embedded.
          if (resource.source === "inline-group") {
            warnings.push(`Page ${pageNumber} contains cropped image-atlas content whose exact crop could not yet be reconstructed.`);
            continue;
          }
          const imagePixels = resource.width * resource.height;
          if (
            !Number.isSafeInteger(imagePixels) ||
            imagePixels <= 0 ||
            imagePixels > maxEmbeddedImagePixels - embeddedImagePixels
          ) {
            warnings.push("Some PDF images were omitted because the 24 MiB decoded-image memory budget was reached.");
            continue;
          }
          try {
            const encoded = await encodePdfImageAsPng(resource.data);
            if (!encoded) {
              warnings.push(`Page ${pageNumber} contains an image that could not be decoded and was skipped.`);
              continue;
            }
            if (embeddedImageBytes + encoded.data.byteLength > maxEmbeddedImageBytes) {
              warnings.push("Some PDF images were omitted because the 24 MiB embedded-image budget was reached.");
              break;
            }

            const placements = resource.placements?.length
              ? resource.placements
              : [{ x: 0, y: 0, width: viewport.width, height: viewport.height }];
            for (const placement of placements) {
              const widthPoints = Math.abs(placement.width);
              const heightPoints = Math.abs(placement.height);
              if (
                !Number.isFinite(placement.x) || !Number.isFinite(placement.y) ||
                !Number.isFinite(widthPoints) || !Number.isFinite(heightPoints) ||
                widthPoints < 0.5 || heightPoints < 0.5
              ) {
                warnings.push(`Page ${pageNumber} contains an image with invalid placement coordinates.`);
                continue;
              }

              // PDF coordinates use a bottom-left origin; Word page offsets
              // use a top-left origin. DOCX floating offsets are EMUs.
              const leftEmu = Math.round(placement.x * 12700);
              const topEmu = Math.round((viewport.height - placement.y - heightPoints) * 12700);
              const widthPx = Math.max(1, Math.round(widthPoints * 96 / 72));
              const heightPx = Math.max(1, Math.round(heightPoints * 96 / 72));

              imageChildren.push(new Paragraph({
                children: [new ImageRun({
                  data: encoded.data,
                  type: "png",
                  transformation: { width: widthPx, height: heightPx },
                  floating: {
                    horizontalPosition: { relative: "page", offset: leftEmu },
                    verticalPosition: { relative: "page", offset: topEmu },
                    allowOverlap: true,
                    behindDocument: false,
                    lockAnchor: true,
                    layoutInCell: true,
                  },
                  altText: { name: "Extracted PDF image" },
                })],
              }));
            }
            embeddedImageBytes += encoded.data.byteLength;
            embeddedImagePixels += imagePixels;
          } catch {
            warnings.push(`Page ${pageNumber} contains an image that could not be embedded and was skipped.`);
          }
        }

        // Anchor page-relative images before flowing text. If image anchors are
        // appended after text, Word may place the anchor paragraph on an overflow
        // page, which moves the page logo onto a separate otherwise-empty page.
        pageChildren.unshift(...imageChildren);

        if (pageChildren.length > 0) {
          sections.push({
            properties: {
              page: {
                size: {
                  width: pdfPointsToDocxTwips(viewport.width),
                  height: pdfPointsToDocxTwips(viewport.height),
                },
                margin: pageMargins,
              },
              // Source text is page-anchored, so Word's flowing column engine is not used.
            },
            children: pageChildren,
          });
        }
      }

      if (sections.length === 0) throw new Error("No readable text was found in this PDF.");
      options.onProgress?.({
        phase: "generating",
        completed: 1,
        total: 1,
        message: "Building editable Word document",
      });

      const document = buildPdfWordDocument(file.name.replace(/\.pdf$/i, ""), sections);
      const blob = await Packer.toBlob(document);
      const outputName = file.name.replace(/\.pdf$/i, "") + ".docx";
      return {
        file: new File([blob], outputName, {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
        pages: pdf.numPages,
        ocrPages,
        warnings: [
          ...warnings,
          "This conversion reconstructs editable text and places supported embedded images at their extracted page coordinates. Cropped image atlases, complex tables, headers, footers, rotated or skewed images and exact typography may still need manual correction.",
        ],
      };
    } finally {
      try {
        if (ocrWorker) await ocrWorker.terminate();
      } finally {
        await pdf.destroy();
      }
    }
  }
}
