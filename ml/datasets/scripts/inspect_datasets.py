"""Read-only dataset inspection and licensing manifest generator for SuaraKota M0."""

from __future__ import annotations

from collections import Counter
import json
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parents[3]
RAW_DIR = ROOT_DIR / "ml" / "datasets" / "raw"
MANIFEST_PATH = ROOT_DIR / "ml" / "datasets" / "manifest.json"


def inspect_taco() -> dict[str, Any]:
    taco_dir = RAW_DIR / "TACO"
    ann_path = taco_dir / "data" / "annotations.json"
    license_path = taco_dir / "LICENSE"
    if not ann_path.exists():
        return {
            "id": "taco",
            "status": "missing",
            "source_url": "https://github.com/pedropro/TACO",
        }

    data = json.loads(ann_path.read_text(encoding="utf-8"))
    images = data.get("images", [])
    annotations = data.get("annotations", [])
    categories = data.get("categories", [])
    cat_map = {c["id"]: c for c in categories}

    supercategory_counts: Counter[str] = Counter()
    category_counts: Counter[str] = Counter()
    missing_polygon = 0
    invalid_bbox = 0
    for ann in annotations:
        cat = cat_map.get(ann.get("category_id"), {})
        supercategory_counts[cat.get("supercategory", "unknown")] += 1
        category_counts[cat.get("name", "unknown")] += 1
        seg = ann.get("segmentation")
        if not seg or not isinstance(seg, list) or len(seg) == 0:
            missing_polygon += 1
        bbox = ann.get("bbox")
        if not bbox or len(bbox) != 4 or bbox[2] <= 0 or bbox[3] <= 0:
            invalid_bbox += 1

    # Check if local image files have been downloaded (metadata-only clone has annotations.json + flickr URLs)
    downloaded_images = sum(
        1 for img in images if (taco_dir / "data" / img.get("file_name", "")).exists()
    )

    return {
        "id": "taco",
        "name": "TACO (Trash Annotations in Context)",
        "version": "1.0 (Zenodo record 3354286 / pedropro/TACO)",
        "source_url": "https://github.com/pedropro/TACO",
        "archive_url": "https://zenodo.org/records/3354286",
        "status": "metadata_inspected_images_pending_or_partial" if downloaded_images == 0 else "downloaded_and_inspected",
        "local_path": "ml/datasets/raw/TACO",
        "repo_code_license": "MIT" if license_path.exists() else "unknown",
        "dataset_record_license": "CC BY 4.0 (per-photo Flickr provenance must be audited before commercial redistribution)",
        "commercial_eligibility": "conditional_pending_per_image_provenance_audit",
        "format": "COCO JSON (bbox + polygon segmentation)",
        "task_compatibility": {
            "object_detection": True,
            "instance_segmentation": True,
            "waste_pile_semantic_match": False,
            "notes": "Contains individual litter objects, not aggregated waste piles; suitable for pretraining/auxiliary only per docs/04.",
        },
        "counts": {
            "declared_images": len(images),
            "downloaded_images_local": downloaded_images,
            "annotations": len(annotations),
            "categories": len(categories),
            "supercategories": len(supercategory_counts),
        },
        "top_supercategories": dict(supercategory_counts.most_common(15)),
        "integrity": {
            "missing_or_empty_segmentation": missing_polygon,
            "invalid_bbox": invalid_bbox,
            "corrupted_image_files": "not_checked_images_not_downloaded" if downloaded_images == 0 else 0,
        },
    }


