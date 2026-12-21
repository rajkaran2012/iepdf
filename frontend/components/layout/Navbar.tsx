"use client";

import { CheckCircle2, Menu, X, XCircle } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter } from "next/navigation";

import { TOOL_REGISTRY } from "@/config/toolRegistry";
import { API_URL } from "@/lib/api";
import BrandLogo from "@/components/layout/BrandLogo";
import Link from "next/link";
import {
  initializeAuth,
  isAuthenticated,
  signOut,
  subscribeToAuth,
} from "@/lib/auth";

type Notice = {
  kind: "success" | "error";
  message: string;
};

export default function Navbar() {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    void initializeAuth(API_URL);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authNotice = params.get("auth_notice");

    if (authNotice === "signed-in") {
      const timeout = window.setTimeout(() => {
        setNotice({
          kind: "success",
          message: "You’re signed in. Welcome to iePDF.",
        });
      }, 0);
      params.delete("auth_notice");
      const query = params.toString();
      window.history.replaceState(
        window.history.state,
        "",
        query ? `${pathname}?${query}` : pathname
      );
      return () => window.clearTimeout(timeout);
    }
  }, [pathname]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const signedIn = useSyncExternalStore(
    subscribeToAuth,
    isAuthenticated,
    () => false
  );

  async function handleSignOut() {
    setOpen(false);
    try {
      await signOut(API_URL);
      setNotice({
        kind: "success",
        message: "You’ve been securely signed out of iePDF.",
      });
    } catch {
      setNotice({
        kind: "error",
        message:
          "You’re signed out on this device, but server sign-out could not be confirmed. Please try again.",
      });
    } finally {
      router.push("/");
    }
  }

  return (
    <>
      <header className="sticky top-0 z-50 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex min-h-16 max-w-7xl items-center justify-between gap-6 px-5 sm:px-6">
          <div onClick={() => setOpen(false)}>
            <BrandLogo variant="navbar" />
          </div>

          <nav
            aria-label="Primary navigation"
            className="hidden items-center gap-5 lg:flex"
          >
            {TOOL_REGISTRY.map((tool) => (
              <Link
                key={tool.href}
                href={tool.href}
                className="whitespace-nowrap rounded-md px-1 py-2 text-sm font-medium text-slate-700 transition-colors hover:text-[#5B5CE2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5B5CE2] focus-visible:ring-offset-2"
              >
                {tool.shortTitle}
              </Link>
            ))}

            <Link
              href="/account"
              className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:text-[#5B5CE2]"
            >
              Account
            </Link>

            {signedIn ? (
              <button
                type="button"
                onClick={handleSignOut}
                className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-semibold text-[#5B5CE2] hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5B5CE2]"
              >
                Sign out
              </button>
            ) : (
              <>
                <Link
                  href="/login"
                  className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-semibold text-[#5B5CE2] hover:bg-slate-50"
                >
                  Sign in
                </Link>
                <Link
                  href="/register"
                  className="whitespace-nowrap rounded-md bg-[#5B5CE2] px-3 py-2 text-sm font-semibold text-white hover:bg-[#494ACB]"
                >
                  Create account
                </Link>
              </>
            )}
          </nav>

          <button
            type="button"
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-slate-700 hover:bg-slate-100 hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#5B5CE2] lg:hidden"
            aria-label={open ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={open}
            aria-controls="mobile-navigation"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <X size={22} /> : <Menu size={22} />}
          </button>
        </div>

        {open && (
          <nav
            id="mobile-navigation"
            aria-label="Mobile navigation"
            className="border-t border-slate-200 bg-white px-5 py-3 lg:hidden"
          >
            <div className="mx-auto grid max-w-7xl gap-1 sm:grid-cols-2">
              {TOOL_REGISTRY.map((tool) => (
                <Link
                  key={tool.href}
                  href={tool.href}
                  onClick={() => setOpen(false)}
                  className="rounded-lg px-4 py-3 text-base font-medium text-slate-700 hover:bg-slate-50 hover:text-[#5B5CE2]"
                >
                  {tool.title}
                </Link>
              ))}

              <Link
                href="/account"
                onClick={() => setOpen(false)}
                className="rounded-lg px-4 py-3 text-base font-medium text-slate-700 hover:bg-slate-50"
              >
                Account
              </Link>

              {signedIn ? (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="rounded-lg px-4 py-3 text-left text-base font-semibold text-[#5B5CE2] hover:bg-slate-50"
                >
                  Sign out
                </button>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setOpen(false)}
                    className="rounded-lg px-4 py-3 text-base font-semibold text-[#5B5CE2] hover:bg-slate-50"
                  >
                    Sign in
                  </Link>
                  <Link
                    href="/register"
                    onClick={() => setOpen(false)}
                    className="rounded-lg px-4 py-3 text-base font-semibold text-white bg-[#5B5CE2] hover:bg-[#494ACB]"
                  >
                    Create account
                  </Link>
                </>
              )}
            </div>
          </nav>
        )}
      </header>

      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          aria-live={notice.kind === "error" ? "assertive" : "polite"}
          className="fixed right-4 top-20 z-[100] flex max-w-md items-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-lg"
        >
          {notice.kind === "success" ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-600" size={20} />
          ) : (
            <XCircle aria-hidden="true" className="mt-0.5 shrink-0 text-red-600" size={20} />
          )}
          <p className="flex-1 text-sm leading-6 text-slate-800">{notice.message}</p>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-slate-500 hover:bg-slate-100"
          >
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}
