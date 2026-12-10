# SuaraKota Web

React 19, TypeScript, Vite, Tailwind 4, TanStack Query/Router, MapLibre dan Lucide. Font Public Sans variable disajikan lokal melalui paket Fontsource (OFL-1.1). Grafik analitik memakai komponen SVG yang tersedia dalam repositori.

Jalankan dari direktori ini:

```powershell
pnpm install --frozen-lockfile
pnpm dev
pnpm typecheck
pnpm test --reporter=dot
pnpm build
```

Dev server: http://127.0.0.1:5173. Vite meneruskan `/api` ke layanan lokal di port 8088; gunakan petunjuk instalasi di root untuk menjalankan backend. Build statis tersedia pada `dist/`.

Antarmuka mengikuti referensi dashboard terang dari pemilik: sidebar putih pada desktop, disclosure navigasi pada ponsel, status berlabel, kartu dan tabel dengan garis tipis. Bahasa visual shadcn diadaptasi ke komponen yang sudah ada; aplikasi belum menggunakan registry atau paket komponen shadcn. Token dan aturan penggunaan ada di [DESIGN.md](../../DESIGN.md), konteks produk di [PRODUCT.md](../../PRODUCT.md).

Pengunjung membaca insiden hasil publikasi. Warga memiliki pelaporan, riwayat dan notifikasi. Operator memiliki antrean/penanganan; observer hanya membaca analitik. Navigasi menyesuaikan konteks server, sementara otorisasi tetap diperiksa backend. Tidak ada role dinas atau admin publik.

Tes frontend memeriksa formulir/GIS, batas peran dan MFA, lifecycle, notifikasi, ringkasan tidak tersedia, serta keyboard navigasi. Tes ini tidak menggantikan integration suite PostgreSQL/PostGIS atau audit WCAG menyeluruh. JSDOM mengeluarkan peringatan canvas pada pengujian overlay AI karena tidak menyediakan implementasi canvas native.
