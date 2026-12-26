/**
 * Server-authorized daily quota reservation for browser-processed tools.
 * The server derives the visitor identity and plan from the bearer token.
 */
import { API_URL } from "@/lib/api";
import { getAccessToken, initializeAuth } from "@/lib/auth";
import { getAnonymousAccessToken } from "@/lib/anonymousAuth";

export class TaskReservationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "TaskReservationError";
    }
}

export type BrowserReservationTool =
    | "merge"
    | "split"
    | "compress"
    | "pdf-to-jpg"
    | "jpg-to-pdf"
    | "pdf-to-word"
    | "word-to-pdf";

export async function reserveBrowserTask(
    toolId: BrowserReservationTool
): Promise<void> {
    await initializeAuth(API_URL);
    const accountToken = getAccessToken();
    let token: string;
    let endpoint: string;

    if (accountToken) {
        token = accountToken;
        endpoint = "/accounts/reserve-task";
    } else {
        try {
            token = await getAnonymousAccessToken();
        } catch (error) {
            throw new TaskReservationError(
                error instanceof Error
                    ? error.message
                    : "Unable to establish your anonymous session. Please try again."
            );
        }
        endpoint = "/accounts/anonymous/reserve-task";
    }

    let response: Response;

    try {
        response = await fetch(
            `${API_URL.replace(/\/+$/, "")}${endpoint}`,
            {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ tool_id: toolId }),
                cache: "no-store",
            }
        );
    } catch {
        throw new TaskReservationError(
            "Unable to verify your daily usage limit. Please try again."
        );
    }

    if (!response.ok) {
        let message = "Unable to reserve this task. Please try again.";

        try {
            const body: unknown = await response.json();
            if (
                typeof body === "object" &&
                body !== null &&
                "detail" in body &&
                typeof body.detail === "string"
            ) {
                message = body.detail;
            }
        } catch {
            // Keep the controlled fallback message.
        }

        throw new TaskReservationError(message);
    }
}
