import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Camera, CheckCircle2, ClipboardCheck, List, Map as MapIcon, MapPin, Plus, RefreshCw, ShieldCheck, Users } from "lucide-react";
import { useState } from "react";
import { IncidentMap } from "../components/IncidentMap";
import { StatusBadge } from "../components/StatusBadge";
import { getActorContext, getCategories, getPublicIncidents, getPublicSummary } from "../lib/api";

const number = new Intl.NumberFormat("id-ID");

export function HomePage() {
  const [selectedCategory, setSelectedCategory] = useState("");
  const [selectedStatus, setSelectedStatus] = useState("");
  const [listOnly, setListOnly] = useState(false);
  const actorQuery = useQuery({ queryKey: ["me-context"], queryFn: getActorContext, retry: false });
  const categoriesQuery = useQuery({ queryKey: ["categories"], queryFn: getCategories });
  const summaryQuery = useQuery({ queryKey: ["public-summary"], queryFn: getPublicSummary });
  const incidentsQuery = useQuery({
    queryKey: ["public-incidents", selectedCategory, selectedStatus],
    queryFn: () => getPublicIncidents({ category: selectedCategory || undefined, status: selectedStatus || undefined, limit: 20 }),
  });
  const items = incidentsQuery.data?.data ?? [];
  const role = actorQuery.data?.role;
  const summary = summaryQuery.data;
  const summaryValue = (value: number | undefined) => summaryQuery.isLoading ? "…" : summaryQuery.isError || value === undefined ? "—" : number.format(value);
  const categoryLabel = (code: string) => categoriesQuery.data?.find(c => c.code === code)?.label ?? code.replaceAll("_", " ");

  return (
    <div className="sk-home">
      <section className="sk-civic-intro" aria-labelledby="home-title">
        <div className="sk-intro-main">
          <h1 id="home-title">Pantau kondisi kota Anda.</h1>
          <p>Temukan masalah di sekitar Anda? Laporkan kondisinya, lalu ikuti perkembangan penanganannya di satu tempat.</p>
          <div className="sk-intro-actions">
            {role === "operator" ? <Link to="/ops" className="sk-btn-light">Buka antrean operasional<ArrowRight size={18} aria-hidden="true" /></Link>
              : role === "observer" ? <Link to="/analitik" className="sk-btn-light">Buka analitik kota<ArrowRight size={18} aria-hidden="true" /></Link>
                : <Link to="/lapor" className="sk-btn-light"><Plus size={18} aria-hidden="true" />Buat Laporan Baru</Link>}
          </div>
          <p className="sk-intro-privacy"><ShieldCheck size={17} aria-hidden="true" />Identitas dan kontak pelapor tidak ditampilkan ke publik.</p>
        </div>
        <details className="sk-how-it-works">
          <summary>Cara kerja pelaporan</summary>
          <ol>
            <li><Camera size={21} aria-hidden="true" /><div><strong>Ceritakan kondisinya</strong><p>Sertakan foto, kategori, dan titik lokasi yang tepat.</p></div></li>
            <li><ClipboardCheck size={21} aria-hidden="true" /><div><strong>Petugas meninjau laporan</strong><p>Laporan diperiksa sebelum informasi dipublikasikan.</p></div></li>
            <li><CheckCircle2 size={21} aria-hidden="true" /><div><strong>Ikuti penanganannya</strong><p>Pantau perubahan status dan pembaruan yang tersedia.</p></div></li>
          </ol>
        </details>
      </section>

      <section className="sk-public-summary" aria-label="Ringkasan insiden yang dipublikasikan">
        <div className="sk-summary-caption"><strong>Kondisi yang tercatat</strong><span>Insiden yang sudah dipublikasikan</span></div>
        <dl aria-busy={summaryQuery.isLoading}>
          <div><dt>Total insiden publik</dt><dd>{summaryValue(summary?.total_published)}</dd></div>
          <div><dt>Terverifikasi</dt><dd>{summaryValue(summary?.by_status?.verified)}</dd></div>
          <div><dt>Sedang ditangani</dt><dd>{summaryValue(summary?.by_status?.in_progress)}</dd></div>
          <div><dt>Selesai</dt><dd className="sk-resolved-value">{summaryValue(summary?.by_status?.resolved)}</dd></div>
        </dl>
        {summaryQuery.isError && <p className="sk-summary-error" role="status">Ringkasan belum tersedia. <button onClick={() => void summaryQuery.refetch()} className="sk-text-button">Coba lagi</button></p>}
      </section>

      <section id="jelajahi" className="sk-explore" aria-labelledby="explore-title">
        <div className="sk-section-heading"><div><h2 id="explore-title">Apa yang terjadi di sekitar kita?</h2><p>Jelajahi insiden publik dan perkembangan penanganannya.</p></div>
          <button type="button" aria-pressed={listOnly} onClick={() => setListOnly(!listOnly)} className="sk-btn-secondary">{listOnly ? <MapIcon size={18} aria-hidden="true" /> : <List size={18} aria-hidden="true" />}{listOnly ? "Tampilkan Peta & Daftar" : "Tampilkan Daftar Saja"}</button>
        </div>
        <div className="sk-filter-bar">
          <div><label htmlFor="category-filter">Kategori masalah</label><select id="category-filter" value={selectedCategory} onChange={e => setSelectedCategory(e.target.value)} className="sk-input"><option value="">Semua kategori</option>{(categoriesQuery.data ?? []).map(c => <option key={c.code} value={c.code}>{c.label}</option>)}</select></div>
          <div><label htmlFor="status-filter">Status penanganan</label><select id="status-filter" value={selectedStatus} onChange={e => setSelectedStatus(e.target.value)} className="sk-input"><option value="">Semua status publik</option><option value="verified">Terverifikasi</option><option value="in_progress">Ditangani</option><option value="resolved">Selesai</option></select></div>
          {(selectedCategory || selectedStatus) && <button className="sk-text-button" type="button" onClick={() => { setSelectedCategory(""); setSelectedStatus(""); }}>Hapus filter</button>}
          <span className="sk-filter-note"><ShieldCheck size={16} aria-hidden="true" />Informasi yang telah disetujui untuk publik</span>
        </div>
        {categoriesQuery.isError && <p role="status" className="sk-inline-note">Pilihan kategori belum tersedia. <button className="sk-text-button" onClick={() => void categoriesQuery.refetch()}>Muat ulang kategori</button></p>}
        <div className={`sk-explorer-layout${listOnly ? " is-list-only" : ""}`}>
          <div className="sk-incident-list-pane" aria-busy={incidentsQuery.isFetching}>
            <div className="sk-list-heading"><h3>Insiden publik</h3><span>{incidentsQuery.isLoading ? "Memuat…" : incidentsQuery.isError ? "Belum tersedia" : `${number.format(items.length)} ditampilkan`}</span></div>
            {incidentsQuery.isLoading && <div role="status" className="sk-empty-state"><RefreshCw size={25} aria-hidden="true" /><p>Memuat daftar insiden publik…</p></div>}
            {incidentsQuery.isError && <div role="alert" className="sk-empty-state"><p>Data insiden belum berhasil dimuat.</p><p>Silakan coba kembali beberapa saat lagi.</p><button className="sk-btn-secondary" onClick={() => void incidentsQuery.refetch()}><RefreshCw size={17} aria-hidden="true" />Coba lagi</button></div>}
            {incidentsQuery.isSuccess && items.length === 0 && <div className="sk-empty-state"><MapPin size={28} aria-hidden="true" /><h3>{selectedCategory || selectedStatus ? "Tidak ada hasil untuk filter ini" : "Belum ada insiden publik"}</h3><p>{selectedCategory || selectedStatus ? "Coba kategori atau status lain untuk melihat hasil." : "Belum ada laporan terverifikasi yang dipublikasikan."}</p></div>}
            {incidentsQuery.isSuccess && items.length > 0 && <ul className="sk-incident-list" aria-label="Daftar insiden publik terverifikasi">{items.map(item => <li key={item.public_ref}>
              <div className="sk-incident-meta"><span>{categoryLabel(item.category)}</span><StatusBadge status={item.status} /></div>
              <h3><Link to="/insiden/$publicRef" params={{ publicRef: item.public_ref }}>{item.title}<ArrowRight size={18} aria-hidden="true" /></Link></h3>
              <span className="sk-reference">{item.public_ref}</span>
              <div className="sk-incident-foot"><span><MapPin size={15} aria-hidden="true" />{item.location.lat.toFixed(4)}, {item.location.lng.toFixed(4)}</span><span><Users size={15} aria-hidden="true" />{item.community_count === undefined ? "Konfirmasi belum tersedia" : `${number.format(item.community_count)} akun mengonfirmasi`}</span></div>
            </li>)}</ul>}
            {incidentsQuery.isSuccess && items.length > 0 && <p className="sk-list-disclaimer">Menampilkan hingga 20 insiden sesuai filter. Konfirmasi akun menunjukkan perhatian terhadap masalah, bukan jumlah orang terdampak.</p>}
          </div>
          {!listOnly && <div className="sk-public-map"><div className="sk-map-heading"><MapIcon size={18} aria-hidden="true" /><span>Sebaran lokasi</span></div><IncidentMap centerLat={items[0]?.location.lat ?? -5.39714} centerLng={items[0]?.location.lng ?? 105.26679} markers={items.map(it => ({ public_ref: it.public_ref, title: it.title, lat: it.location.lat, lng: it.location.lng, status: it.status }))} ariaLabel="Peta sebaran insiden publik" /><p className="sk-map-note">Pilih pin untuk melihat informasi singkat. Rincian penanganan tersedia melalui daftar insiden.</p></div>}
        </div>
      </section>
    </div>
  );
}
