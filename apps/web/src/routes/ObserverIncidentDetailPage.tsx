import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useParams } from "@tanstack/react-router";
import { ArrowLeft, ClipboardList, Clock, Scale, ShieldCheck } from "lucide-react";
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
      <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
        Memuat detail agregat insiden…
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <div
        role="alert"
        className="mx-auto max-w-xl rounded-lg border border-red-300 bg-red-50 p-6 space-y-3 text-sm text-red-900"
      >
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
      <div className="sk-page-header flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
            <span className="rounded bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
              {d.public_ref}
            </span>
            <span>· Siklus {d.cycle}</span>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-900">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
              Read-Only Non-PII
            </span>
          </div>
          <h1 className="text-xl font-bold text-[var(--sk-ink)]">
            {d.public_title ?? `${d.category_label} (Privat)`}
          </h1>
          <p className="text-xs text-[var(--sk-ink-muted)]">
            Tampilan drill-down Observer bersifat baca-saja dan bebas data pribadi pelapor maupun
            identitas petugas.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={d.status} />
          <Link to="/analitik" className="sk-btn-secondary min-h-[38px] text-xs">
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Kembali ke Analitik
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="sk-card p-5 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
            <Scale className="h-4 w-4 text-[var(--sk-chart-blue)]" aria-hidden="true" />
            Ringkasan Skor & Prioritas
          </h2>
          <p className="text-sm">
            Prioritas Efektif:{" "}
            <strong className="tabular-nums">
              {d.effective_priority ?? "Belum lengkap (triase manual)"}
            </strong>{" "}
            {d.manual_override_active && (
              <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                Override Manual Aktif
              </span>
            )}
          </p>
          <p className="text-xs text-[var(--sk-ink-muted)] tabular-nums">
            AI Max VSI: {d.severity_summary.max_visual_score ?? "—"} · Model:{" "}
            {d.severity_summary.latest_model_version ?? "—"} (Berhasil:{" "}
            {d.severity_summary.succeeded_count}/{d.severity_summary.assessment_count})
          </p>
          {d.priority_breakdown && (
            <div className="grid grid-cols-4 gap-2 pt-1 text-xs tabular-nums">
              <div className="sk-card-muted p-2.5">
                <span className="block text-[var(--sk-ink-muted)]">S</span>
                <strong>{d.priority_breakdown.s_visual ?? "—"}</strong>
              </div>
              <div className="sk-card-muted p-2.5">
                <span className="block text-[var(--sk-ink-muted)]">C</span>
                <strong>{d.priority_breakdown.c_confirmation.toFixed(1)}</strong>
              </div>
              <div className="sk-card-muted p-2.5">
                <span className="block text-[var(--sk-ink-muted)]">R</span>
                <strong>{d.priority_breakdown.r_risk ?? "—"}</strong>
              </div>
              <div className="sk-card-muted p-2.5">
                <span className="block text-[var(--sk-ink-muted)]">W</span>
                <strong>{d.priority_breakdown.w_aging.toFixed(1)}</strong>
              </div>
            </div>
          )}
        </div>

        <div className="sk-card p-5 space-y-3">
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
            <ClipboardList className="h-4 w-4 text-[var(--sk-chart-sky)]" aria-hidden="true" />
            Hitungan Laporan & Reopen
          </h2>
          <div className="space-y-2 text-sm tabular-nums">
            <div className="sk-card-muted p-3">
              <span className="text-xs text-[var(--sk-ink-muted)]">Laporan Warga</span>
              <div className="mt-0.5 font-semibold">
                {d.report_counts.total} total (Diterima: {d.report_counts.accepted}, Pending:{" "}
                {d.report_counts.pending}, Ditolak: {d.report_counts.rejected})
              </div>
            </div>
            <div className="sk-card-muted p-3">
              <span className="text-xs text-[var(--sk-ink-muted)]">Permintaan Reopen</span>
              <div className="mt-0.5 font-semibold">
                {d.reopen_summary.total} total (Disetujui: {d.reopen_summary.approved}, Ditolak:{" "}
                {d.reopen_summary.rejected}, Pending: {d.reopen_summary.pending})
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="sk-card p-5 space-y-3">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
          <Clock className="h-4 w-4 text-[var(--sk-chart-emerald)]" aria-hidden="true" />
          Lini Masa Perubahan Status
        </h2>
        <ul className="space-y-2 text-sm">
          {d.status_timeline.map((ev, idx) => (
            <li
              key={`${ev.occurred_at}-${idx}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--sk-border)] bg-slate-50/70 px-3 py-2"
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
