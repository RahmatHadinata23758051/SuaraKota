import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import {
  ApiRequestError,
  getActorContext,
  getCategories,
  getNearbyCandidates,
  submitReport,
  uploadStagedMedia,
} from "../lib/api";
import type {
  CreateReportResponse,
  LocationSource,
  StagedMediaResult,
} from "../lib/types";

const DEFAULT_LAT = -5.39714;
const DEFAULT_LNG = 105.26679;

export function ReportCreatePage() {
  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: getCategories,
  });

  const [category, setCategory] = useState("road_damage");
  const [lat, setLat] = useState<number>(DEFAULT_LAT);
  const [lng, setLng] = useState<number>(DEFAULT_LNG);
  const [accuracyM, setAccuracyM] = useState<number | null>(null);
  const [locationConfirmed, setLocationConfirmed] = useState(false);
  const [locationSource, setLocationSource] = useState<LocationSource>("manual_pin");
  const [radiusM, setRadiusM] = useState<number>(15);
  const [selectedExistingRef, setSelectedExistingRef] = useState<string | null>(null);
  const [stagedMedia, setStagedMedia] = useState<StagedMediaResult[]>([]);
  const [description, setDescription] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());

  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submittedResult, setSubmittedResult] = useState<CreateReportResponse | null>(null);

  const validCoords =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180;

  const nearbyQuery = useQuery({
    queryKey: ["nearby-candidates", category, lat, lng, radiusM],
    queryFn: () => getNearbyCandidates({ category, lat, lng, radius_m: radiusM }),
    enabled: Boolean(category) && validCoords && locationConfirmed,
  });

  function handleRequestGps() {
    setGeoStatus(null);
    if (!navigator.geolocation) {
      setGeoStatus("Peramban tidak mendukung geolokasi. Atur titik koordinat secara manual.");
      return;
    }
    setGeoStatus("Mengambil lokasi GPS…");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLat(Number(pos.coords.latitude.toFixed(6)));
        setLng(Number(pos.coords.longitude.toFixed(6)));
        setLocationConfirmed(true);
        setAccuracyM(Math.round(pos.coords.accuracy));
        setLocationSource("gps");
        setSelectedExistingRef(null);
        setGeoStatus(`Lokasi GPS terdeteksi (akurasi ±${Math.round(pos.coords.accuracy)} m).`);
      },
      () => {
        setGeoStatus("Gagal mengambil GPS. Silakan geser pin peta atau isi koordinat manual.");
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  function handleMapPick(pickedLat: number, pickedLng: number) {
    setLocationConfirmed(true);
    setLat(pickedLat);
    setLng(pickedLng);
    setLocationSource(locationSource === "gps" || locationSource === "gps_adjusted" ? "gps_adjusted" : "manual_pin");
    setSelectedExistingRef(null);
  }

  async function handleFileSelect(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0) return;

    if (stagedMedia.length + files.length > 3) {
      setUploadError("Maksimal 3 foto per laporan.");
      return;
    }

    setUploadError(null);
    setUploading(true);
    try {
      for (const file of files) {
        const staged = await uploadStagedMedia(file);
        setStagedMedia((prev) => [...prev, staged]);
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Gagal mengunggah foto.");
    } finally {
      setUploading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);

    if (stagedMedia.length === 0) {
      setSubmitError("Unggah minimal 1 foto bukti sebelum mengirim laporan.");
      return;
    }
    if (!locationConfirmed || !validCoords) {
      setSubmitError("Tentukan titik masalah melalui GPS, peta, atau koordinat manual sebelum mengirim laporan.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitReport(
        {
          category,
          location: {
            lat,
            lng,
            accuracy_m: accuracyM,
            source: locationSource,
          },
          media_ids: stagedMedia.map((m) => m.media_id),
          description: description.trim() ? description.trim() : null,
          existing_incident_ref: selectedExistingRef,
        },
        idempotencyKey
      );
      setSubmittedResult(res);
      setIdempotencyKey(crypto.randomUUID());
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "TARGET_INCIDENT_INELIGIBLE") {
        setSelectedExistingRef(null);
        void nearbyQuery.refetch();
      }
      setSubmitError(err instanceof Error ? err.message : "Gagal mengirim laporan.");
    } finally {
      setSubmitting(false);
    }
  }

  if (actorQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memeriksa status akun warga…
      </div>
    );
  }

  if (actorQuery.isError) {
    if (!(actorQuery.error instanceof ApiRequestError) || actorQuery.error.status !== 401) {
      return <div className="sk-card p-6 flex flex-col gap-4">
        <h1>Layanan laporan belum dapat dimuat</h1>
        <p role="alert">Kami belum dapat memeriksa sesi akun Anda. Periksa koneksi dan coba lagi; Anda tidak perlu membuat akun baru.</p>
        <button type="button" onClick={() => void actorQuery.refetch()} className="sk-btn-primary">Coba lagi</button>
      </div>;
    }
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h1 className="text-xl font-bold">Masuk untuk membuat laporan</h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">
          Gunakan akun warga agar laporan dapat tersimpan dalam riwayat pribadi Anda. Setelah masuk, pilih Lapor masalah dari menu layanan warga.
        </p>
        <div className="flex flex-wrap gap-3">
          <Link to="/masuk" search={{ returnTo: "/lapor" }} className="sk-btn-primary">
            Masuk ke Akun
          </Link>
          <Link to="/daftar" search={{ returnTo: "/lapor" }} className="sk-btn-secondary">
            Daftar Akun Warga
          </Link>
        </div>
      </div>
    );
  }

  const actor = actorQuery.data;
  if (actor && actor.role !== "citizen") {
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-2 text-sm text-amber-950">
        <h1 className="text-lg font-bold">Khusus Akun Warga</h1>
        <p>
          Akun Anda memiliki peran <strong>{actor.role}</strong>. Pengiriman laporan warga hanya
          dapat dilakukan dengan akun warga.
        </p>
      </div>
    );
  }

  if (actor && !actor.email_verified) {
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-2 text-sm text-amber-950">
        <h1 className="text-lg font-bold">Email Belum Terverifikasi</h1>
        <p>
          Klik tautan verifikasi pada email Anda terlebih dahulu sebelum mengirim laporan ke
          SuaraKota.
        </p>
        <Link to="/masuk" search={{ returnTo: "/lapor" }} className="sk-btn-primary">Bantuan verifikasi email</Link>
      </div>
    );
  }

  if (submittedResult) {
    return (
      <div className="mx-auto max-w-xl rounded-lg border border-green-300 bg-[var(--sk-surface)] p-6 space-y-4">
        <h1 className="text-xl font-bold text-green-900">Laporan Berhasil Dikirim</h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">
          Laporan Anda langsung tersimpan dan tidak menunggu proses analisis AI.
        </p>

        <dl className="grid grid-cols-1 gap-3 rounded bg-[var(--sk-surface-muted)] p-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Referensi Laporan Anda</dt>
            <dd className="font-mono font-semibold">{submittedResult.reference}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Referensi Insiden</dt>
            <dd className="font-mono font-semibold">{submittedResult.public_ref}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Mode Pengiriman</dt>
            <dd className="font-semibold">
              {submittedResult.linked_existing
                ? "Konfirmasi ke insiden terdekat (menunggu review)"
                : "Insiden baru (menunggu verifikasi petugas)"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Antrean AI Asinkron</dt>
            <dd className="font-semibold">{submittedResult.ai_job_status}</dd>
          </div>
        </dl>

        <div className="flex flex-wrap gap-3">
          <Link
            to="/laporan-saya/$reportId"
            params={{ reportId: submittedResult.report_id }}
            className="sk-btn-primary"
          >
            Lihat Detail Laporan Saya
          </Link>
          <button
            type="button"
            onClick={() => {
              setSubmittedResult(null);
              setStagedMedia([]);
              setDescription("");
              setSelectedExistingRef(null);
            }}
            className="sk-btn-secondary"
          >
            Kirim Laporan Lain
          </button>
        </div>
      </div>
    );
  }

  const candidates = nearbyQuery.data ?? [];

  return (
    <form onSubmit={handleSubmit} className="w-full space-y-6">
      <div className="sk-page-header space-y-1">
        <h1 className="text-xl font-bold text-[var(--sk-ink)]">Buat Laporan Masalah Kota</h1>
        <p className="text-sm text-[var(--sk-ink-muted)]">
          Pilih kategori, tentukan lokasi, lalu sertakan foto kondisi yang ingin dilaporkan.
          Ambil foto hanya saat aman. Identitas dan kontak Anda tidak ditampilkan ke publik.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="sk-card p-6 space-y-4 lg:col-span-7">
        <h2 className="text-base font-semibold">1. Kategori & Lokasi Kejadian</h2>

        <div>
          <label htmlFor="report-category" className="block text-sm font-medium">
            Kategori Masalah
          </label>
          <select
            id="report-category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setSelectedExistingRef(null);
            }}
            className="sk-input mt-1"
          >
            {(categoriesQuery.data ?? [
              { code: "road_damage", label: "Jalan Rusak", ai_enabled: true },
              { code: "waste", label: "Tumpukan Sampah", ai_enabled: true },
              { code: "drainage", label: "Drainase Tersumbat", ai_enabled: false },
            ]).map((cat) => (
              <option key={cat.code} value={cat.code}>
                {cat.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={handleRequestGps} className="sk-btn-secondary">
            Gunakan lokasi saya
          </button>
          {!locationConfirmed && <p className="sk-field-help">Peta belum menentukan lokasi kejadian. Gunakan GPS, pilih titik pada peta, atau isi koordinat manual.</p>}
          {geoStatus && <span className="text-xs text-[var(--sk-ink-muted)]">{geoStatus}</span>}
        </div>

        <IncidentMap
          centerLat={validCoords ? lat : DEFAULT_LAT}
          centerLng={validCoords ? lng : DEFAULT_LNG}
          pickerMode
          onSelectCoordinates={handleMapPick}
          ariaLabel="Peta pemilih koordinat laporan"
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="report-lat" className="block text-sm font-medium">
              Lintang (Latitude)
            </label>
            <input
              id="report-lat"
              type="number"
              step="any"
              required
              value={Number.isFinite(lat) ? lat : ""}
              onChange={(e) => {
                setLocationConfirmed(true);
                setLat(e.target.value === "" ? Number.NaN : Number(e.target.value));
                setAccuracyM(null);
                setLocationSource("manual_pin");
                setSelectedExistingRef(null);
              }}
              className="sk-input mt-1 font-mono text-sm"
            />
          </div>
          <div>
            <label htmlFor="report-lng" className="block text-sm font-medium">
              Bujur (Longitude)
            </label>
            <input
              id="report-lng"
              type="number"
              step="any"
              required
              value={Number.isFinite(lng) ? lng : ""}
              onChange={(e) => {
                setLocationConfirmed(true);
                setLng(e.target.value === "" ? Number.NaN : Number(e.target.value));
                setAccuracyM(null);
                setLocationSource("manual_pin");
                setSelectedExistingRef(null);
              }}
              className="sk-input mt-1 font-mono text-sm"
            />
          </div>
        </div>
      </section>

      <div className="space-y-6 lg:col-span-5">
      <section className="sk-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">2. Cek Kandidat Insiden Terdekat (Opsional)</h2>
            <p className="text-xs text-[var(--sk-ink-muted)]">
              Sistem tidak pernah menggabungkan laporan secara otomatis. Anda menentukan apakah ini
              konfirmasi atau masalah baru.
            </p>
          </div>
          <div className="sk-nearby-controls">
            <label htmlFor="nearby-radius" className="text-xs font-medium">
              Radius (m):
            </label>
            <select
              id="nearby-radius"
              value={radiusM}
              onChange={(e) => setRadiusM(Number(e.target.value))}
              className="sk-input w-auto"
            >
              <option value={15}>15 m (Bawaan)</option>
              <option value={30}>30 m</option>
              <option value={50}>50 m</option>
              <option value={100}>100 m</option>
            </select>
            <button
              type="button"
              onClick={() => void nearbyQuery.refetch()}
              disabled={!locationConfirmed || !validCoords}
              className="sk-btn-secondary text-xs"
            >
              Cari Laporan Terdekat
            </button>
          </div>
        </div>

        <fieldset className="space-y-2">
          <legend className="sr-only">Pilihan pengaitan insiden</legend>

          <label className="flex cursor-pointer items-center gap-3 rounded border border-[var(--sk-border)] p-3 text-sm">
            <input
              type="radio"
              name="incident-choice"
              checked={selectedExistingRef === null}
              onChange={() => setSelectedExistingRef(null)}
            />
            <span className="font-medium">Buat laporan insiden baru</span>
          </label>

          {nearbyQuery.isLoading && (
            <p className="text-xs text-[var(--sk-ink-muted)]">Mencari kandidat di sekitar titik…</p>
          )}

          {nearbyQuery.isSuccess && candidates.length === 0 && (
            <p className="text-xs text-[var(--sk-ink-muted)]">
              Tidak ada insiden publik aktif dalam radius {radiusM} m untuk kategori ini.
            </p>
          )}

          {candidates.map((cand) => (
            <label
              key={cand.public_ref}
              className="flex cursor-pointer items-start justify-between gap-3 rounded border border-[var(--sk-border)] p-3 text-sm"
            >
              <div className="flex items-start gap-3">
                <input
                  type="radio"
                  name="incident-choice"
                  checked={selectedExistingRef === cand.public_ref}
                  onChange={() => setSelectedExistingRef(cand.public_ref)}
                />
                <div>
                  <div className="font-semibold">
                    Konfirmasi laporan {cand.public_ref}: {cand.title}
                  </div>
                  <div className="text-xs text-[var(--sk-ink-muted)]">
                    Jarak ±{cand.distance_m.toFixed(1)} m
                  </div>
                </div>
              </div>
              <StatusBadge status={cand.status} />
            </label>
          ))}
        </fieldset>
      </section>

      <section className="sk-card p-6 space-y-4">
        <h2 className="text-base font-semibold">3. Foto Bukti & Keterangan</h2>

        <div>
          <label htmlFor="report-photo" className="block text-sm font-medium">
            Unggah Foto (1–3 foto JPEG, PNG, atau WebP, maksimal 10 MB per foto)
          </label>
          <div className="sk-upload-area" data-disabled={uploading || stagedMedia.length >= 3}>
            <span>{uploading ? "Mengunggah foto…" : stagedMedia.length >= 3 ? "Batas 3 foto tercapai" : "Pilih foto dari perangkat"}</span>
            <span>JPEG, PNG, atau WebP · maksimal 10 MB per foto</span>
          <input
            id="report-photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            multiple
            disabled={uploading || stagedMedia.length >= 3}
            onChange={handleFileSelect}
            className="sk-upload-input"
          />
          </div>
          {uploading && <p className="mt-1 text-xs text-[var(--sk-ink-muted)]">Mengunggah dan membersihkan metadata EXIF…</p>}
          {uploadError && (
            <p role="alert" className="mt-1 text-xs text-red-800">
              {uploadError}
            </p>
          )}
        </div>

        {stagedMedia.length > 0 && (
          <ul className="space-y-2">
            {stagedMedia.map((m, idx) => (
              <li
                key={m.media_id}
                className="flex items-center justify-between rounded border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] px-3 py-2 text-xs"
              >
                <span>
                  Foto #{idx + 1} terunggah ({m.width}×{m.height} px, kedaluwarsa {m.expires_at})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setStagedMedia((prev) => prev.filter((item) => item.media_id !== m.media_id))
                  }
                  className="font-semibold text-red-800 underline"
                >
                  Hapus
                </button>
              </li>
            ))}
          </ul>
        )}

        <div>
          <label htmlFor="report-description" className="block text-sm font-medium">
            Deskripsi Tambahan (Opsional, maksimal 1000 karakter)
          </label>
          <textarea
            id="report-description"
            rows={3}
            maxLength={1000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="sk-input mt-1"
            placeholder="Jelaskan kondisi sekitar atau patokan lokasi yang aman."
          />
        </div>
      </section>
      </div>
      </div>

      {submitError && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          {submitError}
        </div>
      )}

      <div className="flex justify-end">
        <button type="submit" disabled={submitting || uploading} className="sk-btn-primary">
          {submitting ? "Mengirim Laporan…" : "Kirim Laporan"}
        </button>
      </div>
    </form>
  );
}
