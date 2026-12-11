import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ClipboardList, PlusCircle, RotateCcw } from "lucide-react";
import { StatusBadge } from "../components/StatusBadge";
import { ApiRequestError, getMyReopenRequests, getMyReports } from "../lib/api";

const REVIEW_LABEL: Record<string, string> = {
  pending: "Menunggu Review",
  accepted: "Diterima",
  rejected: "Ditolak",
};

const REOPEN_LABEL: Record<string, string> = {
  pending: "Menunggu Review",
  approved: "Disetujui",
  rejected: "Ditolak",
};

export function MyReportsPage() {
  const reportsQuery = useQuery({
    queryKey: ["my-reports"],
    queryFn: () => getMyReports({ limit: 50 }),
    retry: false,
  });

  const reopenQuery = useQuery({
    queryKey: ["my-reopen-requests"],
    queryFn: getMyReopenRequests,
    enabled: reportsQuery.isSuccess,
    retry: false,
  });

  if (reportsQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memuat riwayat laporan Anda…
      </div>
    );
  }

  if (reportsQuery.isError) {
    const isUnauth =
      reportsQuery.error instanceof ApiRequestError && reportsQuery.error.status === 401;
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h1 className="text-xl font-bold">Riwayat Laporan Saya</h1>
        <p role="alert" className="text-sm text-[var(--sk-ink-muted)]">
          {isUnauth
            ? "Silakan masuk dengan akun warga untuk melihat riwayat laporan pribadi Anda."
            : reportsQuery.error instanceof Error
              ? reportsQuery.error.message
              : "Gagal memuat riwayat laporan."}
        </p>
        {isUnauth && (
          <Link to="/masuk" search={{ returnTo: "/laporan-saya" }} className="sk-btn-primary">
            Masuk ke Akun
          </Link>
        )}
      </div>
    );
  }

  const items = reportsQuery.data?.data ?? [];
  const reopenItems = reopenQuery.data ?? [];

  return (
    <div className="space-y-6">
      <div className="sk-page-header flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="inline-flex items-center gap-2 text-xl font-bold text-[var(--sk-ink)]">
            <ClipboardList className="h-5 w-5 text-[var(--sk-primary)]" aria-hidden="true" />
            Riwayat Laporan Saya
          </h1>
          <p className="text-sm text-[var(--sk-ink-muted)]">
            Hanya Anda yang dapat melihat daftar laporan pribadi ini, termasuk laporan yang masih
            menunggu tinjauan atau ditolak beserta alasannya.
          </p>
        </div>
        <Link to="/lapor" className="sk-btn-primary">
          <PlusCircle className="h-4 w-4" aria-hidden="true" />
          Buat Laporan Baru
        </Link>
      </div>

      {items.length === 0 ? (
        <div className="sk-card p-8 text-center text-sm text-[var(--sk-ink-muted)]">
          Anda belum pernah mengirim laporan.
        </div>
      ) : (
        <ul className="space-y-3" aria-label="Daftar laporan pribadi">
          {items.map((rpt) => (
            <li
              key={rpt.report_id}
              className="sk-card p-4 space-y-2 transition-colors hover:border-slate-300"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <span className="text-xs font-mono text-[var(--sk-ink-muted)]">
                    {rpt.reference} → Insiden {rpt.incident.public_ref}
                  </span>
                  <h2 className="text-base font-semibold">
                    {rpt.incident.title ?? rpt.category_label}
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[var(--sk-surface-muted)] px-2.5 py-0.5 text-xs font-semibold">
                    Review: {REVIEW_LABEL[rpt.review_state] ?? rpt.review_state}
                  </span>
                  <StatusBadge status={rpt.incident.status} />
                </div>
              </div>

              {rpt.description && <p className="text-sm text-[var(--sk-ink)]">{rpt.description}</p>}

              {rpt.review_state === "rejected" && rpt.review_reason && (
                <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
                  <strong>Alasan penolakan:</strong> {rpt.review_reason}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--sk-ink-muted)]">
                <span>
                  Dikirim {rpt.created_at} · Sumber lokasi: {rpt.location.source}
                </span>
                <Link
                  to="/laporan-saya/$reportId"
                  params={{ reportId: rpt.report_id }}
                  className="font-semibold text-[var(--sk-primary)] underline"
                >
                  Lihat Detail Laporan
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}

      {reopenItems.length > 0 && (
        <section className="sk-card p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="inline-flex items-center gap-2 text-lg font-bold text-[var(--sk-ink)]">
              <RotateCcw className="h-4 w-4 text-[var(--sk-chart-amber)]" aria-hidden="true" />
              Pengajuan Peninjauan Ulang (Reopen) Saya
            </h2>
            <p className="text-xs text-[var(--sk-ink-muted)]">
              Status permintaan reopen yang Anda ajukan pada insiden berstatus selesai.
            </p>
          </div>
          <ul className="space-y-3" aria-label="Daftar pengajuan reopen saya">
            {reopenItems.map((rr) => (
              <li
                key={rr.reopen_request_id}
                className="rounded-md border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] p-4 space-y-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
                    <span className="rounded bg-white px-1.5 py-0.5 font-mono font-semibold text-[var(--sk-ink)]">
                      {rr.public_ref}
                    </span>
                    <span>· Siklus #{rr.cycle}</span>
                    <span>· Diajukan {rr.created_at}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-white px-2 py-0.5 text-xs font-semibold text-[var(--sk-ink)]">
                      {REOPEN_LABEL[rr.status] ?? rr.status}
                    </span>
                    <StatusBadge status={rr.incident_status} />
                  </div>
                </div>
                <p className="text-[var(--sk-ink)]">{rr.reason}</p>
                {rr.decision_reason && (
                  <p className="rounded border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800">
                    <strong>Alasan keputusan petugas:</strong> {rr.decision_reason}
                  </p>
                )}
                <div className="pt-1 text-xs">
                  <Link
                    to="/insiden/$publicRef"
                    params={{ publicRef: rr.public_ref }}
                    className="font-semibold text-[var(--sk-primary)] underline"
                  >
                    Lihat Insiden Publik
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
