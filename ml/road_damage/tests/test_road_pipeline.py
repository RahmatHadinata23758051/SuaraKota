"""Fast local unit tests for ml/road_damage schema, audit, and Colab notebook structure."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ML_ROAD_DIR = Path(__file__).resolve().parents[1]
if str(ML_ROAD_DIR) not in sys.path:
    sys.path.insert(0, str(ML_ROAD_DIR))

from audit_pdd2026 import discover_dataset_root, run_audit  # noqa: E402
from schema import PDD2026_CLASSES, rasterize_yolo_polygons  # noqa: E402


def _write_solid_png(path: Path, color: tuple[int, int, int], size: tuple[int, int] = (64, 64)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format="PNG")


def test_rasterize_yolo_polygons_classes_clipping_and_malformed(tmp_path: Path) -> None:
    lbl = tmp_path / "sample.txt"
    lbl.write_text(
        "\n".join(
            [
                # class 3 (pothole -> model id 4) rectangle in center
                "3 0.25 0.25 0.75 0.25 0.75 0.75 0.25 0.75",
                # class 0 (depression -> model id 1) out-of-bounds clamped triangle in corner
                "0 -0.10 -0.10 0.20 0.00 0.00 0.20",
                # malformed (< 3 pts) and unknown class should be counted & ignored safely
                "3 0.1 0.1 0.2 0.2",
                "99 0.1 0.1 0.2 0.1 0.2 0.2",
                "not_a_number 0.1 0.1 0.2 0.1 0.2 0.2",
            ]
        ),
        encoding="utf-8",
    )

    mask, stats = rasterize_yolo_polygons(lbl, width=100, height=100)
    assert mask.shape == (100, 100)
    assert mask.dtype == np.uint8
    assert stats.polygons_valid == 2
    assert stats.polygons_malformed == 2
    assert stats.unknown_class_ids == 1
    assert stats.classes_present == {"pothole", "depression"}
    # Center pixel belongs to pothole (model class id 4)
    assert int(mask[50, 50]) == PDD2026_CLASSES.index("pothole")
    # Corner pixel belongs to depression (model class id 1)
    assert int(mask[2, 2]) == PDD2026_CLASSES.index("depression")
    # Empty/missing label returns clean zero mask
    empty_mask, empty_stats = rasterize_yolo_polygons(None, width=32, height=32)
    assert int(empty_mask.sum()) == 0
    assert empty_stats.polygons_valid == 0


def test_audit_detects_leakage_corrupt_and_negative_samples(tmp_path: Path) -> None:
    ds_root = tmp_path / "nested" / "FinalDataset_1024"
    _write_solid_png(ds_root / "images" / "train" / "img_pos.png", (120, 120, 120))
    (ds_root / "labels" / "train").mkdir(parents=True, exist_ok=True)
    (ds_root / "labels" / "train" / "img_pos.txt").write_text(
        "3 0.2 0.2 0.8 0.2 0.8 0.8 0.2 0.8\n", encoding="utf-8"
    )

    # Exact duplicate leaked into val + valid negative sample in val + corrupt image in test
    _write_solid_png(ds_root / "images" / "val" / "img_leak.png", (120, 120, 120))
    _write_solid_png(ds_root / "images" / "val" / "img_neg.png", (80, 90, 100))
    (ds_root / "labels" / "val").mkdir(parents=True, exist_ok=True)
    (ds_root / "labels" / "val" / "img_leak.txt").write_text(
        "0 0.1 0.1 0.4 0.1 0.4 0.4\n", encoding="utf-8"
    )
    (ds_root / "labels" / "val" / "img_neg.txt").write_text("", encoding="utf-8")

    (ds_root / "images" / "test").mkdir(parents=True, exist_ok=True)
    (ds_root / "labels" / "test").mkdir(parents=True, exist_ok=True)
    (ds_root / "images" / "test" / "corrupt.jpg").write_bytes(b"not-a-valid-image")

    discovered = discover_dataset_root(tmp_path)
    assert discovered == ds_root.resolve()

    out_dir = tmp_path / "out"
    audit, manifest = run_audit(tmp_path, out_dir)

    assert audit["splits"]["train"]["polygon_counts_by_class"]["pothole"] == 1
    assert audit["splits"]["val"]["empty_negative_label_files"] == 1
    assert audit["splits"]["test"]["corrupt_images_count"] == 1
    assert manifest["license_status"] == "non_commercial_only"
    assert manifest["commercial_eligibility"] is False
    assert manifest["cross_split_exact_overlap_total"] == 1
    # Verify SHA-256 matches non-empty img_pos vs img_leak
    assert hashlib.sha256((ds_root / "images" / "train" / "img_pos.png").read_bytes()).hexdigest() == hashlib.sha256(
        (ds_root / "images" / "val" / "img_leak.png").read_bytes()
    ).hexdigest()


def test_colab_notebook_is_valid_nbformat_v4() -> None:
    nb_path = ML_ROAD_DIR / "train_road_colab.ipynb"
    nb = json.loads(nb_path.read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    assert len(nb["cells"]) >= 6
    code_text = "\n".join("".join(c["source"]) for c in nb["cells"] if c["cell_type"] == "code")
    assert "audit_pdd2026.py" in code_text
    assert "train.py" in code_text
    assert "evaluate_and_export.py" in code_text
    assert "drive.mount" in code_text
