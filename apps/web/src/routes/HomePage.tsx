import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  Clock,
  Filter,
  List,
  Map as MapIcon,
  MapPin,
  PlusCircle,
  ShieldAlert,
  Users,
} from "lucide-react";
import { useState } from "react";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import { getActorContext, getCategories, getPublicIncidents, getPublicSummary } from "../lib/api";

export function HomePage() {
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [selectedStatus, setSelectedStatus] = useState<string>("");
  const [viewMode, setViewMode] = useState<"map_and_list" | "list_only">("map_and_list");

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const categoriesQuery = useQuery({
    queryKey: ["categories"],
    queryFn: getCategories,
  });

  const summaryQuery = useQuery({
    queryKey: ["public-summary"],
    queryFn: getPublicSummary,
  });

  const incidentsQuery = useQuery({
    queryKey: ["public-incidents", selectedCategory, selectedStatus],
    queryFn: () =>
      getPublicIncidents({
        category: selectedCategory || undefined,
        status: selectedStatus || undefined,
        limit: 20,
      }),
  });

  const items = incidentsQuery.data?.data ?? [];
  const role = actorQuery.data?.role;
  const centerLat = items[0]?.location.lat ?? -5.39714;
  const centerLng = items[0]?.location.lng ?? 105.26679;

  return (
    <div className="space-y-6">
      <section className="sk-card overflow-hidden">
        <div className="border-b border-[var(--sk-border)] bg-gradient-to-r from-slate-50 via-white to-blue-50/60 p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-3xl space-y-1.5">
              <p className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-[var(--sk-primary)]">
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                Portal Transparansi Terverifikasi
              </p>
              <h1 className="text-2xl font-bold tracking-tight text-[var(--sk-ink)]">
                Transparansi Laporan Publik Terverifikasi
              </h1>
              <p className="text-sm text-[var(--sk-ink-muted)]">
                Halaman ini hanya menampilkan laporan yang telah diverifikasi dan disetujui untuk
                publik. Identitas pelapor dan media mentah tidak pernah ditampilkan secara publik.
              </p>
            </div>
            {role === "operator" ? (
              <Link to="/ops" className="sk-btn-primary shrink-0">
                Buka Antrean Operasional
              </Link>
            ) : role === "observer" ? (
              <Link to="/analitik" className="sk-btn-primary shrink-0">
                Buka Dashboard Analitik
              </Link>
            ) : (
              <Link to="/lapor" className="sk-btn-primary shrink-0">
                <PlusCircle className="h-4 w-4" aria-hidden="true" />
                Buat Laporan Baru
              </Link>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-4">
          <div className="sk-card-muted border-t-2 border-t-slate-500 p-4">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Total Publik</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-[var(--sk-ink)]">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.total_published ?? 0)}
            </div>
          </div>
          <div className="sk-card-muted border-t-2 border-t-sky-600 p-4">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Terverifikasi</div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-sky-900">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.verified ?? 0)}
            </div>
          </div>
          <div className="sk-card-muted border-t-2 border-t-indigo-600 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--sk-ink-muted)]">
              <span>Ditangani</span>
              <Clock className="h-3.5 w-3.5 text-indigo-600" aria-hidden="true" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-indigo-900">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.in_progress ?? 0)}
            </div>
          </div>
          <div className="sk-card-muted border-t-2 border-t-emerald-600 p-4">
            <div className="flex items-center justify-between text-xs font-medium text-[var(--sk-ink-muted)]">
              <span>Selesai</span>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-900">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.resolved ?? 0)}
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="sk-card flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
            <h2 className="text-base font-semibold text-[var(--sk-ink)]">
              Peta & Daftar Insiden Publik
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-[var(--sk-ink-muted)]" aria-hidden="true" />
              <label htmlFor="category-filter" className="text-xs font-semibold text-[var(--sk-ink)]">
                Kategori:
              </label>
              <select
                id="category-filter"
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                className="sk-input min-h-[38px] w-auto min-w-[160px] text-sm"
              >
                <option value="">Semua kategori</option>
                {(categoriesQuery.data ?? []).map((cat) => (
                  <option key={cat.code} value={cat.code}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <label htmlFor="status-filter" className="text-xs font-semibold text-[var(--sk-ink)]">
                Status:
              </label>
              <select
                id="status-filter"
                value={selectedStatus}
                onChange={(e) => setSelectedStatus(e.target.value)}
                className="sk-input min-h-[38px] w-auto min-w-[150px] text-sm"
              >
                <option value="">Semua status publik</option>
                <option value="verified">Terverifikasi</option>
                <option value="in_progress">Ditangani</option>
                <option value="resolved">Selesai</option>
              </select>
            </div>

            <button
              type="button"
              onClick={() =>
                setViewMode((prev) => (prev === "map_and_list" ? "list_only" : "map_and_list"))
              }
              className="sk-btn-secondary min-h-[38px] text-xs"
            >
              {viewMode === "map_and_list" ? (
                <>
                  <List className="h-3.5 w-3.5" aria-hidden="true" />
                  Tampilkan Daftar Saja
                </>
              ) : (
                <>
                  <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
                  Tampilkan Peta & Daftar
                </>
              )}
            </button>
          </div>
        </div>

        {viewMode === "map_and_list" && (
          <IncidentMap
            centerLat={centerLat}
            centerLng={centerLng}
            markers={items.map((it) => ({
              public_ref: it.public_ref,
              title: it.title,
              lat: it.location.lat,
              lng: it.location.lng,
              status: it.status,
            }))}
            ariaLabel="Peta sebaran insiden publik"
          />
        )}

        {incidentsQuery.isLoading && (
          <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
            Memuat daftar insiden publik…
          </div>
        )}

        {incidentsQuery.isError && (
          <div
            role="alert"
            className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-900"
          >
            Gagal memuat data publik saat ini. Pastikan layanan API SuaraKota berjalan.
          </div>
        )}

        {incidentsQuery.isSuccess && items.length === 0 && (
          <div className="sk-card p-8 text-center text-sm text-[var(--sk-ink-muted)]">
            Belum ada laporan terverifikasi yang dipublikasikan.
          </div>
        )}

        {incidentsQuery.isSuccess && items.length > 0 && (
          <ul
            className="grid grid-cols-1 gap-3 md:grid-cols-2"
            aria-label="Daftar insiden publik terverifikasi"
          >
            {items.map((item) => (
              <li
                key={item.public_ref}
                className="sk-card flex flex-col justify-between gap-3 p-4 transition-colors hover:border-slate-300"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-700">
                        {item.public_ref}
                      </span>
                      <span className="font-medium">{item.category}</span>
                    </div>
                    <h3 className="text-base font-semibold leading-snug text-[var(--sk-ink)]">
                      <Link
                        to="/insiden/$publicRef"
                        params={{ publicRef: item.public_ref }}
                        className="hover:text-[var(--sk-primary)] hover:underline"
                      >
                        {item.title}
                      </Link>
                    </h3>
                  </div>
                  <StatusBadge status={item.status} />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--sk-border)] pt-2.5 text-xs text-[var(--sk-ink-muted)]">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.location.lat.toFixed(5)}, {item.location.lng.toFixed(5)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3.5 w-3.5" aria-hidden="true" />
                    {item.community_count ?? 1} konfirmasi warga
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
