import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    openDocument: vi.fn(),
    getPageCount: vi.fn(),
    renderPage: vi.fn(),
    closeDocument: vi.fn(),
    encode: vi.fn(),
    zipSync: vi.fn(),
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
    afterEach(() => vi.clearAllMocks());

    it("renders every page, encodes JPEGs, and packages them in a ZIP", async () => {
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

    it("closes the renderer and returns a controlled error if rendering fails", async () => {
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
