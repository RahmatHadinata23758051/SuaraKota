import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { ArrowUpRight, BarChart3, Bell, ClipboardList, Globe, LogOut, Menu, MessagesSquare, Plus, ShieldCheck, Wrench, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { getActorContext } from "../lib/api";
import { signOutSession } from "../lib/auth";

export function AppShell({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const actorQuery = useQuery({ queryKey: ["me-context"], queryFn: getActorContext, retry: false });
  const actor = actorQuery.data;
  const isStaff = actor?.role === "operator" || actor?.role === "observer";
  const isCitizen = actor?.role === "citizen";
  const staffWorkspace = isStaff && (pathname.startsWith("/ops") || pathname.startsWith("/analitik") || pathname === "/internal");
  const roleLabel = actor?.role === "operator" ? "Operator" : actor?.role === "observer" ? "Observer · hanya baca" : "Warga";
  const homeTarget = isStaff && !actor?.mfa_verified_in_session ? "/internal" : actor?.role === "operator" ? "/ops" : actor?.role === "observer" ? "/analitik" : "/";
  const pageLabel = pathname === "/" ? "Jelajahi kota" : pathname === "/lapor" ? "Buat laporan" : pathname === "/masuk" ? "Masuk" : pathname === "/daftar" ? "Daftar warga" : pathname.startsWith("/laporan-saya") ? "Laporan saya" : pathname.startsWith("/notifikasi") ? "Notifikasi" : pathname.startsWith("/analitik") ? "Analitik kota" : pathname.startsWith("/ops") ? "Operasional" : pathname === "/internal" ? "Status akses" : "Detail insiden";
  const active = (target: string) => target === "/" ? pathname === "/" : pathname === target || pathname.startsWith(`${target}/`);
  const close = () => setMobileOpen(false);
  const linkClass = (target: string) => `sk-nav-link${active(target) ? " is-active" : ""}`;

  async function handleSignOut() {
    setSigningOut(true);
    setSignOutError(null);
    try {
      await signOutSession();
      close();
      queryClient.clear();
      window.location.assign("/");
    } catch {
      setSignOutError("Belum berhasil keluar. Silakan coba lagi.");
    } finally {
      setSigningOut(false);
    }
  }

  const brand = (
    <Link to={staffWorkspace ? homeTarget : "/"} onClick={close} className="sk-brand" aria-label="SuaraKota · beranda">
      <span className="sk-brand-mark"><MessagesSquare size={23} strokeWidth={1.7} aria-hidden="true" /></span>
      <span><strong>SuaraKota</strong><span>{staffWorkspace ? "Ruang kerja petugas" : "Layanan kota"}</span></span>
    </Link>
  );

  function navigation(mobile: boolean) {
    return (
      <nav id={mobile ? "primary-mobile-nav" : undefined} aria-label={mobile ? "Navigasi seluler" : "Navigasi utama"} className="sk-navigation">
        {staffWorkspace ? <>
          <p className="sk-nav-section">Ruang kerja</p>
          {actor?.mfa_verified_in_session && <>
          <Link to="/ops" onClick={close} className={linkClass("/ops")} aria-current={active("/ops") ? "page" : undefined}><Wrench size={18} aria-hidden="true" />{actor?.role === "operator" ? "Antrean operasional" : "Antrean · hanya baca"}</Link>
          <Link to="/analitik" onClick={close} className={linkClass("/analitik")} aria-current={active("/analitik") ? "page" : undefined}><BarChart3 size={18} aria-hidden="true" />Analitik kota</Link>
          </>}
          <Link to="/internal" onClick={close} className={linkClass("/internal")} aria-current={active("/internal") ? "page" : undefined}><ShieldCheck size={18} aria-hidden="true" />{actor?.mfa_verified_in_session ? "Status akses" : "Verifikasi keamanan"}</Link>
          <p className="sk-nav-section">Layanan warga</p>
          <Link to="/" onClick={close} className={linkClass("/")}><Globe size={18} aria-hidden="true" />Portal publik<ArrowUpRight size={16} aria-hidden="true" /></Link>
        </> : <>
          <p className="sk-nav-section">Menu utama</p>
          <Link to="/" onClick={close} className={linkClass("/")} aria-current={active("/") ? "page" : undefined}><Globe size={18} aria-hidden="true" />Jelajahi kota</Link>
          {(!actor || isCitizen) && <Link to="/lapor" onClick={close} className={linkClass("/lapor")} aria-current={active("/lapor") ? "page" : undefined}><Plus size={18} aria-hidden="true" />Lapor masalah</Link>}
          {isCitizen && <>
            <Link to="/laporan-saya" onClick={close} className={linkClass("/laporan-saya")} aria-current={active("/laporan-saya") ? "page" : undefined}><ClipboardList size={17} aria-hidden="true" />Laporan saya</Link>
            <Link to="/notifikasi" onClick={close} className={linkClass("/notifikasi")} aria-current={active("/notifikasi") ? "page" : undefined}><Bell size={17} aria-hidden="true" />Notifikasi</Link>
          </>}
          {isStaff && <Link to={homeTarget} onClick={close} className="sk-nav-link"><Wrench size={17} aria-hidden="true" />Ruang kerja</Link>}
          {!actor && <>
            <p className="sk-nav-section">Akun warga</p>
            <Link to="/daftar" onClick={close} className={linkClass("/daftar")} aria-current={active("/daftar") ? "page" : undefined}><ClipboardList size={18} aria-hidden="true" />Daftar warga</Link>
            <Link to="/masuk" onClick={close} className={linkClass("/masuk")} aria-current={active("/masuk") ? "page" : undefined}><ArrowUpRight size={18} aria-hidden="true" />Masuk</Link>
          </>}
        </>}
        {actor && <button type="button" disabled={signingOut} onClick={handleSignOut} className="sk-nav-link sk-signout"><LogOut size={17} aria-hidden="true" />{signingOut ? "Keluar…" : "Keluar"}</button>}
      </nav>
    );
  }

  if (pathname === "/masuk" || pathname === "/daftar") {
    return <div className="sk-auth-shell">
      <a href="#main-content" className="sk-skip-link">Langsung ke konten utama</a>
      <main id="main-content" tabIndex={-1} className="sk-main sk-auth-main">{children}</main>
    </div>;
  }

  return (
    <div className={`sk-app ${staffWorkspace ? "sk-app-workspace" : "sk-app-public"}`}>
      <a href="#main-content" className="sk-skip-link">Langsung ke konten utama</a>
      <aside aria-label="Sidebar navigasi" className="sk-workspace-sidebar">
        {brand}{navigation(false)}
        <div className="sk-sidebar-note"><ShieldCheck size={20} aria-hidden="true" /><div><strong>{actor ? roleLabel : "Portal publik"}</strong><p>{isStaff ? actor?.mfa_verified_in_session ? "Sesi MFA terverifikasi" : "Verifikasi MFA diperlukan" : "Identitas pelapor tetap privat."}</p></div></div>
      </aside>
      <div className="sk-app-body">
        <header className="sk-masthead" onKeyDown={e => { if (e.key === "Escape" && mobileOpen) { close(); e.currentTarget.querySelector<HTMLButtonElement>(".sk-menu-toggle")?.focus(); } }}>
          <div className="sk-masthead-inner">
            <div className="sk-mobile-brand">{brand}</div>
            <div className="sk-workspace-heading"><span>{staffWorkspace ? "Ruang kerja" : "Layanan kota"}<span className="sk-breadcrumb-divider">/</span><strong>{pageLabel}</strong></span><span>{actor ? roleLabel : "Akses publik"}</span></div>
            <button type="button" className="sk-menu-toggle sk-btn-secondary" aria-expanded={mobileOpen} aria-controls="primary-mobile-nav" aria-label={mobileOpen ? "Tutup menu navigasi" : "Buka menu navigasi"} onClick={() => setMobileOpen(!mobileOpen)}>{mobileOpen ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}<span>Menu</span></button>
          </div>
          <div className="sk-mobile-navigation" hidden={!mobileOpen}>{navigation(true)}</div>
        </header>
        {signOutError && <p role="alert" className="sk-session-error">{signOutError}</p>}
        <main id="main-content" tabIndex={-1} className="sk-main">{children}</main>
        <footer className="sk-footer"><div><strong>SuaraKota</strong><span>Lihat masalahnya. Ikuti penanganannya.</span></div><p>{staffWorkspace ? "Informasi internal. Gunakan sesuai kewenangan akun Anda." : "Hanya informasi yang disetujui untuk publikasi yang ditampilkan."}</p></footer>
      </div>
    </div>
  );
}
