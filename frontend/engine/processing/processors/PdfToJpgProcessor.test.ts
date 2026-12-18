import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    openDocument: vi.fn(),
    getPageCount: vi.fn(),
    renderPage: vi.fn(),
    closeDocument: vi.fn(),
    encode: vi.fn(),
    zipSync: vi.fn(),
    pdfJsGetDocument: vi.fn(),
    pdfJsGetPage: vi.fn(),
    pdfJsDestroy: vi.fn(),
    pdfJsPageRender: vi.fn(),
    pdfJsPageCleanup: vi.fn(),
}));

vi.mock("@/engine/rendering/PdfiumPageRenderer", () => ({
    PdfiumPageRenderer: class {
        openDocument = mocks.openDocument;
        getPageCount = mocks.getPageCount;
        renderPage = mocks.renderPage;
        closeDocument = mocks.closeDocument;
    },
}));

vi.mock("@/engine/rendering/JpegEncoder", () => ({
    JpegEncoder: class {
        encode = mocks.encode;
    },
}));

vi.mock("fflate", () => ({
    zipSync: mocks.zipSync,
}));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
    getDocument: mocks.pdfJsGetDocument,
    GlobalWorkerOptions: { workerSrc: "" },
}));

import { PdfToJpgProcessor } from "./PdfToJpgProcessor";
import type { ProcessingContext } from "../ProcessingContext";

class TestPdfToJpgProcessor extends PdfToJpgProcessor {
    public runCore(context: ProcessingContext) {
        return this.processCore(context);
    }
}

function createContext(): ProcessingContext {
    const file = new File(["%PDF-1.7"], "source.pdf", {
        type: "application/pdf",
    });
    return {
        toolType: "pdf-to-jpg",
        maxFileSizeBytes: 15 * 1024 * 1024,
        files: [{
            id: "source",
            file,
            filename: file.name,
            extension: "pdf",
            size: file.size,
            pages: 2,
            status: "ready",
            encrypted: false,
            corrupted: false,
            password: "",
            showPassword: false,
            skipped: false,
        }],
    };
}

describe("PdfToJpgProcessor", () => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it("renders every page, encodes JPEGs, and packages them in a ZIP", async () => {
        mocks.openDocument.mockResolvedValue(undefined);
        mocks.getPageCount.mockReturnValue(2);
        mocks.renderPage.mockReturnValue({
            width: 1,
            height: 1,
            stride: 4,
            pixels: new Uint8Array([0, 0, 0, 255]),
        });
        mocks.encode.mockResolvedValue(new Blob(["jpeg"], {
            type: "image/jpeg",
        }));
        mocks.zipSync.mockReturnValue(new Uint8Array([80, 75, 3, 4]));

        const result = await new TestPdfToJpgProcessor().runCore(createContext());

        expect(result.success).toBe(true);
        expect(result.outputFile?.name).toBe("jpg_pages.zip");
        expect(result.outputFile?.type).toBe("application/zip");
        expect(mocks.renderPage).toHaveBeenNthCalledWith(1, 0, 150);
        expect(mocks.renderPage).toHaveBeenNthCalledWith(2, 1, 150);
        expect(mocks.encode).toHaveBeenCalledTimes(2);
        expect(Object.keys(mocks.zipSync.mock.calls[0][0])).toEqual([
            "page_1.jpg",
            "page_2.jpg",
        ]);
        expect(mocks.closeDocument).toHaveBeenCalledOnce();
    });

    it("falls back to PDF.js when PDFium cannot open the PDF", async () => {
        mocks.openDocument.mockRejectedValue(new Error(
            "Trailer Root object 1 0 does not exist in the PDF object tree."
        ));
        mocks.pdfJsGetPage.mockResolvedValue({
            getViewport: () => ({ width: 2, height: 1 }),
            render: mocks.pdfJsPageRender,
            cleanup: mocks.pdfJsPageCleanup,
        });
        mocks.pdfJsPageRender.mockReturnValue({ promise: Promise.resolve() });
        mocks.pdfJsGetDocument.mockReturnValue({
            promise: Promise.resolve({
                numPages: 1,
                getPage: mocks.pdfJsGetPage,
                destroy: mocks.pdfJsDestroy,
            }),
        });
        mocks.pdfJsDestroy.mockResolvedValue(undefined);
        mocks.encode.mockResolvedValue(new Blob(["jpeg"], {
            type: "image/jpeg",
        }));
        mocks.zipSync.mockReturnValue(new Uint8Array([80, 75, 3, 4]));

        const canvasContext = {
            getImageData: () => ({
                data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]),
            }),
        };
        vi.stubGlobal("document", {
            createElement: vi.fn(() => ({
                width: 0,
                height: 0,
                getContext: vi.fn(() => canvasContext),
            })),
        });

        const result = await new TestPdfToJpgProcessor().runCore(createContext());

        expect(result.success).toBe(true);
        expect(result.outputFile?.name).toBe("jpg_pages.zip");
        expect(mocks.pdfJsGetDocument).toHaveBeenCalledOnce();
        expect(mocks.pdfJsGetPage).toHaveBeenCalledWith(1);
        expect(mocks.pdfJsPageRender).toHaveBeenCalledOnce();
        expect(mocks.encode).toHaveBeenCalledWith(
            expect.objectContaining({
                width: 2,
                height: 1,
                stride: 8,
                pixels: new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255]),
            }),
            0.9,
            false
        );
        expect(mocks.pdfJsPageCleanup).toHaveBeenCalledOnce();
        expect(mocks.pdfJsDestroy).toHaveBeenCalledOnce();
        expect(mocks.closeDocument).toHaveBeenCalledOnce();
    });

    it("closes the renderer and returns a controlled error if rendering fails", async () => {
        mocks.openDocument.mockResolvedValue(undefined);
        mocks.getPageCount.mockReturnValue(1);
        mocks.renderPage.mockImplementation(() => {
            throw new Error("Page render failed.");
        });

        const result = await new TestPdfToJpgProcessor().runCore(createContext());

        expect(result).toEqual({
            success: false,
            error: "Page render failed.",
        });
        expect(mocks.closeDocument).toHaveBeenCalledOnce();
    });
});
