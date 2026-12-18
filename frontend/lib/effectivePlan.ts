import { API_URL } from "@/lib/api";
import { getAccessToken, getAccountPlan, initializeAuth, type AccountPlan } from "@/lib/auth";
import { getAnonymousAccessToken } from "@/lib/anonymousAuth";

export type EffectivePlan = Omit<AccountPlan, "user_id"> & {
  user_id?: number;
};

export async function getEffectivePlan(): Promise<EffectivePlan> {
  await initializeAuth(API_URL);
  if (getAccessToken()) {
    return getAccountPlan(API_URL);
  }

  const token = await getAnonymousAccessToken();
  let response: Response;

  try {
    response = await fetch(
      `${API_URL.replace(/\/+$/, "")}/accounts/anonymous/me`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    );
  } catch {
    throw new Error("Unable to load your iePDF Free plan. Please try again.");
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error("Your anonymous session could not be verified. Please refresh and try again.");
    }
    if (response.status === 503) {
      throw new Error("iePDF access is temporarily unavailable. Please try again shortly.");
    }
    throw new Error("Unable to load your iePDF Free plan. Please try again.");
  }

  return (await response.json()) as EffectivePlan;
}
