import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LogIn, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { getActorContext } from "../lib/api";
import { signInEmail, verifyTotpCode } from "../lib/auth";

export function LoginPage() {
  const queryClient = useQueryClient();
  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });
  const activeRole = actorQuery.data?.role;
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
    <div className="mx-auto max-w-md sk-card p-6 space-y-4">
      <div className="space-y-1">
        <h1 className="inline-flex items-center gap-2 text-xl font-bold text-[var(--sk-ink)]">
          <LogIn className="h-5 w-5 text-[var(--sk-primary)]" aria-hidden="true" />
          Masuk ke SuaraKota
        </h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">
          Gunakan akun warga yang sudah memverifikasi email, atau akun petugas internal.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {errorMsg}
        </div>
      )}

      {successMsg && (
        <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-sm text-emerald-950 space-y-2">
          <p className="inline-flex items-center gap-1.5 font-medium">
            <ShieldCheck className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            {successMsg}
          </p>
          <div className="flex flex-wrap gap-2 text-xs font-semibold">
            {activeRole === "operator" ? (
              <>
                <Link to="/ops" className="underline">
                  Antrean Operasional
                </Link>
                <span>·</span>
                <Link to="/analitik" className="underline">
                  Analitik
                </Link>
                <span>·</span>
                <Link to="/internal" className="underline">
                  Status Akses
                </Link>
              </>
            ) : activeRole === "observer" ? (
              <>
                <Link to="/analitik" className="underline">
                  Dashboard Analitik
                </Link>
                <span>·</span>
                <Link to="/ops" className="underline">
                  Antrean (Baca-Saja)
                </Link>
                <span>·</span>
                <Link to="/internal" className="underline">
                  Status Akses
                </Link>
              </>
            ) : activeRole === "citizen" ? (
              <>
                <Link to="/lapor" className="underline">
                  Lapor Masalah
                </Link>
                <span>·</span>
                <Link to="/laporan-saya" className="underline">
                  Laporan Saya
                </Link>
                <span>·</span>
                <Link to="/notifikasi" className="underline">
                  Notifikasi
                </Link>
              </>
            ) : (
              <Link to="/" className="underline">
                Ke Beranda
              </Link>
            )}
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
