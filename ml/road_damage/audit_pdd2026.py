"""Read-only dataset audit & license manifest generator for PDD2026 v2."""

from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from schema import IMAGE_EXTS, PDD2026_CLASSES, RAW_CLASS_ID_TO_NAME


def discover_dataset_root(base_dir: Path) -> Path:
    """Locate the directory containing images/train + labels/train inside extracted PDD2026."""
    base_dir = base_dir.resolve()
    if (base_dir / "images" / "train").is_dir() and (base_dir / "labels" / "train").is_dir():
        return base_dir

    for yaml_path in sorted(base_dir.rglob("data.yaml")):
        parent = yaml_path.parent
        if (parent / "images").is_dir() and (parent / "labels").is_dir():
            return parent

    for img_dir in sorted(base_dir.rglob("images")):
        if (img_dir / "train").is_dir() and (img_dir.parent / "labels" / "train").is_dir():
            return img_dir.parent

    raise FileNotFoundError(f"Could not find PDD2026 YOLO images/labels splits under {base_dir}")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def inspect_split(dataset_root: Path, split: str) -> tuple[dict[str, Any], dict[str, list[str]]]:
    img_dir = dataset_root / "images" / split
    lbl_dir = dataset_root / "labels" / split
    hashes: dict[str, list[str]] = defaultdict(list)

    if not img_dir.is_dir():
        return {
            "exists": False,
            "image_files": 0,
        }, hashes

    img_files = sorted(p for p in img_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS)
    corrupt_files: list[str] = []
    missing_labels: list[str] = []
    empty_labels = 0
    malformed_polygons = 0
    unknown_classes = 0
    resolutions: Counter[str] = Counter()
    polygon_counts: Counter[str] = Counter()
    image_class_presence: Counter[str] = Counter()
    within_split_dups = 0

    for img_path in img_files:
        try:
            with Image.open(img_path) as im:
                im_verified = ImageOps.exif_transpose(im)
                im_verified.load()
                w, h = im_verified.size
                resolutions[f"{w}x{h}"] += 1
        except Exception:
            corrupt_files.append(img_path.name)
            continue

        digest = sha256_file(img_path)
        if hashes[digest]:
            within_split_dups += 1
        hashes[digest].append(f"{split}/{img_path.name}")

        lbl_path = lbl_dir / f"{img_path.stem}.txt"
        if not lbl_path.exists():
            missing_labels.append(img_path.name)
            continue

        text = lbl_path.read_text(encoding="utf-8", errors="replace").strip()
        if not text:
            empty_labels += 1
            continue

        seen_classes: set[str] = set()
        for line in text.splitlines():
            parts = line.strip().split()
            if not parts:
                continue
            if len(parts) < 7 or (len(parts) - 1) % 2 != 0:
                malformed_polygons += 1
                continue
            try:
                cls_id = int(float(parts[0]))
                _ = [float(v) for v in parts[1:]]
            except ValueError:
                malformed_polygons += 1
                continue

            cls_name = RAW_CLASS_ID_TO_NAME.get(cls_id)
            if cls_name is None:
                unknown_classes += 1
                continue
            polygon_counts[cls_name] += 1
            seen_classes.add(cls_name)

        for cname in seen_classes:
            image_class_presence[cname] += 1

    report = {
        "exists": True,
        "image_files": len(img_files),
        "readable_images": len(img_files) - len(corrupt_files),
        "corrupt_images_count": len(corrupt_files),
        "corrupt_images_sample": corrupt_files[:20],
        "missing_label_files_count": len(missing_labels),
        "empty_negative_label_files": empty_labels,
        "malformed_polygons": malformed_polygons,
        "unknown_class_ids": unknown_classes,
        "within_split_exact_duplicates": within_split_dups,
        "top_resolutions": dict(resolutions.most_common(5)),
        "polygon_counts_by_class": {k: polygon_counts.get(k, 0) for k in PDD2026_CLASSES[1:]},
        "image_presence_by_class": {k: image_class_presence.get(k, 0) for k in PDD2026_CLASSES[1:]},
    }
    return report, hashes


def run_audit(data_dir: Path, out_dir: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    dataset_root = discover_dataset_root(data_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    split_reports: dict[str, Any] = {}
    split_hashes: dict[str, dict[str, list[str]]] = {}
    for split in ("train", "val", "test"):
        rep, hmap = inspect_split(dataset_root, split)
        split_reports[split] = rep
        split_hashes[split] = hmap

    cross_split_leakage: list[dict[str, Any]] = []
    for pair in (("train", "val"), ("train", "test"), ("val", "test")):
        a, b = pair
        overlap = sorted(set(split_hashes[a].keys()) & set(split_hashes[b].keys()))
        cross_split_leakage.append(
            {
                "pair": f"{a}_vs_{b}",
                "exact_sha256_overlap_count": len(overlap),
                "sample_paths": [
                    split_hashes[a][d][:2] + split_hashes[b][d][:2] for d in overlap[:10]
                ],
            }
        )

    audit_report = {
        "dataset_id": "pdd2026_v2",
        "discovered_root_name": dataset_root.name,
        "splits": split_reports,
        "cross_split_leakage": cross_split_leakage,
        "notes": [
            "Read-only audit; original dataset files were not modified.",
            "Empty label files represent valid negative (intact road) examples when present.",
        ],
    }

    dataset_manifest = {
        "dataset_id": "pdd2026_v2",
        "name": "PDD2026: A Pixel-Level Annotated Dataset for Road Pavement Deformation Segmentation",
        "version": "v2 (DOI 10.17632/fgtjn9kjkd.2)",
        "source_url": "https://data.mendeley.com/datasets/fgtjn9kjkd/2",
        "license": "CC BY-NC 3.0",
        "license_status": "non_commercial_only",
        "commercial_eligibility": False,
        "governance_note": (
            "Quarantined under ADR-M0-04 / ADR-M4-01. Suitable for M4 prototype training/eval only; "
            "requires commercial-cleared/local opt-in data or written author license prior to commercial pilot."
        ),
        "classes": PDD2026_CLASSES,
        "split_counts": {
            s: split_reports[s].get("readable_images", 0) for s in ("train", "val", "test")
        },
        "cross_split_exact_overlap_total": sum(
            item["exact_sha256_overlap_count"] for item in cross_split_leakage
        ),
    }

    (out_dir / "audit_report.json").write_text(
        json.dumps(audit_report, indent=2), encoding="utf-8"
    )
    (out_dir / "dataset_manifest.json").write_text(
        json.dumps(dataset_manifest, indent=2), encoding="utf-8"
    )
    return audit_report, dataset_manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit PDD2026 dataset read-only.")
    parser.add_argument("--data-dir", type=Path, required=True, help="Extracted PDD2026 directory")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for audit JSONs")
    args = parser.parse_args()

    audit_report, manifest = run_audit(args.data_dir, args.out_dir)
    print(json.dumps({"manifest": manifest, "audit": audit_report}, indent=2))


if __name__ == "__main__":
    main()
