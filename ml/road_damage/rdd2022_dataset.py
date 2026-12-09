"""Dataset discovery, audit, Pascal VOC / YOLO parsing, and RT-DETR dataset loader for RDD2022."""

from __future__ import annotations

import argparse
import ast
import hashlib
import json
import random
import re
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

DEFAULT_4CLASS_NUMERIC_MAP: dict[str, int] = {"0": 0, "1": 1, "2": 2, "3": 3}
KAGGLE_5CLASS_NUMERIC_MAP: dict[str, int] = {"0": 0, "1": 1, "2": 2, "4": 3}

COUNTRY_ALIASES: tuple[tuple[str, str], ...] = (
    ("china_motorbike", "China_MotorBike"),
    ("chinamotorbike", "China_MotorBike"),
    ("china_motor", "China_MotorBike"),
    ("china_drone", "China_Drone"),
    ("chinadrone", "China_Drone"),
    ("united_states", "United_States"),
    ("unitedstates", "United_States"),
    ("india", "India"),
    ("japan", "Japan"),
    ("czech", "Czech"),
    ("norway", "Norway"),
    ("usa", "United_States"),
    ("us", "United_States"),
)

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


@dataclass(frozen=True)
class DetectionSample:
    image_path: Path
    country: str
    split_hint: str
    boxes_cxcywh: tuple[tuple[float, float, float, float], ...]
    class_labels: tuple[int, ...]


def _detect_country(path: Path) -> str:
    lowered_parts = [p.lower() for p in path.parts[:-1]]
    for part in lowered_parts:
        for alias, canonical in COUNTRY_ALIASES:
            if part == alias:
                return canonical

    stem = path.stem.lower()
    for alias, canonical in COUNTRY_ALIASES:
        if stem == alias or stem.startswith(f"{alias}_") or stem.startswith(f"{alias}-"):
            return canonical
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


def _normalize_class_name(raw_name: str) -> int | None:
    norm = re.sub(r"[\s\-]+", "_", raw_name.strip().lower())
    if norm in ("d00", "longitudinal_crack", "longitudinal_cracks"):
        return 0
    if norm in ("d10", "transverse_crack", "transverse_cracks"):
        return 1
    if norm in ("d20", "alligator_crack", "alligator_cracks"):
        return 2
    if norm in ("d40", "pothole", "potholes"):
        return 3
    return None


def _extract_names_from_yaml_text(text: str) -> dict[int, str]:
    try:
        import yaml  # type: ignore

        loaded = yaml.safe_load(text)
        if isinstance(loaded, dict) and "names" in loaded:
            names = loaded["names"]
            if isinstance(names, list):
                return {idx: str(name) for idx, name in enumerate(names)}
            if isinstance(names, dict):
                out: dict[int, str] = {}
                for k, v in names.items():
                    try:
                        out[int(k)] = str(v)
                    except (TypeError, ValueError):
                        continue
                if out:
                    return out
    except Exception:
        pass

    # Lightweight fallback parser when PyYAML is unavailable
    inline_match = re.search(r"(?m)^\s*names\s*:\s*(\[[^\]]+\])", text)
    if inline_match:
        try:
            parsed_list = ast.literal_eval(inline_match.group(1))
            if isinstance(parsed_list, list):
                return {idx: str(name) for idx, name in enumerate(parsed_list)}
        except Exception:
            pass

    out: dict[int, str] = {}
    in_names_block = False
    names_indent = 0
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        indent = len(line) - len(line.lstrip())
        if re.match(r"^\s*names\s*:\s*$", line):
            in_names_block = True
            names_indent = indent
            continue
        if in_names_block:
            if indent <= names_indent and not stripped.startswith("-"):
                in_names_block = False
                continue
            dict_m = re.match(r"^\s*(\d+)\s*:\s*(.+?)\s*$", line)
            if dict_m:
                idx = int(dict_m.group(1))
                val = dict_m.group(2).strip().strip("'\"")
                out[idx] = val
                continue
            list_m = re.match(r"^\s*-\s*(.+?)\s*$", line)
            if list_m:
                out[len(out)] = list_m.group(1).strip().strip("'\"")
    return out


