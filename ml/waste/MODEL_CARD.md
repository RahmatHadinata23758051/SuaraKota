# SuaraKota Model Card — `waste-dwsd-v1` (M5 Commercial-Approved Waste Segmentation)

> **Advisory Signal Only — Commercial-Approved Lineage (`CC BY 4.0`)**  
> Model ini menghasilkan sinyal **indikatif (advisory)** (`Visual Severity Index` sampah `0–100`, komponen `A/T/D` + sebaran grid `4×4`) untuk membantu triase operator. Model ini **tidak** membuat keputusan verifikasi, penolakan, penyelesaian, penggabungan insiden, pengelompokan limbah B3/berbahaya, atau pengukuran volume/tonase fisik di lapangan.

---

## 1. Model Identity & Artifact Integrity

| Atribut | Nilai Terukur |
|---|---|
| **Model Version** | `waste-dwsd-v1` |
| **Category** | `waste` |
| **Kind / Pipeline** | `waste_segmentation_onnx` |
| **Architecture** | `FPN` + `mobilenet_v2` encoder (`segmentation_models_pytorch` MIT, `torch` BSD-3-Clause, ImageNet torchvision weights) |
| **Task** | Binary pixel semantic segmentation + 4-connected component mask/bbox & 4×4 grid dispersion extraction |
| **Labels (2 kelas)** | `0: background`, `1: waste_pile` |
| **Input Spec** | `[1, 3, 512, 512]` RGB `float32`, ImageNet mean `[0.485, 0.456, 0.406]`, std `[0.229, 0.224, 0.225]` |
| **Output Spec** | `logits` `[1, 2, 512, 512]` `float32` |
| **Post-Processing** | `confidence_threshold = 0.45`, `min_component_pixels = 12`, intersected with `heuristic_ground_band_v1` (lower 75% surface ROI) |
| **Scoring Formula** | `vsi_waste_v1` (`0.50*A + 0.30*T + 0.20*D`, `a_ref = 0.30`, `WASTE_CLASS_WEIGHTS["waste_pile"] = 50.0`, grid `4×4` cell min coverage `0.05`) |
| **ONNX Opset & Size** | Opset `17`, `16,863,358` bytes (`16.08 MiB` / `16.86 MB`) |
| **ONNX SHA-256** | `a23dcf5e8f601cda38fca82de093632acf56c6d9c8f51fed312afa7d43f6a262` |
| **Exported UTC** | `2026-12-08T00:36:37.945443+00:00` |

---

## 2. Licensing & Governance (`ADR-M0-04` & `ADR-M5-01`)

- **Training Dataset**: DWSD: Dense Waste Segmentation Dataset v1 (`DOI 10.17632/gr99ny6b8p.1`, `https://data.mendeley.com/datasets/gr99ny6b8p/1`).
- **Dataset License**: `CC BY 4.0` (mengizinkan penggunaan komersial dengan atribusi).
- **Registry Status**: `license_status = commercial_approved`, `commercial_eligibility = true`.
- **Training Stack Licenses**: PyTorch (`BSD-3-Clause`), `segmentation-models-pytorch` (`MIT`), ONNX Runtime (`MIT`) — **bebas AGPL**.
- **Aturan Distribusi**: Bobot `.onnx` tetap disimpan di luar Git (`services/ai/models/` berada di `.gitignore`) dan diunduh secara eksplisit pada lingkungan target dengan verifikasi SHA-256 sebelum registrasi/aktivasi.

---

## 3. Dataset Audit & Leak-Free Split Summary (`audit_report.json`)

Diaudit secara read-only terhadap arsip resmi `DSWD` (`448×448` RGB PNG + mask grayscale PNG):

| Official Split | Gambar Valid | Gambar Rusak | Mask Hilang | Sampel Mask Kosong (Negatif) | Duplikat Exact Dalam Split |
|---|---:|---:|---:|---:|---:|
| `Train` | `640` | `0` | `0` | `65` | `0` |
| `Test` | `144` | `0` | `0` | `16` | `0` |

**Pembagian Split Bebas Kebocoran (`derived_leak_free_splits`):**
- `train`: `525` gambar
- `val`: `115` gambar
- `test`: `144` gambar *(official `Test` split dibekukan utuh)*
- `dropped_train_test_overlap`: `0`
- `cross_split_exact_overlap`: `train_vs_val: 0`, `train_vs_test: 0`, `val_vs_test: 0`

**Catatan Audit Penting:**
1. **Runtuhan Label Biner (`mask > 0 -> waste_pile`, `ADR-M5-01`)**: Mask mentah DWSD memuat indeks `0..15` tanpa file legenda kelas teks resmi dan memiliki distribusi sangat timpang (contoh: ID `7` hanya muncul pada `1` gambar / `494` piksel di `Test`). Seluruh piksel non-nol digabung secara jujur ke `1: waste_pile` agar model tidak mengarang kategori limbah.
2. **Keberadaan Sampel Negatif (`negative_empty_mask_images`)**: Terdapat `65` gambar bermask kosong pada `Train` dan `16` pada `Test`, sehingga perilaku false-positive pada gambar non-sampah DWSD dapat diukur langsung pada `eval_metrics.json`.

---

## 4. Training & Held-Out Test Evaluation (`eval_metrics.json` & `train_history.json`)

