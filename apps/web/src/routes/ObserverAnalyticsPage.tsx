import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Activity,
  Clock,
  Download,
  Filter,
  Layers,
  MapPin,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import { useState } from "react";
import {
  CategoryComparisonBars,
  DailyTrendChart,
  ResolutionRing,
  SlaComparisonBars,
  StackedBar,
} from "../components/AnalyticsCharts";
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
  const [showPublishedPins, setShowPublishedPins] = useState(false);
  const [showAllCells, setShowAllCells] = useState(false);
  const [showAllOperators, setShowAllOperators] = useState(false);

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

  function handleResetFilters() {
    setFromDate("");
    setToDate("");
    setCategory("");
    setStatus("");
  }

  if (actorQuery.isLoading) {
    return (
      <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
        Memeriksa sesi dan jaminan MFA staf…
      </div>
    );
  }

  if (actorQuery.isError || !actorQuery.data) {
    return (
      <div className="mx-auto max-w-xl sk-card p-6 space-y-3">
        <h1 className="text-xl font-bold text-[var(--sk-ink)]">Analitik Observer (Read-Only)</h1>
        <p role="alert" className="text-sm text-[var(--sk-ink-muted)]">
          Anda harus masuk sebagai Observer atau Operator dengan MFA aktif untuk melihat analitik
          internal.
        </p>
        <Link to="/masuk" search={{ returnTo: "/analitik" }} className="sk-btn-primary">
          Masuk ke Portal
        </Link>
      </div>
    );
  }

  if (actorQuery.data.role === "citizen") {
    return (
      <div
        role="alert"
        className="mx-auto max-w-xl rounded-lg border border-red-300 bg-red-50 p-6 space-y-2 text-sm text-red-950"
      >
        <h1 className="text-lg font-bold">Akses Ditolak (403 Forbidden)</h1>
        <p>
          Akun warga tidak memiliki izin mengakses analitik internal atau ekspor data agregat.
        </p>
      </div>
    );
  }

  if (!actorQuery.data.mfa_verified_in_session) {
    return (
      <div
        role="alert"
        className="mx-auto max-w-xl rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-2 text-sm text-amber-950"
      >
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
  const hasFilters = Boolean(fromDate || toDate || category || status);
  const geoCells = geo?.cells ?? [];
  const maxCellCount = Math.max(1, ...geoCells.map((c) => c.incident_count));
  const visibleCells = showAllCells ? geoCells : geoCells.slice(0, 8);

  const allOperators = opsData?.operators ?? [];
  const visibleOperators = showAllOperators ? allOperators : allOperators.slice(0, 8);
  const totalOpActive = allOperators.reduce((acc, op) => acc + op.active_assignments, 0);
  const totalOpDone = allOperators.reduce((acc, op) => acc + op.completed_assignments, 0);
  const totalOpReleased = allOperators.reduce((acc, op) => acc + op.released_assignments, 0);

  return (
    <div className="space-y-6">
      <section className="sk-card overflow-hidden">
        <div className="border-b border-[var(--sk-border)] bg-[var(--sk-surface)] p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-[var(--sk-ink)]">
                  Analitik kondisi kota
                </h1>
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {isObserver ? "Observer (Read-Only)" : "Operator (View-Only)"}
                </span>
              </div>
              <p className="text-sm text-[var(--sk-ink-muted)]">
                Pantau masalah fisik, perkembangan penanganan, dan kontribusi laporan warga secara terpisah.
                {isObserver &&
                  " Peran Observer bersifat baca-saja penuh dan tidak dapat mengubah status insiden."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {hasFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="sk-btn-secondary min-h-[40px] text-xs"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Reset Filter
                </button>
              )}
              {isObserver && (
                <button
                  type="button"
                  disabled={exporting}
                  onClick={handleExportCsv}
                  className="sk-btn-primary min-h-[40px]"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  {exporting ? "Mengunduh CSV…" : "Ekspor CSV Non-PII"}
                </button>
              )}
            </div>
          </div>
        </div>

        {exportError && (
          <div role="alert" className="mx-6 mt-4 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900">
            {exportError}
          </div>
        )}

        <form
          onSubmit={(e) => e.preventDefault()}
          className="grid grid-cols-1 gap-3 bg-slate-50/70 p-5 sm:grid-cols-4"
        >
          <label className="text-xs font-semibold text-[var(--sk-ink)]">
            <span className="inline-flex items-center gap-1">
              <Filter className="h-3 w-3 text-[var(--sk-ink-muted)]" aria-hidden="true" />
              Dari Tanggal (WIB)
            </span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="sk-input mt-1 min-h-[38px] text-sm"
            />
          </label>
          <label className="text-xs font-semibold text-[var(--sk-ink)]">
            Sampai Tanggal (WIB)
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="sk-input mt-1 min-h-[38px] text-sm"
            />
          </label>
          <label className="text-xs font-semibold text-[var(--sk-ink)]">
            Kategori
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="sk-input mt-1 min-h-[38px] text-sm"
            >
              <option value="">Semua Kategori</option>
              <option value="road_damage">Jalan Rusak</option>
              <option value="waste">Tumpukan Sampah</option>
              <option value="drainage">Drainase Tersumbat</option>
            </select>
          </label>
          <label className="text-xs font-semibold text-[var(--sk-ink)]">
            Status Insiden
            <select
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              className="sk-input mt-1 min-h-[38px] text-sm"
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
      </section>

      {overviewQuery.isError && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900">
          {overviewQuery.error instanceof ApiRequestError
            ? overviewQuery.error.message
            : "Gagal memuat ringkasan analitik."}
        </div>
      )}

      {ov && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sk-card border-t-4 border-t-[var(--sk-chart-blue)] p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--sk-ink-muted)]">
                  Insiden Dibuat (Kohort)
                </div>
                <div className="mt-2 text-3xl font-bold tabular-nums text-[var(--sk-ink)]">
                  {ov.incidents_created}
                </div>
              </div>
              <div className="rounded-md bg-blue-50/80 px-2.5 py-1.5 text-xs text-blue-950 font-mono">
                {ov.cohort.from_label} → {ov.cohort.to_label} ({ov.cohort.timezone})
              </div>
            </div>

            <div className="sk-card border-t-4 border-t-[var(--sk-chart-sky)] p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--sk-ink-muted)]">
                  Laporan Warga Masuk
                </div>
                <div className="mt-2 text-3xl font-bold tabular-nums text-[var(--sk-ink)]">
                  {ov.reports_received.total}
                </div>
              </div>
              <div className="space-y-1.5">
                <StackedBar
                  total={ov.reports_received.total}
                  ariaLabel="Proporsi status tinjauan laporan warga"
                  segments={[
                    { label: "Diterima", value: ov.reports_received.accepted, color: "var(--sk-chart-emerald)" },
                    { label: "Pending", value: ov.reports_received.pending, color: "var(--sk-chart-amber)" },
                    { label: "Ditolak", value: ov.reports_received.rejected, color: "var(--sk-chart-rose)" },
                  ]}
                />
                <div className="flex flex-wrap gap-2 text-xs text-[var(--sk-ink-muted)] tabular-nums">
                  <span>Diterima: {ov.reports_received.accepted}</span>
                  <span>· Pending: {ov.reports_received.pending}</span>
                  <span>· Ditolak: {ov.reports_received.rejected}</span>
                </div>
              </div>
            </div>

            <div className="sk-card border-t-4 border-t-[var(--sk-chart-indigo)] p-5 flex flex-col justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-[var(--sk-ink-muted)]">
                  Backlog Aktif Saat Ini
                </div>
                <div className="mt-2 text-3xl font-bold tabular-nums text-[var(--sk-ink)]">
                  {ov.open_backlog.total}
                </div>
              </div>
              <div className="space-y-1.5">
                <StackedBar
                  total={ov.open_backlog.total}
                  ariaLabel="Proporsi backlog ditugaskan vs belum ditugaskan"
                  segments={[
                    {
                      label: "Ditugaskan",
                      value: Math.max(0, ov.open_backlog.total - ov.open_backlog.unassigned),
                      color: "var(--sk-chart-indigo)",
                    },
                    {
                      label: "Belum ditugaskan",
                      value: ov.open_backlog.unassigned,
                      color: "var(--sk-chart-amber)",
                    },
                  ]}
                />
                <div className="text-xs text-[var(--sk-ink-muted)] tabular-nums">
                  Belum ditugaskan:{" "}
                  <strong className="text-[var(--sk-ink)]">{ov.open_backlog.unassigned}</strong>
                </div>
              </div>
            </div>

            <div className="sk-card border-t-4 border-t-[var(--sk-chart-emerald)] p-5 flex flex-col justify-between gap-3">
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--sk-ink-muted)]">
                Tingkat Penyelesaian Kohort
              </div>
              <ResolutionRing
                rate={ov.resolution.resolution_rate}
                resolvedCount={ov.resolution.resolved_count}
                denominator={ov.resolution.denominator}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="sk-card p-6 space-y-4 lg:col-span-8">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
                  <TrendingUp className="h-4 w-4 text-[var(--sk-chart-blue)]" aria-hidden="true" />
                  Tren Harian (WIB)
                </h2>
                <span className="text-xs text-[var(--sk-ink-muted)]">
                  Menampilkan {Math.min(14, tsSeries.length)} hari terakhir dalam kohort
                </span>
              </div>

              <DailyTrendChart series={tsSeries} />

              <details className="rounded-md border border-[var(--sk-border)] bg-slate-50/70 p-3">
                <summary className="cursor-pointer text-xs font-semibold text-[var(--sk-primary)]">
                  Lihat Data Tabel Tren Harian ({tsSeries.slice(-14).length} hari)
                </summary>
                <div className="sk-scroll-region mt-3 max-h-60 overflow-auto" role="region" aria-label="Data tabel tren harian, dapat digeser" tabIndex={0}>
                  <table className="w-full text-left text-xs tabular-nums">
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
                        <tr key={row.date} className="border-b border-[var(--sk-border)]/60">
                          <td className="py-1.5 pr-3 font-mono">{row.date}</td>
                          <td className="py-1.5 pr-3">{row.incidents_created}</td>
                          <td className="py-1.5 pr-3">{row.reports_received}</td>
                          <td className="py-1.5 pr-3">{row.incidents_verified}</td>
                          <td className="py-1.5 pr-3 font-semibold text-emerald-800">
                            {row.incidents_resolved}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>

            <section className="sk-card p-6 space-y-5 lg:col-span-4">
              <div className="space-y-3">
                <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
                  <Clock className="h-4 w-4 text-[var(--sk-chart-indigo)]" aria-hidden="true" />
                  SLA Penanganan (Jam)
                </h2>
                <SlaComparisonBars overview={ov} />
                <div className="grid grid-cols-2 gap-2 pt-1 text-xs text-[var(--sk-ink-muted)] tabular-nums">
                  <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                    Sampel verifikasi: {ov.time_to_verify.sample_size} /{" "}
                    {ov.time_to_verify.coverage_total}
                  </div>
                  <div className="rounded bg-[var(--sk-surface-muted)] p-2">
                    Sampel selesai: {ov.time_to_resolve.sample_size} (Siklus 1:{" "}
                    {ov.time_to_resolve.cycle_1_sample_size}, Reopen:{" "}
                    {ov.time_to_resolve.reopen_cycle_sample_size})
                  </div>
                </div>
              </div>

              <div className="space-y-2.5 border-t border-[var(--sk-border)] pt-4">
                <h3 className="inline-flex items-center gap-2 text-sm font-bold text-[var(--sk-ink)]">
                  <RotateCcw className="h-4 w-4 text-[var(--sk-chart-amber)]" aria-hidden="true" />
                  Aktivitas Reopen
                </h3>
                <StackedBar
                  total={ov.reopen_summary.total_requests}
                  ariaLabel="Proporsi keputusan permintaan reopen"
                  segments={[
                    { label: "Disetujui", value: ov.reopen_summary.approved, color: "var(--sk-chart-emerald)" },
                    { label: "Pending", value: ov.reopen_summary.pending, color: "var(--sk-chart-amber)" },
                    { label: "Ditolak", value: ov.reopen_summary.rejected, color: "var(--sk-chart-rose)" },
                  ]}
                />
                <div className="flex flex-wrap gap-2 text-xs text-[var(--sk-ink-muted)] tabular-nums">
                  <span>Siklus &gt; 1: {ov.reopen_summary.incidents_with_reopen_cycles}</span>
                  <span>· Total: {ov.reopen_summary.total_requests}</span>
                  <span>· Disetujui: {ov.reopen_summary.approved}</span>
                  <span>· Ditolak: {ov.reopen_summary.rejected}</span>
                  <span>· Pending: {ov.reopen_summary.pending}</span>
                </div>
              </div>
            </section>
          </div>
        </>
      )}

      <section className="sk-card p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
            <Layers className="h-4 w-4 text-[var(--sk-chart-teal)]" aria-hidden="true" />
            Rincian & Perbandingan per Kategori
          </h2>
          <span className="text-xs text-[var(--sk-ink-muted)]">
            {catItems.length} kategori terpantau
          </span>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <CategoryComparisonBars categories={catItems} />
          </div>

          <div className="sk-scroll-region overflow-x-auto lg:col-span-7" role="region" aria-label="Tabel perbandingan kategori, dapat digeser horizontal" tabIndex={0}>
            <table className="w-full text-left text-sm tabular-nums">
              <thead>
                <tr className="border-b border-[var(--sk-border)] text-xs uppercase tracking-wide text-[var(--sk-ink-muted)]">
                  <th className="py-2 pr-3">Kategori</th>
                  <th className="py-2 pr-3">Insiden</th>
                  <th className="py-2 pr-3">Laporan</th>
                  <th className="py-2 pr-3">Backlog</th>
                  <th className="py-2 pr-3">Tingkat Selesai</th>
                </tr>
              </thead>
              <tbody>
                {catItems.map((cat) => (
                  <tr key={cat.category} className="border-b border-[var(--sk-border)]/70 hover:bg-slate-50">
                    <td className="py-2.5 pr-3 font-medium text-[var(--sk-ink)]">{cat.label}</td>
                    <td className="py-2.5 pr-3 font-semibold">{cat.incidents_created}</td>
                    <td className="py-2.5 pr-3">{cat.reports_received}</td>
                    <td className="py-2.5 pr-3">{cat.open_backlog}</td>
                    <td className="py-2.5 pr-3 font-mono text-xs">{formatRate(cat.resolution_rate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="sk-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
              <MapPin className="h-4 w-4 text-[var(--sk-chart-blue)]" aria-hidden="true" />
              Sebaran Data Wilayah (Non-PII)
            </h2>
            <p className="text-xs text-[var(--sk-ink-muted)]">
              Agregasi kepadatan masalah berbasis grid spasial tanpa koordinat tepat pelapor.
            </p>
          </div>
          {geo && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs text-[var(--sk-ink-muted)]">
                Grid {geo.cell_deg}° · {geo.cells.length} wilayah
              </span>
              {geo.published_points.length > 0 && (
                <button
                  type="button"
                  aria-pressed={showPublishedPins}
                  onClick={() => setShowPublishedPins((v) => !v)}
                  className="sk-btn-secondary min-h-[34px] px-2.5 py-1 text-xs"
                >
                  {showPublishedPins ? "Sembunyikan Pin Publik" : "Tampilkan Pin Publik"}
                </button>
              )}
            </div>
          )}
        </div>

        {geo && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="space-y-3 lg:col-span-7">
              <IncidentMap
                centerLat={geo.cells[0]?.center_lat ?? -5.4}
                centerLng={geo.cells[0]?.center_lng ?? 105.25}
                densityCells={geo.cells}
                markers={
                  showPublishedPins
                    ? geo.published_points.map((pt) => ({
                        public_ref: pt.public_ref,
                        title: pt.title,
                        lat: pt.lat,
                        lng: pt.lng,
                        status: pt.status,
                      }))
                    : []
                }
                ariaLabel="Peta sebaran kepadatan data wilayah"
              />

              <div className="flex flex-wrap items-center gap-3 rounded-md border border-[var(--sk-border)] bg-slate-50 px-3 py-2 text-xs text-[var(--sk-ink-muted)]">
                <span className="font-semibold text-[var(--sk-ink)]">Legenda Kepadatan:</span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#93c5fd]" aria-hidden="true" />
                  1–4
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#3b82f6]" aria-hidden="true" />
                  5–24
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#1d4ed8]" aria-hidden="true" />
                  25–99
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#d97706]" aria-hidden="true" />
                  ≥ 100
                </span>
              </div>

              {geo.published_points.length > 0 && (
                <div className="rounded-md border border-[var(--sk-border)] bg-slate-50 p-3 text-xs text-[var(--sk-ink-muted)]">
                  <span className="font-semibold text-[var(--sk-ink)]">
                    Drill-down insiden terpublikasi:
                  </span>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {geo.published_points.slice(0, 10).map((pt) => (
                      <Link
                        key={pt.id}
                        to="/analitik/insiden/$incidentId"
                        params={{ incidentId: pt.id }}
                        className="rounded border border-blue-200 bg-white px-2 py-0.5 font-mono font-medium text-[var(--sk-primary)] hover:bg-blue-50"
                      >
                        {pt.public_ref}
                      </Link>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-3 lg:col-span-5">
              <div className="sk-scroll-region overflow-x-auto rounded-md border border-[var(--sk-border)]" role="region" aria-label="Tabel wilayah, dapat digeser horizontal" tabIndex={0}>
                <table
                  className="w-full text-left text-xs tabular-nums"
                  aria-label="Alternatif daftar sel geospasial"
                >
                  <thead className="bg-slate-100">
                    <tr className="border-b border-[var(--sk-border)] text-[var(--sk-ink-muted)]">
                      <th className="px-3 py-2">Wilayah Grid (Lat, Lng)</th>
                      <th className="px-2 py-2">Total</th>
                      <th className="px-2 py-2">Aktif</th>
                      <th className="px-2 py-2">Selesai</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCells.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-3 py-4 text-center text-[var(--sk-ink-muted)]">
                          Tidak ada sel insiden pada filter terpilih.
                        </td>
                      </tr>
                    ) : (
                      visibleCells.map((cell) => {
                        const densityPct = Math.round((cell.incident_count / maxCellCount) * 100);
                        return (
                          <tr
                            key={`${cell.min_lat}-${cell.min_lng}`}
                            className="border-b border-[var(--sk-border)]/60 hover:bg-slate-50"
                          >
                            <td className="px-3 py-2 font-mono">
                              <div>
                                {cell.center_lat.toFixed(4)}, {cell.center_lng.toFixed(4)}
                              </div>
                              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className="h-full rounded-full bg-[var(--sk-chart-blue)]"
                                  style={{ width: `${densityPct}%` }}
                                />
                              </div>
                            </td>
                            <td className="px-2 py-2 font-semibold">{cell.incident_count}</td>
                            <td className="px-2 py-2 text-indigo-800">{cell.open_count}</td>
                            <td className="px-2 py-2 text-emerald-800">{cell.resolved_count}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {geoCells.length > 8 && (
                <button
                  type="button"
                  onClick={() => setShowAllCells((v) => !v)}
                  className="sk-btn-secondary w-full min-h-[36px] text-xs"
                >
                  {showAllCells
                    ? "Ringkas ke 8 Wilayah Terpadat"
                    : `Tampilkan Semua Wilayah (${geoCells.length})`}
                </button>
              )}
            </div>
          </div>
        )}
      </section>

      {opsData && (
        <section className="sk-card p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="inline-flex items-center gap-2 text-base font-bold text-[var(--sk-ink)]">
                <Users className="h-4 w-4 text-[var(--sk-chart-indigo)]" aria-hidden="true" />
                Beban Kerja Operator (Pseudonim)
              </h2>
              <p className="text-xs text-[var(--sk-ink-muted)]">{opsData.caveat}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 font-medium text-[var(--sk-ink)]">
                <Activity className="h-3.5 w-3.5 text-[var(--sk-chart-indigo)]" aria-hidden="true" />
                {allOperators.length} operator · Aktif {totalOpActive} · Selesai {totalOpDone} · Dilepas {totalOpReleased}
              </span>
            </div>
          </div>

          <div className="sk-scroll-region overflow-x-auto" role="region" aria-label="Tabel beban kerja operator, dapat digeser horizontal" tabIndex={0}>
            <table className="w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[var(--sk-border)] uppercase tracking-wide text-[var(--sk-ink-muted)]">
                  <th className="py-2 pr-3">Ref Operator</th>
                  <th className="py-2 pr-3">Aktif</th>
                  <th className="py-2 pr-3">Selesai</th>
                  <th className="py-2 pr-3">Dilepas</th>
                  <th className="py-2 pr-3 min-w-[140px]">Proporsi Tugas</th>
                  <th className="py-2 pr-3">Median Durasi</th>
                  <th className="py-2 pr-3">P90 Durasi</th>
                </tr>
              </thead>
              <tbody>
                {visibleOperators.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-[var(--sk-ink-muted)]">
                      Belum ada riwayat penugasan operator pada periode ini.
                    </td>
                  </tr>
                ) : (
                  visibleOperators.map((op) => {
                    const sum =
                      op.active_assignments + op.completed_assignments + op.released_assignments;
                    return (
                      <tr key={op.operator_ref} className="border-b border-[var(--sk-border)]/60 hover:bg-slate-50">
                        <td className="py-2 pr-3 font-mono font-semibold text-[var(--sk-ink)]">
                          {op.operator_ref}
                        </td>
                        <td className="py-2 pr-3 text-indigo-800 font-semibold">{op.active_assignments}</td>
                        <td className="py-2 pr-3 text-emerald-800 font-semibold">{op.completed_assignments}</td>
                        <td className="py-2 pr-3 text-amber-800">{op.released_assignments}</td>
                        <td className="py-2 pr-3">
                          <StackedBar
                            total={sum}
                            ariaLabel={`Distribusi tugas ${op.operator_ref}`}
                            segments={[
                              { label: "Selesai", value: op.completed_assignments, color: "var(--sk-chart-emerald)" },
                              { label: "Aktif", value: op.active_assignments, color: "var(--sk-chart-indigo)" },
                              { label: "Dilepas", value: op.released_assignments, color: "var(--sk-chart-amber)" },
                            ]}
                          />
                        </td>
                        <td className="py-2 pr-3 font-mono">{formatHours(op.median_handling_hours)}</td>
                        <td className="py-2 pr-3 font-mono">{formatHours(op.p90_handling_hours)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {allOperators.length > 8 && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setShowAllOperators((v) => !v)}
                className="sk-btn-secondary min-h-[36px] text-xs"
              >
                {showAllOperators
                  ? "Ringkas ke 8 Operator Teratas"
                  : `Tampilkan Semua Operator (${allOperators.length})`}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
