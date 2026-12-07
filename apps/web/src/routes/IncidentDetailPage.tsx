import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import { ApiRequestError, getPublicIncidentDetail } from "../lib/api";

export function IncidentDetailPage() {
  const { publicRef } = useParams({ strict: false }) as { publicRef: string };

  const detailQuery = useQuery({
    queryKey: ["public-incident-detail", publicRef],
    queryFn: () => getPublicIncidentDetail(publicRef),
    enabled: Boolean(publicRef),
    retry: false,
  });

  if (detailQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memuat detail insiden…
      </div>
    );
  }

  if (detailQuery.isError) {
    const msg =
      detailQuery.error instanceof ApiRequestError && detailQuery.error.status === 404
        ? "Insiden publik tidak ditemukan atau belum dipublikasikan."
        : "Gagal memuat detail insiden publik.";
    return (
      <div className="space-y-4 rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6">
        <p role="alert" className="text-sm text-red-900">
          {msg}
        </p>
        <Link to="/" className="sk-btn-secondary">
          Kembali ke Beranda
        </Link>
      </div>
    );
  }

  const item = detailQuery.data;
  if (!item) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/" className="text-sm font-medium text-[var(--sk-primary)] underline">
          ← Kembali ke Daftar Insiden
        </Link>
      </div>

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <span className="text-xs font-mono text-[var(--sk-ink-muted)]">{item.public_ref}</span>
            <h1 className="text-xl font-bold text-[var(--sk-ink)]">{item.title}</h1>
            <p className="mt-1 text-xs text-[var(--sk-ink-muted)]">
              Kategori: {item.category} · Pembaruan terakhir: {item.last_update_at}
            </p>
          </div>
          <StatusBadge status={item.status} />
        </div>

        <dl className="grid grid-cols-1 gap-3 rounded bg-[var(--sk-surface-muted)] p-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Konfirmasi Akun Terverifikasi</dt>
            <dd className="font-semibold">{item.community_count} akun</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Dipublikasikan</dt>
            <dd className="font-semibold">{item.published_at ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Koordinat Publik Aman</dt>
            <dd className="font-mono text-xs">
              {item.location.lat.toFixed(5)}, {item.location.lng.toFixed(5)}
            </dd>
          </div>
        </dl>

        <IncidentMap
          centerLat={item.location.lat}
          centerLng={item.location.lng}
          markers={[
            {
              public_ref: item.public_ref,
              title: item.title,
              lat: item.location.lat,
              lng: item.location.lng,
              status: item.status,
            },
          ]}
          ariaLabel={`Peta lokasi untuk insiden ${item.public_ref}`}
        />
      </section>

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-semibold">Linimasa Penanganan Publik</h2>
        {item.timeline.length === 0 ? (
          <p className="text-sm text-[var(--sk-ink-muted)]">
            Belum ada pembaruan publik yang dipublikasikan untuk insiden ini.
          </p>
        ) : (
          <ol className="space-y-3">
            {item.timeline.map((ev, idx) => (
              <li
                key={`${ev.published_at}-${idx}`}
                className="rounded border border-[var(--sk-border)] p-3 text-sm"
              >
                <div className="flex items-center justify-between gap-2">
                  <StatusBadge status={ev.status} />
                  <span className="text-xs text-[var(--sk-ink-muted)]">{ev.published_at}</span>
                </div>
                <p className="mt-2 text-[var(--sk-ink)]">{ev.summary}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-semibold">Dokumentasi Foto yang Disetujui Publik</h2>
        {item.media.length === 0 ? (
          <p className="text-sm text-[var(--sk-ink-muted)]">
            Belum ada dokumentasi foto yang disetujui untuk ditampilkan ke publik.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {item.media.map((m) => (
              <figure key={m.id} className="overflow-hidden rounded border border-[var(--sk-border)]">
                <img
                  src={`/api/v1/media/${m.id}`}
                  alt={`Foto terverifikasi untuk ${item.public_ref} (${m.kind})`}
                  className="h-56 w-full object-cover"
                />
                <figcaption className="bg-[var(--sk-surface-muted)] px-3 py-1.5 text-xs text-[var(--sk-ink-muted)]">
                  Foto turunan terpublikasi (metadata EXIF telah dihapus)
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
