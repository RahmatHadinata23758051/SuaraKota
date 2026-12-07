"""Fast local unit tests for ml/waste schema, DWSD auditor, leak-free splitting, and Colab notebook."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT_DIR = Path(__file__).resolve().parents[3]
ML_WASTE_DIR = ROOT_DIR / "ml" / "waste"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from ml.waste.audit_dwsd import discover_dwsd_root, run_audit  # noqa: E402
from ml.waste.schema import DWSD_CLASSES, load_dwsd_binary_mask  # noqa: E402


def _save_pair(root: Path, split: str, idx: str, img_color: tuple[int, int, int], fg_ids: list[int]) -> None:
    img_dir = root / split / "Image"
    mask_dir = root / split / "Mask"
    img_dir.mkdir(parents=True, exist_ok=True)
    mask_dir.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (64, 64), img_color).save(img_dir / f"img_{idx}.png", format="PNG")
    mask = np.zeros((64, 64), dtype=np.uint8)
    for k, val in enumerate(fg_ids):
        mask[10 + k * 6 : 16 + k * 6, 10:40] = val
    Image.fromarray(mask, mode="L").save(mask_dir / f"mask_{idx}.png", format="PNG")


def test_load_dwsd_binary_mask_collapses_all_nonzero_ids(tmp_path: Path) -> None:
    arr = np.zeros((32, 32), dtype=np.uint8)
    arr[4:12, 4:12] = 3
    arr[16:24, 16:28] = 15
    mk_path = tmp_path / "mask_99.png"
    Image.fromarray(arr, mode="L").save(mk_path, format="PNG")

    bin_mask = load_dwsd_binary_mask(mk_path, width=64, height=64)
    assert bin_mask.shape == (64, 64)
    assert set(np.unique(bin_mask).tolist()) == {0, 1}
    assert DWSD_CLASSES == ["background", "waste_pile"]


def test_audit_dwsd_prevents_cross_split_leakage(tmp_path: Path) -> None:
    ds_root = tmp_path / "nested" / "DSWD"
    # Create 6 distinct images + 1 exact duplicate between Train and Test + 1 within Train
    for i in range(6):
        _save_pair(ds_root, "Train", str(i), (50 + i * 20, 80, 90), [3, 15])
    # Exact duplicate of Train/img_0 inside Train and inside Test
    _save_pair(ds_root, "Train", "dup", (50, 80, 90), [3])
    _save_pair(ds_root, "Test", "100", (50, 80, 90), [15])
    _save_pair(ds_root, "Test", "101", (210, 190, 170), [5])

    assert discover_dwsd_root(tmp_path) == ds_root.resolve()
    out_dir = tmp_path / "out"
    audit, manifest, split_manifest = run_audit(tmp_path, out_dir, val_ratio=0.25, seed=42)

    assert manifest["license_status"] == "commercial_approved"
    assert manifest["commercial_eligibility"] is True
    assert manifest["cross_split_exact_overlap_total"] == 0
    assert audit["derived_leak_free_splits"]["dropped_train_test_overlap"] == 2
    assert len(split_manifest["splits"]["test"]) == 2
    assert len(split_manifest["splits"]["train"]) + len(split_manifest["splits"]["val"]) == 5


def test_waste_colab_notebook_structure() -> None:
    nb = json.loads((ML_WASTE_DIR / "train_waste_colab.ipynb").read_text(encoding="utf-8"))
    assert nb["nbformat"] == 4
    code_text = "\n".join("".join(c["source"]) for c in nb["cells"] if c["cell_type"] == "code")
    assert "audit_dwsd.py" in code_text
    assert "train.py" in code_text
    assert "evaluate_and_export.py" in code_text
    assert "commercial_approved" in code_text
