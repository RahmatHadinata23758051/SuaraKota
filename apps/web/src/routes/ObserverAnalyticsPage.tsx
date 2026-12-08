import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { IncidentMap } from "../components/IncidentMap";
import {
  ApiRequestError,
  downloadAnalyticsCsvExport,
  getActorContext,
  getAnalyticsCategories,
  getAnalyticsGeospatial,
  getAnalyticsOperators,
  getAnalyticsOverview,
  getAnalyticsTimeseries,
} from "../lib/api";
import type { AnalyticsFilterParams } from "../lib/types";

function formatRate(rate: number | null): string {
  if (rate === null) {
    return "Belum tersedia (denominator = 0)";
  }
  return `${(rate * 100).toFixed(1)}%`;
}

function formatHours(val: number | null): string {
  if (val === null) return "—";
  return `${val.toFixed(2)} jam`;
}

export function ObserverAnalyticsPage() {
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const isStaffMfa =
    actorQuery.isSuccess &&
    (actorQuery.data.role === "observer" || actorQuery.data.role === "operator") &&
    actorQuery.data.mfa_verified_in_session;

  const filters: AnalyticsFilterParams = {
    from: fromDate || undefined,
    to: toDate || undefined,
    category: category || undefined,
    status: status || undefined,
  };

  const overviewQuery = useQuery({
    queryKey: ["analytics-overview", filters],
    queryFn: () => getAnalyticsOverview(filters),
    enabled: isStaffMfa,
    retry: false,
  });

  const timeseriesQuery = useQuery({
    queryKey: ["analytics-timeseries", filters],
    queryFn: () => getAnalyticsTimeseries(filters),
    enabled: isStaffMfa,
    retry: false,
  });

  const categoriesQuery = useQuery({
    queryKey: ["analytics-categories", filters],
    queryFn: () => getAnalyticsCategories(filters),
    enabled: isStaffMfa,
    retry: false,
  });

  const geoQuery = useQuery({
    queryKey: ["analytics-geospatial", filters],
    queryFn: () => getAnalyticsGeospatial(filters),
    enabled: isStaffMfa,
    retry: false,
  });

  const operatorsQuery = useQuery({
    queryKey: ["analytics-operators", filters],
    queryFn: () => getAnalyticsOperators(filters),
    enabled: isStaffMfa,
    retry: false,
  });

  async function handleExportCsv() {
    setExportError(null);
    setExporting(true);
    try {
      const blob = await downloadAnalyticsCsvExport(filters);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "suarakota-analytics-export.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Gagal mengekspor CSV analitik.");
    } finally {
      setExporting(false);
    }
  }

  if (actorQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memeriksa sesi dan jaminan MFA staf…
      </div>
    );
  }

  if (actorQuery.isError || !actorQuery.data) {
    return (
      <div className="mx-auto max-w-xl rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h1 className="text-xl font-bold">Analitik Observer (Read-Only)</h1>
        <p role="alert" className="text-sm text-[var(--sk-ink-muted)]">
          Anda harus masuk sebagai Observer atau Operator dengan MFA aktif untuk melihat analitik
          internal.
        </p>
        <Link to="/masuk" className="sk-btn-primary">
          Masuk ke Portal
        </Link>
      </div>
    );
  }

  if (actorQuery.data.role === "citizen") {
    return (
      <div role="alert" className="mx-auto max-w-xl rounded-lg border border-red-300 bg-red-50 p-6 space-y-2 text-sm text-red-950">
        <h1 className="text-lg font-bold">Akses Ditolak (403 Forbidden)</h1>
        <p>
          Akun warga tidak memiliki izin mengakses analitik internal atau ekspor data agregat.
        </p>
      </div>
    );
  }

  if (!actorQuery.data.mfa_verified_in_session) {
    return (
      <div role="alert" className="mx-auto max-w-xl rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-2 text-sm text-amber-950">
        <h1 className="text-lg font-bold">Verifikasi MFA Diperlukan</h1>
        <p>Sesi internal belum memiliki MFA TOTP aktif. Selesaikan verifikasi MFA terlebih dahulu.</p>
        <Link to="/internal" className="sk-btn-primary">
          Cek Status Akses Petugas
        </Link>
      </div>
    );
  }

  const ov = overviewQuery.data;
  const tsSeries = timeseriesQuery.data?.series ?? [];
  const catItems = categoriesQuery.data ?? [];
  const geo = geoQuery.data;
  const opsData = operatorsQuery.data;
  const isObserver = actorQuery.data.role === "observer";

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold">Analitik Pengawasan & Agregat Kota (Read-Only)</h1>
            <p className="mt-1 text-sm text-[var(--sk-ink-muted)]">
              Pemantauan non-PII dengan pemisahan hitungan laporan warga vs unit insiden fisik.
              {isObserver &&
                " Peran Observer bersifat baca-saja penuh dan tidak dapat mengubah status insiden."}
            </p>
          </div>
          {isObserver && (
            <button
              type="button"
              disabled={exporting}
              onClick={handleExportCsv}
              className="sk-btn-primary"
            >
              {exporting ? "Mengunduh CSV…" : "Ekspor CSV Non-PII"}
            </button>
          )}
        </div>

        {exportError && (
          <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
            {exportError}
          </div>
        )}

        <form
          onSubmit={(e) => e.preventDefault()}
          className="grid grid-cols-1 gap-3 border-t border-[var(--sk-border)] pt-4 sm:grid-cols-4"
        >
          <label className="text-xs font-medium">
            Dari Tanggal (WIB)
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--sk-border)] px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            Sampai Tanggal (WIB)
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--sk-border)] px-2.5 py-1.5 text-sm"
            />
          </label>
          <label className="text-xs font-medium">
            Kategori
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--sk-border)] px-2.5 py-1.5 text-sm"
            >
              <option value="">Semua Kategori</option>
              <option value="road_damage">Jalan Rusak</option>
              <option value="waste">Tumpukan Sampah</option>
              <option value="drainage">Drainase Tersumbat</option>
            </select>
          </label>
          <label className="text-xs font-medium">
            Status Insiden
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="mt-1 w-full rounded border border-[var(--sk-border)] px-2.5 py-1.5 text-sm"
            >
              <option value="">Semua Status</option>
              <option value="submitted">Dikirim</option>
              <option value="under_review">Ditinjau</option>
              <option value="verified">Terverifikasi</option>
              <option value="in_progress">Ditangani</option>
              <option value="resolved">Selesai</option>
              <option value="rejected">Ditolak</option>
            </select>
          </label>
        </form>
      </div>

      {overviewQuery.isError && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          {overviewQuery.error instanceof ApiRequestError
            ? overviewQuery.error.message
            : "Gagal memuat ringkasan analitik."}
        </div>
      )}

      {ov && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4">
              <div className="text-xs text-[var(--sk-ink-muted)]">Insiden Dibuat (Kohort)</div>
              <div className="mt-1 text-2xl font-bold">{ov.incidents_created}</div>
              <div className="mt-1 text-xs text-[var(--sk-ink-muted)]">
                Periode {ov.cohort.from_label} s.d. {ov.cohort.to_label}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4">
              <div className="text-xs text-[var(--sk-ink-muted)]">Laporan Warga Masuk</div>
              <div className="mt-1 text-2xl font-bold">{ov.reports_received.total}</div>
              <div className="mt-1 text-xs text-[var(--sk-ink-muted)]">
                Diterima: {ov.reports_received.accepted} · Pending: {ov.reports_received.pending} · Ditolak: {ov.reports_received.rejected}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4">
              <div className="text-xs text-[var(--sk-ink-muted)]">Backlog Aktif Saat Ini</div>
              <div className="mt-1 text-2xl font-bold">{ov.open_backlog.total}</div>
              <div className="mt-1 text-xs text-[var(--sk-ink-muted)]">
                Belum ditugaskan: {ov.open_backlog.unassigned}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4">
              <div className="text-xs text-[var(--sk-ink-muted)]">Tingkat Penyelesaian Kohort</div>
              <div className="mt-1 text-lg font-bold">{formatRate(ov.resolution.resolution_rate)}</div>
              <div className="mt-1 text-xs text-[var(--sk-ink-muted)]">
                {ov.resolution.resolved_count} selesai / {ov.resolution.denominator} non-rejected
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 space-y-1">
              <h2 className="text-sm font-bold">Waktu Verifikasi</h2>
              <p className="text-xs text-[var(--sk-ink-muted)]">
                Cakupan sampel: {ov.time_to_verify.sample_size} / {ov.time_to_verify.coverage_total} insiden
              </p>
              <p className="text-sm">
                Median: <strong>{formatHours(ov.time_to_verify.median_hours)}</strong> · P90:{" "}
                <strong>{formatHours(ov.time_to_verify.p90_hours)}</strong>
              </p>
            </div>

            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 space-y-1">
              <h2 className="text-sm font-bold">Waktu Penyelesaian (Per Siklus)</h2>
              <p className="text-xs text-[var(--sk-ink-muted)]">
                Sampel: {ov.time_to_resolve.sample_size} (Siklus 1: {ov.time_to_resolve.cycle_1_sample_size}, Reopen: {ov.time_to_resolve.reopen_cycle_sample_size})
              </p>
              <p className="text-sm">
                Median: <strong>{formatHours(ov.time_to_resolve.median_hours)}</strong> · P90:{" "}
                <strong>{formatHours(ov.time_to_resolve.p90_hours)}</strong>
              </p>
            </div>

            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 space-y-1">
              <h2 className="text-sm font-bold">Aktivitas Reopen</h2>
              <p className="text-xs text-[var(--sk-ink-muted)]">
                Insiden siklus {">"} 1: {ov.reopen_summary.incidents_with_reopen_cycles}
              </p>
              <p className="text-sm">
                Total: {ov.reopen_summary.total_requests} (Disetujui: {ov.reopen_summary.approved}, Ditolak: {ov.reopen_summary.rejected}, Pending: {ov.reopen_summary.pending})
              </p>
            </div>
          </div>
        </>
      )}

      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-bold">Rincian per Kategori</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--sk-border)] text-xs text-[var(--sk-ink-muted)]">
                <th className="py-2 pr-3">Kategori</th>
                <th className="py-2 pr-3">Insiden</th>
                <th className="py-2 pr-3">Laporan</th>
                <th className="py-2 pr-3">Backlog</th>
                <th className="py-2 pr-3">Tingkat Selesai</th>
              </tr>
            </thead>
            <tbody>
              {catItems.map((cat) => (
                <tr key={cat.category} className="border-b border-[var(--sk-border)]/60">
                  <td className="py-2 pr-3 font-medium">{cat.label}</td>
                  <td className="py-2 pr-3">{cat.incidents_created}</td>
                  <td className="py-2 pr-3">{cat.reports_received}</td>
                  <td className="py-2 pr-3">{cat.open_backlog}</td>
                  <td className="py-2 pr-3">{formatRate(cat.resolution_rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
        <h2 className="text-base font-bold">Peta Agregat Geospasial & Daftar Sel Non-PII</h2>
        {geo && (
          <>
            <IncidentMap
              centerLat={geo.cells[0]?.center_lat ?? -5.4}
              centerLng={geo.cells[0]?.center_lng ?? 105.25}
              markers={geo.published_points.map((pt) => ({
                public_ref: pt.public_ref,
                title: pt.title,
                lat: pt.lat,
                lng: pt.lng,
                status: pt.status,
              }))}
              ariaLabel="Peta agregat insiden terpublikasi"
            />
            {geo.published_points.length > 0 && (
              <div className="text-xs text-[var(--sk-ink-muted)]">
                Drill-down insiden terpublikasi:{" "}
                <span className="inline-flex flex-wrap gap-2">
                  {geo.published_points.slice(0, 12).map((pt) => (
                    <Link
                      key={pt.id}
                      to="/analitik/insiden/$incidentId"
                      params={{ incidentId: pt.id }}
                      className="font-mono text-[var(--sk-primary)] underline"
                    >
                      {pt.public_ref}
                    </Link>
                  ))}
                </span>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs" aria-label="Alternatif daftar sel geospasial">
                <thead>
                  <tr className="border-b border-[var(--sk-border)] text-[var(--sk-ink-muted)]">
                    <th className="py-2 pr-3">Pusat Sel (Lat, Lng)</th>
                    <th className="py-2 pr-3">Total Insiden</th>
                    <th className="py-2 pr-3">Aktif</th>
                    <th className="py-2 pr-3">Selesai</th>
                  </tr>
                </thead>
                <tbody>
                  {geo.cells.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-3 text-[var(--sk-ink-muted)]">
                        Tidak ada sel insiden pada filter terpilih.
                      </td>
                    </tr>
                  ) : (
                    geo.cells.map((cell) => (
                      <tr
                        key={`${cell.min_lat}-${cell.min_lng}`}
                        className="border-b border-[var(--sk-border)]/60"
                      >
                        <td className="py-1.5 pr-3 font-mono">
                          {cell.center_lat.toFixed(4)}, {cell.center_lng.toFixed(4)}
                        </td>
                        <td className="py-1.5 pr-3">{cell.incident_count}</td>
                        <td className="py-1.5 pr-3">{cell.open_count}</td>
                        <td className="py-1.5 pr-3">{cell.resolved_count}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-bold">Tren Harian (WIB)</h2>
        <div className="max-h-64 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--sk-border)] text-[var(--sk-ink-muted)]">
                <th className="py-1.5 pr-3">Tanggal</th>
                <th className="py-1.5 pr-3">Insiden Dibuat</th>
                <th className="py-1.5 pr-3">Laporan Masuk</th>
                <th className="py-1.5 pr-3">Diverifikasi</th>
                <th className="py-1.5 pr-3">Selesai</th>
              </tr>
            </thead>
            <tbody>
              {tsSeries.slice(-14).map((row) => (
                <tr key={row.date} className="border-b border-[var(--sk-border)]/50">
                  <td className="py-1 pr-3 font-mono">{row.date}</td>
                  <td className="py-1 pr-3">{row.incidents_created}</td>
                  <td className="py-1 pr-3">{row.reports_received}</td>
                  <td className="py-1 pr-3">{row.incidents_verified}</td>
                  <td className="py-1 pr-3">{row.incidents_resolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {opsData && (
        <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
          <h2 className="text-base font-bold">Beban Kerja Operator (Pseudonim)</h2>
          <p className="text-xs text-[var(--sk-ink-muted)]">{opsData.caveat}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--sk-border)] text-[var(--sk-ink-muted)]">
                  <th className="py-2 pr-3">Ref Operator</th>
                  <th className="py-2 pr-3">Aktif</th>
                  <th className="py-2 pr-3">Selesai</th>
                  <th className="py-2 pr-3">Dilepas</th>
                  <th className="py-2 pr-3">Median Durasi</th>
                  <th className="py-2 pr-3">P90 Durasi</th>
                </tr>
              </thead>
              <tbody>
                {opsData.operators.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-3 text-[var(--sk-ink-muted)]">
                      Belum ada riwayat penugasan operator pada periode ini.
                    </td>
                  </tr>
                ) : (
                  opsData.operators.map((op) => (
                    <tr key={op.operator_ref} className="border-b border-[var(--sk-border)]/60">
                      <td className="py-1.5 pr-3 font-mono">{op.operator_ref}</td>
                      <td className="py-1.5 pr-3">{op.active_assignments}</td>
                      <td className="py-1.5 pr-3">{op.completed_assignments}</td>
                      <td className="py-1.5 pr-3">{op.released_assignments}</td>
                      <td className="py-1.5 pr-3">{formatHours(op.median_handling_hours)}</td>
                      <td className="py-1.5 pr-3">{formatHours(op.p90_handling_hours)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
