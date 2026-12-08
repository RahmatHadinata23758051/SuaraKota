import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { StatusBadge } from "../components/StatusBadge";
import { ApiRequestError, getAnalyticsIncidentDetail } from "../lib/api";

export function ObserverIncidentDetailPage() {
  const { incidentId } = useParams({ from: "/analitik/insiden/$incidentId" });

  const detailQuery = useQuery({
    queryKey: ["analytics-incident-detail", incidentId],
    queryFn: () => getAnalyticsIncidentDetail(incidentId),
    retry: false,
  });

  if (detailQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memuat detail agregat insiden…
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <div role="alert" className="mx-auto max-w-xl rounded-lg border border-red-300 bg-red-50 p-6 space-y-3 text-sm text-red-900">
        <h1 className="text-lg font-bold">Gagal Memuat Drill-Down Insiden</h1>
        <p>
          {detailQuery.error instanceof ApiRequestError
            ? detailQuery.error.message
            : "Akses ditolak atau insiden tidak ditemukan."}
        </p>
        <Link to="/analitik" className="sk-btn-secondary">
          Kembali ke Analitik
        </Link>
      </div>
    );
  }

  const d = detailQuery.data;
  if (!d) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6">
        <div>
          <span className="font-mono text-xs text-[var(--sk-ink-muted)]">
            {d.public_ref} · Siklus {d.cycle}
          </span>
          <h1 className="text-xl font-bold">{d.public_title ?? `${d.category_label} (Privat)`}</h1>
          <p className="mt-1 text-xs text-[var(--sk-ink-muted)]">
            Tampilan drill-down Observer bersifat baca-saja dan bebas data pribadi pelapor maupun
            identitas petugas.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={d.status} />
          <Link to="/analitik" className="sk-btn-secondary text-xs">
            Kembali ke Analitik
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-5 space-y-2">
          <h2 className="text-base font-bold">Ringkasan Skor & Prioritas</h2>
          <p className="text-sm">
            Prioritas Efektif: <strong>{d.effective_priority ?? "Belum lengkap (triase manual)"}</strong>{" "}
            {d.manual_override_active && "(Override Manual Aktif)"}
          </p>
          <p className="text-xs text-[var(--sk-ink-muted)]">
            AI Max VSI: {d.severity_summary.max_visual_score ?? "—"} · Model:{" "}
            {d.severity_summary.latest_model_version ?? "—"} (Berhasil:{" "}
            {d.severity_summary.succeeded_count}/{d.severity_summary.assessment_count})
          </p>
          {d.priority_breakdown && (
            <div className="grid grid-cols-4 gap-2 pt-2 text-xs">
              <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                S: <strong>{d.priority_breakdown.s_visual ?? "—"}</strong>
              </div>
              <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                C: <strong>{d.priority_breakdown.c_confirmation.toFixed(1)}</strong>
              </div>
              <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                R: <strong>{d.priority_breakdown.r_risk ?? "—"}</strong>
              </div>
              <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                W: <strong>{d.priority_breakdown.w_aging.toFixed(1)}</strong>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-5 space-y-2">
          <h2 className="text-base font-bold">Hitungan Laporan & Reopen</h2>
          <p className="text-sm">
            Laporan Warga: {d.report_counts.total} (Diterima: {d.report_counts.accepted}, Pending:{" "}
            {d.report_counts.pending}, Ditolak: {d.report_counts.rejected})
          </p>
          <p className="text-sm">
            Permintaan Reopen: {d.reopen_summary.total} (Disetujui: {d.reopen_summary.approved},
            Ditolak: {d.reopen_summary.rejected}, Pending: {d.reopen_summary.pending})
          </p>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-5 space-y-3">
        <h2 className="text-base font-bold">Lini Masa Perubahan Status</h2>
        <ul className="space-y-2 text-sm">
          {d.status_timeline.map((ev, idx) => (
            <li
              key={`${ev.occurred_at}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--sk-border)]/50 pb-1.5"
            >
              <span>
                Siklus {ev.cycle}: {ev.from_status ?? "awal"} → <strong>{ev.to_status}</strong>
              </span>
              <span className="font-mono text-xs text-[var(--sk-ink-muted)]">{ev.occurred_at}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
