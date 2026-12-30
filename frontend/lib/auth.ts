/**
 * In-memory access-token state backed by a secure HttpOnly refresh cookie.
 * Access tokens are never written to browser storage.
 */

type AuthSession = {
  accessToken: string;
  expiresAt: number;
};

type TokenResponse = {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
};

let session: AuthSession | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let initialization: Promise<void> | null = null;
let refreshInFlight: Promise<string | null> | null = null;
let configuredApiUrl = "";
let authGeneration = 0;
const authListeners = new Set<() => void>();

function notifyAuthChange(): void {
  authListeners.forEach((listener) => listener());
}

function clearRefreshTimer(): void {
  if (refreshTimer !== null) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

function scheduleRefresh(): void {
  clearRefreshTimer();
  if (!session || typeof window === "undefined") return;
  const remaining = session.expiresAt - Date.now();
  const delay = Math.max(1_000, remaining - 5 * 60 * 1000);
  refreshTimer = setTimeout(() => {
    void refreshAccessToken(configuredApiUrl);
  }, delay);
}

export function subscribeToAuth(listener: () => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function isAuthenticated(): boolean {
  return session !== null && Date.now() < session.expiresAt;
}

export function setAccessToken(accessToken: string, expiresInSeconds = 3600): void {
  if (!accessToken.trim()) throw new Error("An access token is required.");
  if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new Error("A valid token lifetime is required.");
  }
  authGeneration += 1;
  session = { accessToken, expiresAt: Date.now() + expiresInSeconds * 1000 };
  scheduleRefresh();
  notifyAuthChange();
}

export function getAccessToken(): string | null {
  if (!session) return null;
  if (Date.now() >= session.expiresAt) {
    authGeneration += 1;
    session = null;
    clearRefreshTimer();
    notifyAuthChange();
    return null;
  }
  return session.accessToken;
}

export function clearAccessToken(): void {
  const hadSession = session !== null;
  authGeneration += 1;
  session = null;
  clearRefreshTimer();
  if (hadSession) notifyAuthChange();
}

function normalizeApiUrl(apiUrl: string): string {
  return apiUrl.replace(/\/+$/, "");
}

async function requestRefresh(apiUrl: string, startingGeneration: number): Promise<string | null> {
  let response = await fetch(`${normalizeApiUrl(apiUrl)}/accounts/refresh`, {
    method: "POST",
    credentials: "include",
    cache: "no-store",
  });
  if (response.status === 409) {
    // Another tab may have rotated the shared cookie concurrently.
    response = await fetch(`${normalizeApiUrl(apiUrl)}/accounts/refresh`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
  }
  if (authGeneration !== startingGeneration) return getAccessToken();
  if (!response.ok) {
    clearAccessToken();
    return null;
  }

  const data = (await response.json()) as TokenResponse;
  if (authGeneration !== startingGeneration) return getAccessToken();
  if (
    typeof data.access_token !== "string" ||
    !data.access_token ||
    data.token_type?.toLowerCase() !== "bearer" ||
    typeof data.expires_in !== "number" ||
    !Number.isFinite(data.expires_in) ||
    data.expires_in <= 0
  ) {
    clearAccessToken();
    return null;
  }
  setAccessToken(data.access_token, data.expires_in);
  return data.access_token;
}

export async function refreshAccessToken(apiUrl: string): Promise<string | null> {
  configuredApiUrl = apiUrl;
  if (refreshInFlight) return refreshInFlight;
  const startingGeneration = authGeneration;
  refreshInFlight = requestRefresh(apiUrl, startingGeneration).catch(() => {
    clearAccessToken();
    return null;
  }).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** Restore a signed-in session once per page load, before protected work begins. */
export async function initializeAuth(apiUrl: string): Promise<void> {
  configuredApiUrl = apiUrl;
  if (getAccessToken()) return;
  if (!initialization) {
    initialization = refreshAccessToken(apiUrl).then(() => undefined).finally(() => {
      initialization = null;
    });
  }
  await initialization;
}

export async function signOut(apiUrl: string): Promise<void> {
  try {
    const response = await fetch(`${normalizeApiUrl(apiUrl)}/accounts/logout`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error("The server could not confirm sign-out.");
    }
  } finally {
    clearAccessToken();
  }
}

export type AccountToolLimit = {
  min_files: number;
  max_files: number;
  max_file_size_bytes: number;
  max_total_size_bytes: number;
};

export type AccountPlan = {
  user_id: number;
  plan_id: "free" | "paid";
  daily_task_limit: number | null;
  show_ads: boolean;
  watermark_enabled: boolean;
  priority_eligible: boolean;
  tools: Record<"merge" | "split" | "compress" | "pdf-to-jpg" | "jpg-to-pdf" | "pdf-to-word" | "word-to-pdf", AccountToolLimit>;
};

export async function getAccountPlan(apiUrl: string): Promise<AccountPlan> {
  const token = getAccessToken();
  if (!token) {
    throw new Error("Sign in with a verified iePDF account to view plan details.");
  }
  const response = await fetch(`${normalizeApiUrl(apiUrl)}/accounts/me`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(
      response.status === 401 || response.status === 403
        ? "Your session is no longer authorized. Please sign in again."
        : "Unable to load your account plan. Please try again.",
    );
  }
  return (await response.json()) as AccountPlan;
}
