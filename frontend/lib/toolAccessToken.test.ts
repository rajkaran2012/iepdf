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

import { getToolAccessToken } from "./toolAccessToken";

describe("getToolAccessToken", () => {
    afterEach(() => {
        vi.clearAllMocks();
    });

    it("prefers the signed-in account access token", async () => {
        mocks.getAccessToken.mockReturnValue("signed-in-account-token");

        await expect(getToolAccessToken()).resolves.toBe("signed-in-account-token");
        expect(mocks.getAnonymousAccessToken).not.toHaveBeenCalled();
    });

    it("establishes or refreshes an anonymous session when no account token exists", async () => {
        mocks.getAccessToken.mockReturnValue(null);
        mocks.getAnonymousAccessToken.mockResolvedValue("anonymous-session-token");

        await expect(getToolAccessToken()).resolves.toBe("anonymous-session-token");
        expect(mocks.getAnonymousAccessToken).toHaveBeenCalledOnce();
    });
});
