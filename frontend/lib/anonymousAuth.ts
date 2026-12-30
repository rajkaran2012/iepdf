import { API_URL } from "@/lib/api";
import { getTurnstileToken } from "@/components/security/AnonymousTurnstile";

type AnonymousTokenResponse = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  refresh_expires_in: number;
  token_type: "bearer";
  plan_id: "free";
};

const STORAGE_KEY = "iepdf_anonymous_refresh_token";
const REFRESH_MARGIN_MS = 60_000;

let accessToken: string | null = null;
let accessTokenExpiresAt = 0;
let sessionPromise: Promise<string> | null = null;

export class AnonymousSessionError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "AnonymousSessionError";
    this.statusCode = statusCode;
  }
}

function apiBaseUrl(): string {
  return API_URL.replace(/\/+$/, "");
}

function validateResponse(value: unknown): AnonymousTokenResponse {
  if (!value || typeof value !== "object") {
    throw new AnonymousSessionError("The anonymous session response was invalid.");
  }

  const data = value as Partial<AnonymousTokenResponse>;

  if (
    typeof data.access_token !== "string" ||
    typeof data.refresh_token !== "string" ||
    typeof data.expires_in !== "number" ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0 ||
    data.token_type !== "bearer" ||
    data.plan_id !== "free"
  ) {
    throw new AnonymousSessionError("The anonymous session response was invalid.");
  }

  return data as AnonymousTokenResponse;
}

async function requestTokens(
  endpoint: "issue" | "refresh",
  refreshToken?: string,
  turnstileToken?: string,
): Promise<AnonymousTokenResponse> {
  let response: Response;

  try {
    response = await fetch(`${apiBaseUrl()}/accounts/anonymous/${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: endpoint === "refresh"
        ? JSON.stringify({ refresh_token: refreshToken })
        : JSON.stringify({ turnstile_token: turnstileToken }),
      cache: "no-store",
    });
  } catch {
    throw new AnonymousSessionError(
      "Unable to connect to iePDF. Please check your connection and try again.",
    );
  }

  if (!response.ok) {
    throw new AnonymousSessionError(
      response.status === 429
        ? "Anonymous session requests are temporarily rate-limited. Please try again later."
        : response.status === 503
          ? "Anonymous access is temporarily unavailable. Your session has been preserved; please try again later."
          : "Unable to establish your anonymous session. Please try again.",
      response.status,
    );
  }

  let data: unknown;

  try {
    data = await response.json();
  } catch {
    throw new AnonymousSessionError("The anonymous session response was invalid.");
  }

  return validateResponse(data);
}

function saveTokens(data: AnonymousTokenResponse): string {
  try {
    window.localStorage.setItem(STORAGE_KEY, data.refresh_token);
  } catch {
    throw new AnonymousSessionError(
      "Your browser could not save the anonymous session. Enable site storage and try again.",
    );
  }

  accessToken = data.access_token;
  accessTokenExpiresAt = Date.now() + data.expires_in * 1000;

  return accessToken;
}

async function issueNewSession(): Promise<string> {
  const turnstileToken = await getTurnstileToken();
  const issued = await requestTokens("issue", undefined, turnstileToken);
  return saveTokens(issued);
}

async function establishSession(): Promise<string> {
  if (typeof window === "undefined") {
    throw new AnonymousSessionError("Anonymous access is available in the browser.");
  }

  let storedRefreshToken: string | null;

  try {
    storedRefreshToken = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    throw new AnonymousSessionError(
      "Your browser could not read the saved anonymous session.",
    );
  }

  if (storedRefreshToken) {
    try {
      const refreshed = await requestTokens("refresh", storedRefreshToken);
      return saveTokens(refreshed);
    } catch (error) {
      // A 401 means the stored credential is expired, revoked, or has already
      // been consumed. Discard only that invalid credential and establish a
      // fresh Turnstile-verified anonymous session. Do not retry on 429/503:
      // those indicate rate limiting or infrastructure failure.
      if (!(error instanceof AnonymousSessionError) || error.statusCode !== 401) {
        throw error;
      }

      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        throw new AnonymousSessionError(
          "Your browser could not reset the expired anonymous session. Enable site storage and try again.",
        );
      }
    }
  }

  return issueNewSession();
}

export async function getAnonymousAccessToken(): Promise<string> {
  if (
    accessToken &&
    Date.now() < accessTokenExpiresAt - REFRESH_MARGIN_MS
  ) {
    return accessToken;
  }

  if (!sessionPromise) {
    sessionPromise = establishSession().finally(() => {
      sessionPromise = null;
    });
  }

  return sessionPromise;
}
