import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import {
  ApiRequestError,
  createReopenRequest,
  getActorContext,
  getPublicIncidentDetail,
  uploadStagedMedia,
} from "../lib/api";

export function IncidentDetailPage() {
  const { publicRef } = useParams({ strict: false }) as { publicRef: string };

  const detailQuery = useQuery({
    queryKey: ["public-incident-detail", publicRef],
    queryFn: () => getPublicIncidentDetail(publicRef),
    enabled: Boolean(publicRef),
    retry: false,
  });

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const [reopenReason, setReopenReason] = useState("");
  const [reopenMediaIds, setReopenMediaIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [reopenErr, setReopenErr] = useState<string | null>(null);
  const [reopenDone, setReopenDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleReopenFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setReopenErr(null);
    setUploading(true);
    try {
      const staged = await uploadStagedMedia(file);
      setReopenMediaIds((prev) => [...prev.slice(0, 2), staged.media_id]);
    } catch (err) {
      setReopenErr(err instanceof Error ? err.message : "Gagal mengunggah foto kondisi terbaru.");
    } finally {
      setUploading(false);
    }
  }

  async function handleReopenSubmit(e: FormEvent) {
    e.preventDefault();
    setReopenErr(null);
    if (reopenMediaIds.length === 0) {
      setReopenErr("Unggah minimal 1 foto terbaru untuk mengajukan peninjauan ulang.");
      return;
    }
    setSubmitting(true);
    try {
      await createReopenRequest(
        publicRef,
        { reason: reopenReason.trim(), media_ids: reopenMediaIds },
        crypto.randomUUID()
      );
      setReopenDone(true);
    } catch (err) {
      setReopenErr(err instanceof Error ? err.message : "Gagal mengajukan peninjauan ulang.");
    } finally {
      setSubmitting(false);
    }
  }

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

  const isVerifiedCitizen =
    actorQuery.isSuccess && actorQuery.data.role === "citizen" && actorQuery.data.email_verified;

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

      {item.status === "resolved" && (
        <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
          <h2 className="text-base font-semibold">Ajukan Peninjauan Ulang (Reopen)</h2>
          <p className="text-xs text-[var(--sk-ink-muted)]">
            Jika masalah kembali muncul setelah dinyatakan Selesai, warga terverifikasi dapat
            mengajukan peninjauan ulang dengan foto terbaru. Pengajuan reopen tidak mengubah status
            Selesai sampai ditinjau operator.
          </p>

          {!isVerifiedCitizen ? (
            <p className="text-sm text-[var(--sk-ink-muted)]">
              <Link to="/masuk" className="font-semibold text-[var(--sk-primary)] underline">
                Masuk dengan akun warga terverifikasi
              </Link>{" "}
              untuk mengajukan peninjauan ulang.
            </p>
          ) : reopenDone ? (
            <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900">
              Permintaan peninjauan ulang terkirim dan berstatus menunggu review operator. Status
              insiden tetap Selesai hingga operator menyetujui.
            </div>
          ) : (
            <form onSubmit={handleReopenSubmit} className="space-y-3">
              <div>
                <label htmlFor="reopen-photo" className="block text-sm font-medium">
                  Foto Kondisi Terbaru (minimal 1 foto)
                </label>
                <input
                  id="reopen-photo"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={handleReopenFile}
                  disabled={uploading || reopenMediaIds.length >= 3}
                  className="mt-1 block w-full text-sm"
                />
                {reopenMediaIds.length > 0 && (
                  <p className="mt-1 text-xs text-green-900">
                    {reopenMediaIds.length} foto siap dilampirkan.
                  </p>
                )}
              </div>
              <div>
                <label htmlFor="reopen-reason" className="block text-sm font-medium">
                  Alasan Peninjauan Ulang
                </label>
                <textarea
                  id="reopen-reason"
                  required
                  rows={2}
                  maxLength={1000}
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  className="sk-input mt-1"
                  placeholder="Jelaskan kondisi terkini di lokasi."
                />
              </div>
              {reopenErr && (
                <p role="alert" className="text-xs text-red-800">
                  {reopenErr}
                </p>
              )}
              <button type="submit" disabled={submitting || uploading} className="sk-btn-secondary">
                {submitting ? "Mengirim…" : "Kirim Pengajuan Reopen"}
              </button>
            </form>
          )}
        </section>
      )}
    </div>
  );
}
