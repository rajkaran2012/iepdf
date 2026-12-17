import { describe, expect, it } from "vitest";

import type { ValidationContext } from "../../pipeline/validationContext";
import { IncrementalUpdateValidator } from "./incrementalUpdateValidator";
import { XrefDetector } from "../detectors/xrefDetector";
import { TrailerDetector } from "../detectors/trailerDetector";

/**
 * Build a compact linearized-PDF-shaped fixture.
 *
 * The first-page XRef table is at byte 116. Its trailer contains /Root and a
 * /Prev pointer to the later main XRef section. The final startxref points
 * back to the first-page XRef table, matching the layout that exposed the
 * lexical /Prev false positive in production.
 */
function createLinearizedPdfShape(includeRoot = true): File {
    const firstXrefOffset = 116;
    let previousOffset = 0;

    const prefix = "%PDF-1.4\n55 0 obj\n<< /Linearized 1 >>\nendobj\n".padEnd(
        firstXrefOffset - 1,
        " ",
    ) + "\n";

    let firstRevision = "";

    for (let attempt = 0; attempt < 5; attempt++) {
        const rootEntry = includeRoot ? " /Root 56 0 R" : "";
        firstRevision = [
            "xref",
            "55 2",
            "0000000009 00000 n",
            "0000000000 00000 f",
            "trailer",
            `<< /Size 57${rootEntry} /Prev ${previousOffset} >>`,
            "startxref",
            "0",
            "%%EOF",
            "",
        ].join("\n");

        const nextOffset = firstXrefOffset + firstRevision.length +
            "56 0 obj\n<< /Type /Catalog /Pages 57 0 R >>\nendobj\n".length;
        if (nextOffset === previousOffset) break;
        previousOffset = nextOffset;
    }

    const rootEntry = includeRoot ? " /Root 56 0 R" : "";
    firstRevision = [
        "xref",
        "55 2",
        "0000000009 00000 n",
        "0000000000 00000 f",
        "trailer",
        `<< /Size 57${rootEntry} /Prev ${previousOffset} >>`,
        "startxref",
        "0",
        "%%EOF",
        "",
    ].join("\n");

    const catalog = "56 0 obj\n<< /Type /Catalog /Pages 57 0 R >>\nendobj\n";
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
        [prefix, firstRevision, catalog, mainXref],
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
