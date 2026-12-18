import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    getAccessToken: vi.fn(),
    initializeAuth: vi.fn().mockResolvedValue(undefined),
    getAnonymousAccessToken: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
    getAccessToken: mocks.getAccessToken,
    initializeAuth: mocks.initializeAuth,
}));

vi.mock("@/lib/anonymousAuth", () => ({
    getAnonymousAccessToken: mocks.getAnonymousAccessToken,
}));

import {
    reserveBrowserTask,
    TaskReservationError,
} from "./taskReservation";

describe("reserveBrowserTask", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it("reserves anonymous visitor tasks with an anonymous access token", async () => {
        mocks.getAccessToken.mockReturnValue(null);
        mocks.getAnonymousAccessToken.mockResolvedValue("anonymous-test-token");

        const fetchMock = vi.fn().mockResolvedValue(
            new Response(null, { status: 204 }),
        );
        vi.stubGlobal("fetch", fetchMock);

        await expect(reserveBrowserTask("split")).resolves.toBeUndefined();

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain(
            "/accounts/anonymous/reserve-task",
        );
        expect(fetchMock.mock.calls[0][1]).toMatchObject({
            method: "POST",
            headers: {
                Authorization: "Bearer anonymous-test-token",
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ tool_id: "split" }),
        });
    });

    it("reserves authenticated account tasks using the account endpoint", async () => {
        mocks.getAccessToken.mockReturnValue("test-token");

        const fetchMock = vi.fn().mockResolvedValue(
            new Response(null, { status: 204 }),
        );
        vi.stubGlobal("fetch", fetchMock);

        await expect(reserveBrowserTask("merge")).resolves.toBeUndefined();

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toContain(
            "/accounts/reserve-task",
        );
        expect(mocks.getAnonymousAccessToken).not.toHaveBeenCalled();
    });

    it("rejects network failures with a controlled error", async () => {
        mocks.getAccessToken.mockReturnValue("test-token");
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));

        await expect(reserveBrowserTask("pdf-to-jpg")).rejects.toThrow(
            "Unable to verify your daily usage limit. Please try again.",
        );
    });

    it("rejects backend quota errors and preserves the backend detail", async () => {
        mocks.getAccessToken.mockReturnValue("test-token");

        const fetchMock = vi.fn().mockResolvedValue(
            new Response(JSON.stringify({ detail: "Daily task limit reached." }), {
                status: 429,
                headers: { "Content-Type": "application/json" },
            }),
        );
        vi.stubGlobal("fetch", fetchMock);

        await expect(reserveBrowserTask("jpg-to-pdf")).rejects.toThrow(
            "Daily task limit reached.",
        );

        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("uses a fallback message when an error response has no readable detail", async () => {
        mocks.getAccessToken.mockReturnValue("test-token");

        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
            new Response("not-json", { status: 503 }),
        ));

        await expect(reserveBrowserTask("merge")).rejects.toThrow(
            "Unable to reserve this task. Please try again.",
        );
    });

    it("resolves when the server confirms reservation", async () => {
        mocks.getAccessToken.mockReturnValue("test-token");

        const fetchMock = vi.fn().mockResolvedValue(
            new Response(null, { status: 204 }),
        );
        vi.stubGlobal("fetch", fetchMock);

        await expect(reserveBrowserTask("merge")).resolves.toBeUndefined();

        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("throws the dedicated reservation error type when anonymous session fails", async () => {
        mocks.getAccessToken.mockReturnValue(null);
        mocks.getAnonymousAccessToken.mockRejectedValue(
            new Error("session unavailable"),
        );

        await expect(reserveBrowserTask("split")).rejects.toBeInstanceOf(
            TaskReservationError,
        );
    });
});
