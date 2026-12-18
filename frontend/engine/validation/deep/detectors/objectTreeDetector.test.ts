import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { ObjectTreeDetector } from "./objectTreeDetector";

async function createCompressedPdf(): Promise<File> {
    const document = await PDFDocument.create();
    const page = document.addPage([300, 400]);
    page.drawText("Compressed object stream regression");
    const bytes = await document.save({ useObjectStreams: true });
    return new File([new Uint8Array(bytes)], "compressed-object-stream.pdf", {
        type: "application/pdf"
    });
}

describe("ObjectTreeDetector", () => {
    it("accepts a valid PDF whose Catalog is stored in an object stream", async () => {
        const file = await createCompressedPdf();
        const result = await new ObjectTreeDetector().detect(file);

        expect(result.validObjectTree).toBe(true);
        expect(result.rootObjectNumber).toBeGreaterThan(0);
        expect(result.rootGenerationNumber).toBe(0);
    });

    it("rejects a PDF with a broken trailer Root reference", async () => {
        const file = await createCompressedPdf();
        const source = new Uint8Array(await file.arrayBuffer());
        const text = new TextDecoder("latin1").decode(source);
        const rootReference = text.match(/\/Root\s+(\d+)\s+(\d+)\s+R/);

        expect(rootReference).not.toBeNull();

        const replacement = "/Root 999999 0 R";
        const changed = text.replace(rootReference![0], replacement);
        expect(changed).not.toBe(text);

        const malformed = new File(
            [new TextEncoder().encode(changed)],
            "broken-root.pdf",
            { type: "application/pdf" }
        );

        const result = await new ObjectTreeDetector().detect(malformed);
        expect(result.validObjectTree).toBe(false);
    });
});
