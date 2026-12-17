import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { JpgToPdfProcessor } from "./JpgToPdfProcessor";
import type { ProcessingContext } from "../ProcessingContext";

class TestJpgToPdfProcessor extends JpgToPdfProcessor {
    public runCore(context: ProcessingContext) {
        return this.processCore(context);
    }
}

function workspaceFile(file: File) {
    return {
        id: file.name,
        file,
        filename: file.name,
        extension: file.name.split(".").pop() ?? "",
        size: file.size,
        pages: 0,
        status: "ready" as const,
        encrypted: false,
        corrupted: false,
        password: "",
        showPassword: false,
        skipped: false,
    };
}

function createContext(files: File[]): ProcessingContext {
    return {
        toolType: "jpg-to-pdf",
        maxFileSizeBytes: 15 * 1024 * 1024,
        files: files.map(workspaceFile),
    };
}

describe("JpgToPdfProcessor", () => {
    it("embeds supported images into separate A4 pages and returns a readable PDF", async () => {
        const pngBytes = Uint8Array.from(atob(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="
        ), char => char.charCodeAt(0));
        const png = new File([pngBytes], "pixel.png", {
            type: "image/png",
        });

        const result = await new TestJpgToPdfProcessor().runCore(
            createContext([png])
        );

        expect(result.success).toBe(true);
        expect(result.outputFile?.name).toBe("converted.pdf");
        expect(result.outputFile?.type).toBe("application/pdf");

        const bytes = await result.outputFile!.arrayBuffer();
        const parsed = await PDFDocument.load(bytes);
        expect(parsed.getPageCount()).toBe(1);
        expect(new TextDecoder().decode(bytes)).toContain("/Subtype /Image");
    });

    it("rejects unsupported image formats with a controlled error", async () => {
        const gif = new File(["GIF89a"], "image.gif", {
            type: "image/gif",
        });

        const result = await new TestJpgToPdfProcessor().runCore(
            createContext([gif])
        );

        expect(result.success).toBe(false);
        expect(result.error).toContain("not a supported JPG or PNG image");
    });

    it("returns a clear failure when no eligible images are supplied", async () => {
        const gif = new File(["GIF89a"], "skipped.gif", {
            type: "image/gif",
        });
        const skipped = {
            ...workspaceFile(gif),
            skipped: true,
        };

        const result = await new TestJpgToPdfProcessor().runCore({
            ...createContext([]),
            files: [skipped],
        });

        expect(result).toEqual({
            success: false,
            error: "No valid image files available for conversion.",
        });
    });
});
