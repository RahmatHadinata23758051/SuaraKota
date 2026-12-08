import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold"
      >
        Langsung ke konten utama
      </a>

      <header className="border-b border-[var(--sk-border)] bg-[var(--sk-surface)]">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex flex-col">
            <Link to="/" className="text-lg font-bold tracking-tight text-[var(--sk-primary)]">
              SuaraKota
            </Link>
            <span className="text-xs text-[var(--sk-ink-muted)]">
              Portal Pelaporan Masalah Fisik Kota
            </span>
          </div>

          <nav aria-label="Navigasi utama" className="flex flex-wrap items-center gap-2 text-sm">
            <Link
              to="/"
              className="rounded px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Beranda
            </Link>
            <Link
              to="/lapor"
              className="rounded bg-[var(--sk-primary)] px-3 py-2 font-semibold text-white hover:bg-[var(--sk-primary-hover)]"
            >
              Lapor Masalah
            </Link>
            <Link
              to="/laporan-saya"
              className="rounded px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Laporan Saya
            </Link>
            <Link
              to="/notifikasi"
              className="rounded px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Notifikasi
            </Link>
            <Link
              to="/daftar"
              className="rounded px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Daftar Warga
            </Link>
            <Link
              to="/masuk"
              className="rounded px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Masuk
            </Link>
            <Link
              to="/internal"
              className="rounded border border-[var(--sk-border)] px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Akses Petugas
            </Link>
            <Link
              to="/ops"
              className="rounded border border-[var(--sk-border)] px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Operasional
            </Link>
            <Link
              to="/analitik"
              className="rounded border border-[var(--sk-border)] px-3 py-2 font-medium text-[var(--sk-ink)] hover:bg-[var(--sk-surface-muted)]"
            >
              Analitik
            </Link>
          </nav>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">
        {children}
      </main>

      <footer className="border-t border-[var(--sk-border)] bg-[var(--sk-surface)] py-4">
        <div className="mx-auto max-w-5xl px-4 text-xs text-[var(--sk-ink-muted)]">
          SuaraKota · M6 Observer & Notifikasi · Akses internal wajib MFA aktif; seluruh mutasi dan
          ekspor tercatat dalam audit trail.
        </div>
      </footer>
    </div>
  );
}
