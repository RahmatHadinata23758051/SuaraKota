import { AccountLayout } from "../components/AccountLayout";
import { Link, useSearch } from "@tanstack/react-router";
import { Eye, EyeOff, Mail, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { resendVerificationEmail, signUpCitizen } from "../lib/auth";
import { parseAuthSearch, verificationCallback } from "../lib/login-flow";

export function RegisterPage() {
  const search = parseAuthSearch(useSearch({ strict: false }));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (errorMsg) errorRef.current?.focus(); }, [errorMsg]);
  useEffect(() => { if (done) doneRef.current?.focus(); }, [done]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setErrorMsg(null); setPending(true);
    try {
      await signUpCitizen({ name: name.trim(), email: email.trim(), phone: phone.trim(), password, callbackURL: verificationCallback(search) });
      setPassword(""); setDone(true);
    } catch (err) { setErrorMsg(err instanceof Error ? err.message : "Pendaftaran belum berhasil. Silakan coba lagi."); }
    finally { setPending(false); }
  }

  async function handleResend() {
    setErrorMsg(null); setNotice(null); setPending(true);
    try {
      await resendVerificationEmail(email.trim(), verificationCallback(search));
      setNotice("Jika alamat ini memerlukan verifikasi, tautan baru telah diminta. Periksa kotak masuk dan folder spam.");
    } catch { setErrorMsg("Tautan belum berhasil diminta. Silakan coba lagi beberapa saat lagi."); }
    finally { setPending(false); }
  }

  return <AccountLayout registration search={search} showSwitch={!done}>
    <div className="flex flex-col gap-6">
      {done ? <>
        <div className="sk-auth-step-icon"><Mail size={25} aria-hidden="true" /></div>
        <div className="flex flex-col gap-2"><h1 ref={doneRef} tabIndex={-1}>Periksa email Anda</h1><p className="text-sm text-[var(--sk-ink-muted)]">Langkah berikutnya adalah memverifikasi alamat email akun Anda.</p></div>
        <ol className="sk-verification-steps"><li>Buka kotak masuk untuk <strong>{email}</strong>, termasuk folder spam.</li><li>Buka tautan verifikasi pada email SuaraKota.</li><li>Masuk ke akun untuk melanjutkan {search.returnTo === "/lapor" ? "pembuatan laporan Anda" : "menggunakan layanan warga"}.</li></ol>
        {search.returnTo === "/lapor" && <p className="sk-field-help">Pendaftaran akun belum mengirimkan laporan. Anda dapat melanjutkannya setelah masuk.</p>}
        <Link to="/masuk" search={{ returnTo: search.returnTo }} className="sk-btn-primary">Masuk setelah verifikasi</Link>
        <button type="button" onClick={handleResend} disabled={pending} className="sk-text-button">{pending ? "Meminta tautan…" : "Belum menerima email? Minta tautan baru"}</button>
      </> : <>
        <div className="flex flex-col gap-2"><h1>Daftar akun warga</h1><p className="text-sm text-[var(--sk-ink-muted)]">Buat akun untuk melapor dan mengikuti perkembangan penanganan.</p></div>
        <form onSubmit={handleSubmit} className="flex flex-col gap-5" aria-busy={pending}>
          <p className="sk-field-help">Semua kolom wajib diisi.</p>
          <div><label htmlFor="reg-name" className="sk-label">Nama Lengkap</label><input id="reg-name" type="text" required autoComplete="name" value={name} onChange={e => setName(e.target.value)} disabled={pending} className="sk-input mt-2" /></div>
          <div><label htmlFor="reg-email" className="sk-label">Alamat Email</label><input id="reg-email" type="email" required autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} disabled={pending} className="sk-input mt-2" aria-describedby="reg-email-help" /><p id="reg-email-help" className="sk-field-help">Gunakan email aktif untuk menerima tautan verifikasi.</p></div>
          <div><label htmlFor="reg-phone" className="sk-label">Nomor Telepon Kontak</label><input id="reg-phone" type="tel" required autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} disabled={pending} className="sk-input mt-2" aria-describedby="reg-phone-help" placeholder="Contoh: 08123456789" /><p id="reg-phone-help" className="sk-field-help">Hanya untuk klarifikasi oleh petugas; tanpa verifikasi SMS OTP dan tidak ditampilkan ke publik.</p></div>
          <div><label htmlFor="reg-password" className="sk-label">Kata Sandi (minimal 8 karakter)</label><div className="sk-password-field"><input id="reg-password" type={showPassword ? "text" : "password"} required minLength={8} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} disabled={pending} className="sk-input" /><button type="button" aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"} aria-pressed={showPassword} aria-controls="reg-password" disabled={pending} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={19} aria-hidden="true" /> : <Eye size={19} aria-hidden="true" />}</button></div></div>
          <button type="submit" disabled={pending} className="sk-btn-primary">{pending ? "Membuat akun…" : "Buat akun warga"}</button>
          <p className="sk-auth-privacy"><ShieldCheck size={16} aria-hidden="true" />Identitas dan kontak Anda tetap privat.</p>
        </form>
      </>}
      {errorMsg && <div ref={errorRef} tabIndex={-1} role="alert" className="sk-auth-error">{errorMsg}</div>}
      {notice && <p role="status" className="sk-auth-notice">{notice}</p>}
    </div>
  </AccountLayout>;
}
