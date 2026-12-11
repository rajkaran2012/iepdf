import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getAccessToken: vi.fn(),
    getAnonymousAccessToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
    getAccessToken: mocks.getAccessToken,
}));

vi.mock("@/lib/anonymousAuth", () => ({
    getAnonymousAccessToken: mocks.getAnonymousAccessToken,
}));

vi.mock("./BasePdfProcessor", () => ({
    BasePdfProcessor: class {},
}));

import { CompressPdfProcessor } from "./CompressPdfProcessor";

const createContext = () => ({
    files: [{
        skipped: false,
        status: "ready",
        file: new File(["%PDF-test"], "test.pdf", { type: "application/pdf" }),
        filename: "test.pdf",
    }],
    toolType: "compress",
    maxFileSizeBytes: 15 * 1024 * 1024,
});

describe("CompressPdfProcessor authentication", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it("sends the signed-in account access token to the compression endpoint", async () => {
        mocks.getAccessToken.mockReturnValue("account-test-token");
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ detail: "Unauthorized" }), {
                status: 401,
                headers: { "Content-Type": "application/json" },
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const processor = new CompressPdfProcessor() as unknown as {
            processCore(context: ReturnType<typeof createContext>): Promise<{ success: boolean }>;
        };
        await processor.processCore(createContext());

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain("/compress-pdf");
        expect(fetchMock.mock.calls[0][1].headers).toEqual({
            Authorization: "Bearer account-test-token",
        });
        expect(mocks.getAnonymousAccessToken).not.toHaveBeenCalled();
    });

    it("sends an anonymous access token when no account session exists", async () => {
        mocks.getAccessToken.mockReturnValue(null);
        mocks.getAnonymousAccessToken.mockResolvedValue("anonymous-test-token");
        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ detail: "Unauthorized" }), {
                status: 401,
                headers: { "Content-Type": "application/json" },
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        const processor = new CompressPdfProcessor() as unknown as {
            processCore(context: ReturnType<typeof createContext>): Promise<{ success: boolean }>;
        };
        await processor.processCore(createContext());

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][1].headers).toEqual({
            Authorization: "Bearer anonymous-test-token",
        });
        expect(mocks.getAnonymousAccessToken).toHaveBeenCalledTimes(1);
    });
});