def _load_yolo_class_map_from_metadata(data_dir: Path) -> tuple[dict[str, int], str] | None:
    yaml_candidates = sorted(
        [*data_dir.rglob("*.yaml"), *data_dir.rglob("*.yml")],
        key=lambda p: (0 if p.name.lower() in ("data.yaml", "dataset.yaml") else 1, len(p.parts), str(p)),
    )
    for meta_path in yaml_candidates:
        try:
            text = meta_path.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        names_by_idx = _extract_names_from_yaml_text(text)
        if not names_by_idx:
            continue
        mapping: dict[str, int] = {}
        for idx, raw_name in names_by_idx.items():
            canonical_idx = _normalize_class_name(raw_name)
            if canonical_idx is not None:
                mapping[str(idx)] = canonical_idx
        if len(set(mapping.values())) >= 3:
            return mapping, f"metadata:{meta_path.name}"

    txt_candidates = sorted(
        [p for p in data_dir.rglob("*.txt") if p.name.lower() in ("classes.txt", "names.txt")],
        key=lambda p: (len(p.parts), str(p)),
    )
    for txt_path in txt_candidates:
        try:
            lines = [ln.strip() for ln in txt_path.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
        except Exception:
            continue
        mapping = {}
        for idx, raw_name in enumerate(lines):
            canonical_idx = _normalize_class_name(raw_name)
            if canonical_idx is not None:
                mapping[str(idx)] = canonical_idx
        if len(set(mapping.values())) >= 3:
            return mapping, f"metadata:{txt_path.name}"

    return None


def _resolve_yolo_numeric_map(
    data_dir: Path,
    yolo_txt_paths: list[Path],
    yolo_schema: str = "auto",
) -> tuple[dict[str, int], str]:
    if yolo_schema == "4class":
        return dict(DEFAULT_4CLASS_NUMERIC_MAP), "explicit_4class"
    if yolo_schema == "5class":
        return dict(KAGGLE_5CLASS_NUMERIC_MAP), "explicit_5class_kaggle_rdd2022"

    from_meta = _load_yolo_class_map_from_metadata(data_dir)
    if from_meta is not None:
        return from_meta

    observed_ids: set[str] = set()
    scanned = 0
    for txt_path in yolo_txt_paths:
        if scanned >= 500:
            break
        try:
            lines = txt_path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except Exception:
            continue
        has_token = False
        for raw_line in lines:
            parts = raw_line.strip().split()
            if len(parts) < 5:
                continue
            token = parts[0].strip()
            if token.isdigit():
                observed_ids.add(token)
                has_token = True
        if has_token:
            scanned += 1
        if "4" in observed_ids:
            return dict(KAGGLE_5CLASS_NUMERIC_MAP), "auto_detected_5class_kaggle_rdd2022"

    return dict(DEFAULT_4CLASS_NUMERIC_MAP), "auto_detected_4class_rdd2022"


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
        raw_name = (obj.findtext("name") or "").strip()
        cid = _normalize_class_name(raw_name)
        if cid is None:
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
        labels.append(cid)
    return boxes, labels


def _parse_yolo_txt(
    txt_path: Path,
    numeric_class_map: dict[str, int] | None = None,
) -> tuple[list[tuple[float, float, float, float]], list[int]]:
    num_map = DEFAULT_4CLASS_NUMERIC_MAP if numeric_class_map is None else numeric_class_map
    boxes: list[tuple[float, float, float, float]] = []
    labels: list[int] = []
    for raw_line in txt_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        parts = raw_line.strip().split()
        if len(parts) < 5:
            continue
        raw_cls = parts[0].strip()
        if raw_cls.isdigit():
            if raw_cls not in num_map:
                continue
            cid = num_map[raw_cls]
        else:
            cid = _normalize_class_name(raw_cls)
            if cid is None:
                continue
        cx, cy, bw, bh = float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4])
        if bw <= 0.002 or bh <= 0.002 or cx < 0.0 or cx > 1.0 or cy < 0.0 or cy > 1.0:
            continue
        boxes.append((max(0.0, min(1.0, cx)), max(0.0, min(1.0, cy)), min(1.0, bw), min(1.0, bh)))
        labels.append(cid)
    return boxes, labels


