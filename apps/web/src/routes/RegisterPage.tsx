import { UserPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { signUpCitizen } from "../lib/auth";

export function RegisterPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setPending(true);
    try {
      await signUpCitizen({
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
      });
      setDone(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Pendaftaran gagal.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto max-w-md sk-card p-6 space-y-4">
      <div className="space-y-1">
        <h1 className="inline-flex items-center gap-2 text-xl font-bold text-[var(--sk-ink)]">
          <UserPlus className="h-5 w-5 text-[var(--sk-primary)]" aria-hidden="true" />
          Daftar Akun Warga
        </h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">
          Akun baru memiliki peran warga. Verifikasi dilakukan melalui tautan email, bukan SMS OTP.
        </p>
      </div>

      {errorMsg && (
        <div role="alert" className="mt-4 rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {errorMsg}
        </div>
      )}

      {done ? (
        <div role="status" className="mt-4 rounded border border-green-300 bg-green-50 p-4 text-sm text-green-900">
          Pendaftaran berhasil. Silakan periksa email Anda dan klik tautan verifikasi sebelum
          mengirim laporan.
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div>
            <label htmlFor="reg-name" className="block text-sm font-medium">
              Nama Lengkap
            </label>
            <input
              id="reg-name"
              type="text"
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="sk-input mt-1"
            />
          </div>

          <div>
            <label htmlFor="reg-email" className="block text-sm font-medium">
              Alamat Email
            </label>
            <input
              id="reg-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="sk-input mt-1"
            />
          </div>

          <div>
            <label htmlFor="reg-phone" className="block text-sm font-medium">
              Nomor Telepon Kontak
            </label>
            <input
              id="reg-phone"
              type="tel"
              required
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="sk-input mt-1"
              placeholder="08123456789"
            />
            <p className="mt-1 text-xs text-[var(--sk-ink-muted)]">
              Hanya dipakai petugas bila perlu klarifikasi laporan; tanpa verifikasi SMS OTP dan tidak
              pernah ditampilkan ke publik.
            </p>
          </div>

          <div>
            <label htmlFor="reg-password" className="block text-sm font-medium">
              Kata Sandi (minimal 8 karakter)
            </label>
            <input
              id="reg-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="sk-input mt-1"
            />
          </div>

          <button type="submit" disabled={pending} className="sk-btn-primary w-full">
            {pending ? "Mendaftarkan…" : "Daftar Akun Warga"}
          </button>
        </form>
      )}
    </div>
  );
}
