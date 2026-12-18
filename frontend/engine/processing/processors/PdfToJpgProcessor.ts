import { zipSync } from "fflate";
import type { PDFDocumentProxy } from "pdfjs-dist";

import { PdfiumPageRenderer } from "@/engine/rendering/PdfiumPageRenderer";
import { JpegEncoder } from "@/engine/rendering/JpegEncoder";

import { BasePdfProcessor } from "./BasePdfProcessor";

import type { ProcessingContext } from "../ProcessingContext";
import type { ProcessingResult } from "../results/ProcessingResult";

export class PdfToJpgProcessor extends BasePdfProcessor {
    private readonly renderer = new PdfiumPageRenderer();
    private readonly encoder: JpegEncoder;
    public constructor(private readonly watermark = false) {
        super();
        this.encoder = new JpegEncoder(watermark);
    }

    protected override async processCore(
        context: ProcessingContext
    ): Promise<ProcessingResult> {
        const workspaceFile =
            context.files.find(
                file =>
                    !file.skipped &&
                    file.status !== "corrupted"
            );

        if (!workspaceFile) {
            return {
                success: false,
                error:
                    "No valid PDF file available for conversion."
            };
        }

        let pdfJsDocument: PDFDocumentProxy | null = null;

        try {
            let pageCount: number;
            let usePdfJsFallback = false;

            try {
                await this.renderer.openDocument(workspaceFile.file);
                pageCount = this.renderer.getPageCount();
            } catch {
                // PDFium can reject valid PDFs with uncommon trailer/xref layouts.
                // PDF.js is already used by the upload analyzer, so use it as a
                // compatibility fallback rather than failing the conversion.
                const { getDocument, GlobalWorkerOptions } =
                    await import("pdfjs-dist/legacy/build/pdf.mjs");

                // Bundle the matching worker from the installed pdfjs-dist
                // package so conversion does not depend on an external CDN.
                GlobalWorkerOptions.workerSrc = new URL(
                    "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
                    import.meta.url
                ).toString();

                const loadingTask = getDocument({
                    data: new Uint8Array(await workspaceFile.file.arrayBuffer()),
                });
                pdfJsDocument = await loadingTask.promise;
                pageCount = pdfJsDocument.numPages;
                usePdfJsFallback = true;
            }

            if (pageCount <= 0) {
                return {
                    success: false,
                    error:
                        "The PDF contains no pages."
                };
            }

            const zipEntries:
                Record<string, Uint8Array> = {};

            for (
                let index = 0;
                index < pageCount;
                index++
            ) {
                let renderedPage;

                if (usePdfJsFallback && pdfJsDocument) {
                    const page = await pdfJsDocument.getPage(index + 1);
                    const viewport = page.getViewport({ scale: 150 / 72 });
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.ceil(viewport.width);
                    canvas.height = Math.ceil(viewport.height);
                    const canvasContext = canvas.getContext("2d", { alpha: false });

                    if (!canvasContext) {
                        throw new Error("Unable to create a canvas for PDF rendering.");
                    }

                    await page.render({ canvas, canvasContext, viewport }).promise;
                    const rgba = canvasContext.getImageData(0, 0, canvas.width, canvas.height).data;
                    const bgra = new Uint8Array(rgba.length);

                    for (let pixel = 0; pixel < rgba.length; pixel += 4) {
                        bgra[pixel] = rgba[pixel + 2];
                        bgra[pixel + 1] = rgba[pixel + 1];
                        bgra[pixel + 2] = rgba[pixel];
                        bgra[pixel + 3] = 255;
                    }

                    renderedPage = {
                        width: canvas.width,
                        height: canvas.height,
                        stride: canvas.width * 4,
                        pixels: bgra,
                    };
                    page.cleanup();
                } else {
                    renderedPage = this.renderer.renderPage(index, 150);
                }

                const jpegBlob =
                    await this.encoder.encode(
                        renderedPage,
                        0.9,
                        this.watermark
                    );

                const jpegBytes =
                    new Uint8Array(
                        await jpegBlob.arrayBuffer()
                    );

                zipEntries[
                    `page_${index + 1}.jpg`
                ] = jpegBytes;
            }

            const zipBytes =
                zipSync(zipEntries, {
                    level: 6
                });

            const zipBlob =
                new Blob(
                    [zipBytes],
                    {
                        type:
                            "application/zip"
                    }
                );

            const outputFile =
                new File(
                    [zipBlob],
                    "jpg_pages.zip",
                    {
                        type:
                            "application/zip"
                    }
                );

            return {
                success: true,
                outputFile
            };
        } catch (error: unknown) {
            const message =
                error instanceof Error
                    ? error.message
                    : "Unable to convert the PDF to JPG.";

            return {
                success: false,
                error: message
            };
        } finally {
            this.renderer.closeDocument();
            if (pdfJsDocument) {
                await pdfJsDocument.destroy();
            }
        }
    }
}
