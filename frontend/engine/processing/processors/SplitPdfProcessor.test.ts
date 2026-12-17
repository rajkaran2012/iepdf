import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    load: vi.fn(),
    create: vi.fn(),
    copyPages: vi.fn(),
    toFile: vi.fn(),
    watermarkPdfFile: vi.fn(),
}));

vi.mock("@/engine/loaders/BrowserPdfLoader", () => ({
    BrowserPdfLoader: class {
        load = mocks.load;
    },
}));

vi.mock("@/engine/pdf/BrowserPdfDocument", () => ({
    BrowserPdfDocument: class {
        static create = mocks.create;
        copyPages = mocks.copyPages;
        toFile = mocks.toFile;
        getPageCount = vi.fn(() => 2);
    },
}));

vi.mock("@/lib/pdfWatermark", () => ({
    watermarkPdfFile: mocks.watermarkPdfFile,
}));

import { SplitPdfProcessor } from "./SplitPdfProcessor";
import { BrowserPdfDocument } from "@/engine/pdf/BrowserPdfDocument";
import type { ProcessingContext } from "../ProcessingContext";

class TestSplitPdfProcessor extends SplitPdfProcessor {
    public runCore(context: ProcessingContext) {
        return this.processCore(context);
    }
}

function createContext(file = new File(["%PDF-1.7"], "source.pdf", {
    type: "application/pdf",
})): ProcessingContext {
    return {
        toolType: "split",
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

describe("SplitPdfProcessor", () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it("creates a ZIP containing one PDF for each source page", async () => {
        const sourceDocument = new BrowserPdfDocument();
        const outputDocument = new BrowserPdfDocument();
        mocks.load.mockResolvedValue({
            success: true,
            document: sourceDocument,
        });
        mocks.create.mockResolvedValue(outputDocument);
        mocks.copyPages.mockResolvedValue(undefined);
        mocks.toFile.mockImplementation(async (name: string) =>
            new File([name], name, { type: "application/pdf" }),
        );

        const result = await new TestSplitPdfProcessor().runCore(createContext());

        expect(result.success).toBe(true);
        expect(result.outputFile?.name).toBe("split_pages.zip");
        expect(result.outputFile?.type).toBe("application/zip");
        expect(mocks.create).toHaveBeenCalledTimes(2);
        expect(mocks.toFile).toHaveBeenNthCalledWith(1, "page_1.pdf");
        expect(mocks.toFile).toHaveBeenNthCalledWith(2, "page_2.pdf");
    });

    it("returns a controlled error when the PDF loader fails", async () => {
        mocks.load.mockResolvedValue({
            success: false,
            document: null,
            message: "Unable to load test PDF.",
        });

        const result = await new TestSplitPdfProcessor().runCore(createContext());

        expect(result).toEqual({
            success: false,
            error: "Unable to load test PDF.",
        });
        expect(mocks.create).not.toHaveBeenCalled();
    });
});
