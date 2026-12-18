/**
 * =============================================================================
 * iePDF Validation Engine
 * =============================================================================
 *
 * File       : objectTreeDetector.ts
 * Module     : Deep Validation
 * Layer      : Deep Validation Detector
 *
 * Validates the PDF object tree using PDF.js after checking the XRef and
 * trailer structures. A text scan cannot see objects compressed inside
 * /ObjStm containers, so it must not be used to decide whether /Root exists.
 * =============================================================================
 */

import { XrefDetector } from "./xrefDetector";
import { TrailerDetector } from "./trailerDetector";
import { PdfDocumentService } from "../../services/PdfDocumentService";

import type { IXrefDetector } from "../interfaces/IXrefDetector";
import type { IObjectTreeDetector } from "../interfaces/IObjectTreeDetector";
import type { ObjectTreeDetectionResult } from "../models/ObjectTreeDetectionResult";
import type { IPdfDocumentService } from "../../services/IPdfDocumentService";

export class ObjectTreeDetector implements IObjectTreeDetector {
    private readonly xrefDetector: IXrefDetector;
    private readonly trailerDetector: TrailerDetector;
    private readonly pdfDocumentService: IPdfDocumentService;

    public constructor(
        xrefDetector: IXrefDetector = new XrefDetector(),
        trailerDetector: TrailerDetector = new TrailerDetector(xrefDetector),
        pdfDocumentService: IPdfDocumentService = new PdfDocumentService()
    ) {
        this.xrefDetector = xrefDetector;
        this.trailerDetector = trailerDetector;
        this.pdfDocumentService = pdfDocumentService;
    }

    public async detect(file: File): Promise<ObjectTreeDetectionResult> {
        const xrefResult = await this.xrefDetector.detect(file);
        if (!xrefResult.validXref) {
            return {
                validObjectTree: false,
                reason: xrefResult.reason ??
                    "Cannot validate object tree because XRef validation failed."
            };
        }

        const trailerResult = await this.trailerDetector.detect(file);
        if (!trailerResult.validTrailer) {
            return {
                validObjectTree: false,
                reason: trailerResult.reason ??
                    "Cannot validate object tree because trailer validation failed."
            };
        }

        if (
            trailerResult.rootObjectNumber === undefined ||
            trailerResult.rootGenerationNumber === undefined
        ) {
            return {
                validObjectTree: false,
                reason: "Trailer Root reference is unavailable."
            };
        }

        try {
            await this.pdfDocumentService.open(file);

            if (await this.pdfDocumentService.isEncrypted()) {
                return {
                    validObjectTree: false,
                    rootObjectNumber: trailerResult.rootObjectNumber,
                    rootGenerationNumber: trailerResult.rootGenerationNumber,
                    reason: "Encrypted PDF cannot be validated without its password."
                };
            }

            const pageCount = await this.pdfDocumentService.getPageCount();
            if (!Number.isSafeInteger(pageCount) || pageCount <= 0) {
                return {
                    validObjectTree: false,
                    rootObjectNumber: trailerResult.rootObjectNumber,
                    rootGenerationNumber: trailerResult.rootGenerationNumber,
                    reason: "PDF Catalog does not resolve to a document with valid pages."
                };
            }

            // Resolving a page forces PDF.js to traverse the parsed Catalog tree.
            await this.pdfDocumentService.getDocument().getPage(1);

            return {
                validObjectTree: true,
                rootObjectNumber: trailerResult.rootObjectNumber,
                rootGenerationNumber: trailerResult.rootGenerationNumber
            };
        } catch (error: unknown) {
            return {
                validObjectTree: false,
                rootObjectNumber: trailerResult.rootObjectNumber,
                rootGenerationNumber: trailerResult.rootGenerationNumber,
                reason: error instanceof Error
                    ? `PDF parser could not resolve the document object tree: ${error.message}`
                    : "PDF parser could not resolve the document object tree."
            };
        } finally {
            await this.pdfDocumentService.close();
        }
    }
}
