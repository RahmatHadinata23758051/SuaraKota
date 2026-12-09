"""Unit tests for RDD2022 Pascal VOC XML + YOLO txt discovery and dataset loader."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from parity_utils import compute_detection_parity  # noqa: E402
from rdd2022_dataset import RDD2022_CLASSES, Rdd2022DetectionDataset, discover_rdd2022_samples  # noqa: E402


def _make_img(path: Path, size: tuple[int, int] = (320, 240)) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, (100, 102, 105)).save(path, format="JPEG")


def test_discover_voc_xml_and_yolo_txt_splits(tmp_path: Path) -> None:
    # 1. India Pascal VOC XML samples (2 images)
    for idx, cls_code in enumerate(["D40", "D20"]):
        img_p = tmp_path / "India" / "train" / "images" / f"India_00{idx}.jpg"
        xml_p = tmp_path / "India" / "train" / "annotations" / "xmls" / f"India_00{idx}.xml"
        _make_img(img_p)
        xml_p.parent.mkdir(parents=True, exist_ok=True)
        xml_p.write_text(
            f"""<annotation>
  <size><width>320</width><height>240</height><depth>3</depth></size>
  <object><name>{cls_code}</name><bndbox><xmin>80</xmin><ymin>100</ymin><xmax>160</xmax><ymax>180</ymax></bndbox></object>
</annotation>""",
            encoding="utf-8",
        )

    # 2. China_MotorBike YOLO txt sample (1 image) + Japan (1 image)
    c_img = tmp_path / "China_MotorBike" / "images" / "China_001.jpg"
    c_lbl = tmp_path / "China_MotorBike" / "labels" / "China_001.txt"
    _make_img(c_img)
    c_lbl.parent.mkdir(parents=True, exist_ok=True)
    c_lbl.write_text("0 0.50 0.65 0.20 0.25\n", encoding="utf-8")

    j_img = tmp_path / "Japan" / "train" / "images" / "Japan_001.jpg"
    j_lbl = tmp_path / "Japan" / "train" / "labels" / "Japan_001.txt"
    _make_img(j_img)
    j_lbl.parent.mkdir(parents=True, exist_ok=True)
    j_lbl.write_text("3 0.45 0.70 0.15 0.12\n", encoding="utf-8")

    splits, audit = discover_rdd2022_samples(tmp_path, countries=["India", "Japan"])
    assert audit["total_labeled_images"] == 3
    assert set(audit["country_counts"].keys()) == {"India", "Japan"}
    assert sum(audit["split_counts"].values()) == 3
    all_samples = splits["train"] + splits["val"] + splits["test"]
    assert sum(len(s.boxes_cxcywh) for s in all_samples) == 3


def test_rtdetr_dataset_tensor_loader(tmp_path: Path) -> None:
    import pytest

    pytest.importorskip("torch")
    pytest.importorskip("albumentations")
    img_p = tmp_path / "India" / "train" / "images" / "India_tensor.jpg"
    xml_p = tmp_path / "India" / "train" / "annotations" / "xmls" / "India_tensor.xml"
    _make_img(img_p)
    xml_p.parent.mkdir(parents=True, exist_ok=True)
    xml_p.write_text(
        """<annotation>
  <size><width>320</width><height>240</height><depth>3</depth></size>
  <object><name>D40</name><bndbox><xmin>80</xmin><ymin>100</ymin><xmax>160</xmax><ymax>180</ymax></bndbox></object>
