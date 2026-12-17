import { describe, expect, it } from "vitest";

import type { ValidationContext } from "../../pipeline/validationContext";
import { IncrementalUpdateValidator } from "./incrementalUpdateValidator";

function createLinearizedPdfShape(): File {
    const source = [
        "%PDF-1.4",
        "trailer << /Prev 606982 >>",
        "startxref",
        "0",
        "%%EOF",
        "trailer << /Size 55 >>",
        "startxref",
        "116",
        "%%EOF",
    ].join("\n");

    return new File(
        [source],
        "linearized-pdf-regression.pdf",
        { type: "application/pdf" }
    );
}

describe("IncrementalUpdateValidator", () => {
    it("does not reject a linearized-PDF /Prev layout based only on lexical scanning", async () => {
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
