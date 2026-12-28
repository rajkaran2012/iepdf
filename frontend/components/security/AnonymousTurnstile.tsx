"use client";

import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { useCallback, useEffect, useRef, useState } from "react";

type PendingRequest = {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
};

let requestChallenge: (() => Promise<string>) | null = null;

export function getTurnstileToken(): Promise<string> {
  if (!requestChallenge) {
    return Promise.reject(
      new Error("Security verification is not ready. Please refresh and try again."),
    );
  }
  return requestChallenge();
}

export default function AnonymousTurnstile() {
  const [visible, setVisible] = useState(false);
  const widgetRef = useRef<TurnstileInstance>(null);
  const pendingRef = useRef<PendingRequest | null>(null);

  const request = useCallback(() => {
    if (pendingRef.current) {
      return Promise.reject(new Error("Security verification is already in progress."));
    }

    return new Promise<string>((resolve, reject) => {
      pendingRef.current = { resolve, reject };
      setVisible(true);
    });
  }, []);

  const finish = useCallback((error?: Error, token?: string) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setVisible(false);

    if (!pending) return;
    if (error) pending.reject(error);
    else if (token) pending.resolve(token);
    else pending.reject(new Error("Security verification failed. Please try again."));
  }, []);

  useEffect(() => {
    requestChallenge = request;
    return () => {
      requestChallenge = null;
      if (pendingRef.current) {
        pendingRef.current.reject(new Error("Security verification was interrupted."));
        pendingRef.current = null;
      }
    };
  }, [request]);

  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  if (!siteKey || !visible) return null;

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">
          Verify your browser
        </h2>
        <p className="mb-5 text-sm text-gray-600">
          Complete this quick security check to start using iePDF Free.
        </p>
        <div className="flex justify-center">
          <Turnstile
            ref={widgetRef}
            siteKey={siteKey}
            options={{ execution: "execute", appearance: "always", action: "anonymous_issue" }}
            onWidgetLoad={() => widgetRef.current?.execute()}
            onSuccess={(token) => finish(undefined, token)}
            onExpire={() => finish(new Error("Security check expired. Please try again."))}
            onError={(errorCode) => {
              console.error("[iePDF] Turnstile widget error:", errorCode);
              const detail = errorCode ? ` (${errorCode})` : "";
              finish(new Error(`Security check failed${detail}. Please try again.`));
            }}
          />
        </div>
        <button
          type="button"
          className="mt-5 w-full rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
          onClick={() => finish(new Error("Security check cancelled."))}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
