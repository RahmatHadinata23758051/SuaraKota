import { AccountLayout } from "../components/AccountLayout";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowRight, Eye, EyeOff, Mail, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { getActorContext } from "../lib/api";
import { AuthRequestError, resendVerificationEmail, signInEmail, signOutSession, verifyTotpCode } from "../lib/auth";
import { loginDestination, parseAuthSearch, verificationCallback } from "../lib/login-flow";

export function LoginPage() {
  const search = parseAuthSearch(useSearch({ strict: false }));
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const actorQuery = useQuery({ queryKey: ["me-context"], queryFn: getActorContext, retry: false });
  const [stage, setStage] = useState<"credentials" | "totp" | "verification">("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const totpRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (errorMsg) errorRef.current?.focus(); }, [errorMsg]);
  useEffect(() => {
    if (stage === "totp" && !pending && !errorMsg) totpRef.current?.focus();
  }, [stage, pending, errorMsg]);

  async function continueToAccount() {
    const actor = await getActorContext();
    // Discard data belonging to an earlier identity before entering the new account.
    queryClient.clear();
    queryClient.setQueryData(["me-context"], actor);
    await navigate({ to: loginDestination(actor), replace: true });
  }

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setErrorMsg(null); setNotice(null); setPending(true);
    try {
      const result = await signInEmail(email.trim(), password);
      setPassword("");
      if (result.twoFactorRedirect) setStage("totp");
      else await continueToAccount();
    } catch (err) {
      if (err instanceof AuthRequestError && err.code === "EMAIL_NOT_VERIFIED") {
        setPassword(""); setStage("verification");
      }
      setErrorMsg(err instanceof Error ? err.message : "Belum berhasil masuk. Periksa koneksi Anda dan coba lagi.");
    } finally { setPending(false); }
  }

  async function handleTotp(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setErrorMsg(null); setPending(true);
    try { await verifyTotpCode(totpCode.trim()); setTotpCode(""); await continueToAccount(); }
    catch { setErrorMsg("Kode belum dapat diverifikasi. Gunakan kode 6 digit terbaru dari aplikasi autentikator Anda, lalu coba lagi."); }
    finally { setPending(false); }
  }

  async function handleResend(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null); setNotice(null); setPending(true);
    try {
      await resendVerificationEmail(email.trim(), verificationCallback(search));
      setNotice("Jika alamat ini memerlukan verifikasi, tautan baru telah diminta. Periksa kotak masuk dan folder spam Anda.");
    } catch { setErrorMsg("Permintaan tautan belum berhasil. Periksa alamat email dan koneksi Anda, lalu coba lagi."); }
    finally { setPending(false); }
  }

  async function handleOtherAccount() {
    setPending(true); setErrorMsg(null);
    try {
      await signOutSession(); queryClient.clear();
      setStage("credentials"); setPassword(""); setTotpCode(""); setNotice(null);
    } catch { setErrorMsg("Belum berhasil mengganti akun. Periksa koneksi Anda dan coba lagi."); }
    finally { setPending(false); }
  }

  const title = stage === "totp" ? "Verifikasi keamanan" : stage === "verification" ? "Verifikasi email Anda" : "Masuk ke SuaraKota";
  const purpose = "Masuk dengan email dan kata sandi akun Anda.";

  return <AccountLayout search={search} showSwitch={stage === "credentials"}>
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1>{title}</h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">{stage === "totp" ? "Langkah 2 dari 2. Masukkan kode dari aplikasi autentikator untuk melanjutkan." : stage === "verification" ? "Buka tautan pada email verifikasi sebelum masuk dan mengirim laporan." : purpose}</p>
      </div>
      {stage === "credentials" && search.verified && !search.error && <p role="status" className="sk-auth-notice">Tautan verifikasi telah diproses. Silakan masuk untuk melanjutkan.</p>}
      {stage === "credentials" && search.error && <p role="alert" className="sk-auth-notice">Tautan verifikasi tidak valid atau sudah kedaluwarsa. Masuk dengan email dan kata sandi untuk meminta tautan baru.</p>}
      {errorMsg && <div ref={errorRef} tabIndex={-1} role="alert" className="sk-auth-error">{errorMsg}</div>}
      {notice && <p role="status" className="sk-auth-notice">{notice}</p>}

      {stage === "verification" ? <>
        <div className="sk-auth-instructions"><Mail size={22} aria-hidden="true" /><p>Periksa email, buka tautan verifikasi, lalu kembali ke halaman masuk. Nomor telepon tidak memerlukan kode SMS.</p></div>
        <form onSubmit={handleResend} className="flex flex-col gap-4">
          <div><label htmlFor="verify-email" className="sk-label">Alamat Email</label><input id="verify-email" type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} disabled={pending} className="sk-input mt-1" /></div>
          <button className="sk-btn-secondary" type="submit" disabled={pending}>{pending ? "Meminta tautan…" : "Kirim ulang tautan verifikasi"}</button>
        </form>
        <button type="button" className="sk-btn-primary" disabled={pending} onClick={() => { setStage("credentials"); setErrorMsg(null); setNotice(null); }}>Kembali ke masuk<ArrowRight size={17} aria-hidden="true" /></button>
      </> : stage === "totp" ? <form onSubmit={handleTotp} className="flex flex-col gap-5">
        <div><label htmlFor="login-totp" className="sk-label">Kode autentikator</label><input ref={totpRef} id="login-totp" type="text" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required autoFocus value={totpCode} onChange={e => setTotpCode(e.target.value.replace(/\D/g, ""))} disabled={pending} className="sk-input sk-auth-code mt-2" aria-describedby="totp-help" /><p id="totp-help" className="sk-field-help">Gunakan 6 digit terbaru dari aplikasi autentikator, bukan SMS.</p></div>
        <button type="submit" disabled={pending} className="sk-btn-primary">{pending ? "Memverifikasi…" : "Verifikasi dan lanjutkan"}<ArrowRight size={17} aria-hidden="true" /></button>
        <button type="button" onClick={handleOtherAccount} disabled={pending} className="sk-text-button">Gunakan akun lain</button>
      </form> : actorQuery.isSuccess ? <div className="flex flex-col gap-4">
        <div className="sk-auth-instructions"><ShieldCheck size={22} aria-hidden="true" /><p>Anda sudah masuk sebagai {actorQuery.data.role === "citizen" ? "warga" : actorQuery.data.role === "operator" ? "operator" : "observer"}. Lanjutkan ke layanan akun Anda.</p></div>
        <button type="button" disabled={pending} className="sk-btn-primary" onClick={async () => { setPending(true); setErrorMsg(null); try { await continueToAccount(); } catch { setErrorMsg("Sesi belum dapat diperiksa. Coba lagi atau gunakan akun lain."); } finally { setPending(false); } }}>{pending ? "Menyiapkan halaman…" : "Lanjutkan ke akun"}<ArrowRight size={17} aria-hidden="true" /></button>
        <button type="button" disabled={pending} className="sk-text-button" onClick={handleOtherAccount}>Gunakan akun lain</button>
      </div> : <form onSubmit={handleLogin} className="flex flex-col gap-5" aria-busy={pending}>
        <div><label htmlFor="login-email" className="sk-label">Alamat Email</label><input id="login-email" type="email" required autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} disabled={pending} className="sk-input mt-2" placeholder="nama@contoh.id" /></div>
        <div><label htmlFor="login-password" className="sk-label">Kata Sandi</label><div className="sk-password-field"><input id="login-password" type={showPassword ? "text" : "password"} required autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} disabled={pending} className="sk-input" /><button type="button" aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"} aria-pressed={showPassword} aria-controls="login-password" onClick={() => setShowPassword(!showPassword)} disabled={pending}>{showPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button></div></div>
        <button type="submit" disabled={pending || actorQuery.isLoading} className="sk-btn-primary">{pending ? "Menyiapkan akun…" : actorQuery.isLoading ? "Memeriksa sesi…" : "Masuk dan lanjutkan"}<ArrowRight size={17} aria-hidden="true" /></button>
        <p className="sk-auth-privacy"><ShieldCheck size={16} aria-hidden="true" />Identitas dan kontak Anda tetap privat.</p>
      </form>}
    </div>
  </AccountLayout>;
}
