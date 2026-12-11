import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useState } from "react";
import { ApiRequestError, getMyNotifications, markNotificationRead } from "../lib/api";

const KIND_LABEL: Record<string, string> = {
  incident_verified: "Terverifikasi",
  incident_rejected: "Insiden Ditolak",
  incident_in_progress: "Ditangani",
  incident_resolved: "Selesai",
  incident_reopened: "Dibuka Kembali",
  report_accepted: "Laporan Diterima",
  report_rejected: "Laporan Ditolak",
  reopen_approved: "Reopen Disetujui",
  reopen_rejected: "Reopen Ditolak",
};

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const [unreadOnly, setUnreadOnly] = useState(false);

  const notifQuery = useQuery({
    queryKey: ["my-notifications", unreadOnly],
    queryFn: () => getMyNotifications({ limit: 50, unread_only: unreadOnly }),
    retry: false,
  });

  const markReadMutation = useMutation({
    mutationFn: (id: string) => markNotificationRead(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["my-notifications"] });
    },
  });

  if (notifQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memuat notifikasi Anda…
      </div>
    );
  }

  if (notifQuery.isError) {
    const err = notifQuery.error;
    const isUnauth = err instanceof ApiRequestError && err.status === 401;
    const isForbidden = err instanceof ApiRequestError && err.status === 403;
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h1 className="text-xl font-bold">Notifikasi Warga</h1>
        <p role="alert" className="text-sm text-[var(--sk-ink-muted)]">
          {isUnauth
            ? "Silakan masuk dengan akun warga untuk melihat pembaruan status laporan Anda."
            : isForbidden
              ? "Halaman notifikasi in-app hanya tersedia untuk akun warga terkait laporan pribadinya."
              : err instanceof Error
                ? err.message
                : "Gagal memuat notifikasi."}
        </p>
        {isUnauth && (
          <Link to="/masuk" search={{ returnTo: "/notifikasi" }} className="sk-btn-primary">
            Masuk ke Akun
          </Link>
        )}
      </div>
    );
  }

  const items = notifQuery.data?.data ?? [];
  const unreadCount = notifQuery.data?.meta.unread_count ?? 0;

  return (
    <div className="space-y-6">
      <div className="sk-page-header flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="inline-flex items-center gap-2 text-xl font-bold text-[var(--sk-ink)]">
            <Bell className="h-5 w-5 text-[var(--sk-primary)]" aria-hidden="true" />
            Notifikasi In-App
          </h1>
          <p className="text-sm text-[var(--sk-ink-muted)]">
            Pembaruan status resmi terkait laporan atau pengajuan reopen Anda.{" "}
            <span className="font-semibold text-[var(--sk-ink)]">
              Belum dibaca: {unreadCount}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2" role="group" aria-label="Filter notifikasi">
          <button
            type="button"
            onClick={() => setUnreadOnly(false)}
            className={!unreadOnly ? "sk-btn-primary" : "sk-btn-secondary"}
          >
            Semua
          </button>
          <button
            type="button"
            onClick={() => setUnreadOnly(true)}
            className={unreadOnly ? "sk-btn-primary" : "sk-btn-secondary"}
          >
            Belum Dibaca
          </button>
        </div>
      </div>

      {markReadMutation.isError && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {markReadMutation.error instanceof Error
            ? markReadMutation.error.message
            : "Gagal menandai notifikasi sudah dibaca."}
        </div>
      )}

      {items.length === 0 ? (
        <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-center text-sm text-[var(--sk-ink-muted)]">
          Belum ada notifikasi pada tampilan ini.
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Daftar notifikasi warga">
          {items.map((item) => {
            const isUnread = item.read_at === null;
            const reason =
              typeof item.safe_payload?.reason === "string" ? item.safe_payload.reason : null;
            return (
              <li
                key={item.id}
                className={`rounded-lg border p-4 space-y-2 ${
                  isUnread
                    ? "border-[var(--sk-primary)] bg-sky-50/40"
                    : "border-[var(--sk-border)] bg-[var(--sk-surface)]"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-[var(--sk-surface-muted)] px-2 py-0.5 text-xs font-semibold">
                        {KIND_LABEL[item.kind] ?? item.kind}
                      </span>
                      {isUnread && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                          Baru
                        </span>
                      )}
                      {item.public_ref && (
                        <span className="font-mono text-xs text-[var(--sk-ink-muted)]">
                          Insiden {item.public_ref}
                        </span>
                      )}
                    </div>
                    <h2 className="mt-1 text-base font-semibold">{item.title}</h2>
                  </div>

                  <span className="text-xs text-[var(--sk-ink-muted)]">{item.created_at}</span>
                </div>

                {item.message && <p className="text-sm text-[var(--sk-ink)]">{item.message}</p>}

                {reason && (
                  <p className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800">
                    <strong>Catatan keputusan:</strong> {reason}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                  <div>
                    {(item.kind === "incident_rejected" || item.kind === "report_rejected") ? (
                      typeof item.safe_payload?.report_id === "string" ? (
                        <Link
                          to="/laporan-saya/$reportId"
                          params={{ reportId: item.safe_payload.report_id }}
                          className="font-semibold text-[var(--sk-primary)] underline"
                        >
                          Lihat Detail Laporan Saya
                        </Link>
                      ) : (
                        <Link
                          to="/laporan-saya"
                          className="font-semibold text-[var(--sk-primary)] underline"
                        >
                          Lihat Riwayat Laporan Saya
                        </Link>
                      )
                    ) : (
                      item.public_ref && (
                        <Link
                          to="/insiden/$publicRef"
                          params={{ publicRef: item.public_ref }}
                          className="font-semibold text-[var(--sk-primary)] underline"
                        >
                          Lihat Halaman Publik Insiden
                        </Link>
                      )
                    )}
                  </div>

                  {isUnread ? (
                    <button
                      type="button"
                      disabled={markReadMutation.isPending}
                      onClick={() => markReadMutation.mutate(item.id)}
                      className="sk-btn-secondary text-xs"
                    >
                      Tandai Dibaca
                    </button>
                  ) : (
                    <span className="text-[var(--sk-ink-muted)]">
                      Dibaca pada {item.read_at}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
