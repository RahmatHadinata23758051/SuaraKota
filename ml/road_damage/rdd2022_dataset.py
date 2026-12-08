"""Dataset discovery, audit, Pascal VOC / YOLO parsing, and RT-DETR dataset loader for RDD2022."""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from PIL import Image, ImageOps

if TYPE_CHECKING:
    import torch
    from torch.utils.data import Dataset as TorchDataset
else:
    TorchDataset = object

RDD2022_CLASSES: list[str] = [
    "longitudinal_crack",
    "transverse_crack",
    "alligator_crack",
    "pothole",
]

CODE_TO_CLASS_IDX: dict[str, int] = {
    "d00": 0,
    "longitudinal_crack": 0,
    "0": 0,
    "d10": 1,
    "transverse_crack": 1,
    "1": 1,
    "d20": 2,
    "alligator_crack": 2,
    "2": 2,
    "d40": 3,
    "pothole": 3,
    "3": 3,
}

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


@dataclass(frozen=True)
class DetectionSample:
    image_path: Path
    country: str
    split_hint: str
    boxes_cxcywh: tuple[tuple[float, float, float, float], ...]
    class_labels: tuple[int, ...]


def _detect_country(path: Path) -> str:
    parts = [p for p in path.parts]
    known = ("India", "China_MotorBike", "China_Drone", "Japan", "Czech", "Norway", "United_States")
    for part in parts:
        for k in known:
            if k.lower() == part.lower():
                return k
    return "unknown"


def _detect_split_hint(path: Path) -> str:
    lowered_parts = [p.lower() for p in path.parts]
    if any(p in ("val", "valid", "validation") for p in lowered_parts):
        return "val"
    if any(p == "test" for p in lowered_parts):
        return "test"
    if any(p == "train" for p in lowered_parts):
        return "train"
    return "unspecified"


def _parse_voc_xml(xml_path: Path, img_w: int, img_h: int) -> tuple[list[tuple[float, float, float, float]], list[int]]:
    tree = ET.parse(xml_path)
    root = tree.getroot()
    size_el = root.find("size")
    w = float(size_el.findtext("width", default="0")) if size_el is not None else 0.0
    h = float(size_el.findtext("height", default="0")) if size_el is not None else 0.0
    if w <= 1.0 or h <= 1.0:
        w, h = float(img_w), float(img_h)

    boxes: list[tuple[float, float, float, float]] = []
    labels: list[int] = []
    for obj in root.findall("object"):
        raw_name = (obj.findtext("name") or "").strip().lower()
        if raw_name not in CODE_TO_CLASS_IDX:
            continue
        bb = obj.find("bndbox")
        if bb is None:
            continue
        xmin = float(bb.findtext("xmin", default="0"))
        ymin = float(bb.findtext("ymin", default="0"))
        xmax = float(bb.findtext("xmax", default="0"))
        ymax = float(bb.findtext("ymax", default="0"))
        xmin_n = max(0.0, min(1.0, xmin / w))
        ymin_n = max(0.0, min(1.0, ymin / h))
        xmax_n = max(0.0, min(1.0, xmax / w))
        ymax_n = max(0.0, min(1.0, ymax / h))
        bw = xmax_n - xmin_n
        bh = ymax_n - ymin_n
        if bw <= 0.002 or bh <= 0.002:
            continue
        cx = xmin_n + 0.5 * bw
        cy = ymin_n + 0.5 * bh
        boxes.append((cx, cy, bw, bh))
        labels.append(CODE_TO_CLASS_IDX[raw_name])
    return boxes, labels


def _parse_yolo_txt(txt_path: Path) -> tuple[list[tuple[float, float, float, float]], list[int]]:
    boxes: list[tuple[float, float, float, float]] = []
    labels: list[int] = []
    for raw_line in txt_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = raw_line.strip().split()
        if len(parts) < 5:
            continue
        raw_cls = parts[0].strip().lower()
        if raw_cls not in CODE_TO_CLASS_IDX:
            continue
        cx, cy, bw, bh = float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4])
        if bw <= 0.002 or bh <= 0.002 or cx < 0.0 or cx > 1.0 or cy < 0.0 or cy > 1.0:
            continue
        boxes.append((max(0.0, min(1.0, cx)), max(0.0, min(1.0, cy)), min(1.0, bw), min(1.0, bh)))
        labels.append(CODE_TO_CLASS_IDX[raw_cls])
    return boxes, labels


