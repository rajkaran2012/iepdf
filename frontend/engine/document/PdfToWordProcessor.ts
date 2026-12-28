import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from "docx";
import { detectSimpleTextTable } from "./PdfTableLayout";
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

type TextItem = {
  str?: string;
  transform?: number[];
  fontName?: string;
  width?: number;
};

type OcrWorker = {
  recognize(image: HTMLCanvasElement): Promise<{ data: { text: string; words?: OcrWordBox[] } }>;
  terminate(): Promise<unknown>;
};

export function pdfPointsToDocxTwips(points: number) {
  if (!Number.isFinite(points) || points <= 0) return 12240;
  return Math.max(1440, Math.min(31680, Math.round(points * 20)));
}

export function groupTextIntoLines(items: TextItem[]) {
  const lines = new Map<number, TextItem[]>();
  for (const item of items) {
    if (!item.str?.trim() || !item.transform) continue;
    const y = Math.round(item.transform[5] / 2) * 2;
    const line = lines.get(y) ?? [];
    line.push(item);
    lines.set(y, line);
  }
  return [...lines.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, line]) => line.sort((a, b) => (a.transform?.[4] ?? 0) - (b.transform?.[4] ?? 0)));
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
  // Include every positioned fragment, not just the first fragment on each
  // baseline. Two-column PDFs commonly place left and right text on the same
  // baseline, so a line-level first-item scan hides the right-column starts.
  const starts = lines
    .flatMap((line) => line
      .filter((item) => Boolean(item.str?.trim()))
      .map((item) => item.transform?.[4]))
    .filter((x): x is number => typeof x === "number" && Number.isFinite(x))
    .sort((a, b) => a - b);
  if (starts.length < 4) return null;

  const minimumGutter = Math.max(48, pageWidth * 0.12);
  let bestGap = 0;
  let bestIndex = -1;
  for (let index = 1; index < starts.length; index += 1) {
    const gap = starts[index] - starts[index - 1];
    if (gap > bestGap) {
      bestGap = gap;
      bestIndex = index;
    }
  }
  if (bestIndex < 0 || bestGap < minimumGutter) return null;
  const splitX = (starts[bestIndex - 1] + starts[bestIndex]) / 2;
  const leftLineCount = lines.filter((line) =>
    line.some((item) => (item.transform?.[4] ?? Number.POSITIVE_INFINITY) < splitX),
  ).length;
  const rightLineCount = lines.filter((line) =>
    line.some((item) => (item.transform?.[4] ?? Number.NEGATIVE_INFINITY) >= splitX),
  ).length;
  if (leftLineCount < 2 || rightLineCount < 2) return null;
  return { columnCount: 2 as const, splitX };
}

export function shouldUseOcrForPage(items: TextItem[], hasImageContent: boolean) {
  const textLength = items.reduce((total, item) => total + (item.str?.trim().length ?? 0), 0);
  // A page with a large scanned image and only a few selectable characters is
  // usually a mixed scan; OCR the rendered page to avoid silently losing it.
  return textLength === 0 || (hasImageContent && textLength < 80);
}

export function needsSpaceBetweenTextItems(previous: TextItem, current: TextItem) {
  const previousEnd = (previous.transform?.[4] ?? 0) + (previous.width ?? 0);
  const nextStart = current.transform?.[4] ?? previousEnd;
  const fontSize = Math.abs(current.transform?.[3] ?? 11);
  const value = current.str ?? "";
  return nextStart - previousEnd > Math.max(1, fontSize * 0.15) && !",.;:!?%)]}".includes(value[0] ?? "");
}

