import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import { getCategories, getPublicIncidents, getPublicSummary } from "../lib/api";

export function HomePage() {
  const [selectedCategory, setSelectedCategory] = useState<string>("");
  const [selectedStatus, setSelectedStatus] = useState<string>("");
  const [viewMode, setViewMode] = useState<"map_and_list" | "list_only">("map_and_list");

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
  const centerLat = items[0]?.location.lat ?? -5.39714;
  const centerLng = items[0]?.location.lng ?? 105.26679;

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-[var(--sk-ink)]">
              Transparansi Laporan Publik Terverifikasi
            </h1>
            <p className="mt-1 text-sm text-[var(--sk-ink-muted)]">
              Halaman ini hanya menampilkan laporan yang telah diverifikasi dan disetujui untuk
              publik. Identitas pelapor dan media mentah tidak pernah ditampilkan secara publik.
            </p>
          </div>
          <Link to="/lapor" className="sk-btn-primary">
            Buat Laporan Baru
          </Link>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="rounded-md bg-[var(--sk-surface-muted)] p-3">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Total Publik</div>
            <div className="mt-1 text-2xl font-bold">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.total_published ?? 0)}
            </div>
          </div>
          <div className="rounded-md bg-[var(--sk-surface-muted)] p-3">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Terverifikasi</div>
            <div className="mt-1 text-2xl font-bold">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.verified ?? 0)}
            </div>
          </div>
          <div className="rounded-md bg-[var(--sk-surface-muted)] p-3">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Ditangani</div>
            <div className="mt-1 text-2xl font-bold">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.in_progress ?? 0)}
            </div>
          </div>
          <div className="rounded-md bg-[var(--sk-surface-muted)] p-3">
            <div className="text-xs font-medium text-[var(--sk-ink-muted)]">Selesai</div>
            <div className="mt-1 text-2xl font-bold">
              {summaryQuery.isLoading ? "…" : (summaryQuery.data?.by_status?.resolved ?? 0)}
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">Peta & Daftar Insiden Publik</h2>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="category-filter" className="text-sm font-medium">
              Kategori:
            </label>
            <select
              id="category-filter"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="sk-input w-auto min-w-[160px]"
            >
              <option value="">Semua kategori</option>
              {(categoriesQuery.data ?? []).map((cat) => (
                <option key={cat.code} value={cat.code}>
                  {cat.label}
                </option>
              ))}
            </select>

            <label htmlFor="status-filter" className="text-sm font-medium">
              Status:
            </label>
            <select
              id="status-filter"
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="sk-input w-auto min-w-[150px]"
            >
              <option value="">Semua status publik</option>
              <option value="verified">Terverifikasi</option>
              <option value="in_progress">Ditangani</option>
              <option value="resolved">Selesai</option>
            </select>

            <button
              type="button"
              onClick={() =>
                setViewMode((prev) => (prev === "map_and_list" ? "list_only" : "map_and_list"))
              }
              className="sk-btn-secondary text-xs"
            >
              {viewMode === "map_and_list" ? "Tampilkan Daftar Saja" : "Tampilkan Peta & Daftar"}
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
          <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-5 text-sm text-[var(--sk-ink-muted)]">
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
          <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-center text-sm text-[var(--sk-ink-muted)]">
            Belum ada laporan terverifikasi yang dipublikasikan.
          </div>
        )}

        {incidentsQuery.isSuccess && items.length > 0 && (
          <ul className="space-y-3" aria-label="Daftar insiden publik terverifikasi">
            {items.map((item) => (
              <li
                key={item.public_ref}
                className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <span className="text-xs font-mono text-[var(--sk-ink-muted)]">
                      {item.public_ref}
                    </span>
                    <h3 className="text-base font-semibold text-[var(--sk-ink)]">
                      <Link
                        to="/insiden/$publicRef"
                        params={{ publicRef: item.public_ref }}
                        className="hover:underline"
                      >
                        {item.title}
                      </Link>
                    </h3>
                  </div>
                  <StatusBadge status={item.status} />
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-4 text-xs text-[var(--sk-ink-muted)]">
                  <div className="flex flex-wrap gap-4">
                    <span>Kategori: {item.category}</span>
                    <span>Konfirmasi diterima: {item.community_count}</span>
                    <span>
                      Koordinat aman: {item.location.lat.toFixed(5)},{" "}
                      {item.location.lng.toFixed(5)}
                    </span>
                  </div>
                  <Link
                    to="/insiden/$publicRef"
                    params={{ publicRef: item.public_ref }}
                    className="font-semibold text-[var(--sk-primary)] underline"
                  >
                    Lihat Detail
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
