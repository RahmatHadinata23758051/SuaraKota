import { Link } from "@tanstack/react-router";
import { ArrowLeft, Camera, ClipboardCheck, MessagesSquare, RefreshCw, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import type { AuthSearch } from "../lib/login-flow";

export function AccountLayout({ registration = false, showSwitch = true, search = {}, children }: { registration?: boolean; showSwitch?: boolean; search?: AuthSearch; children: ReactNode }) {
  return <div className={`sk-account-page ${registration ? "sk-account-registration" : "sk-account-login"}`}>
    <header className="sk-account-header">
      <Link to="/" className="sk-brand" aria-label="SuaraKota · beranda">
        <span className="sk-brand-mark"><MessagesSquare size={23} aria-hidden="true" /></span>
        <span><strong>SuaraKota</strong><span>Layanan pelaporan kota</span></span>
      </Link>
      <Link to="/" className="sk-account-back" aria-label="Kembali ke portal publik"><ArrowLeft size={16} aria-hidden="true" />Portal publik</Link>
    </header>
    <div className="sk-account-layout">
      <div className="sk-account-form">
        <div className="sk-account-panel">{children}</div>
        {showSwitch && <p className="sk-account-switch">{registration ? "Sudah punya akun? " : "Belum punya akun warga? "}<Link to={registration ? "/masuk" : "/daftar"} search={{ returnTo: search.returnTo }}>{registration ? "Masuk ke akun" : "Daftar akun warga"}</Link></p>}
        <p className="sk-account-access">Pendaftaran mandiri hanya untuk warga. Akun operator dan observer disediakan oleh pengelola layanan.</p>
      </div>
      <aside className="sk-account-intro" aria-labelledby="account-story-title">
        <div className="sk-account-story">
          <h2 id="account-story-title">{registration ? "Kepedulian Anda, awal dari perubahan." : "Kondisi tercatat. Penanganan terpantau."}</h2>
          <p>Satu tempat untuk menyampaikan kondisi kota dan mengikuti perkembangan penanganannya.</p>
        </div>
        <ol className="sk-account-process" aria-label="Alur pelaporan SuaraKota">
          <li><span className="sk-process-icon"><Camera size={21} aria-hidden="true" /></span><div><strong>Laporkan kondisinya</strong><p>Sertakan foto dan titik lokasi masalah.</p></div></li>
          <li><span className="sk-process-icon"><ClipboardCheck size={21} aria-hidden="true" /></span><div><strong>Petugas meninjau laporan</strong><p>Informasi diperiksa sebelum dipublikasikan.</p></div></li>
          <li><span className="sk-process-icon"><RefreshCw size={21} aria-hidden="true" /></span><div><strong>Ikuti penanganannya</strong><p>Pantau status dan pembaruan yang tersedia.</p></div></li>
        </ol>
        <div className="sk-account-assurance"><ShieldCheck size={21} aria-hidden="true" /><p>Identitas dan kontak warga tidak ditampilkan pada portal publik.</p></div>
      </aside>
    </div>
    <footer className="sk-account-footer">SuaraKota · Layanan pelaporan dan pemantauan kondisi kota</footer>
  </div>;
}