function makeParagraph(line: TextItem[], pageIndex: number, lineIndex: number) {
  const text = line.reduce((result, item, index) => {
    const value = item.str ?? "";
    if (!value) return result;
    if (index === 0 || !result) return value;
    return result + (needsSpaceBetweenTextItems(line[index - 1], item) ? " " : "") + value;
  }, "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  const sizes = line.map((item) => Math.abs(item.transform?.[3] ?? 11)).filter(Number.isFinite);
  const fontSize = sizes.length ? Math.max(...sizes) : 11;
  const heading = fontSize >= 18 ? HeadingLevel.HEADING_1 : fontSize >= 14 ? HeadingLevel.HEADING_2 : undefined;
  const visibleItems = line.filter((item) => Boolean(item.str));
  const children = visibleItems.flatMap((item, index) => {
    const itemSize = Math.abs(item.transform?.[3] ?? fontSize);
    const runs: TextRun[] = [];
    if (index > 0 && needsSpaceBetweenTextItems(visibleItems[index - 1], item)) {
      runs.push(new TextRun({ text: " " }));
    }
    runs.push(new TextRun({
      text: item.str ?? "",
      bold: /bold|black|demi/i.test(item.fontName ?? ""),
      italics: /italic|oblique/i.test(item.fontName ?? ""),
      size: Math.max(18, Math.min(48, Math.round(itemSize * 2))),
    }));
    return runs;
  });
  const firstX = line[0]?.transform?.[4] ?? 36;
  return new Paragraph({
    heading,
    indent: { left: Math.max(0, Math.round(firstX * 20) - 720) },
    spacing: { after: 100 },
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
  children: (Paragraph | Table)[];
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
        const pageChildren: (Paragraph | Table)[] = [];
        options.onProgress?.({
          phase: "reading",
          completed: pageNumber - 1,
          total: pdf.numPages,
          message: `Reading page ${pageNumber} of ${pdf.numPages}`,
        });

        const content = await page.getTextContent();
        const items = content.items as TextItem[];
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
        const imageOperators = new Set(
          Object.values(imageOperatorValues).filter(
            (operator): operator is number => typeof operator === "number",
          ),
        );
        const hasImageContent = operatorList.fnArray.some((operator) => imageOperators.has(operator));
        const imageCaches = page as unknown as {
          objs: { get(id: string, callback?: (value: unknown) => void, errorCallback?: (error: unknown) => void): unknown };
          commonObjs: { get(id: string, callback?: (value: unknown) => void, errorCallback?: (error: unknown) => void): unknown };
        };
        const imageResources = await extractPageImageResources(
          operatorList,
          { objs: imageCaches.objs, commonObjs: imageCaches.commonObjs },
          imageOperatorValues,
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
                line.map((item) => item.str ?? "").join("").replace(/\\s+/g, "").toLocaleLowerCase(),
              ),
            );
            ocrLines = recognized
              .filter((line) => {
                const comparable = line.text.replace(/\\s+/g, "").toLocaleLowerCase();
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

        const positionedFragments = pageLines.flatMap((line) =>
          line
            .filter((item) => Boolean(item.str?.trim()) && Number.isFinite(item.transform?.[4]) && Number.isFinite(item.transform?.[5]))
            .map((item) => ({
              text: item.str ?? "",
              x: item.transform?.[4] ?? 0,
              y: item.transform?.[5] ?? 0,
              width: Math.max(0, item.width ?? 0),
            })),
        );
        // Two-column prose has repeated x positions too, but must remain column flow.
        const detectedTable = columnLayout ? null : detectSimpleTextTable(positionedFragments, viewport.width);
        let tableInserted = false;
        const tableCellTexts = new Set(
          detectedTable?.rows.flat().map((cell) => cell.replace(/\\s+/g, "").toLocaleLowerCase()).filter(Boolean) ?? [],
        );

        orderedLines.forEach((line, index) => {
          const fragments = line.map((item) => (item.str ?? "").trim()).filter(Boolean);
          const lineIsTableContent = Boolean(detectedTable) &&
            fragments.length > 0 &&
            fragments.every((fragment) => {
              const normalized = fragment.replace(/\\s+/g, "").toLocaleLowerCase();
              return [...tableCellTexts].some((cell) => cell === normalized || cell.includes(normalized) || normalized.includes(cell));
            });

          if (lineIsTableContent && detectedTable) {
            if (!tableInserted) {
              const rows = detectedTable.rows.map((row) =>
                new TableRow({
                  children: row.map((cell) =>
                    new TableCell({
                      children: [new Paragraph({ children: [new TextRun({ text: cell })] })],
                    }),
                  ),
                }),
              );
              pageChildren.push(new Table({
                width: { size: 100, type: WidthType.PERCENTAGE },
                rows,
              }));
              tableInserted = true;
            }
            return;
          }

          const paragraph = makeParagraph(line, 0, index);
          if (paragraph) pageChildren.push(paragraph);
        });

        for (const resource of imageResources) {
          // Optimized atlases and repeated-image groups need crop/placement reconstruction.
          // Do not embed an entire atlas as though it were one visible page image.
          if (resource.source === "inline-group" || resource.source === "repeat") {
            warnings.push(`Page ${pageNumber} contains grouped or repeated images whose exact placement could not yet be reconstructed.`);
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
            const maxWidth = 624;
            const maxHeight = 864;
            const scale = Math.min(1, maxWidth / encoded.width, maxHeight / encoded.height);
            pageChildren.push(new Paragraph({
              spacing: { before: 120, after: 120 },
              children: [new ImageRun({
                data: encoded.data,
                type: "png",
                transformation: {
                  width: Math.max(1, Math.round(encoded.width * scale)),
                  height: Math.max(1, Math.round(encoded.height * scale)),
                },
                altText: { name: "Extracted PDF image" },
              })],
            }));
            embeddedImageBytes += encoded.data.byteLength;
            embeddedImagePixels += imagePixels;
          } catch {
            warnings.push(`Page ${pageNumber} contains an image that could not be embedded and was skipped.`);
          }
        }

        if (pageChildren.length > 0) {
          sections.push({
            properties: {
              page: {
                size: {
                  width: pdfPointsToDocxTwips(viewport.width),
                  height: pdfPointsToDocxTwips(viewport.height),
                },
                margin: { top: 720, right: 720, bottom: 720, left: 720 },
              },
              ...(columnLayout ? { column: { count: 2, space: 720 } } : {}),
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
          "This conversion reconstructs editable text, basic headings, conservatively detected simple tables, detected two-column text flow and supported embedded images. Images are currently placed after page text; complex tables, headers, footers and exact page positioning may need manual correction.",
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