def _resolve_annotation_for_image(img_path: Path) -> tuple[Path | None, str]:
    stem = img_path.stem
    parent = img_path.parent
    # Standard Pascal VOC RDD2022: .../images/<name>.jpg -> .../annotations/xmls/<name>.xml
    for up in (parent.parent, parent):
        for xml_dir in (up / "annotations" / "xmls", up / "Annotations", up / "annotations", up / "xmls"):
            cand = xml_dir / f"{stem}.xml"
            if cand.is_file():
                return cand, "voc_xml"

    # Standard YOLO RDD2022: .../images/.../<name>.jpg -> .../labels/.../<name>.txt
    parts = list(img_path.parts)
    for idx in range(len(parts) - 1, -1, -1):
        if parts[idx].lower() in ("images", "image", "jpegimages", "img"):
            for lbl_seg in ("labels", "Labels", "label", "Label"):
                lbl_parts = parts[:idx] + [lbl_seg] + parts[idx + 1 :]
                cand = Path(*lbl_parts).with_suffix(".txt")
                if cand.is_file():
                    return cand, "yolo_txt"
            break

    for lbl_dir_name in ("labels", "Labels"):
        sibling_labels = parent.parent / lbl_dir_name / f"{stem}.txt"
        if sibling_labels.is_file():
            return sibling_labels, "yolo_txt"

    same_dir_txt = img_path.with_suffix(".txt")
    if same_dir_txt.is_file():
        return same_dir_txt, "yolo_txt"
    return None, "none"


