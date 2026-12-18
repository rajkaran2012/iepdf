import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    validate: vi.fn(),
    openDocument: vi.fn(),
    getPageCount: vi.fn(),
    renderPage: vi.fn(),
    closeDocument: vi.fn(),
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

import { PdfToJpgProcessor } from "./PdfToJpgProcessor";
import { ValidationErrorCode } from "@/engine/validation/pipeline/validationTypes";
import type { ProcessingContext } from "../ProcessingContext";

function createContext(): ProcessingContext {
    const file = new File(["%PDF-1.7"], "invalid-object-tree.pdf", {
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

describe("PDF-to-JPG validation boundary", () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it("fails closed when the canonical gateway rejects the object tree", async () => {
        mocks.validate.mockResolvedValue({
            passed: false,
            correlationId: "test-correlation",
            results: [{
                passed: false,
                errorCode: ValidationErrorCode.INVALID_OBJECT_TREE,
                message: "PDF parser could not resolve the document object tree.",
            }],
        });

        const result = await new PdfToJpgProcessor().process(createContext());

        expect(mocks.validate).toHaveBeenCalledOnce();
        expect(result.success).toBe(false);
        expect(result.error).toContain("PDF parser could not resolve");
        expect(mocks.openDocument).not.toHaveBeenCalled();
        expect(mocks.renderPage).not.toHaveBeenCalled();
    });
});
