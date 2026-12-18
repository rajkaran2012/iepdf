import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken, getAccountPlan, initializeAuth, isAuthenticated, setAccessToken, signOut } from "./auth";

describe("getAccountPlan", () => {
  beforeEach(() => {
    clearAccessToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAccessToken();
  });

  it("does not request the plan when there is no access token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(getAccountPlan("https://api.example.test")).rejects.toThrow(
      "Sign in with a verified iePDF account to view plan details.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches the server-resolved plan using the bearer token", async () => {
    setAccessToken("test-token");
    const plan = {
      user_id: 42,
      plan_id: "free",
      daily_task_limit: 10,
      show_ads: true,
      watermark_enabled: true,
      priority_eligible: false,
      tools: {},
    };
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(plan), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getAccountPlan("https://api.example.test/")).resolves.toEqual(plan);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/accounts/me",
      {
        method: "GET",
        headers: { Authorization: "Bearer test-token" },
        cache: "no-store",
      },
    );
  });

  it.each([401, 403])("shows a sign-in error for HTTP %i", async (status) => {
    setAccessToken("test-token");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));

    await expect(getAccountPlan("https://api.example.test")).rejects.toThrow(
      "Your session is no longer authorized. Please sign in again.",
    );
  });

  it("shows a safe fallback for other server errors", async () => {
    setAccessToken("test-token");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 503 })));

    await expect(getAccountPlan("https://api.example.test")).rejects.toThrow(
      "Unable to load your account plan. Please try again.",
    );
  });
});


describe("persistent account sessions", () => {
  beforeEach(() => {
    clearAccessToken();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearAccessToken();
  });

  it("restores an access token from the HttpOnly refresh-cookie endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        access_token: "restored-token",
        token_type: "bearer",
        expires_in: 3600,
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await initializeAuth("https://api.example.test/");

    expect(isAuthenticated()).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/accounts/refresh",
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      },
    );
  });

  it("does not create an authenticated state when refresh is rejected", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));

    await initializeAuth("https://api.example.test");

    expect(isAuthenticated()).toBe(false);
  });

  it("revokes the server session and clears local access state on sign out", async () => {
    setAccessToken("active-token");
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ status: "signed_out" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await signOut("https://api.example.test");

    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.example.test/accounts/logout",
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      },
    );
    expect(isAuthenticated()).toBe(false);
  });
});
