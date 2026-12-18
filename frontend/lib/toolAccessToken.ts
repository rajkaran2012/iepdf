import { getAccessToken, initializeAuth } from "@/lib/auth";
import { API_URL } from "@/lib/api";
import { getAnonymousAccessToken } from "@/lib/anonymousAuth";

/**
 * Returns the current account or anonymous bearer token for protected tools.
 */
export async function getToolAccessToken(): Promise<string> {
    await initializeAuth(API_URL);
    const accountToken = getAccessToken();

    if (accountToken) {
        return accountToken;
    }

    return getAnonymousAccessToken();
}
