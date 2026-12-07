# SuaraKota Model Card — `road-pdd2026-v1` (M4 Prototype)

> **Advisory Prototype Only — Non-Commercial Lineage (`CC BY-NC 3.0`)**  
> Model ini hanya menghasilkan sinyal **indikatif (advisory)** (`Visual Severity Index`, `0–100`) untuk membantu triase operator. Model ini **tidak** membuat keputusan verifikasi, penolakan, penyelesaian, penggabungan insiden, atau pengukuran fisik kedalaman/luas riil di lapangan.

---

## 1. Model Identity & Artifact Integrity

| Atribut | Nilai Terukur |
|---|---|
| **Model Version** | `road-pdd2026-v1` |
| **Category** | `road_damage` |
| **Architecture** | `FPN` + `mobilenet_v2` encoder (`segmentation_models_pytorch` MIT, `torch` BSD-3, ImageNet torchvision weights) |
| **Task** | Multi-class pixel semantic segmentation + 4-connected component mask/bbox extraction |
| **Labels (6 kelas)** | `0: background`, `1: depression`, `2: rutting`, `3: upheaval`, `4: pothole`, `5: patching` |
| **Input Spec** | `[1, 3, 512, 512]` RGB `float32`, ImageNet mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]` |
| **Output Spec** | `logits` `[1, 6, 512, 512]` `float32` |
| **Post-Processing** | `confidence_threshold = 0.45`, `min_component_pixels = 12`, intersected with `heuristic_road_band_v1` ROI |
| **Scoring Formula** | `vsi_road_v1` (`0.40*A + 0.30*T + 0.15*N + 0.15*M`, `a_ref=0.25`, `m_ref=0.15`, `n_ref=10`) |
| **ONNX Opset & Size** | Opset `17`, `16,865,422` bytes (`16.08 MiB` / `16.87 MB`) |
| **ONNX SHA-256** | `7a6532a7fb8057d4bda993db232de317d2be79fde608bc38ec2f490f5318f6ad` |
| **Exported UTC** | `2026-12-07T13:24:04Z` |

---

## 2. Licensing & Governance Quarantine (`ADR-M0-04` & `ADR-M4-01`)

- **Training Dataset**: PDD2026 v2 (`DOI 10.17632/fgtjn9kjkd.2`, `https://data.mendeley.com/datasets/fgtjn9kjkd/2`).
- **Dataset License**: `CC BY-NC 3.0` (Non-Commercial).
- **Registry Status**: `license_status = non_commercial_only`, `commercial_eligibility = false`.
- **Training Stack Licenses**: PyTorch (`BSD-3-Clause`), `segmentation-models-pytorch` (`MIT`), ONNX Runtime (`MIT`) — **bebas AGPL**.
- **Aturan Distribusi**: Bobot `.onnx` tidak disimpan di Git (`services/ai/models/` berada di `.gitignore`) dan **dilarang** dipromosikan untuk deployment komersial/B2G tanpa izin tertulis pemegang hak PDD2026 atau pelatihan ulang pada dataset berlisensi komersial penuh / data lokal opt-in resmi.

---

## 3. Dataset Audit Summary (`audit_report.json`)

Diaudit secara read-only terhadap paket `FinalDataset_1024` (`1024×1024` RGB + YOLO polygon `.txt`):

| Split | Gambar Valid | Gambar Rusak | Label Hilang | Sample Negatif (Kosong) | Duplikat Exact Dalam Split |
|---|---:|---:|---:|---:|---:|
| `train` | `4,450` | `0` | `0` | `0` | `139` |
| `val` | `1,282` | `0` | `0` | `0` | `11` |
| `test` | `600` | `0` | `0` | `0` | `3` |

**Distribusi Poligon & Kemunculan Gambar per Kelas (`train` / `val` / `test`):**
- `depression`: `1,246` / `387` / `111` poligon (`1,088` / `344` / `99` gambar)
- `rutting`: `1,905` / `512` / `279` poligon (`1,320` / `361` / `196` gambar)
- `upheaval`: `1,659` / `487` / `226` poligon (`1,236` / `357` / `167` gambar)
- `pothole`: `1,176` / `339` / `173` poligon (`742` / `213` / `107` gambar)
- `patching`: `1,385` / `355` / `200` poligon (`1,004` / `259` / `135` gambar)

**Temuan Audit Kritis (Diungkap Jujur):**
1. **Kebocoran Duplikat Lintas-Split pada Split Resmi PDD2026**: ditemukan **103 exact SHA-256 overlap** antar split bawaan PDD2026 (`train_vs_val: 76`, `train_vs_test: 20`, `val_vs_test: 7`), kemungkinan besar akibat gambar fisik yang sama dipakai ulang di label kelas berbeda dalam arsip resmi.
2. **Nol Contoh Negatif Murni (`empty_negative_label_files = 0`)**: arsip PDD2026 tidak menyertakan gambar jalan mulus tanpa label, sehingga laju false-positive pada jalan utuh belum terukur di `eval_metrics.json` (`negative_false_positive_pixel_rate: null`).

---

## 4. Training & Held-Out Test Evaluation (`eval_metrics.json`)

