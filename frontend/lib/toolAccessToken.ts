import { getAccessToken } from "@/lib/auth";
import { getAnonymousAccessToken } from "@/lib/anonymousAuth";

/**
 * Returns the current account or anonymous bearer token for protected tools.
 */
export async function getToolAccessToken(): Promise<string> {
    const accountToken = getAccessToken();

    if (accountToken) {
        return accountToken;
    }

    return getAnonymousAccessToken();
}
