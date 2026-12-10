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
  callbackURL?: string;
}

export class AuthRequestError extends Error {
  constructor(message: string, public code: string, public status: number) { super(message); }
}

async function parseAuthError(res: Response): Promise<AuthRequestError> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as { code?: string; message?: string; error?: { code?: string; message?: string } };
    const code = parsed.error?.code ?? parsed.code ?? "AUTH_ERROR";
    const message = code === "INVALID_EMAIL_OR_PASSWORD" ? "Email atau kata sandi belum sesuai. Periksa kembali dan coba lagi."
      : code === "EMAIL_NOT_VERIFIED" ? "Email Anda belum diverifikasi. Buka tautan verifikasi di kotak masuk Anda."
      : res.status === 429 ? "Terlalu banyak percobaan. Tunggu beberapa saat sebelum mencoba lagi."
      : res.status >= 500 ? "Layanan akun sedang tidak tersedia. Silakan coba lagi beberapa saat lagi."
      : parsed.error?.message ?? parsed.message ?? "Permintaan belum berhasil. Silakan coba lagi.";
    return new AuthRequestError(message, code, res.status);
  } catch {
    return new AuthRequestError("Layanan akun belum dapat dihubungi. Silakan coba lagi.", "AUTH_ERROR", res.status);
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
      callbackURL: input.callbackURL,
    }),
  });
  if (!res.ok) {
    throw await parseAuthError(res);
  }
}

export interface SignInResult {
  twoFactorRedirect: boolean;
}

export async function signInEmail(email: string, password: string, callbackURL?: string): Promise<SignInResult> {
  const res = await fetch("/api/auth/sign-in/email", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, callbackURL }),
  });
  if (!res.ok) {
    throw await parseAuthError(res);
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

export async function resendVerificationEmail(email: string, callbackURL: string): Promise<void> {
  const res = await fetch("/api/auth/send-verification-email", {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, callbackURL }),
  });
  if (!res.ok) throw await parseAuthError(res);
}

export async function enableTwoFactor(password: string): Promise<EnableTwoFactorResult> {
  const res = await fetch("/api/auth/two-factor/enable", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    throw await parseAuthError(res);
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
    throw await parseAuthError(res);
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