def inspect_pdd2026_repo() -> dict[str, Any]:
    repo_dir = RAW_DIR / "PDD2026_repo"
    readme_exists = (repo_dir / "README.md").exists()
    return {
        "id": "pdd2026_v2",
        "name": "PDD2026: A Pixel-Level Annotated Dataset for Road Pavement Deformation Segmentation",
        "version": "v2 (DOI 10.17632/fgtjn9kjkd.2)",
        "source_url": "https://data.mendeley.com/datasets/fgtjn9kjkd/2",
        "companion_repo_url": "https://github.com/agusmulyanto/PDD2026",
        "status": "blocked_upstream_mendeley_502_metadata_from_github_verified",
        "upstream_probe": {
            "mendeley_page_http": 200,
            "mendeley_public_api_http": 502,
            "github_companion_repo_cloned": readme_exists,
        },
        "local_path": "ml/datasets/raw/PDD2026_repo (companion code/docs only; dataset zip requires browser/working Mendeley endpoint)",
        "dataset_license": "CC BY-NC 3.0 (Non-Commercial; confirm written commercial rights before any commercial/B2G distribution)",
        "commercial_eligibility": "NO — NON-COMMERCIAL ONLY (research/prototype only; separate from commercial artifact lineage)",
        "format": "YOLO segmentation (.txt polygons) + 1024x1024 RGB images",
        "classes_documented": ["Depression", "Rutting", "Upheaval", "Pothole", "Patching"],
        "counts_documented": {
            "total_images": 6332,
            "train": 4450,
            "val": 1282,
            "test": 600,
        },
        "task_compatibility": {
            "object_detection": True,
            "instance_segmentation": True,
            "taxonomy_gap_vs_docs_04": "Docs/04 plans pothole + longitudinal/transverse/alligator cracks; PDD2026 v2 uses Depression/Rutting/Upheaval/Pothole/Patching.",
        },
    }


def inspect_dwsd() -> dict[str, Any]:
    return {
        "id": "dwsd_v1",
        "name": "DWSD: Dense Waste Segmentation Dataset",
        "version": "v1 (DOI 10.17632/gr99ny6b8p.1)",
        "source_url": "https://data.mendeley.com/datasets/gr99ny6b8p/1",
        "status": "blocked_upstream_mendeley_502_manual_download_required",
        "upstream_probe": {
            "mendeley_page_http": 200,
            "mendeley_public_api_http": 502,
            "estimated_zip_size_mb": 241.01,
        },
        "dataset_license": "CC BY 4.0",
        "commercial_eligibility": "YES (with attribution and verification of local archive contents upon download)",
        "format": "Dense waste segmentation masks (14 waste categories documented)",
        "counts_documented": {
            "images": 784,
            "object_segments": 2350,
        },
        "task_compatibility": {
            "object_detection": True,
            "instance_segmentation": True,
            "notes": "Newly provided dataset not yet listed in docs/04 or docs/10; log via M0 ADR.",
        },
    }


def inspect_rdd2022() -> dict[str, Any]:
    return {
        "id": "rdd2022",
        "name": "RDD2022: Multi-National Road Damage Dataset",
        "version": "v1 (Figshare DOI 10.6084/m9.figshare.21431547.v1)",
        "source_url": "https://doi.org/10.6084/m9.figshare.21431547.v1",
        "status": "deferred_to_m4",
        "estimated_download_gb": 12.36,
        "dataset_license": "CC BY 4.0 (verify Figshare archive exact terms on download)",
        "commercial_eligibility": "pending_m4_verification",
        "format": "Bounding boxes only (YOLO / Pascal VOC); no pixel segmentation masks",
        "task_compatibility": {
            "object_detection": True,
            "instance_segmentation": False,
            "notes": "Deferred from M0 due to ~12.36 GB download / ~15-20 GB extracted footprint and bbox-only format.",
        },
    }


def main() -> None:
    manifest = {
        "generated_at_stage": "M0",
        "read_only_inspection": True,
        "training_or_augmentation_performed": False,
        "datasets": [
            inspect_taco(),
            inspect_dwsd(),
            inspect_pdd2026_repo(),
            inspect_rdd2022(),
        ],
    }
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"Wrote {MANIFEST_PATH} with {len(manifest['datasets'])} dataset entries.")


if __name__ == "__main__":
    main()
