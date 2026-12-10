import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useParams } from "@tanstack/react-router";
import { ArrowLeft, Clock, FileText, Image as ImageIcon } from "lucide-react";
import { AuthenticatedMediaImage } from "../components/AuthenticatedMediaImage";
import { StatusBadge } from "../components/StatusBadge";
import { ApiRequestError, getMyReportDetail } from "../lib/api";

export function MyReportDetailPage() {
  const { reportId } = useParams({ strict: false }) as { reportId: string };

  const detailQuery = useQuery({
    queryKey: ["my-report-detail", reportId],
    queryFn: () => getMyReportDetail(reportId),
    enabled: Boolean(reportId),
    retry: false,
  });

  if (detailQuery.isLoading) {
    return (
      <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
        Memuat detail laporan Anda…
      </div>
    );
  }

  if (detailQuery.isError) {
    const msg =
      detailQuery.error instanceof ApiRequestError && detailQuery.error.status === 404
        ? "Laporan tidak ditemukan atau bukan milik akun Anda."
        : "Gagal memuat detail laporan.";
    return (
      <div className="sk-card space-y-4 p-6">
        <p role="alert" className="text-sm text-red-900">
          {msg}
        </p>
        <Link to="/laporan-saya" className="sk-btn-secondary">
          Kembali ke Riwayat Saya
        </Link>
      </div>
    );
  }

  const rpt = detailQuery.data;
  if (!rpt) return null;

  return (
    <div className="space-y-6">
      <Link
        to="/laporan-saya"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--sk-primary)] hover:underline"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Kembali ke Riwayat Laporan Saya
      </Link>

      <section className="sk-page-header space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <span className="inline-block rounded bg-slate-100 px-2 py-0.5 text-xs font-mono font-medium text-slate-700">
              {rpt.reference} · Insiden {rpt.incident.public_ref}
            </span>
            <h1 className="text-xl font-bold text-[var(--sk-ink)]">
              {rpt.incident.title ?? rpt.category_label}
            </h1>
          </div>
          <StatusBadge status={rpt.incident.status} />
        </div>

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Status Review Laporan</dt>
            <dd className="mt-0.5 text-sm font-semibold">{rpt.review_state}</dd>
          </div>
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Visibilitas Insiden</dt>
            <dd className="mt-0.5 text-sm font-semibold">{rpt.incident.visibility}</dd>
          </div>
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Koordinat Kiriman</dt>
            <dd className="mt-0.5 font-mono text-xs">
              {rpt.location.lat.toFixed(5)}, {rpt.location.lng.toFixed(5)} ({rpt.location.source})
            </dd>
          </div>
        </dl>

        {rpt.description && <p className="text-sm text-[var(--sk-ink)]">{rpt.description}</p>}

        {rpt.review_reason && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            <strong>Catatan Review:</strong> {rpt.review_reason}
          </div>
        )}

        {rpt.incident.visibility === "published" && (
          <div>
            <Link
              to="/insiden/$publicRef"
              params={{ publicRef: rpt.incident.public_ref }}
              className="text-sm font-semibold text-[var(--sk-primary)] underline"
            >
              Lihat Halaman Publik Insiden {rpt.incident.public_ref}
            </Link>
          </div>
        )}
      </section>

      <section className="sk-card p-6 space-y-3">
        <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
          <ImageIcon className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
          Foto Bukti yang Anda Kirim
        </h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {rpt.media.map((m) => (
            <figure key={m.id} className="overflow-hidden rounded-lg border border-[var(--sk-border)] bg-white">
              <AuthenticatedMediaImage
                mediaId={m.id}
                alt={`Foto laporan ${rpt.reference}`}
                className="h-48 w-full object-cover"
              />
              <figcaption className="bg-[var(--sk-surface-muted)] px-3 py-2 text-xs text-[var(--sk-ink-muted)]">
                {m.width}×{m.height} px · Moderasi: <strong>{m.moderation_state}</strong>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="sk-card p-6 space-y-3">
        <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
          <Clock className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
          Linimasa Publik Insiden Terkait
        </h2>
        {rpt.public_timeline.length === 0 ? (
          <p className="inline-flex items-center gap-1.5 text-sm text-[var(--sk-ink-muted)]">
            <FileText className="h-4 w-4" aria-hidden="true" />
            Belum ada pembaruan publik yang diterbitkan.
          </p>
        ) : (
          <ol className="space-y-3">
            {rpt.public_timeline.map((ev, idx) => (
              <li
                key={`${ev.published_at}-${idx}`}
                className="rounded-md border border-[var(--sk-border)] bg-slate-50/70 p-3 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge status={ev.status} />
                  <span className="font-mono text-xs text-[var(--sk-ink-muted)]">{ev.published_at}</span>
                </div>
                <p className="mt-2 text-[var(--sk-ink)]">{ev.summary}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
