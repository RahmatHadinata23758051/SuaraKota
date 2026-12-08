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
    `relative flex min-h-[40px] items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors ${
      isActive(target)
        ? "bg-[var(--sk-primary-soft)] font-semibold text-[var(--sk-primary)] before:absolute before:inset-y-1.5 before:left-0 before:w-0.5 before:rounded-r before:bg-[var(--sk-primary)]"
        : "font-medium text-[var(--sk-ink)] hover:bg-slate-100/80"
    }`;

  async function handleSignOut() {
    setMobileOpen(false);
    await signOutSession();
    queryClient.removeQueries({ queryKey: ["me-context"] });
    await queryClient.invalidateQueries({ queryKey: ["me-context"] });
  }

  const homeTarget = isOperator ? "/ops" : isObserver ? "/analitik" : "/";

  const portalSubtitle = isOperator
    ? "Workspace Operasional"
    : isObserver
      ? "Pengawasan Independen"
      : isCitizen
        ? "Layanan Pelaporan Warga"
        : "Portal Masalah Fisik Kota";

  const roleBadgeStyle = isOperator
    ? "border-blue-200 bg-blue-50 text-blue-900"
    : isObserver
      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
      : "border-slate-200 bg-white text-slate-700";

  const sessionNote = actor
    ? isStaff
      ? actor.mfa_verified_in_session
        ? "MFA Sesi Aktif"
        : "MFA Belum Aktif"
      : actor.email_verified
        ? "Email Terverifikasi"
        : "Email Belum Terverifikasi"
    : null;

  function renderSidebarContent(isMobileDrawer: boolean) {
    const closeIfMobile = () => {
      if (isMobileDrawer) {
        setMobileOpen(false);
      }
    };

    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--sk-border)] px-4 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[var(--sk-primary)] text-white"
            >
              <Building2 className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <Link
                to={homeTarget}
                onClick={closeIfMobile}
                className="block truncate text-base font-bold tracking-tight text-[var(--sk-ink)]"
              >
                SuaraKota
              </Link>
              <span className="block truncate text-xs text-[var(--sk-ink-muted)]">
                {portalSubtitle}
              </span>
            </div>
          </div>

          {isMobileDrawer && (
            <button
              type="button"
              aria-label="Tutup menu navigasi"
              onClick={() => setMobileOpen(false)}
              className="rounded-md p-1.5 text-[var(--sk-ink-muted)] hover:bg-slate-100 hover:text-[var(--sk-ink)]"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          )}
        </div>

        <nav
          id={isMobileDrawer ? "primary-mobile-nav" : undefined}
          aria-label={isMobileDrawer ? "Navigasi seluler" : "Navigasi utama"}
          className="flex-1 space-y-5 overflow-y-auto px-3 py-4"
        >
          {!actor && (
            <>
              <div className="space-y-1.5">
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--sk-ink-muted)]">
                  Portal Publik
                </p>
                <Link to="/" onClick={closeIfMobile} className={navLinkClass("/")}>
                  <Home className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Beranda
                </Link>
                <Link
                  to="/lapor"
                  onClick={closeIfMobile}
                  className="sk-btn-primary mt-1 min-h-[40px] w-full justify-start px-3 py-2 text-sm"
                >
                  <PlusCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Lapor Masalah
                </Link>
              </div>

              <div className="space-y-1">
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--sk-ink-muted)]">
                  Akun
                </p>
                <Link to="/daftar" onClick={closeIfMobile} className={navLinkClass("/daftar")}>
                  <UserPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Daftar Warga
                </Link>
                <Link to="/masuk" onClick={closeIfMobile} className={navLinkClass("/masuk")}>
                  <LogIn className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Masuk
                </Link>
              </div>
            </>
          )}

          {isCitizen && (
            <div className="space-y-1">
              <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--sk-ink-muted)]">
                Layanan Warga
              </p>
              <Link to="/" onClick={closeIfMobile} className={navLinkClass("/")}>
                <Home className="h-4 w-4 shrink-0" aria-hidden="true" />
                Beranda
              </Link>
              <Link to="/lapor" onClick={closeIfMobile} className={navLinkClass("/lapor")}>
                <PlusCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                Lapor Masalah
              </Link>
              <Link
                to="/laporan-saya"
                onClick={closeIfMobile}
                className={navLinkClass("/laporan-saya")}
              >
                <ClipboardList className="h-4 w-4 shrink-0" aria-hidden="true" />
                Laporan Saya
              </Link>
              <Link
                to="/notifikasi"
                onClick={closeIfMobile}
                className={navLinkClass("/notifikasi")}
              >
                <Bell className="h-4 w-4 shrink-0" aria-hidden="true" />
                Notifikasi
              </Link>
            </div>
          )}

          {isStaff && (
            <>
              <div className="space-y-1">
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--sk-ink-muted)]">
                  {isOperator ? "Operasional" : "Pengawasan"}
                </p>
                <Link to="/ops" onClick={closeIfMobile} className={navLinkClass("/ops")}>
                  <Wrench className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {isOperator ? "Antrean Operasional" : "Antrean (Baca-Saja)"}
                </Link>
                <Link to="/analitik" onClick={closeIfMobile} className={navLinkClass("/analitik")}>
                  <BarChart3 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {isObserver ? "Dashboard Analitik" : "Analitik"}
                </Link>
                <Link to="/internal" onClick={closeIfMobile} className={navLinkClass("/internal")}>
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Status Akses
                </Link>
              </div>

              <div className="space-y-1">
                <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-[var(--sk-ink-muted)]">
                  Publik
                </p>
                <Link to="/" onClick={closeIfMobile} className={navLinkClass("/")}>
                  <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
                  Portal Publik
                </Link>
              </div>
            </>
          )}
        </nav>

        <div className="border-t border-[var(--sk-border)] bg-slate-50/60 p-3">
          {actor ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 px-1">
                <span
                  className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${roleBadgeStyle}`}
                >
                  {actor.role === "citizen" ? "Warga" : actor.role}
                </span>
                {sessionNote && (
                  <span className="truncate text-[11px] text-[var(--sk-ink-muted)]">
                    {sessionNote}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="sk-btn-secondary min-h-[38px] w-full justify-start px-3 py-1.5 text-xs"
              >
                <LogOut className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Keluar
              </button>
            </div>
          ) : (
            <Link
              to="/internal"
              onClick={closeIfMobile}
              className="flex min-h-[38px] items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium text-[var(--sk-ink-muted)] hover:bg-slate-100 hover:text-[var(--sk-ink)]"
            >
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              Portal Petugas
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-[var(--sk-bg)] text-[var(--sk-ink)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:shadow-md"
      >
        Langsung ke konten utama
      </a>

      <aside
        aria-label="Sidebar navigasi"
        className="hidden border-r border-[var(--sk-border)] bg-white lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-64 lg:shrink-0 lg:flex-col"
      >
        {renderSidebarContent(false)}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-[var(--sk-border)] bg-white px-4 py-3 lg:hidden">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              aria-expanded={mobileOpen}
              aria-controls="primary-mobile-nav"
              aria-label={mobileOpen ? "Tutup menu navigasi" : "Buka menu navigasi"}
              onClick={() => setMobileOpen((prev) => !prev)}
              className="sk-btn-secondary min-h-[38px] px-2.5 py-1.5"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <Link
              to={homeTarget}
              className="truncate text-base font-bold tracking-tight text-[var(--sk-ink)]"
            >
              SuaraKota
            </Link>
            {actor && (
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${roleBadgeStyle}`}
              >
                {actor.role === "citizen" ? "Warga" : actor.role}
              </span>
            )}
          </div>

          {(!actor || isCitizen) && (
            <Link to="/lapor" className="sk-btn-primary min-h-[36px] px-3 py-1.5 text-xs">
              <PlusCircle className="h-4 w-4" aria-hidden="true" />
              Lapor
            </Link>
          )}
        </header>

        {mobileOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <button
              type="button"
              aria-label="Tutup latar menu navigasi"
              onClick={() => setMobileOpen(false)}
              className="fixed inset-0 bg-slate-900/40"
            />
            <div className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-[var(--sk-border)] bg-white shadow-lg">
              {renderSidebarContent(true)}
            </div>
          </div>
        )}

        <main id="main-content" className="w-full flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {children}
        </main>

        <footer className="w-full border-t border-[var(--sk-border)] bg-white py-3.5">
          <div className="flex w-full flex-wrap items-center justify-between gap-2 px-4 text-xs text-[var(--sk-ink-muted)] sm:px-6 lg:px-8">
            <span>SuaraKota · Portal Transparansi & Operasional Masalah Fisik Perkotaan</span>
            <span>Data publik bebas PII · Audit trail aktif</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
