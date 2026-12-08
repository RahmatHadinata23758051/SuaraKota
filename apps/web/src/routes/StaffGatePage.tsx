import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ApiRequestError, getActorContext } from "../lib/api";
import { signOutSession } from "../lib/auth";

export function StaffGatePage() {
  const queryClient = useQueryClient();

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  async function handleSignOut() {
    await signOutSession();
    await queryClient.invalidateQueries({ queryKey: ["me-context"] });
  }

  return (
    <div className="mx-auto max-w-xl rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
      <h1 className="text-xl font-bold">Pemeriksaan Akses Internal & MFA Sesi</h1>
      <p className="text-sm text-[var(--sk-ink-muted)]">
        Akses operator dan observer diverifikasi langsung terhadap sesi aktif dan jaminan MFA di
        server, bukan klaim klien.
      </p>

      {actorQuery.isLoading && <p className="text-sm">Memeriksa sesi aktif…</p>}

      {actorQuery.isError && (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 space-y-2">
          <p className="font-semibold">
            {actorQuery.error instanceof ApiRequestError
              ? actorQuery.error.message
              : "Sesi belum terautentikasi."}
          </p>
          <Link to="/masuk" className="sk-btn-primary">
            Masuk Terlebih Dahulu
          </Link>
        </div>
      )}

      {actorQuery.isSuccess && (
        <div className="space-y-4">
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
          </dl>

          {actorQuery.data.role === "citizen" && (
            <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
              Akun warga tidak memiliki akses ke antrean internal operator maupun analitik observer
              (ditolak otomatis dengan HTTP 403).
            </div>
          )}

          {(actorQuery.data.role === "operator" || actorQuery.data.role === "observer") &&
            !actorQuery.data.mfa_verified_in_session && (
              <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
                Sesi internal Anda belum memiliki verifikasi MFA TOTP aktif. Selesaikan verifikasi TOTP
                di halaman masuk agar rute internal dapat diakses.
              </div>
            )}

          {(actorQuery.data.role === "operator" || actorQuery.data.role === "observer") &&
            actorQuery.data.mfa_verified_in_session && (
              <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900 space-y-2">
                <p>
                  Otorisasi sesi internal valid untuk peran{" "}
                  <strong>{actorQuery.data.role}</strong>.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Link to="/analitik" className="sk-btn-primary text-xs">
                    Buka Analitik Observer
                  </Link>
                  {actorQuery.data.role === "operator" && (
                    <Link to="/ops" className="sk-btn-secondary text-xs">
                      Buka Antrean Operasional
                    </Link>
                  )}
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
