import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getToolAccessToken: vi.fn(),
    fetch: vi.fn(),
    createPdfiumDirectEngine: vi.fn(),
}));

vi.mock("@/lib/toolAccessToken", () => ({
    getToolAccessToken: mocks.getToolAccessToken,
}));

vi.mock("@/lib/api", () => ({
    API_URL: "https://api.example.test",
}));

vi.mock("@embedpdf/engines", () => ({
    createPdfiumDirectEngine: mocks.createPdfiumDirectEngine,
}));

import { CompressPdfProcessor } from "./CompressPdfProcessor";
import { BrowserMergeProcessor } from "./BrowserMergeProcessor";
import type { ProcessingContext } from "../ProcessingContext";

class TestCompressPdfProcessor extends CompressPdfProcessor {
    public runCore(context: ProcessingContext) {
        return this.processCore(context);
    }
}

class TestBrowserMergeProcessor extends BrowserMergeProcessor {
    public runCore(context: ProcessingContext) {
        return this.processCore(context);
    }
}

function workspaceFile(name: string): File {
    return new File(["%PDF-1.7 test"], name, {
        type: "application/pdf",
    });
}

function context(
    toolType: ProcessingContext["toolType"],
    files: File[],
): ProcessingContext {
    return {
        toolType,
        maxFileSizeBytes: 15 * 1024 * 1024,
        maxFiles: 5,
        files: files.map((file, index) => ({
            id: String(index),
            file,
            filename: file.name,
            extension: "pdf",
            size: file.size,
            pages: 1,
            status: "ready" as const,
            encrypted: false,
            corrupted: false,
            password: "",
            showPassword: false,
            skipped: false,
        })),
    };
}

describe("server-backed processor authentication", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it.each([
        ["signed-in account", "signed-in-account-token"],
        ["anonymous session", "anonymous-session-token"],
    ])("sends the %s bearer token with compression", async (_kind, token) => {
        mocks.getToolAccessToken.mockResolvedValue(token);
        const responseFile = new File(["%PDF-1.7 compressed"], "compressed.pdf", {
            type: "application/pdf",
        });
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(responseFile, {
                status: 200,
                headers: { "Content-Type": "application/pdf" },
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const result = await new TestCompressPdfProcessor().runCore(
            context("compress", [workspaceFile("input.pdf")]),
        );

        expect(result.success).toBe(true);
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(fetchMock.mock.calls[0][0]).toBe(
            "https://api.example.test/compress-pdf",
        );
        expect(fetchMock.mock.calls[0][1].headers).toEqual({
            Authorization: `Bearer ${token}`,
        });
        expect(fetchMock.mock.calls[0][1].body).toBeInstanceOf(FormData);
    });

    it.each([
        ["signed-in account", "signed-in-account-token"],
        ["anonymous session", "anonymous-session-token"],
    ])("sends the %s bearer token when browser merge falls back to the server", async (_kind, token) => {
        mocks.getToolAccessToken.mockResolvedValue(token);
        mocks.createPdfiumDirectEngine.mockRejectedValue(
            new Error("Simulated PDFium initialization failure"),
        );
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(new File(["%PDF-1.7 merged"], "merged.pdf"), {
                status: 200,
                headers: { "Content-Type": "application/pdf" },
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const result = await new TestBrowserMergeProcessor().runCore(
            context("merge", [
                workspaceFile("first.pdf"),
                workspaceFile("second.pdf"),
            ]),
        );

        expect(result.success).toBe(true);
        expect(mocks.createPdfiumDirectEngine).toHaveBeenCalledWith(
            "/wasm/pdfium.wasm",
        );
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(fetchMock.mock.calls[0][0]).toBe(
            "https://api.example.test/merge-pdf",
        );
        expect(fetchMock.mock.calls[0][1].headers).toEqual({
            Authorization: `Bearer ${token}`,
        });
        expect(fetchMock.mock.calls[0][1].body).toBeInstanceOf(FormData);
    });
    it("keeps a successful browser merge on the browser without requesting a server token", async () => {
        const mergedContent = new Uint8Array([37, 80, 68, 70]);
        const merge = vi.fn().mockReturnValue({
            toPromise: vi.fn().mockResolvedValue({ content: mergedContent }),
        });
        const destroy = vi.fn().mockResolvedValue(undefined);
        mocks.createPdfiumDirectEngine.mockResolvedValue({ merge, destroy });
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);

        const result = await new TestBrowserMergeProcessor().runCore(
            context("merge", [
                workspaceFile("first.pdf"),
                workspaceFile("second.pdf"),
            ]),
        );

        expect(result.success).toBe(true);
        expect(merge).toHaveBeenCalledOnce();
        expect(destroy).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.getToolAccessToken).not.toHaveBeenCalled();
    });

});
