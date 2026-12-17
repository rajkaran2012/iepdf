/**
 * =============================================================================
 * iePDF Validation Engine
 * =============================================================================
 *
 * File       : incrementalUpdateValidator.ts
 * Module     : Deep Validation
 * Layer      : Deep Validation Gate
 *
 * Incremental revision discovery is currently a lexical heuristic, not a
 * complete PDF grammar parser. In particular, scanning decoded file bytes for
 * startxref and trailer tokens can mistake token-like bytes inside compressed
 * streams for structural syntax. Therefore this detector is advisory only:
 * it must never reject a document. Structural acceptance remains the
 * responsibility of the independent XRef/trailer validators and the actual
 * PDF processing parser.
 * =============================================================================
 */

import {
    BaseValidator
} from "../../common/baseValidator";

import type {
    ValidationContext
} from "../../pipeline/validationContext";

import type {
    ValidationResult
} from "../../pipeline/validationResult";

import {
    ValidationGate,
    ValidationRule
} from "../../pipeline/validationTypes";

import {
    IncrementalUpdateDetector
} from "../detectors/incrementalUpdateDetector";

export class IncrementalUpdateValidator
    extends BaseValidator {

    public override readonly name =
        "IncrementalUpdateValidator";

    public override readonly description =
        "Provides advisory incremental-update diagnostics without rejecting PDFs based on byte-pattern heuristics.";

    public override readonly gate =
        ValidationGate.DEEP;

    public override readonly rule =
        ValidationRule.INCREMENTAL_UPDATE;

    protected override readonly priority =
        280;

    private readonly incrementalUpdateDetector =
        new IncrementalUpdateDetector();

    protected override async execute(
        context: ValidationContext,
        startedAt: Date,
        timer: number
    ): Promise<ValidationResult> {

        const result =
            await this.incrementalUpdateDetector.detect(
                context.file
            );

        if (!result.validIncrementalUpdate) {
            return this.createSuccessResult(
                startedAt,
                timer,
                "Incremental-update chain could not be conclusively classified by the lexical detector; structural validity is determined by the independent PDF parser and XRef checks. " +
                (result.reason ?? "")
            );
        }

        return this.createSuccessResult(
            startedAt,
            timer,
            `Incremental-update scan completed (${result.revisionCount ?? 0} detected revisions, ${result.previousRevisionCount ?? 0} detected /Prev links).`
        );

    }

}
