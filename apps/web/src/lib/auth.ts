// Short-lived JWT is retained strictly in module memory (never localStorage or sessionStorage).
let inMemoryBearerToken: string | null = null;

export function getAccessToken(): string | null {
  return inMemoryBearerToken;
}

export function setAccessToken(token: string | null): void {
  inMemoryBearerToken = token;
}

export function clearAccessToken(): void {
  inMemoryBearerToken = null;
}

export interface SignUpInput {
  name: string;
  email: string;
  phone: string;
  password: string;
}

async function parseAuthError(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as { message?: string; error?: { message?: string } };
    return parsed.error?.message ?? parsed.message ?? `Permintaan gagal (HTTP ${res.status})`;
  } catch {
    return text || `Permintaan gagal (HTTP ${res.status})`;
  }
}

export async function signUpCitizen(input: SignUpInput): Promise<void> {
  const res = await fetch("/api/auth/sign-up/email", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: input.name,
      email: input.email,
      phone: input.phone,
      password: input.password,
    }),
  });
  if (!res.ok) {
    throw new Error(await parseAuthError(res));
  }
}

export interface SignInResult {
  twoFactorRedirect: boolean;
}

export async function signInEmail(email: string, password: string): Promise<SignInResult> {
  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    throw new Error(await parseAuthError(res));
  }
  const data = (await res.json().catch(() => ({}))) as { twoFactorRedirect?: boolean };
  if (!data.twoFactorRedirect) {
    await refreshAccessToken();
  }
  return { twoFactorRedirect: Boolean(data.twoFactorRedirect) };
}

export interface EnableTwoFactorResult {
  totpURI: string;
  secret: string;
  backupCodes: string[];
}

export async function enableTwoFactor(password: string): Promise<EnableTwoFactorResult> {
  const res = await fetch("/api/auth/two-factor/enable", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    throw new Error(await parseAuthError(res));
  }
  const data = (await res.json()) as {
    totpURI?: string;
    backupCodes?: string[];
  };
  const totpURI = data.totpURI ?? "";
  let secret = "";
  if (totpURI) {
    try {
      const parsed = new URL(totpURI);
      secret = parsed.searchParams.get("secret") ?? "";
    } catch {
      const m = /secret=([^&]+)/i.exec(totpURI);
      secret = m ? decodeURIComponent(m[1]) : "";
    }
  }
  return {
    totpURI,
    secret,
    backupCodes: Array.isArray(data.backupCodes) ? data.backupCodes : [],
  };
}

export async function verifyTotpCode(code: string): Promise<void> {
  const res = await fetch("/api/auth/two-factor/verify-totp", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    throw new Error(await parseAuthError(res));
  }
  await refreshAccessToken();
}

export async function refreshAccessToken(): Promise<string | null> {
  const res = await fetch("/api/auth/token", {
    method: "GET",
    credentials: "include",
  });
  if (!res.ok) {
    clearAccessToken();
    return null;
  }
  const data = (await res.json()) as { token?: string };
  if (data.token) {
    setAccessToken(data.token);
    return data.token;
  }
  clearAccessToken();
  return null;
}

export async function signOutSession(): Promise<void> {
  try {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } finally {
    clearAccessToken();
  }
}
