import type { ActorContext } from "./types";

export interface AuthSearch {
  returnTo?: string;
  verified?: boolean;
  error?: "invalid_token" | "token_expired";
}

// Navigation intent is an allowlisted local path, never an authorization decision.
export function safeReturnTo(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (["/lapor", "/laporan-saya", "/notifikasi", "/ops", "/analitik", "/internal"].includes(value)) return value;
  return /^\/(?:insiden|laporan-saya|ops\/insiden|analitik\/insiden)\/[A-Za-z0-9_-]+$/.test(value) ? value : undefined;
}

export function parseAuthSearch(search: Record<string, unknown>): AuthSearch {
  return {
    returnTo: safeReturnTo(search.returnTo),
    verified: search.verified === true || search.verified === "true" ? true : undefined,
    error: search.error === "invalid_token" || search.error === "token_expired" ? search.error : undefined,
  };
}

export function loginDestination(actor: ActorContext, intent?: string): string {
  const target = safeReturnTo(intent);
  if (actor.role !== "citizen" && !actor.mfa_verified_in_session) return "/internal";
  if (actor.role === "citizen") {
    return target && /^(?:\/lapor$|\/laporan-saya(?:\/|$)|\/notifikasi$|\/insiden\/)/.test(target) ? target : "/laporan-saya";
  }
  if (actor.role === "operator") {
    return target && /^(?:\/ops(?:\/|$)|\/analitik(?:\/|$)|\/internal$)/.test(target) ? target : "/ops";
  }
  return target && /^(?:\/analitik(?:\/|$)|\/ops$|\/internal$)/.test(target) ? target : "/analitik";
}

export function verificationCallback(search: AuthSearch): string {
  const query = new URLSearchParams({ verified: "true" });
  if (search.returnTo) query.set("returnTo", search.returnTo);
  return `${window.location.origin}/masuk?${query.toString()}`;
}
