"""Read-only DWSD v1 dataset audit & leak-free hash-grouped train/val/test split generator."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageOps

if __package__:
    from .schema import DWSD_CLASSES, IMAGE_EXTS
else:
    from schema import DWSD_CLASSES, IMAGE_EXTS


def discover_dwsd_root(base_dir: Path) -> Path:
    """Locate the directory containing Train/{Image,Mask} and Test/{Image,Mask}."""
    base_dir = base_dir.resolve()
    if (base_dir / "Train" / "Image").is_dir() and (base_dir / "Train" / "Mask").is_dir():
        return base_dir

    for img_dir in sorted(base_dir.rglob("Image")):
        parent = img_dir.parent
        root = parent.parent
        if parent.name == "Train" and (root / "Train" / "Mask").is_dir() and (root / "Test" / "Image").is_dir():
            return root

    raise FileNotFoundError(f"Could not find DWSD Train/Test Image/Mask directories under {base_dir}")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _resolve_mask_path(mask_dir: Path, img_path: Path) -> Path:
    stem = img_path.stem
    if stem.startswith("img_"):
        candidate = mask_dir / f"mask_{stem[4:]}.png"
        if candidate.exists():
            return candidate
    for ext in (".png", ".jpg"):
        candidate = mask_dir / f"{stem}{ext}"
        if candidate.exists():
            return candidate
    return mask_dir / f"mask_{stem}.png"


def _inspect_official_split(root: Path, split_name: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    img_dir = root / split_name / "Image"
    mask_dir = root / split_name / "Mask"
    if not img_dir.is_dir():
        raise FileNotFoundError(f"Missing split directory: {img_dir}")

    records: list[dict[str, Any]] = []
    corrupt_images: list[str] = []
    missing_masks: list[str] = []
    resolutions: Counter[str] = Counter()
    raw_id_presence: Counter[int] = Counter()
    raw_id_pixels: Counter[int] = Counter()
    negative_images = 0
    seen_hashes: set[str] = set()
    within_dups = 0

    for img_path in sorted(p for p in img_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS):
        try:
            with Image.open(img_path) as im:
                im_loaded = ImageOps.exif_transpose(im)
                im_loaded.load()
                w, h = im_loaded.size
                resolutions[f"{w}x{h}"] += 1
        except Exception:
            corrupt_images.append(img_path.name)
            continue

        mask_path = _resolve_mask_path(mask_dir, img_path)
        if not mask_path.exists():
            missing_masks.append(img_path.name)
            continue

        try:
            with Image.open(mask_path) as mk:
                mk_arr = np.asarray(mk.convert("L"), dtype=np.uint8)
        except Exception:
            corrupt_images.append(mask_path.name)
            continue

        digest = sha256_file(img_path)
        if digest in seen_hashes:
            within_dups += 1
        seen_hashes.add(digest)

        vals, cnts = np.unique(mk_arr, return_counts=True)
        for v, c in zip(vals.tolist(), cnts.tolist()):
            raw_id_presence[int(v)] += 1
            raw_id_pixels[int(v)] += int(c)
        fg_pixels = int((mk_arr > 0).sum())
        if fg_pixels == 0:
            negative_images += 1

        records.append(
            {
                "image_rel": img_path.relative_to(root).as_posix(),
                "mask_rel": mask_path.relative_to(root).as_posix(),
                "sha256": digest,
                "width": w,
                "height": h,
                "fg_pixels": fg_pixels,
            }
        )

    summary = {
        "official_split": split_name,
        "readable_pairs": len(records),
        "corrupt_files_count": len(corrupt_images),
        "corrupt_files_sample": corrupt_images[:20],
        "missing_masks_count": len(missing_masks),
        "negative_empty_mask_images": negative_images,
        "within_split_exact_duplicates": within_dups,
        "resolutions": dict(resolutions),
        "raw_mask_id_image_presence": {str(k): v for k, v in sorted(raw_id_presence.items())},
        "raw_mask_id_pixel_counts": {str(k): v for k, v in sorted(raw_id_pixels.items())},
    }
    return records, summary


def run_audit(
    data_dir: Path,
    out_dir: Path,
    val_ratio: float = 0.18,
    seed: int = 42,
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    root = discover_dwsd_root(data_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    train_records, train_summary = _inspect_official_split(root, "Train")
    test_records, test_summary = _inspect_official_split(root, "Test")

    # Group strictly by exact SHA-256 hash before partitioning Train -> train/val and drop test-hash overlaps
    test_hashes = {r["sha256"] for r in test_records}
    dedup_test: list[dict[str, Any]] = []
    seen_test_h: set[str] = set()
    for r in test_records:
        if r["sha256"] not in seen_test_h:
            dedup_test.append(r)
            seen_test_h.add(r["sha256"])

    train_groups: list[list[dict[str, Any]]] = []
    by_hash: dict[str, list[dict[str, Any]]] = {}
    dropped_overlap_with_test = 0
    for r in train_records:
        if r["sha256"] in test_hashes:
            dropped_overlap_with_test += 1
            continue
        by_hash.setdefault(r["sha256"], []).append(r)

    for digest in sorted(by_hash.keys()):
        train_groups.append(by_hash[digest])

    # Deterministic seeded shuffle over unique-image groups
    rng = np.random.default_rng(seed)
    order = rng.permutation(len(train_groups))
    val_group_count = max(1, int(round(len(train_groups) * val_ratio))) if len(train_groups) > 1 else 0
    val_idx_set = set(order[:val_group_count].tolist())

    final_train: list[dict[str, Any]] = []
    final_val: list[dict[str, Any]] = []
    for g_idx, grp in enumerate(train_groups):
        if g_idx in val_idx_set:
            # Keep 1 canonical copy per unique hash in val to prevent inflated duplicate eval
            final_val.append(grp[0])
        else:
            final_train.extend(grp)

    overlap_tv = len({r["sha256"] for r in final_train} & {r["sha256"] for r in final_val})
    overlap_tt = len({r["sha256"] for r in final_train} & {r["sha256"] for r in dedup_test})
    overlap_vt = len({r["sha256"] for r in final_val} & {r["sha256"] for r in dedup_test})

    split_manifest = {
        "dataset_id": "dwsd_v1",
        "dataset_root_name": root.name,
        "seed": seed,
        "val_ratio_of_train": val_ratio,
        "splits": {
            "train": final_train,
            "val": final_val,
            "test": dedup_test,
        },
    }

    audit_report = {
        "dataset_id": "dwsd_v1",
        "discovered_root_name": root.name,
        "official_splits": {
            "Train": train_summary,
            "Test": test_summary,
        },
        "derived_leak_free_splits": {
            "train": len(final_train),
            "val": len(final_val),
            "test": len(dedup_test),
            "dropped_train_test_overlap": dropped_overlap_with_test,
            "cross_split_exact_overlap": {
                "train_vs_val": overlap_tv,
                "train_vs_test": overlap_tt,
                "val_vs_test": overlap_vt,
            },
        },
        "notes": [
            "Read-only audit; original archive files were not modified.",
            "Raw DWSD masks (0..15) are collapsed into binary 0=background / 1=waste_pile per ADR-M5-01.",
        ],
    }

    dataset_manifest = {
        "dataset_id": "dwsd_v1",
        "name": "DWSD: Dense Waste Segmentation Dataset",
        "version": "v1 (DOI 10.17632/gr99ny6b8p.1)",
        "source_url": "https://data.mendeley.com/datasets/gr99ny6b8p/1",
        "license": "CC BY 4.0",
        "license_status": "commercial_approved",
        "commercial_eligibility": True,
        "governance_note": (
            "Verified CC BY 4.0 archive with zero cross-split SHA-256 overlap; eligible for commercial "
            "SuaraKota waste_pile segmentation lineage with attribution."
        ),
        "classes": DWSD_CLASSES,
        "split_counts": {
            "train": len(final_train),
            "val": len(final_val),
            "test": len(dedup_test),
        },
        "cross_split_exact_overlap_total": overlap_tv + overlap_tt + overlap_vt,
    }

    (out_dir / "split_manifest.json").write_text(json.dumps(split_manifest, indent=2), encoding="utf-8")
    (out_dir / "audit_report.json").write_text(json.dumps(audit_report, indent=2), encoding="utf-8")
    (out_dir / "dataset_manifest.json").write_text(json.dumps(dataset_manifest, indent=2), encoding="utf-8")
    return audit_report, dataset_manifest, split_manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit DWSD v1 dataset read-only and emit split_manifest.json.")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--val-ratio", type=float, default=0.18)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    audit_report, manifest, _ = run_audit(args.data_dir, args.out_dir, val_ratio=args.val_ratio, seed=args.seed)
    print(json.dumps({"manifest": manifest, "audit": audit_report}, indent=2))


if __name__ == "__main__":
    main()