def _resolve_annotation_for_image(img_path: Path) -> tuple[Path | None, str]:
    stem = img_path.stem
    parent = img_path.parent
    # Standard Pascal VOC RDD2022: .../images/<name>.jpg -> .../annotations/xmls/<name>.xml
    for up in (parent.parent, parent):
        for xml_dir in (up / "annotations" / "xmls", up / "Annotations", up / "annotations"):
            cand = xml_dir / f"{stem}.xml"
            if cand.is_file():
                return cand, "voc_xml"

    # Standard YOLO RDD2022: .../images/.../<name>.jpg -> .../labels/.../<name>.txt
    parts = list(img_path.parts)
    for idx in range(len(parts) - 1, -1, -1):
        if parts[idx].lower() == "images":
            lbl_parts = parts[:idx] + ["labels"] + parts[idx + 1 :]
            cand = Path(*lbl_parts).with_suffix(".txt")
            if cand.is_file():
                return cand, "yolo_txt"
            break
    same_dir_txt = img_path.with_suffix(".txt")
    if same_dir_txt.is_file():
        return same_dir_txt, "yolo_txt"
    return None, "none"


def discover_rdd2022_samples(
    data_dir: Path,
    countries: list[str] | None = None,
) -> tuple[dict[str, list[DetectionSample]], dict[str, Any]]:
    """Discover labeled RDD2022 images and return deterministic train/val/test splits + audit summary."""
    allowed_countries = {c.strip().lower() for c in countries} if countries else None
    all_images = sorted(
        p
        for p in data_dir.rglob("*")
        if p.is_file()
        and p.suffix.lower() in IMAGE_EXTS
        and "annotations" not in [part.lower() for part in p.parts]
    )

    labeled: list[DetectionSample] = []
    skipped_unlabeled = 0
    country_counts: Counter[str] = Counter()
    class_counts: Counter[str] = Counter()
    ann_formats: Counter[str] = Counter()

    for img_path in all_images:
        country = _detect_country(img_path)
        if allowed_countries and country.lower() not in allowed_countries:
            continue
        ann_path, fmt = _resolve_annotation_for_image(img_path)
        if ann_path is None:
            skipped_unlabeled += 1
            continue

        ann_formats[fmt] += 1
        if fmt == "voc_xml":
            try:
                with Image.open(img_path) as im:
                    w, h = im.size
            except Exception:
                continue
            boxes, labels = _parse_voc_xml(ann_path, w, h)
        else:
            boxes, labels = _parse_yolo_txt(ann_path)

        sample = DetectionSample(
            image_path=img_path,
            country=country,
            split_hint=_detect_split_hint(img_path),
            boxes_cxcywh=tuple(boxes),
            class_labels=tuple(labels),
        )
        labeled.append(sample)
        country_counts[country] += 1
        for cid in labels:
            class_counts[RDD2022_CLASSES[cid]] += 1

    if not labeled:
        raise RuntimeError(f"No labeled RDD2022 images found under {data_dir}")

    # Deterministic 80/10/10 split stratified cleanly via stable hash when explicit val+test are absent
    explicit_by_split: dict[str, list[DetectionSample]] = defaultdict(list)
    for s in labeled:
        explicit_by_split[s.split_hint].append(s)

    if explicit_by_split["train"] and (explicit_by_split["val"] or explicit_by_split["test"]):
        train_list = explicit_by_split["train"]
        val_list = explicit_by_split["val"]
        test_list = explicit_by_split["test"]
        if not test_list and val_list:
            mid = max(1, len(val_list) // 2)
            test_list = val_list[mid:]
            val_list = val_list[:mid]
        elif not val_list and test_list:
            mid = max(1, len(test_list) // 2)
            val_list = test_list[:mid]
            test_list = test_list[mid:]
        split_mode = "explicit_folders"
    else:
        rng = random.Random(42)
        shuffled = list(labeled)
        rng.shuffle(shuffled)
        n = len(shuffled)
        n_val = max(1, int(round(n * 0.10)))
        n_test = max(1, int(round(n * 0.10)))
        val_list = shuffled[:n_val]
        test_list = shuffled[n_val : n_val + n_test]
        train_list = shuffled[n_val + n_test :]
        split_mode = "deterministic_80_10_10_seed42"

    splits = {"train": train_list, "val": val_list, "test": test_list}
    audit = {
        "data_dir": str(data_dir),
        "split_mode": split_mode,
        "total_labeled_images": len(labeled),
        "skipped_unlabeled_test_images": skipped_unlabeled,
        "split_counts": {k: len(v) for k, v in splits.items()},
        "country_counts": dict(sorted(country_counts.items())),
        "class_box_counts": dict(sorted(class_counts.items())),
        "annotation_formats": dict(ann_formats),
        "classes": RDD2022_CLASSES,
    }
    return splits, audit


class Rdd2022DetectionDataset(TorchDataset):
    """PyTorch Dataset yielding `[3, H, W]` RGB tensors and RT-DETR target dicts."""

    def __init__(
        self,
        samples: list[DetectionSample],
        img_size: int = 640,
        augment: bool = False,
    ) -> None:
        import albumentations as A

        self.samples = samples
        self.img_size = img_size
        bbox_params = A.BboxParams(
            format="yolo",
            label_fields=["class_labels"],
            min_area=4.0,
            min_visibility=0.25,
            clip=True,
        )
        if augment:
            self.transform = A.Compose(
                [
                    A.Resize(img_size, img_size),
                    A.HorizontalFlip(p=0.5),
                    A.RandomBrightnessContrast(brightness_limit=0.25, contrast_limit=0.25, p=0.6),
                    A.HueSaturationValue(hue_shift_limit=10, sat_shift_limit=20, val_shift_limit=15, p=0.4),
                    A.OneOf(
                        [
                            A.GaussianBlur(blur_limit=(3, 5), p=1.0),
                            A.MotionBlur(blur_limit=(3, 5), p=1.0),
                        ],
                        p=0.25,
                    ),
                ],
                bbox_params=bbox_params,
            )
        else:
            self.transform = A.Compose([A.Resize(img_size, img_size)], bbox_params=bbox_params)

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> tuple["torch.Tensor", dict[str, "torch.Tensor"]]:
        import torch

        s = self.samples[idx]
        with Image.open(s.image_path) as img:
            rgb = np.asarray(ImageOps.exif_transpose(img).convert("RGB"), dtype=np.uint8)

        # Clip incoming normalized boxes slightly inward to avoid Albumentations precision AssertionErrors
        clean_boxes = [
            [
                max(0.001, min(0.999, cx)),
                max(0.001, min(0.999, cy)),
                max(0.002, min(0.998, bw)),
                max(0.002, min(0.998, bh)),
            ]
            for (cx, cy, bw, bh) in s.boxes_cxcywh
        ]
        transformed = self.transform(
            image=rgb,
            bboxes=clean_boxes,
            class_labels=list(s.class_labels),
        )
        img_np = transformed["image"].astype(np.float32) / 255.0
        pixel_values = torch.from_numpy(np.transpose(img_np, (2, 0, 1))).contiguous()

        out_boxes = transformed["bboxes"]
        out_labels = transformed["class_labels"]
        if out_boxes:
            boxes_t = torch.tensor(out_boxes, dtype=torch.float32)
            labels_t = torch.tensor(out_labels, dtype=torch.long)
        else:
            boxes_t = torch.zeros((0, 4), dtype=torch.float32)
            labels_t = torch.zeros((0,), dtype=torch.long)

        return pixel_values, {"class_labels": labels_t, "boxes": boxes_t}


def collate_rtdetr(
    batch: list[tuple["torch.Tensor", dict[str, "torch.Tensor"]]],
) -> tuple["torch.Tensor", list[dict[str, "torch.Tensor"]]]:
    import torch

    pixel_values = torch.stack([b[0] for b in batch], dim=0)
    labels = [b[1] for b in batch]
    return pixel_values, labels


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit RDD2022 directory and emit manifest JSON")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--countries", nargs="*", default=None)
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    splits, audit = discover_rdd2022_samples(args.data_dir, countries=args.countries)
    (args.out_dir / "audit_report.json").write_text(json.dumps(audit, indent=2), encoding="utf-8")

    manifest = {
        "dataset_id": "rdd2022_v1",
        "source_url": "https://www.kaggle.com/api/v1/datasets/download/aliabdelmenam/rdd-2022",
        "split_counts": audit["split_counts"],
        "country_counts": audit["country_counts"],
        "manifest_sha256": hashlib.sha256(
            json.dumps(
                [(str(s.image_path), len(s.boxes_cxcywh)) for k in ("train", "val", "test") for s in splits[k]],
                sort_keys=True,
            ).encode("utf-8")
        ).hexdigest(),
    }
    (args.out_dir / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps(audit, indent=2))


if __name__ == "__main__":
    main()
