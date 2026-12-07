"""PyTorch Dataset and segmentation metrics for PDD2026 road damage."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import torch
from PIL import Image, ImageEnhance, ImageFilter, ImageOps
from torch.utils.data import Dataset

from audit_pdd2026 import discover_dataset_root
from schema import (
    IMAGE_EXTS,
    IMAGENET_MEAN,
    IMAGENET_STD,
    PDD2026_CLASSES,
    rasterize_yolo_polygons,
)


class Pdd2026SegDataset(Dataset[tuple[torch.Tensor, torch.Tensor, dict[str, Any]]]):
    """Dataset returning normalized CHW float32 image tensor and HW int64 mask tensor."""

    def __init__(
        self,
        data_dir: Path,
        split: str,
        img_size: int = 512,
        augment: bool = False,
        seed: int = 42,
    ) -> None:
        self.root = discover_dataset_root(data_dir)
        self.split = split
        self.img_size = img_size
        self.augment = augment
        self.rng = np.random.default_rng(seed)

        img_dir = self.root / "images" / split
        self.lbl_dir = self.root / "labels" / split
        if not img_dir.is_dir():
            raise FileNotFoundError(f"Split directory missing: {img_dir}")

        self.image_paths = sorted(
            p for p in img_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_EXTS
        )
        if not self.image_paths:
            raise RuntimeError(f"No images found in {img_dir}")

        self._mean = np.asarray(IMAGENET_MEAN, dtype=np.float32).reshape(1, 1, 3)
        self._std = np.asarray(IMAGENET_STD, dtype=np.float32).reshape(1, 1, 3)

    def __len__(self) -> int:
        return len(self.image_paths)

    def _apply_augmentations(
        self, img: Image.Image, mask: Image.Image
    ) -> tuple[Image.Image, Image.Image]:
        # Random horizontal flip
        if self.rng.random() < 0.5:
            img = img.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            mask = mask.transpose(Image.Transpose.FLIP_LEFT_RIGHT)

        # Mild brightness / contrast jitter (photometric only)
        if self.rng.random() < 0.6:
            factor = float(self.rng.uniform(0.82, 1.18))
            img = ImageEnhance.Brightness(img).enhance(factor)
        if self.rng.random() < 0.6:
            factor = float(self.rng.uniform(0.82, 1.18))
            img = ImageEnhance.Contrast(img).enhance(factor)
        if self.rng.random() < 0.15:
            img = img.filter(ImageFilter.GaussianBlur(radius=float(self.rng.uniform(0.3, 1.0))))
        return img, mask

    def __getitem__(self, index: int) -> tuple[torch.Tensor, torch.Tensor, dict[str, Any]]:
        img_path = self.image_paths[index]
        lbl_path = self.lbl_dir / f"{img_path.stem}.txt"

        with Image.open(img_path) as im:
            rgb = ImageOps.exif_transpose(im).convert("RGB")
        orig_w, orig_h = rgb.size

        mask_np, stats = rasterize_yolo_polygons(lbl_path, orig_w, orig_h)
        mask_img = Image.fromarray(mask_np, mode="L")

        target_wh = (self.img_size, self.img_size)
        rgb_resized = rgb.resize(target_wh, Image.Resampling.BILINEAR)
        mask_resized = mask_img.resize(target_wh, Image.Resampling.NEAREST)

        if self.augment:
            rgb_resized, mask_resized = self._apply_augmentations(rgb_resized, mask_resized)

        img_arr = np.asarray(rgb_resized, dtype=np.float32) / 255.0
        img_norm = (img_arr - self._mean) / self._std
        img_chw = np.transpose(img_norm, (2, 0, 1)).astype(np.float32)
        mask_hw = np.asarray(mask_resized, dtype=np.int64)

        meta = {
            "filename": img_path.name,
            "is_negative": stats.polygons_valid == 0,
        }
        return torch.from_numpy(img_chw), torch.from_numpy(mask_hw), meta


def compute_class_weights(dataset: Pdd2026SegDataset, num_classes: int = 6, max_samples: int = 1200) -> torch.Tensor:
    """Compute bounded inverse-log pixel weights across training masks."""
    counts = np.zeros(num_classes, dtype=np.float64)
    step = max(1, len(dataset) // max(1, min(len(dataset), max_samples)))
    for idx in range(0, len(dataset), step):
        _, mask, _ = dataset[idx]
        binc = np.bincount(mask.numpy().ravel(), minlength=num_classes)
        counts += binc[:num_classes]

    total = max(1.0, float(counts.sum()))
    freqs = counts / total
    weights = np.array([1.0 / np.log(1.04 + float(f)) for f in freqs], dtype=np.float32)
    # Keep background moderate and clip extreme foreground boost
    weights[0] = min(weights[0], 1.5)
    weights = np.clip(weights / weights.mean(), 0.5, 4.0)
    return torch.tensor(weights, dtype=torch.float32)


def compute_confusion_matrix(pred: np.ndarray, target: np.ndarray, num_classes: int = 6) -> np.ndarray:
    valid = (target >= 0) & (target < num_classes)
    combined = num_classes * target[valid].astype(np.int64) + pred[valid].astype(np.int64)
    return np.bincount(combined, minlength=num_classes * num_classes).reshape(num_classes, num_classes)


def metrics_from_confusion(cm: np.ndarray) -> dict[str, Any]:
    """Compute per-class IoU, Dice, precision, recall, and foreground macro mIoU."""
    per_class: dict[str, dict[str, float]] = {}
    fg_ious: list[float] = []

    for cid, cname in enumerate(PDD2026_CLASSES):
        tp = float(cm[cid, cid])
        fp = float(cm[:, cid].sum() - tp)
        fn = float(cm[cid, :].sum() - tp)
        union = tp + fp + fn
        iou = tp / union if union > 0 else 0.0
        dice = (2.0 * tp) / (2.0 * tp + fp + fn) if (2.0 * tp + fp + fn) > 0 else 0.0
        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        per_class[cname] = {
            "iou": round(iou, 4),
            "dice": round(dice, 4),
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "gt_pixels": int(cm[cid, :].sum()),
        }
        if cid >= 1 and cm[cid, :].sum() > 0:
            fg_ious.append(iou)

    fg_miou = float(np.mean(fg_ious)) if fg_ious else 0.0
    pixel_acc = float(np.trace(cm) / max(1, cm.sum()))
    return {
        "foreground_miou": round(fg_miou, 4),
        "pixel_accuracy": round(pixel_acc, 4),
        "per_class": per_class,
    }