def discover_rdd2022_samples(
    data_dir: Path,
    countries: list[str] | None = None,
    yolo_schema: str = "auto",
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

    total_images_seen = len(all_images)
    skipped_by_country = 0
    skipped_unlabeled = 0
    detected_countries_all: Counter[str] = Counter()
    sample_paths: list[str] = []

    candidates: list[tuple[Path, str, Path, str]] = []
    yolo_txt_paths: list[Path] = []

    for img_path in all_images:
        if len(sample_paths) < 5:
            try:
                sample_paths.append(str(img_path.relative_to(data_dir)))
            except ValueError:
                sample_paths.append(str(img_path))
        country = _detect_country(img_path)
        detected_countries_all[country] += 1
        if allowed_countries and country.lower() not in allowed_countries:
            skipped_by_country += 1
            continue
        ann_path, fmt = _resolve_annotation_for_image(img_path)
        if ann_path is None:
            skipped_unlabeled += 1
            continue
        candidates.append((img_path, country, ann_path, fmt))
        if fmt == "yolo_txt":
            yolo_txt_paths.append(ann_path)

    yolo_numeric_map: dict[str, int] = {}
    yolo_map_source = "not_applicable"
    if yolo_txt_paths:
        yolo_numeric_map, yolo_map_source = _resolve_yolo_numeric_map(
            data_dir=data_dir,
            yolo_txt_paths=yolo_txt_paths,
            yolo_schema=yolo_schema,
        )

    labeled: list[DetectionSample] = []
    country_counts: Counter[str] = Counter()
    class_counts: Counter[str] = Counter()
    ann_formats: Counter[str] = Counter()

    for img_path, country, ann_path, fmt in candidates:
        ann_formats[fmt] += 1
        if fmt == "voc_xml":
            try:
                with Image.open(img_path) as im:
                    w, h = im.size
            except Exception:
                continue
            boxes, labels = _parse_voc_xml(ann_path, w, h)
        else:
            boxes, labels = _parse_yolo_txt(ann_path, numeric_class_map=yolo_numeric_map)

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
        total_label_files_in_dir = sum(
            1
            for p in data_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in {".txt", ".xml"}
        )
        sample_subdirs = sorted(
            {
                "/".join(p.relative_to(data_dir).parts[:2])
                for p in data_dir.rglob("*")
                if p.is_dir() and len(p.relative_to(data_dir).parts) <= 2
            }
        )[:8]
        raise RuntimeError(
            "No labeled RDD2022 images found under "
            f"{data_dir}. Diagnostics: total_images_seen={total_images_seen}, "
            f"total_label_files_in_dir={total_label_files_in_dir}, "
            f"skipped_by_country={skipped_by_country}, skipped_unlabeled={skipped_unlabeled}, "
            f"requested_countries={countries}, detected_countries_all={dict(detected_countries_all)}, "
            f"sample_subdirs={sample_subdirs}, sample_paths={sample_paths}"
        )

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
        "skipped_by_country": skipped_by_country,
        "split_counts": {k: len(v) for k, v in splits.items()},
        "country_counts": dict(sorted(country_counts.items())),
        "class_box_counts": dict(sorted(class_counts.items())),
        "annotation_formats": dict(ann_formats),
        "yolo_class_map_source": yolo_map_source,
        "yolo_numeric_map": yolo_numeric_map,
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
        strong_aug: bool = False,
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
        if augment and strong_aug:
            ops: list[Any] = [
                A.Resize(img_size, img_size),
                A.HorizontalFlip(p=0.5),
                A.Affine(
                    scale=(0.82, 1.18),
                    translate_percent=(-0.06, 0.06),
                    rotate=(-5, 5),
                    p=0.5,
                ),
            ]
            if hasattr(A, "RandomShadow"):
                try:
                    ops.append(A.RandomShadow(p=0.35))
                except Exception:
                    pass
            ops.extend(
                [
                    A.RandomBrightnessContrast(brightness_limit=0.30, contrast_limit=0.30, p=0.7),
                    A.HueSaturationValue(hue_shift_limit=12, sat_shift_limit=28, val_shift_limit=20, p=0.5),
                    A.OneOf(
                        [
                            A.GaussianBlur(blur_limit=(3, 5), p=1.0),
                            A.MotionBlur(blur_limit=(3, 5), p=1.0),
                        ],
                        p=0.25,
                    ),
                ]
            )
            self.transform = A.Compose(ops, bbox_params=bbox_params)
        elif augment:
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


def _load_extra_yolo_schema(extra_dir: Path) -> tuple[dict[str, int], set[str], str]:
    """Read YAML/classes.txt for external datasets (e.g., pothole/crack/manhole) cleanly."""
    yaml_candidates = sorted(
        [*extra_dir.rglob("*.yaml"), *extra_dir.rglob("*.yml")],
        key=lambda p: (0 if p.name.lower() in ("data.yaml", "dataset.yaml") else 1, len(p.parts), str(p)),
    )
    for meta_path in yaml_candidates:
        try:
            text = meta_path.read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        names_by_idx = _extract_names_from_yaml_text(text)
        if not names_by_idx:
            continue
        mapping: dict[str, int] = {}
        ambiguous_ids: set[str] = set()
        for idx, raw_name in names_by_idx.items():
            norm = re.sub(r"[\s\-]+", "_", raw_name.strip().lower())
            cid = _normalize_class_name(raw_name)
            if cid is not None:
                mapping[str(idx)] = cid
            elif norm in ("crack", "cracks"):
                ambiguous_ids.add(str(idx))
        if mapping:
            return mapping, ambiguous_ids, f"metadata:{meta_path.name}"

    txt_candidates = sorted(
        [p for p in extra_dir.rglob("*.txt") if p.name.lower() in ("classes.txt", "names.txt")],
        key=lambda p: (len(p.parts), str(p)),
    )
    for txt_path in txt_candidates:
        try:
            lines = [ln.strip() for ln in txt_path.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.strip()]
        except Exception:
            continue
        mapping = {}
        ambiguous_ids = set()
        for idx, raw_name in enumerate(lines):
            norm = re.sub(r"[\s\-]+", "_", raw_name.strip().lower())
            cid = _normalize_class_name(raw_name)
            if cid is not None:
                mapping[str(idx)] = cid
            elif norm in ("crack", "cracks"):
                ambiguous_ids.add(str(idx))
        if mapping:
            return mapping, ambiguous_ids, f"metadata:{txt_path.name}"

    observed_ids: set[str] = set()
    scanned = 0
    for txt_path in sorted(extra_dir.rglob("*.txt")):
        if txt_path.name.lower() in ("classes.txt", "names.txt"):
            continue
        if scanned >= 500:
            break
        try:
            raw_lines = txt_path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except Exception:
            continue
        has_token = False
        for ln in raw_lines:
            parts = ln.strip().split()
            if len(parts) >= 5 and parts[0].strip().isdigit():
                observed_ids.add(parts[0].strip())
                has_token = True
        if has_token:
            scanned += 1

    is_lorenzo_3class = (
        "lorenzo" in str(extra_dir).lower()
        or (
            bool(observed_ids)
            and observed_ids.issubset({"0", "1", "2"})
            and ("1" in observed_ids or "2" in observed_ids)
        )
    )
    if is_lorenzo_3class:
        return {"0": 3}, {"1"}, "auto_detected_3class_pothole_crack_manhole"

    return {"0": 3}, set(), "default_single_class_pothole"


def discover_extra_pothole_samples(
    extra_dir: Path,
    source_name: str | None = None,
) -> tuple[dict[str, list[DetectionSample]], dict[str, Any]]:
    """Discover extra close-up/wet/hard-negative pothole samples (VOC XML or YOLO txt)."""
    src_label = source_name or extra_dir.name
    all_images = sorted(
        p
        for p in extra_dir.rglob("*")
        if p.is_file()
        and p.suffix.lower() in IMAGE_EXTS
        and "annotations" not in [part.lower() for part in p.parts]
    )

    yolo_map, ambiguous_ids, yolo_source = _load_extra_yolo_schema(extra_dir)
    labeled: list[DetectionSample] = []
    skipped_unlabeled = 0
    skipped_ambiguous_crack = 0
    skipped_degenerate_boxes = 0
    hard_negative_images = 0
    class_counts: Counter[str] = Counter()
    ann_formats: Counter[str] = Counter()

    for img_path in all_images:
        ann_path, fmt = _resolve_annotation_for_image(img_path)
        if ann_path is None:
            skipped_unlabeled += 1
            continue

        if fmt == "voc_xml":
            try:
                tree = ET.parse(ann_path)
                root = tree.getroot()
                has_ambiguous = any(
                    re.sub(r"[\s\-]+", "_", (obj.findtext("name") or "").strip().lower()) in ("crack", "cracks")
                    for obj in root.findall("object")
                )
                if has_ambiguous:
                    skipped_ambiguous_crack += 1
                    continue
                with Image.open(img_path) as im:
                    w, h = im.size
            except Exception:
                continue
            boxes, labels = _parse_voc_xml(ann_path, w, h)
        else:
            raw_lines = ann_path.read_text(encoding="utf-8", errors="ignore").splitlines()
            tokens = [ln.strip().split()[0].strip() for ln in raw_lines if len(ln.strip().split()) >= 5]
            if any(
                (t in ambiguous_ids) or (re.sub(r"[\s\-]+", "_", t.lower()) in ("crack", "cracks"))
                for t in tokens
            ):
                skipped_ambiguous_crack += 1
                continue
            boxes, labels = _parse_yolo_txt(ann_path, numeric_class_map=yolo_map)

        if boxes:
            filtered = [(b, l) for b, l in zip(boxes, labels) if (b[2] * b[3]) <= 0.75]
            if not filtered:
                skipped_degenerate_boxes += 1
                continue
            boxes = [b for b, _ in filtered]
            labels = [l for _, l in filtered]

        ann_formats[fmt] += 1
        if not boxes:
            hard_negative_images += 1
        labeled.append(
            DetectionSample(
                image_path=img_path,
                country=src_label,
                split_hint=_detect_split_hint(img_path),
                boxes_cxcywh=tuple(boxes),
                class_labels=tuple(labels),
            )
        )
        for cid in labels:
            class_counts[RDD2022_CLASSES[cid]] += 1

    if not labeled:
        raise RuntimeError(f"No usable extra pothole/road images found under {extra_dir}")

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
        n_val = max(1, int(round(n * 0.10))) if n >= 5 else max(0, min(1, n - 1))
        n_test = max(1, int(round(n * 0.10))) if n >= 6 else 0
        val_list = shuffled[:n_val]
        test_list = shuffled[n_val : n_val + n_test] if n_test > 0 else list(val_list)
        train_list = shuffled[n_val + n_test :]
        split_mode = "deterministic_80_10_10_seed42"

    splits = {"train": train_list, "val": val_list, "test": test_list}
    audit = {
        "source": src_label,
        "data_dir": str(extra_dir),
        "split_mode": split_mode,
        "total_images": len(labeled),
        "hard_negative_images": hard_negative_images,
        "skipped_ambiguous_crack": skipped_ambiguous_crack,
        "skipped_degenerate_boxes": skipped_degenerate_boxes,
        "skipped_unlabeled": skipped_unlabeled,
        "split_counts": {k: len(v) for k, v in splits.items()},
        "class_box_counts": dict(sorted(class_counts.items())),
        "annotation_formats": dict(ann_formats),
        "yolo_schema_source": yolo_source,
    }
    return splits, audit


def build_stage2_mixed_splits(
    rdd_splits: dict[str, list[DetectionSample]],
    extra_split_list: list[dict[str, list[DetectionSample]]],
    rdd_replay_max: int = 2500,
    extra_oversample: int = 3,
    seed: int = 42,
) -> tuple[dict[str, list[DetectionSample]], dict[str, Any]]:
    """Build Stage-2 balanced RDD2022 replay + oversampled extra close-up pothole splits."""
    rng = random.Random(seed)
    rdd_train = list(rdd_splits["train"])
    rng.shuffle(rdd_train)

    if rdd_replay_max > 0 and len(rdd_train) > rdd_replay_max:
        # Prioritize balanced coverage across all 4 RDD2022 classes before filling remaining budget
        per_class_quota = max(1, rdd_replay_max // len(RDD2022_CLASSES))
        selected_indices: set[int] = set()
        for cid in range(len(RDD2022_CLASSES)):
            picked = 0
            for idx, s in enumerate(rdd_train):
                if idx in selected_indices:
                    continue
                if cid in s.class_labels:
                    selected_indices.add(idx)
                    picked += 1
                    if picked >= per_class_quota:
                        break
        for idx in range(len(rdd_train)):
            if len(selected_indices) >= rdd_replay_max:
                break
            selected_indices.add(idx)
        rdd_replay = [rdd_train[i] for i in sorted(selected_indices)]
    else:
        rdd_replay = rdd_train

    extra_train: list[DetectionSample] = []
    val_extra: list[DetectionSample] = []
    test_extra: list[DetectionSample] = []
    for sp in extra_split_list:
        extra_train.extend(sp.get("train", []))
        val_extra.extend(sp.get("val", []))
        test_extra.extend(sp.get("test", []))

    oversample = max(1, int(extra_oversample))
    train_mixed = list(rdd_replay) + (extra_train * oversample)
    rng.shuffle(train_mixed)

    mixed_class_counts: Counter[str] = Counter()
    for s in train_mixed:
        for cid in s.class_labels:
            mixed_class_counts[RDD2022_CLASSES[cid]] += 1

    splits = {
        "train": train_mixed,
        "val_rdd": list(rdd_splits["val"]),
        "val_extra": val_extra,
        "test_rdd": list(rdd_splits["test"]),
        "test_extra": test_extra,
    }
    audit = {
        "rdd_replay_train_images": len(rdd_replay),
        "extra_unique_train_images": len(extra_train),
        "extra_oversample": oversample,
        "total_mixed_train_images": len(train_mixed),
        "val_rdd_images": len(splits["val_rdd"]),
        "val_extra_images": len(val_extra),
        "test_rdd_images": len(splits["test_rdd"]),
        "test_extra_images": len(test_extra),
        "mixed_train_class_box_counts": dict(sorted(mixed_class_counts.items())),
    }
    return splits, audit


def main() -> None:
    parser = argparse.ArgumentParser(description="Audit RDD2022 directory and emit manifest JSON")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--countries", nargs="*", default=None)
    parser.add_argument("--yolo-schema", choices=["auto", "4class", "5class"], default="auto")
    parser.add_argument("--extra-pothole-dirs", nargs="*", type=Path, default=None)
    parser.add_argument("--rdd-replay-max", type=int, default=0)
    parser.add_argument("--extra-oversample", type=int, default=3)
    args = parser.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    splits, audit = discover_rdd2022_samples(args.data_dir, countries=args.countries, yolo_schema=args.yolo_schema)

    if args.extra_pothole_dirs:
        extra_splits: list[dict[str, list[DetectionSample]]] = []
        extra_audits: list[dict[str, Any]] = []
        for edir in args.extra_pothole_dirs:
            esp, eaud = discover_extra_pothole_samples(edir)
            extra_splits.append(esp)
            extra_audits.append(eaud)
        mixed_splits, mixed_audit = build_stage2_mixed_splits(
            rdd_splits=splits,
            extra_split_list=extra_splits,
            rdd_replay_max=args.rdd_replay_max,
            extra_oversample=args.extra_oversample,
        )
        audit["extra_datasets"] = extra_audits
        audit["stage2_mixed"] = mixed_audit
        manifest_samples = [
            (str(s.image_path), len(s.boxes_cxcywh))
            for k in ("train", "val_rdd", "val_extra", "test_rdd", "test_extra")
            for s in mixed_splits[k]
        ]
    else:
        manifest_samples = [
            (str(s.image_path), len(s.boxes_cxcywh))
            for k in ("train", "val", "test")
            for s in splits[k]
        ]

    (args.out_dir / "audit_report.json").write_text(json.dumps(audit, indent=2), encoding="utf-8")

    manifest = {
        "dataset_id": "rdd2022_stage2_v2" if args.extra_pothole_dirs else "rdd2022_v1",
        "source_url": "https://www.kaggle.com/api/v1/datasets/download/aliabdelmenam/rdd-2022",
        "split_counts": audit["split_counts"],
        "country_counts": audit["country_counts"],
        "stage2_mixed": audit.get("stage2_mixed"),
        "manifest_sha256": hashlib.sha256(
            json.dumps(manifest_samples, sort_keys=True).encode("utf-8")
        ).hexdigest(),
    }
    (args.out_dir / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(json.dumps(audit, indent=2))


if __name__ == "__main__":
    main()
