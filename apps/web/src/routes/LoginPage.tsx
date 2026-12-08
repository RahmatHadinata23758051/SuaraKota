import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { signInEmail, verifyTotpCode } from "../lib/auth";

export function LoginPage() {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [needsTotp, setNeedsTotp] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setPending(true);
    try {
      const result = await signInEmail(email.trim(), password);
      if (result.twoFactorRedirect) {
        setNeedsTotp(true);
      } else {
        await queryClient.invalidateQueries({ queryKey: ["me-context"] });
        setSuccessMsg("Berhasil masuk. Token sesi disimpan aman hanya di memori browser.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Gagal masuk ke akun.");
    } finally {
      setPending(false);
    }
  }

  async function handleTotp(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setPending(true);
    try {
      await verifyTotpCode(totpCode.trim());
      setNeedsTotp(false);
      await queryClient.invalidateQueries({ queryKey: ["me-context"] });
      setSuccessMsg("Verifikasi MFA TOTP berhasil untuk sesi ini.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Kode TOTP tidak valid.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto max-w-md rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6">
      <h1 className="text-xl font-bold">Masuk ke SuaraKota</h1>
      <p className="mt-1 text-sm text-[var(--sk-ink-muted)]">
        Gunakan akun warga yang sudah memverifikasi email, atau akun petugas internal dengan MFA
        TOTP.
      </p>

      {errorMsg && (
        <div role="alert" className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div role="status" className="mt-4 rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900 space-y-2">
          <p>{successMsg}</p>
          <div className="flex flex-wrap gap-2 text-xs font-semibold">
            <Link to="/lapor" className="underline">
              Lapor Masalah
            </Link>
            <span>·</span>
            <Link to="/ops" className="underline">
              Antrean Operasional
            </Link>
            <span>·</span>
            <Link to="/analitik" className="underline">
              Analitik Observer
            </Link>
            <span>·</span>
            <Link to="/internal" className="underline">
              Cek status akses
            </Link>
          </div>
        </div>
      )}

      {!needsTotp ? (
        <form onSubmit={handleLogin} className="mt-4 space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-sm font-medium">
              Alamat Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="sk-input mt-1"
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-sm font-medium">
              Kata Sandi
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="sk-input mt-1"
            />
          </div>

          <button type="submit" disabled={pending} className="sk-btn-primary w-full">
            {pending ? "Memproses…" : "Masuk"}
          </button>
        </form>
      ) : (
        <form onSubmit={handleTotp} className="mt-4 space-y-4">
          <div>
            <label htmlFor="login-totp" className="block text-sm font-medium">
              Kode Authenticator (6 digit TOTP)
            </label>
            <input
              id="login-totp"
              type="text"
              inputMode="numeric"
              pattern="[0-9]{6}"
              required
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value)}
              className="sk-input mt-1"
              placeholder="123456"
            />
          </div>

          <button type="submit" disabled={pending} className="sk-btn-primary w-full">
            {pending ? "Memverifikasi…" : "Verifikasi MFA"}
          </button>
        </form>
      )}
    </div>
  );
}
