import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import {
  BarChart3,
  Bell,
  Building2,
  ClipboardList,
  Globe,
  Home,
  LogIn,
  LogOut,
  Menu,
  PlusCircle,
  ShieldCheck,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { getActorContext } from "../lib/api";
import { signOutSession } from "../lib/auth";

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false);

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const actor = actorQuery.data;
  const role = actor?.role;
  const isOperator = role === "operator";
  const isObserver = role === "observer";
  const isCitizen = role === "citizen";
  const isStaff = isOperator || isObserver;

  const isActive = (target: string) =>
    target === "/" ? pathname === "/" : pathname === target || pathname.startsWith(`${target}/`);

  const navLinkClass = (target: string) =>
    `inline-flex min-h-[38px] items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
      isActive(target)
        ? "bg-[var(--sk-primary-soft)] text-[var(--sk-primary)] font-semibold"
        : "text-[var(--sk-ink)] hover:bg-slate-100"
    }`;

  async function handleSignOut() {
    setMobileOpen(false);
    await signOutSession();
    queryClient.removeQueries({ queryKey: ["me-context"] });
    await queryClient.invalidateQueries({ queryKey: ["me-context"] });
  }

  const portalSubtitle = isOperator
    ? "Workspace Operasional Internal"
    : isObserver
      ? "Portal Pengawasan & Analitik Independen"
      : isCitizen
        ? "Portal Layanan Pelaporan Warga"
        : "Portal Pelaporan Masalah Fisik Kota";

  const roleBadgeStyle = isOperator
    ? "border-blue-200 bg-blue-50 text-blue-900"
    : isObserver
      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
      : "border-slate-200 bg-slate-100 text-slate-700";

  return (
    <div className="min-h-screen flex flex-col bg-[var(--sk-bg)] text-[var(--sk-ink)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-md"
      >
        Langsung ke konten utama
      </a>

      <header className="sticky top-0 z-30 w-full border-b border-[var(--sk-border)] bg-white/95 backdrop-blur-sm">
        <div className="flex w-full items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--sk-primary)] text-white shadow-sm"
            >
              <Building2 className="h-5 w-5" />
            </span>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <Link
                  to={isOperator ? "/ops" : isObserver ? "/analitik" : "/"}
                  className="text-lg font-bold tracking-tight text-[var(--sk-ink)]"
                >
                  SuaraKota
                </Link>
                {actor && (
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${roleBadgeStyle}`}
                  >
                    {actor.role === "citizen" ? "Warga" : actor.role}
                  </span>
                )}
              </div>
              <span className="text-xs text-[var(--sk-ink-muted)]">{portalSubtitle}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 md:hidden">
            {(!actor || isCitizen) && (
              <Link to="/lapor" className="sk-btn-primary text-xs px-3 py-2">
                <PlusCircle className="h-4 w-4" aria-hidden="true" />
                Lapor
              </Link>
            )}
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
            className="hidden md:flex items-center justify-end gap-1.5"
          >
            {!actor && (
              <>
                <Link to="/" className={navLinkClass("/")}>
                  <Home className="h-4 w-4" aria-hidden="true" />
                  Beranda
                </Link>
                <Link to="/lapor" className="sk-btn-primary min-h-[38px] px-3.5 py-1.5 text-sm">
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  Lapor Masalah
                </Link>
                <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-[var(--sk-border-strong)]" />
                <Link to="/daftar" className={navLinkClass("/daftar")}>
                  <UserPlus className="h-4 w-4" aria-hidden="true" />
                  Daftar Warga
                </Link>
                <Link to="/masuk" className={navLinkClass("/masuk")}>
                  <LogIn className="h-4 w-4" aria-hidden="true" />
                  Masuk
                </Link>
              </>
            )}

            {isCitizen && (
              <>
                <Link to="/" className={navLinkClass("/")}>
                  <Home className="h-4 w-4" aria-hidden="true" />
                  Beranda
                </Link>
                <Link to="/lapor" className="sk-btn-primary min-h-[38px] px-3.5 py-1.5 text-sm">
                  <PlusCircle className="h-4 w-4" aria-hidden="true" />
                  Lapor Masalah
                </Link>
                <Link to="/laporan-saya" className={navLinkClass("/laporan-saya")}>
                  <ClipboardList className="h-4 w-4" aria-hidden="true" />
                  Laporan Saya
                </Link>
                <Link to="/notifikasi" className={navLinkClass("/notifikasi")}>
                  <Bell className="h-4 w-4" aria-hidden="true" />
                  Notifikasi
                </Link>
                <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-[var(--sk-border-strong)]" />
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="sk-btn-secondary min-h-[38px] px-3 py-1.5 text-xs"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Keluar
                </button>
              </>
            )}

            {isStaff && (
              <>
                <Link to="/ops" className={navLinkClass("/ops")}>
                  <Wrench className="h-4 w-4" aria-hidden="true" />
                  {isOperator ? "Antrean Operasional" : "Antrean (Baca-Saja)"}
                </Link>
                <Link to="/analitik" className={navLinkClass("/analitik")}>
                  <BarChart3 className="h-4 w-4" aria-hidden="true" />
                  {isObserver ? "Dashboard Analitik" : "Analitik"}
                </Link>
                <Link to="/internal" className={navLinkClass("/internal")}>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  Status Akses
                </Link>
                <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-[var(--sk-border-strong)]" />
                <Link to="/" className={navLinkClass("/")}>
                  <Globe className="h-4 w-4" aria-hidden="true" />
                  Portal Publik
                </Link>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="sk-btn-secondary min-h-[38px] px-3 py-1.5 text-xs"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  Keluar
                </button>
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
              {!actor && (
                <>
                  <Link to="/" onClick={() => setMobileOpen(false)} className={navLinkClass("/")}>
                    <Home className="h-4 w-4" aria-hidden="true" />
                    Beranda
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
                </>
              )}

              {isCitizen && (
                <>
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
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="sk-btn-secondary justify-start text-xs"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Keluar
                  </button>
                </>
              )}

              {isStaff && (
                <>
                  <Link
                    to="/ops"
                    onClick={() => setMobileOpen(false)}
                    className={navLinkClass("/ops")}
                  >
                    <Wrench className="h-4 w-4" aria-hidden="true" />
                    {isOperator ? "Operasional" : "Antrean"}
                  </Link>
                  <Link
                    to="/analitik"
                    onClick={() => setMobileOpen(false)}
                    className={navLinkClass("/analitik")}
                  >
                    <BarChart3 className="h-4 w-4" aria-hidden="true" />
                    Analitik
                  </Link>
                  <Link
                    to="/internal"
                    onClick={() => setMobileOpen(false)}
                    className={navLinkClass("/internal")}
                  >
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    Status Akses
                  </Link>
                  <Link to="/" onClick={() => setMobileOpen(false)} className={navLinkClass("/")}>
                    <Globe className="h-4 w-4" aria-hidden="true" />
                    Portal Publik
                  </Link>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="col-span-2 sk-btn-secondary text-xs"
                  >
                    <LogOut className="h-4 w-4" aria-hidden="true" />
                    Keluar dari Sesi
                  </button>
                </>
              )}
            </div>
          </nav>
        )}
      </header>

      <main id="main-content" className="w-full flex-1 px-4 py-6 sm:px-6 lg:px-8">
        {children}
      </main>

      <footer className="w-full border-t border-[var(--sk-border)] bg-white py-4">
        <div className="flex w-full flex-wrap items-center justify-between gap-2 px-4 text-xs text-[var(--sk-ink-muted)] sm:px-6 lg:px-8">
          <span>SuaraKota · Portal Transparansi & Operasional Masalah Fisik Perkotaan</span>
          <div className="flex flex-wrap items-center gap-3">
            <span>Data publik bebas PII · Audit trail aktif</span>
            {!actor && (
              <Link to="/internal" className="font-medium text-[var(--sk-primary)] hover:underline">
                Portal Petugas
              </Link>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
