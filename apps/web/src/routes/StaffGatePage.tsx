import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearch } from "@tanstack/react-router";
import { loginDestination, parseAuthSearch } from "../lib/login-flow";
import { useState, type FormEvent } from "react";
import { ApiRequestError, getActorContext } from "../lib/api";
import {
  enableTwoFactor,
  signOutSession,
  verifyTotpCode,
  type EnableTwoFactorResult,
} from "../lib/auth";

export function StaffGatePage() {
  const search = parseAuthSearch(useSearch({ strict: false }));
  const queryClient = useQueryClient();
  const [mfaPassword, setMfaPassword] = useState("");
  const [totpSetup, setTotpSetup] = useState<EnableTwoFactorResult | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaStatus, setMfaStatus] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [mfaPending, setMfaPending] = useState(false);

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  async function handleEnableTotp(e: FormEvent) {
    e.preventDefault();
    setMfaError(null);
    setMfaStatus(null);
    setCopiedSecret(false);
    setMfaPending(true);
    try {
      const setup = await enableTwoFactor(mfaPassword);
      setTotpSetup(setup);
      setMfaPassword("");
    } catch (err) {
      setMfaError(
        err instanceof Error ? err.message : "Gagal membuat kunci aktivasi MFA TOTP."
      );
    } finally {
      setMfaPending(false);
    }
  }

  async function handleVerifyTotp(e: FormEvent) {
    e.preventDefault();
    setMfaError(null);
    setMfaStatus(null);
    setMfaPending(true);
    try {
      await verifyTotpCode(totpCode.trim());
      setTotpSetup(null);
      setTotpCode("");
      setMfaStatus("MFA TOTP berhasil diaktifkan untuk sesi ini.");
      await queryClient.invalidateQueries({ queryKey: ["me-context"] });
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : "Kode TOTP tidak valid.");
    } finally {
      setMfaPending(false);
    }
  }

  async function handleCopySecret() {
    if (!totpSetup?.secret) return;
    try {
      await navigator.clipboard.writeText(totpSetup.secret);
      setCopiedSecret(true);
    } catch {
      setCopiedSecret(false);
    }
  }

  async function handleSignOut() {
    setTotpSetup(null);
    setMfaError(null);
    setMfaStatus(null);
    await signOutSession();
    await queryClient.invalidateQueries({ queryKey: ["me-context"] });
  }

  return (
    <div className="mx-auto max-w-xl sk-card p-6 space-y-4">
      <h1 className="text-xl font-bold">Akses petugas</h1>
      <p className="text-sm text-[var(--sk-ink-muted)]">
        Untuk membuka ruang kerja, gunakan akun petugas dan selesaikan verifikasi keamanan
        dengan aplikasi autentikator Anda.
      </p>

      {actorQuery.isLoading && <p className="text-sm">Memeriksa sesi aktif…</p>}

      {actorQuery.isError && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            {actorQuery.error instanceof ApiRequestError
              ? actorQuery.error.message
              : "Sesi belum terautentikasi."}
          </p>
          <Link to="/masuk" search={{ returnTo: search.returnTo ?? "/internal" }} className="sk-btn-primary">
            Masuk Terlebih Dahulu
          </Link>
        </div>
      )}

      {actorQuery.isSuccess && (
        <div className="space-y-4">
          <details><summary className="sk-text-button">Informasi akun dan sesi</summary>
          <dl className="grid grid-cols-1 gap-2 rounded bg-[var(--sk-surface-muted)] p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-[var(--sk-ink-muted)]">Peran Aktif</dt>
              <dd className="font-semibold">{actorQuery.data.role}</dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--sk-ink-muted)]">Verifikasi Email</dt>
              <dd className="font-semibold">
                {actorQuery.data.email_verified ? "Terverifikasi" : "Belum terverifikasi"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--sk-ink-muted)]">Jaminan MFA Sesi Saat Ini</dt>
              <dd className="font-semibold">
                {actorQuery.data.mfa_verified_in_session ? "Aktif (TOTP terverifikasi)" : "Belum aktif"}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-[var(--sk-ink-muted)]">Subjek Akun</dt>
              <dd className="font-mono text-xs break-all">{actorQuery.data.subject}</dd>
            </div>
          </dl></details>

          {actorQuery.data.role === "citizen" && (
            <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
              Akun warga tidak memiliki akses petugas. Gunakan layanan warga untuk membuat dan memantau laporan.
              <Link to="/lapor" className="sk-btn-primary mt-3">Kembali ke layanan warga</Link>
            </div>
          )}

          {(actorQuery.data.role === "operator" || actorQuery.data.role === "observer") &&
            !actorQuery.data.mfa_verified_in_session && (
              <section
                aria-labelledby="mfa-enroll-heading"
                className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 space-y-4"
              >
                <div>
                  <h2 id="mfa-enroll-heading" className="font-semibold">
                    Aktivasi & Verifikasi MFA TOTP
                  </h2>
                  <p className="mt-1 text-xs">
                    Sesi internal Anda belum memiliki verifikasi MFA TOTP aktif. Aktivasi TOTP bisa
                    langsung dilakukan di sini tanpa keluar dari akun.
                  </p>
                </div>

                {mfaError && (
                  <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-xs text-red-900">
                    {mfaError}
                  </div>
                )}

                {mfaStatus && (
                  <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-xs text-green-900">
                    {mfaStatus}
                  </div>
                )}

                {!totpSetup ? (
                  <form onSubmit={handleEnableTotp} className="space-y-3">
                    <div>
                      <label htmlFor="mfa-enable-password" className="block text-xs font-medium">
                        Konfirmasi Kata Sandi Akun untuk Buat Kunci TOTP
                      </label>
                      <input
                        id="mfa-enable-password"
                        type="password"
                        required
                        autoComplete="current-password"
                        value={mfaPassword}
                        onChange={(e) => setMfaPassword(e.target.value)}
                        className="sk-input mt-1 bg-white"
                      />
                    </div>
                    <button type="submit" disabled={mfaPending} className="sk-btn-primary text-xs">
                      {mfaPending ? "Membuat Kunci…" : "Buat Kunci TOTP"}
                    </button>
                    <p className="text-xs text-amber-900">
                      Jika akun Anda sudah mengaktifkan TOTP sebelumnya, silakan{" "}
                      <Link to="/masuk" search={{ returnTo: search.returnTo ?? "/internal" }} className="font-semibold underline">
                        masuk ulang di halaman masuk
                      </Link>{" "}
                      untuk memasukkan kode 6 digit.
                    </p>
                  </form>
                ) : (
                  <div className="space-y-4 rounded border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 text-[var(--sk-ink)]">
                    <div className="space-y-2">
                      <p className="text-xs font-semibold">
                        1. Masukkan Secret Key ini ke aplikasi Authenticator (Google Authenticator /
                        Authy / Bitwarden):
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-[var(--sk-surface-muted)] px-2 py-1 font-mono text-xs break-all">
                          {totpSetup.secret || "(tersedia pada otpauth URI)"}
                        </code>
                        {totpSetup.secret && (
                          <button
                            type="button"
                            onClick={handleCopySecret}
                            className="sk-btn-secondary text-xs"
                          >
                            {copiedSecret ? "Tersalin" : "Salin Secret"}
                          </button>
                        )}
                      </div>
                      <details className="text-xs text-[var(--sk-ink-muted)]">
                        <summary className="cursor-pointer font-medium">
                          Lihat otpauth:// URI lengkap
                        </summary>
                        <code className="mt-1 block break-all rounded bg-[var(--sk-surface-muted)] p-2 font-mono text-xs">
                          {totpSetup.totpURI}
                        </code>
                      </details>
                    </div>

                    {totpSetup.backupCodes.length > 0 && (
                      <details className="text-xs text-[var(--sk-ink-muted)]">
                        <summary className="cursor-pointer font-medium">
                          Kode Cadangan ({totpSetup.backupCodes.length} kode)
                        </summary>
                        <ul className="mt-2 grid grid-cols-2 gap-1 rounded bg-[var(--sk-surface-muted)] p-2 font-mono text-xs">
                          {totpSetup.backupCodes.map((code) => (
                            <li key={code}>{code}</li>
                          ))}
                        </ul>
                      </details>
                    )}

                    <form onSubmit={handleVerifyTotp} className="space-y-3 border-t border-[var(--sk-border)] pt-3">
                      <div>
                        <label htmlFor="mfa-verify-code" className="block text-xs font-medium">
                          2. Masukkan Kode Authenticator (6 digit TOTP)
                        </label>
                        <input
                          id="mfa-verify-code"
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]{6}"
                          required
                          placeholder="123456"
                          value={totpCode}
                          onChange={(e) => setTotpCode(e.target.value)}
                          className="sk-input mt-1"
                        />
                      </div>
                      <button type="submit" disabled={mfaPending} className="sk-btn-primary text-xs">
                        {mfaPending ? "Memverifikasi…" : "Verifikasi & Aktifkan Sesi MFA"}
                      </button>
                    </form>
                  </div>
                )}
              </section>
            )}

          {(actorQuery.data.role === "operator" || actorQuery.data.role === "observer") &&
            actorQuery.data.mfa_verified_in_session && (
              <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900 space-y-2">
                <p>
                  Otorisasi sesi internal valid untuk peran{" "}
                  <strong>{actorQuery.data.role}</strong>.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link to={loginDestination(actorQuery.data, search.returnTo === "/internal" ? undefined : search.returnTo)} className="sk-btn-primary text-xs">
                    {actorQuery.data.role === "operator" ? "Buka Antrean Operasional" : "Buka Analitik"}
                  </Link>
                </div>
              </div>
            )}

          <button type="button" onClick={handleSignOut} className="sk-btn-secondary">
            Keluar dari Sesi
          </button>
        </div>
      )}
    </div>
  );
}