- **Training Schedule**: `30` epoch pada GPU Google Colab (~`12.0–13.4s/epoch` setelah epoch awal `20.19s`).
- **Best Validation Checkpoint**: Epoch `30` (`train_loss = 0.08268`, `val_foreground_miou = 0.6698`, `val_pixel_accuracy = 0.9326`).

**Metrik Asli pada Frozen Test Split (`144` gambar, tanpa modifikasi):**

| Kelas | IoU | Dice | Precision | Recall | GT Pixels |
|---|---:|---:|---:|---:|---:|
| `background` | `0.9180` | `0.9573` | `0.9647` | `0.9500` | `32,038,710` |
| `waste_pile` | `0.6284` | `0.7718` | `0.7415` | `0.8047` | `5,710,026` |
| **Summary** | **Fg mIoU: `0.6284`** | — | **Pixel Acc: `0.9280`** | **Neg FP Pixel Rate (`n=16`): `9.97%` (`0.099726`)** | — |

**Evaluasi terhadap Target Hipotesis `docs/04` §8 (`median IoU >= 0.60`, `recall >= 0.70`):**
- Kelas `waste_pile` mencapai **IoU `0.6284` (`>= 0.60`)** dan **Recall `0.8047` (`>= 0.70`)** pada held-out frozen test split DWSD, serta berlisensi `CC BY 4.0` (`commercial_approved`).
- Meskipun memenuhi target evaluasi awal tersebut, angka `negative_false_positive_pixel_rate = 0.099726` pada `16` gambar bermask kosong menunjukkan masih adanya potensi piksel false-positive (~9.97%) di latar kompleks. Oleh karena itu model ini tetap berstatus **advisory only** dengan konfirmasi operator wajib.

---

## 5. ONNX Parity & Local CPU Runtime Benchmark

### ONNX Numerical Parity (`parity_report.json`)
- **Samples Checked**: `16` gambar dari frozen `Test` split (`PyTorch FP32` vs `onnxruntime` `CPUExecutionProvider`, Opset `17`)
- **`max_abs_diff`**: `9.823e-5` (`< 1e-3` gate: **PASS**)
- **`mean_abs_diff`**: `5.101e-6`
- **`argmax_agreement_pct`**: `100.0%`

### Benchmark CPU Lokal (`benchmarks/bench_m5_waste_onnx.py`)
- **Host**: `Windows-11-10.0.26300-SP0`, `AMD64 Family 25 Model 80 Stepping 0, AuthenticAMD` (Ryzen 5 PRO 5650U), ONNX Runtime `CPUExecutionProvider` (`intra_op_threads=2`, `inter_op_threads=1`, `batch=1`).
- **Latency (`20` sequential runs after `3` warmups pada `synthetic_waste_pile_valid.png`)**:
  - `min`: `311.12 ms`
  - `p50`: `464.45 ms`
  - `p95`: `824.21 ms` *(jauh di bawah batas provisional `5,000 ms` pada `docs/04` §8)*
  - `mean`: `515.32 ms`
  - `max`: `1042.97 ms`
- **Memory Working Set (RSS)**: `83.76 MB` (sebelum load ONNX) -> `272.99 MB` (setelah inferensi), `peak = 292.38 MB`.
- **Contoh Inferensi Held-Out `DSWD/Test/Image/`**:
  - `img_10.png`: `succeeded`, `visual_score = 15.23`, `A = 0.47`, `T = 50.0`, `D = 0.0`, `object_count = 1`
  - `img_1000.png`: `succeeded`, `visual_score = 18.43`, `A = 3.54`, `T = 50.0`, `D = 8.33` (`1/12` sel grid), `object_count = 4`
  - `img_105.png`: `succeeded`, `visual_score = 36.82`, `A = 33.64`, `T = 50.0`, `D = 25.0` (`3/12` sel grid), `object_count = 3`

---

## 6. Quality Gates, Limitations & Rollback Policy

1. **Fail-Closed Quality Gates (`visual_score = null`, status `unable_to_assess`) teruji di benchmark lokal**:
   - `dark`: `unable_to_assess` (`["too_dark_underexposed"]`, `visual_score: null`)
   - `blurry`: `unable_to_assess` (`["blurry_or_low_detail"]`, `visual_score: null`)
   - `clean_negative`: `unable_to_assess` (`["no_reliable_detections"]`, `visual_score: null`)
   - Ditambah `resolution_too_low` (`< 128px`), `overexposed_glare` (`mean_luma > 235`), dan `missing_ground_roi` (`< 15%` piksel permukaan tanah pada 75% area bawah) — tidak pernah disubstitusi `0.0`.
2. **Limitasi Diketahui**:
   - Laju piksel false-positive `9.97%` pada `16` gambar bermask kosong DWSD memerlukan review manusia untuk foto dengan tekstur tanah/trotoar atau bayangan kompleks.
   - ROI `heuristic_ground_band_v1` memakai pita 75% bagian bawah gambar secara heuristik dan dapat meleset pada foto close-up atau sudut kamera ekstrem.
   - Tidak membedakan jenis limbah B3/medis dari sampah domestik dan tidak mengestimasi volume (`m³`) maupun berat (`kg`).
3. **Rollback**: Jalankan `suarakota-register-model --metadata services/ai/models/waste/waste-dwsd-v1/metadata.json --deactivate` untuk mengembalikan kategori `waste` ke penilaian manual sepenuhnya (`incomplete = true` sampai operator menetapkan `score`/`risk`).
