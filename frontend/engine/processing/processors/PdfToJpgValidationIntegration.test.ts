import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    validate: vi.fn(),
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

vi.mock("@/engine/validation/gateway/ValidationGateway", () => ({
    validationGateway: { validate: mocks.validate },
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

vi.mock("fflate", () => ({ zipSync: mocks.zipSync }));

vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
    getDocument: mocks.pdfJsGetDocument,
    GlobalWorkerOptions: { workerSrc: "" },
}));

import { PdfToJpgProcessor } from "./PdfToJpgProcessor";
import { ValidationErrorCode } from "@/engine/validation/pipeline/validationTypes";
import type { ProcessingContext } from "../ProcessingContext";

function createContext(): ProcessingContext {
    const file = new File(["%PDF-1.7"], "compressed-object-stream.pdf", {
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
            pages: 1,
            status: "ready",
            encrypted: false,
            corrupted: false,
            password: "",
            showPassword: false,
            skipped: false,
        }],
    };
}

describe("PDF-to-JPG validation and parser integration", () => {
    afterEach(() => {
        vi.clearAllMocks();
        vi.unstubAllGlobals();
    });

    it("allows PDFium/PDF.js to validate a PDF when the only deep-validation failure is the compressed-object-stream false positive", async () => {
        mocks.validate.mockResolvedValue({
            passed: false,
            correlationId: "test-correlation",
            results: [{
                passed: false,
                errorCode: ValidationErrorCode.INVALID_OBJECT_TREE,
                message: "Trailer Root object 1 0 does not exist in the PDF object tree.",
            }],
        });

        mocks.openDocument.mockRejectedValue(new Error(
            "Trailer Root object 1 0 does not exist in the PDF object tree."
        ));
        mocks.pdfJsGetPage.mockResolvedValue({
            getViewport: () => ({ width: 1, height: 1 }),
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
        mocks.encode.mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
        mocks.zipSync.mockReturnValue(new Uint8Array([80, 75, 3, 4]));

        const canvasContext = {
            getImageData: () => ({
                data: new Uint8ClampedArray([255, 0, 0, 255]),
            }),
        };
        vi.stubGlobal("document", {
            createElement: vi.fn(() => ({
                width: 0,
                height: 0,
                getContext: vi.fn(() => canvasContext),
            })),
        });

        const result = await new PdfToJpgProcessor().process(createContext());

        expect(mocks.validate).toHaveBeenCalledOnce();
        expect(mocks.validate).toHaveBeenCalledWith(
            expect.any(Array),
            expect.any(File),
            "pdf-to-jpg",
            15 * 1024 * 1024,
            undefined
        );
        expect(mocks.pdfJsGetDocument).toHaveBeenCalledOnce();
        expect(result.success).toBe(true);
        expect(result.outputFile?.name).toBe("jpg_pages.zip");
        expect(mocks.pdfJsDestroy).toHaveBeenCalledOnce();
        expect(mocks.closeDocument).toHaveBeenCalledOnce();
    });
});