</annotation>""",
        encoding="utf-8",
    )
    splits, _ = discover_rdd2022_samples(tmp_path)
    all_samples = splits["train"] + splits["val"] + splits["test"]
    ds = Rdd2022DetectionDataset(all_samples, img_size=256, augment=False)
    x, tgt = ds[0]
    assert tuple(x.shape) == (3, 256, 256)
    assert len(tgt["boxes"]) == 1
    assert tgt["class_labels"][0].item() in range(len(RDD2022_CLASSES))


def test_discover_kaggle_rdd_split_filename_country_and_5class_mapping(tmp_path: Path) -> None:
    root = tmp_path / "RDD_SPLIT"
    records = [
        ("train", "India_000001.jpg", "4 0.50 0.60 0.20 0.15\n3 0.20 0.20 0.10 0.10\n"),
        ("train", "China_MotorBike_000002.jpg", "0 0.40 0.50 0.15 0.30\n"),
        ("val", "Japan_000003.jpg", "2 0.55 0.65 0.25 0.20\n"),
        ("test", "India_000004.jpg", "4 0.35 0.70 0.12 0.10\n"),
        ("train", "Czech_000005.jpg", "1 0.50 0.50 0.10 0.10\n"),
    ]
    for split_name, fname, lbl_text in records:
        img_p = root / split_name / "images" / fname
        lbl_p = root / split_name / "labels" / Path(fname).with_suffix(".txt")
        _make_img(img_p)
        lbl_p.parent.mkdir(parents=True, exist_ok=True)
        lbl_p.write_text(lbl_text, encoding="utf-8")

    # 1. Auto-detect 5-class Kaggle schema without data.yaml (class 4 present -> pothole, class 3 ignored)
    splits, audit = discover_rdd2022_samples(root, countries=["India", "China_MotorBike", "Japan"])
    assert audit["total_labeled_images"] == 4
    assert set(audit["country_counts"].keys()) == {"India", "China_MotorBike", "Japan"}
    assert audit["split_mode"] == "explicit_folders"
    assert audit["split_counts"] == {"train": 2, "val": 1, "test": 1}
    assert audit["yolo_class_map_source"] == "auto_detected_5class_kaggle_rdd2022"
    assert audit["class_box_counts"] == {
        "alligator_crack": 1,
        "longitudinal_crack": 1,
        "pothole": 2,
    }
    assert sum(len(splits[k]) for k in ("train", "val", "test")) == 4

    # 2. Metadata-driven detection with data.yaml (names dict)
    (root / "data.yaml").write_text(
        """train: train/images
val: val/images
test: test/images
nc: 5
names:
  0: longitudinal crack
  1: transverse crack
  2: alligator crack
  3: other corruption
  4: Pothole
""",
        encoding="utf-8",
    )
    splits_yaml, audit_yaml = discover_rdd2022_samples(root, countries=["India", "China_MotorBike", "Japan"])
    assert audit_yaml["total_labeled_images"] == 4
    assert audit_yaml["yolo_class_map_source"] == "metadata:data.yaml"
    assert audit_yaml["class_box_counts"] == {
        "alligator_crack": 1,
        "longitudinal_crack": 1,
        "pothole": 2,
    }
    assert len(splits_yaml["train"]) == 2


def test_detection_parity_handles_query_permutation_and_catches_drift() -> None:
    import numpy as np

    rng = np.random.default_rng(7)
    pt_logits = np.full((300, 4), -6.0, dtype=np.float32)
    pt_boxes = np.full((300, 4), 0.1, dtype=np.float32)

    # 3 confident detections on specific query slots
    pt_logits[5] = [-4.0, -4.0, -4.0, 2.2]   # pothole
    pt_boxes[5] = [0.50, 0.65, 0.22, 0.18]
    pt_logits[42] = [-4.0, -4.0, 1.8, -4.0]  # alligator_crack
    pt_boxes[42] = [0.30, 0.72, 0.28, 0.20]
    pt_logits[199] = [1.5, -4.0, -4.0, -4.0]  # longitudinal_crack
    pt_boxes[199] = [0.75, 0.55, 0.12, 0.30]

    # Swap query slots (simulates RT-DETR encoder topk permutation) + tiny jitter
    perm = rng.permutation(300)
    ort_logits = pt_logits[perm] + rng.normal(0.0, 1e-4, size=pt_logits.shape).astype(np.float32)
    ort_boxes = pt_boxes[perm] + rng.normal(0.0, 2e-4, size=pt_boxes.shape).astype(np.float32)

    permuted_res = compute_detection_parity([(pt_logits, pt_boxes)], [(ort_logits, ort_boxes)], conf_thr=0.35)
    assert permuted_res["raw_max_boxes_abs_diff"] > 0.2
    assert permuted_res["pt_total_detections"] == 3
    assert permuted_res["ort_total_detections"] == 3
    assert permuted_res["detection_f1"] == 1.0
    assert permuted_res["mean_matched_iou"] > 0.99
    assert permuted_res["max_matched_score_diff"] < 1e-3

    # Corrupt all predicted boxes by shifting +0.35 -> parity must reject
    broken_boxes = np.clip(ort_boxes + 0.35, 0.0, 1.0)
    corrupted_res = compute_detection_parity([(pt_logits, pt_boxes)], [(ort_logits, broken_boxes)], conf_thr=0.35)
    assert corrupted_res["detection_f1"] == 0.0
