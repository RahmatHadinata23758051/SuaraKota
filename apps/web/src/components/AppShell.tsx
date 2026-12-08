import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  BarChart3,
  Bell,
  Building2,
  ClipboardList,
  Home,
  LogIn,
  Menu,
  PlusCircle,
  ShieldCheck,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { getActorContext } from "../lib/api";

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const actor = actorQuery.data;

  const isActive = (target: string) =>
    target === "/" ? pathname === "/" : pathname === target || pathname.startsWith(`${target}/`);

  const navLinkClass = (target: string) =>
    `inline-flex min-h-[38px] items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors ${
      isActive(target)
        ? "bg-slate-100 text-[var(--sk-primary)] font-semibold"
        : "text-[var(--sk-ink)] hover:bg-slate-100"
    }`;

  const staffLinkClass = (target: string) =>
    `inline-flex min-h-[38px] items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm font-medium transition-colors ${
      isActive(target)
        ? "border-[var(--sk-primary)] bg-[var(--sk-primary-soft)] text-[var(--sk-primary)] font-semibold"
        : "border-[var(--sk-border)] bg-white text-[var(--sk-ink)] hover:bg-slate-50"
    }`;

  return (
    <div className="min-h-screen flex flex-col bg-[var(--sk-bg)] text-[var(--sk-ink)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-md"
      >
        Langsung ke konten utama
      </a>

      <header className="sticky top-0 z-30 border-b border-[var(--sk-border)] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--sk-primary)] text-white shadow-sm"
            >
              <Building2 className="h-5 w-5" />
            </span>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <Link to="/" className="text-lg font-bold tracking-tight text-[var(--sk-ink)]">
                  SuaraKota
                </Link>
                {actor && (
                  <span className="hidden rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-700 sm:inline-flex">
                    {actor.role}
                  </span>
                )}
              </div>
              <span className="text-xs text-[var(--sk-ink-muted)]">
                Portal Pelaporan Masalah Fisik Kota
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 md:hidden">
            <Link to="/lapor" className="sk-btn-primary text-xs px-3 py-2">
              <PlusCircle className="h-4 w-4" aria-hidden="true" />
              Lapor
            </Link>
            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls="primary-mobile-nav"
              aria-label={mobileOpen ? "Tutup menu navigasi" : "Buka menu navigasi"}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="sk-btn-secondary px-2.5 py-2"
            >
              {mobileOpen ? (
                <X className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Menu className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
          </div>

          <nav
            aria-label="Navigasi utama"
            className="hidden md:flex flex-wrap items-center justify-end gap-1.5"
          >
            <Link to="/" className={navLinkClass("/")}>
              <Home className="h-4 w-4 text-[var(--sk-ink-muted)]" aria-hidden="true" />
              Beranda
            </Link>
            <Link to="/lapor" className="sk-btn-primary min-h-[38px] px-3 py-1.5 text-sm">
              <PlusCircle className="h-4 w-4" aria-hidden="true" />
              Lapor Masalah
            </Link>
            <Link to="/laporan-saya" className={navLinkClass("/laporan-saya")}>
              <ClipboardList className="h-4 w-4 text-[var(--sk-ink-muted)]" aria-hidden="true" />
              Laporan Saya
            </Link>
            <Link to="/notifikasi" className={navLinkClass("/notifikasi")}>
              <Bell className="h-4 w-4 text-[var(--sk-ink-muted)]" aria-hidden="true" />
              Notifikasi
            </Link>

            <span aria-hidden="true" className="mx-1 h-5 w-px bg-[var(--sk-border-strong)]" />

            <Link to="/ops" className={staffLinkClass("/ops")}>
              <Wrench className="h-3.5 w-3.5 text-[var(--sk-primary)]" aria-hidden="true" />
              Operasional
            </Link>
            <Link to="/analitik" className={staffLinkClass("/analitik")}>
              <BarChart3 className="h-3.5 w-3.5 text-[var(--sk-primary)]" aria-hidden="true" />
              Analitik
            </Link>
            <Link to="/internal" className={staffLinkClass("/internal")}>
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--sk-primary)]" aria-hidden="true" />
              Akses Petugas
            </Link>

            {!actor && (
              <>
                <Link to="/daftar" className={navLinkClass("/daftar")}>
                  <UserPlus className="h-4 w-4 text-[var(--sk-ink-muted)]" aria-hidden="true" />
                  Daftar Warga
                </Link>
                <Link to="/masuk" className={navLinkClass("/masuk")}>
                  <LogIn className="h-4 w-4 text-[var(--sk-ink-muted)]" aria-hidden="true" />
                  Masuk
                </Link>
              </>
            )}
          </nav>
        </div>

        {mobileOpen && (
          <nav
            id="primary-mobile-nav"
            aria-label="Navigasi seluler"
            className="border-t border-[var(--sk-border)] bg-white px-4 py-3 md:hidden"
          >
            <div className="grid grid-cols-2 gap-2 text-sm">
              <Link to="/" onClick={() => setMobileOpen(false)} className={navLinkClass("/")}>
                <Home className="h-4 w-4" aria-hidden="true" />
                Beranda
              </Link>
              <Link
                to="/laporan-saya"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass("/laporan-saya")}
              >
                <ClipboardList className="h-4 w-4" aria-hidden="true" />
                Laporan Saya
              </Link>
              <Link
                to="/notifikasi"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass("/notifikasi")}
              >
                <Bell className="h-4 w-4" aria-hidden="true" />
                Notifikasi
              </Link>
              <Link
                to="/ops"
                onClick={() => setMobileOpen(false)}
                className={staffLinkClass("/ops")}
              >
                <Wrench className="h-4 w-4" aria-hidden="true" />
                Operasional
              </Link>
              <Link
                to="/analitik"
                onClick={() => setMobileOpen(false)}
                className={staffLinkClass("/analitik")}
              >
                <BarChart3 className="h-4 w-4" aria-hidden="true" />
                Analitik
              </Link>
              <Link
                to="/internal"
                onClick={() => setMobileOpen(false)}
                className={staffLinkClass("/internal")}
              >
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                Akses Petugas
              </Link>
              <Link
                to="/daftar"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass("/daftar")}
              >
                <UserPlus className="h-4 w-4" aria-hidden="true" />
                Daftar Warga
              </Link>
              <Link
                to="/masuk"
                onClick={() => setMobileOpen(false)}
                className={navLinkClass("/masuk")}
              >
                <LogIn className="h-4 w-4" aria-hidden="true" />
                Masuk
              </Link>
            </div>
          </nav>
        )}
      </header>

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        {children}
      </main>

      <footer className="border-t border-[var(--sk-border)] bg-white py-4">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 text-xs text-[var(--sk-ink-muted)] sm:px-6">
          <span>SuaraKota · Portal Transparansi & Operasional Masalah Fisik Perkotaan</span>
          <span>Data publik bebas PII · Akses internal terproteksi audit trail</span>
        </div>
      </footer>
    </div>
  );
}
