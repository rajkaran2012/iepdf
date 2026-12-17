import { describe, expect, it } from "vitest";

import type { ValidationContext } from "../../pipeline/validationContext";
import { IncrementalUpdateValidator } from "./incrementalUpdateValidator";
import { XrefDetector } from "../detectors/xrefDetector";
import { TrailerDetector } from "../detectors/trailerDetector";

/**
 * A compact linearized-PDF fixture: the first-page XRef table is at byte 116,
 * its trailer carries /Root and /Prev, and the later main XRef section is
 * referenced by /Prev. The final startxref points to the first-page XRef.
 */
function createLinearizedPdfShape(includeRoot = true): File {
    const firstXrefOffset = 116;
    const object55 = "%PDF-1.4\n55 0 obj\n<< /Linearized 1 >>\nendobj\n";
    const catalog = "56 0 obj\n<< /Type /Catalog /Pages 57 0 R >>\nendobj\n";
    const prefixRaw = object55 + catalog;
    const prefix = prefixRaw.padEnd(firstXrefOffset - 1, " ") + "\n";
    const object55Offset = prefixRaw.indexOf("55 0 obj");
    const catalogOffset = prefixRaw.indexOf("56 0 obj");

    let previousOffset = 0;
    let firstRevision = "";

    for (let attempt = 0; attempt < 5; attempt++) {
        const rootEntry = includeRoot ? " /Root 56 0 R" : "";
        firstRevision = [
            "xref",
            "55 2",
            `${String(object55Offset).padStart(10, "0")} 00000 n`,
            `${String(catalogOffset).padStart(10, "0")} 00000 n`,
            "trailer",
            `<< /Size 57${rootEntry} /Prev ${previousOffset} >>`,
            "startxref",
            "0",
            "%%EOF",
            "",
        ].join("\n");

        const nextOffset = firstXrefOffset + firstRevision.length;
        if (nextOffset === previousOffset) break;
        previousOffset = nextOffset;
    }

    const rootEntry = includeRoot ? " /Root 56 0 R" : "";
    firstRevision = [
        "xref",
        "55 2",
        `${String(object55Offset).padStart(10, "0")} 00000 n`,
        `${String(catalogOffset).padStart(10, "0")} 00000 n`,
        "trailer",
        `<< /Size 57${rootEntry} /Prev ${previousOffset} >>`,
        "startxref",
        "0",
        "%%EOF",
        "",
    ].join("\n");

    const mainXref = [
        "xref",
        "0 1",
        "0000000000 65535 f",
        "trailer",
        "<< /Size 57 >>",
        "startxref",
        String(firstXrefOffset),
        "%%EOF",
        "",
    ].join("\n");

    return new File(
        [prefix, firstRevision, mainXref],
        "linearized-pdf-regression.pdf",
        { type: "application/pdf" },
    );
}

describe("linearized PDF validation regression", () => {
    it("accepts the first-page XRef table and its effective trailer", async () => {
        const file = createLinearizedPdfShape();

        const xref = await new XrefDetector().detect(file);
        const trailer = await new TrailerDetector().detect(file);

        expect(xref.validXref).toBe(true);
        expect(xref.xrefOffset).toBe(116);
        expect(trailer.validTrailer).toBe(true);
        expect(trailer.rootObjectNumber).toBe(56);
        expect(trailer.rootGenerationNumber).toBe(0);
    });

    it("still rejects a trailer with no effective /Root reference", async () => {
        const file = createLinearizedPdfShape(false);
        const trailer = await new TrailerDetector().detect(file);

        expect(trailer.validTrailer).toBe(false);
        expect(trailer.reason).toContain("/Root");
    });

    it("does not reject a valid /Prev layout based only on lexical scanning", async () => {
        const file = createLinearizedPdfShape();
        const context = {
            file,
            cancelled: false,
        } as ValidationContext;

        const result = await new IncrementalUpdateValidator().validate(context);

        expect(result.passed).toBe(true);
        expect(result.message).toContain("lexical detector");
    });
});