- **Training Schedule**: `25` epoch pada GPU Google Colab (`seed=42`, `AdamW lr=3e-4`, `CosineAnnealingLR`, loss `0.55 * WeightedCE + 0.45 * MulticlassDice`, AMP FP16, `~123s/epoch`).
- **Best Validation Checkpoint**: Epoch `25` (`val_foreground_miou = 0.4519`, `val_pixel_accuracy = 0.9045`).

**Metrik Asli pada Frozen Test Split (`600` gambar, tanpa modifikasi/interpolasi):**

| Kelas | IoU | Dice | Precision | Recall | GT Pixels |
|---|---:|---:|---:|---:|---:|
| `background` | `0.8894` | `0.9414` | `0.9314` | `0.9517` | `130,239,168` |
| `pothole` | `0.5552` | `0.7140` | `0.8018` | `0.6435` | `822,657` |
| `rutting` | `0.5143` | `0.6793` | `0.6875` | `0.6713` | `16,552,017` |
| `patching` | `0.4483` | `0.6191` | `0.7320` | `0.5364` | `5,612,963` |
| `depression` | `0.2948` | `0.4553` | `0.4846` | `0.4294` | `2,834,207` |
| `upheaval` | `0.2276` | `0.3709` | `0.4884` | `0.2989` | `1,225,388` |
| **Summary** | **Fg mIoU: `0.4080`** | — | **Pixel Acc: `0.8913`** | — | — |

**Evaluasi terhadap Target Hipotesis `docs/04` §8 (`median IoU >= 0.60`, `recall >= 0.70`):**
- Kelas `pothole` (`Dice 0.7140`, `Precision 0.8018`) dan `rutting` (`Dice 0.6793`) sudah cukup informatif untuk triase prototipe.
- Namun **foreground macro mIoU keseluruhan (`0.4080`) masih di bawah target provisional pilot (`0.60`)**, terutama karena `upheaval` (`0.2276` IoU / `0.2989` recall) dan `depression` (`0.2948` IoU) sulit dibedakan dari variasi tekstur aspal 2D tanpa informasi kedalaman.
- Sesuai `docs/08`, model ini **memenuhi syarat M4 prototype non-komersial**, tetapi **belum memenuhi bar pilot produksi otomatis** dan harus selalu disertai fallback manual.

---

## 5. ONNX Parity & Local CPU Runtime Benchmark

### ONNX Numerical Parity (`parity_report.json`)
- **Samples Checked**: `16` gambar dari frozen `test` split (`PyTorch FP32` vs `onnxruntime 1.32.0` `CPUExecutionProvider`)
- **`max_abs_diff`**: `9.918e-5` (`< 1e-3` gate: **PASS**)
- **`mean_abs_diff`**: `4.639e-6`
- **`argmax_agreement_pct`**: `100.0%`

### Benchmark CPU Lokal (`benchmarks/bench_m4_road_onnx.py`)
- **Host**: Windows 11 Pro (`10.0.26300`), AMD Ryzen 5 PRO 5650U (`6C/12T`), `14.83 GB` RAM, ONNX Runtime CPU (`intra_op_num_threads=2`, `inter_op_num_threads=1`, `batch=1`).
- **Latency (20 sequential runs after 3 warmups)**:
  - `min`: `553.46 ms`
  - `p50`: `703.55 ms`
  - `p95`: `981.87 ms` *(jauh di bawah batas provisional `5,000 ms` pada `docs/04` §8)*
  - `mean`: `739.58 ms`
  - `max`: `993.92 ms`
- **Memory Working Set (RSS)**: `84.11 MB` (sebelum load ONNX) -> `273.61 MB` (setelah inferensi), `peak = 309.0 MB`.

---

## 6. Quality Gates, Limitations & Manual Fallback Policy

1. **Fail-Closed Quality Gates (`visual_score = null`, status `unable_to_assess`)**:
   - Resolusi `< 128px` (`resolution_too_low`)
   - Gelap ekstrem `mean_luma < 25` (`too_dark_underexposed`) atau silau `mean_luma > 235` (`overexposed_glare`)
   - Buram `laplacian_sharpness < 15.0` (`blurry_or_low_detail`)
   - Permukaan jalan (`heuristic_road_band_v1`) `< 15%` pada 70% area bawah gambar (`missing_road_roi`)
   - Tidak ada komponen kerusakan meyakinkan di dalam ROI (`no_reliable_detections`) — **tidak pernah** disubstitusi `0.0`.
2. **Limitasi Diketahui**:
   - Perspektif kamera smartphone warga bervariasi dibandingkan dataset PDD2026; ROI berbasis warna/pita bawah masih heuristik dan dapat terpengaruh genangan air atau bayangan tajam.
   - Tidak ada estimasi kedalaman lubang atau luas jalan fisik (`m²`).
   - Kebocoran duplikat lintas-split bawaan PDD2026 (`103` overlap) perlu diperbaiki dengan group-hash deduplikasi jika nanti dilatih ulang untuk dataset komersial.
3. **Rollback**: Jalankan `suarakota-register-model` dengan `--deactivate` atau aktifkan versi model lain untuk mengembalikan kategori `road_damage` ke triase manual sepenuhnya.
