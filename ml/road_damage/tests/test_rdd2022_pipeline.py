"""Unit tests for RDD2022 Pascal VOC XML + YOLO txt discovery and dataset loader."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from parity_utils import compute_detection_parity  # noqa: E402
from rdd2022_dataset import (  # noqa: E402
    RDD2022_CLASSES,
    Rdd2022DetectionDataset,
    build_stage2_mixed_splits,
    discover_extra_pothole_samples,
    discover_rdd2022_samples,
)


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


def test_stage2_extra_pothole_discovery_and_mixed_replay_splits(tmp_path: Path) -> None:
    # 1. Synthetic RDD2022 (8 train across 4 classes + 2 val + 2 test)
    rdd_dir = tmp_path / "rdd2022"
    for idx in range(12):
        split = "train" if idx < 8 else ("val" if idx < 10 else "test")
        cls_id = [0, 1, 2, 4][idx % 4]  # Kaggle 5-class IDs
        img_p = rdd_dir / split / "images" / f"India_{idx:04d}.jpg"
        lbl_p = rdd_dir / split / "labels" / f"India_{idx:04d}.txt"
        _make_img(img_p)
        lbl_p.parent.mkdir(parents=True, exist_ok=True)
        lbl_p.write_text(f"{cls_id} 0.50 0.60 0.20 0.18\n", encoding="utf-8")

    # 2. Synthetic andrewmvd Pascal VOC pothole dataset
    andrew_dir = tmp_path / "andrewmvd"
    for idx in range(5):
        img_p = andrew_dir / "images" / f"potholes{idx}.png"
        xml_p = andrew_dir / "annotations" / f"potholes{idx}.xml"
        _make_img(img_p)
        xml_p.parent.mkdir(parents=True, exist_ok=True)
        xml_p.write_text(
            """<annotation>
  <size><width>320</width><height>240</height><depth>3</depth></size>
  <object><name>pothole</name><bndbox><xmin>60</xmin><ymin>90</ymin><xmax>220</xmax><ymax>200</ymax></bndbox></object>
</annotation>""",
            encoding="utf-8",
        )

    # 3. Synthetic lorenzo YOLO dataset: pothole (0), generic crack (1 -> skipped), manhole (2 -> 0-box hard neg)
    lorenzo_dir = tmp_path / "lorenzo"
    lorenzo_dir.mkdir(parents=True, exist_ok=True)
    (lorenzo_dir / "data.yaml").write_text("nc: 3\nnames: ['pothole', 'crack', 'manhole']\n", encoding="utf-8")
    lorenzo_records = [
        ("train", "p1.jpg", "0 0.50 0.65 0.24 0.20\n"),
        ("train", "p2.jpg", "0 0.42 0.60 0.18 0.14\n"),
        ("train", "manhole_neg.jpg", "2 0.50 0.55 0.15 0.15\n"),
        ("train", "ambig_crack.jpg", "1 0.50 0.50 0.25 0.10\n"),
        ("valid", "v1.jpg", "0 0.55 0.62 0.22 0.18\n"),
    ]
    for sp_name, fname, lbl in lorenzo_records:
        img_p = lorenzo_dir / sp_name / "images" / fname
        lbl_p = lorenzo_dir / sp_name / "labels" / Path(fname).with_suffix(".txt")
        _make_img(img_p)
        lbl_p.parent.mkdir(parents=True, exist_ok=True)
        lbl_p.write_text(lbl, encoding="utf-8")

    rdd_splits, _ = discover_rdd2022_samples(rdd_dir, countries=["India"])
    andrew_splits, andrew_audit = discover_extra_pothole_samples(andrew_dir)
    lorenzo_splits, lorenzo_audit = discover_extra_pothole_samples(lorenzo_dir)

    assert andrew_audit["class_box_counts"] == {"pothole": 5}
    assert lorenzo_audit["hard_negative_images"] == 1
    assert lorenzo_audit["skipped_ambiguous_crack"] == 1
    assert lorenzo_audit["class_box_counts"] == {"pothole": 3}

    mixed, mixed_audit = build_stage2_mixed_splits(
        rdd_splits=rdd_splits,
        extra_split_list=[andrew_splits, lorenzo_splits],
        rdd_replay_max=4,
        extra_oversample=3,
        seed=42,
    )
    assert mixed_audit["rdd_replay_train_images"] == 4
    assert mixed_audit["extra_oversample"] == 3
    extra_unique_train = len(andrew_splits["train"]) + len(lorenzo_splits["train"])
    assert mixed_audit["extra_unique_train_images"] == extra_unique_train
    assert len(mixed["train"]) == 4 + 3 * extra_unique_train
    assert len(mixed["val_rdd"]) == 2
    assert len(mixed["test_rdd"]) == 2
    assert len(mixed["val_extra"]) == len(andrew_splits["val"]) + len(lorenzo_splits["val"])
    assert set(mixed_audit["mixed_train_class_box_counts"].keys()) == set(RDD2022_CLASSES)


def test_stage2_lorenzo_without_yaml_skips_cracks_and_keeps_manhole_hard_negatives(tmp_path: Path) -> None:
    lorenzo_dir = tmp_path / "lorenzo_road"
    records = [
        ("train", "p_only.jpg", "0 0.50 0.65 0.24 0.20\n"),
        ("train", "crack_only.jpg", "1 0.50 0.55 0.25 0.12\n"),
        ("train", "manhole_only.jpg", "2 0.50 0.62 0.16 0.14\n"),
        ("train", "p_and_crack.jpg", "0 0.50 0.65 0.20 0.18\n1 0.30 0.55 0.15 0.12\n"),
        ("val", "p_and_manhole.jpg", "0 0.45 0.60 0.20 0.18\n2 0.70 0.65 0.14 0.14\n"),
    ]
    for sp_name, fname, lbl in records:
        img_p = lorenzo_dir / sp_name / "images" / fname
        lbl_p = lorenzo_dir / sp_name / "labels" / Path(fname).with_suffix(".txt")
        _make_img(img_p)
        lbl_p.parent.mkdir(parents=True, exist_ok=True)
        lbl_p.write_text(lbl, encoding="utf-8")

    splits, audit = discover_extra_pothole_samples(lorenzo_dir)
    assert audit["yolo_schema_source"] == "auto_detected_3class_pothole_crack_manhole"
    assert audit["skipped_ambiguous_crack"] == 2
    assert audit["hard_negative_images"] == 1
    assert audit["class_box_counts"] == {"pothole": 2}
    assert sum(len(splits[k]) for k in ("train", "val", "test")) >= 3
