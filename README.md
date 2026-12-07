# SuaraKota — Product & Engineering Documentation

**Suara Warga, Perubahan Kota.** (tagline usulan)  
Baseline per 7 Desember 2026 · v0.1 · Internal / proprietary · Bukan perangkat lunak siap produksi

SuaraKota adalah platform pelaporan permasalahan fisik perkotaan dengan public reporting, pengelolaan pemerintah terpusat, GIS, serta computer vision dan scoring sebagai pendukung operator. Target awal adalah flagship portfolio; calon distribusi B2G berbentuk self-hosted dengan source repository privat.

## Cara menggunakan paket

Masukkan folder `docs/` dan `AGENTS.md` ke root private repository `suarakota`. README ini dapat menjadi indeks dokumentasi awal, bukan README aplikasi yang sudah berjalan. Mulai dari PRD, lalu SRS, desain sistem, dan roadmap. Jangan memulai seluruh implementasi sekaligus; kerjakan PoC dan vertical slice sesuai gerbang roadmap.

| Dokumen | Isi |
|---|---|
| [01 — PRD](docs/01-PRD.md) | Visi, scope, pengguna, kebutuhan, kriteria produk |
| [02 — SRS](docs/02-SRS.md) | Requirement bernomor, state machine, aturan bisnis |
| [03 — System Design](docs/03-System-Design.md) | Arsitektur, stack, alur transaksi dan pekerjaan AI |
| [04 — AI Technical Specification](docs/04-AI-Technical-Specification.md) | Dataset, training, inference, scoring, evaluasi |
| [05 — Database Design](docs/05-Database-Design.md) | ERD, data dictionary, constraint, transaksi spasial |
| [06 — Security & Privacy](docs/06-Security-Privacy.md) | Better Auth, izin, threat model, tata kelola |
| [07 — API Specification](docs/07-API-Specification.md) | Kontrak HTTP, payload, error, service internal |
| [08 — Development Roadmap](docs/08-Development-Roadmap.md) | PoC, milestones, acceptance, testing |
| [09 — Deployment & Operations](docs/09-Deployment-Operations.md) | Self-hosted, backup, demo, sizing, distribusi |
| [10 — Decision Log & References](docs/10-Decision-Log.md) | Keputusan, usulan, risiko, referensi |
| [AGENTS.md](AGENTS.md) | Guardrail implementasi untuk coding agent |

## Status keputusan

- **Disepakati:** keputusan produk yang berasal dari diskusi; implementasi belum dilakukan.
- **Baseline usulan:** keputusan detail yang diperlukan untuk menyusun desain konsisten; dapat direvisi melalui ADR.
- **PoC gate:** kandidat teknis yang harus dibuktikan sebelum dipakai penuh.
- **Release gate:** persyaratan sebelum pilot atau penggunaan komersial.

Dokumen ini tidak membuktikan kinerja model, keamanan produksi, kepatuhan hukum, atau kelayakan pasar. Tidak ada dataset, model, credential, maupun source aplikasi dalam paket. Semua angka threshold, SLA dan bobot adalah target/hipotesis kecuali dinyatakan lain. Referensi eksternal ditautkan di dokumen 10.
