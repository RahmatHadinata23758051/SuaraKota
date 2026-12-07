import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { StatusBadge } from "../components/StatusBadge";
import {
  ApiRequestError,
  fetchAuthorizedMediaObjectUrl,
  getMyReportDetail,
} from "../lib/api";

function AuthorizedPhoto({ mediaId, alt }: { mediaId: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [err, setErr] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;
    fetchAuthorizedMediaObjectUrl(mediaId)
      .then((url) => {
        createdUrl = url;
        if (active) setSrc(url);
      })
      .catch(() => {
        if (active) setErr(true);
      });
    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [mediaId]);

  if (err) {
    return (
      <div className="flex h-48 items-center justify-center bg-[var(--sk-surface-muted)] text-xs text-[var(--sk-ink-muted)]">
        Foto tidak tersedia
      </div>
    );
  }
  if (!src) {
    return (
      <div className="flex h-48 items-center justify-center bg-[var(--sk-surface-muted)] text-xs text-[var(--sk-ink-muted)]">
        Memuat foto privat…
      </div>
    );
  }
  return <img src={src} alt={alt} className="h-48 w-full object-cover" />;
}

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
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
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
      <div className="space-y-4 rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6">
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
      <Link to="/laporan-saya" className="text-sm font-medium text-[var(--sk-primary)] underline">
        ← Kembali ke Riwayat Laporan Saya
      </Link>

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <span className="text-xs font-mono text-[var(--sk-ink-muted)]">
              {rpt.reference} · Insiden {rpt.incident.public_ref}
            </span>
            <h1 className="text-xl font-bold">{rpt.incident.title ?? rpt.category_label}</h1>
          </div>
          <StatusBadge status={rpt.incident.status} />
        </div>

        <dl className="grid grid-cols-1 gap-3 rounded bg-[var(--sk-surface-muted)] p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Status Review Laporan</dt>
            <dd className="font-semibold">{rpt.review_state}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Visibilitas Insiden</dt>
            <dd className="font-semibold">{rpt.incident.visibility}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Koordinat Kiriman</dt>
            <dd className="font-mono text-xs">
              {rpt.location.lat.toFixed(5)}, {rpt.location.lng.toFixed(5)} ({rpt.location.source})
            </dd>
          </div>
        </dl>

        {rpt.description && <p className="text-sm">{rpt.description}</p>}

        {rpt.review_reason && (
          <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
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

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-semibold">Foto Bukti yang Anda Kirim</h2>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {rpt.media.map((m) => (
            <figure key={m.id} className="overflow-hidden rounded border border-[var(--sk-border)]">
              <AuthorizedPhoto mediaId={m.id} alt={`Foto laporan ${rpt.reference}`} />
              <figcaption className="bg-[var(--sk-surface-muted)] px-3 py-1.5 text-xs text-[var(--sk-ink-muted)]">
                {m.width}×{m.height} px · Moderasi: {m.moderation_state}
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-semibold">Linimasa Publik Insiden Terkait</h2>
        {rpt.public_timeline.length === 0 ? (
          <p className="text-sm text-[var(--sk-ink-muted)]">
            Belum ada pembaruan publik yang diterbitkan.
          </p>
        ) : (
          <ol className="space-y-2">
            {rpt.public_timeline.map((t, idx) => (
              <li
                key={`${t.published_at}-${idx}`}
                className="rounded border border-[var(--sk-border)] p-3 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge status={t.status} />
                  <span className="text-xs text-[var(--sk-ink-muted)]">{t.published_at}</span>
                </div>
                <p className="mt-1">{t.summary}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
