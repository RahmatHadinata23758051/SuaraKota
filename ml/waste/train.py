"""Reproducible training pipeline for SuaraKota waste_pile segmentation (MIT/BSD stack)."""

from __future__ import annotations

import argparse
import json
import random
import shutil
import time
from pathlib import Path
from typing import Any

import numpy as np
import segmentation_models_pytorch as smp
import torch
import torch.nn as nn
from torch.utils.data import DataLoader
from tqdm import tqdm

if __package__:
    from .dataset import (
        DwsdSegDataset,
        compute_class_weights,
        compute_confusion_matrix,
        metrics_from_confusion,
    )
    from .schema import DWSD_CLASSES
else:
    from dataset import (
        DwsdSegDataset,
        compute_class_weights,
        compute_confusion_matrix,
        metrics_from_confusion,
    )
    from schema import DWSD_CLASSES


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def build_model(arch: str, encoder: str, num_classes: int = 2) -> nn.Module:
    arch_l = arch.lower()
    if arch_l == "fpn":
        return smp.FPN(encoder_name=encoder, encoder_weights="imagenet", in_channels=3, classes=num_classes)
    if arch_l == "unet":
        return smp.Unet(encoder_name=encoder, encoder_weights="imagenet", in_channels=3, classes=num_classes)
    if arch_l == "deeplabv3plus":
        return smp.DeepLabV3Plus(encoder_name=encoder, encoder_weights="imagenet", in_channels=3, classes=num_classes)
    raise ValueError(f"Unsupported arch '{arch}'. Choose from fpn, unet, deeplabv3plus.")


@torch.no_grad()
def evaluate_loader(
    model: nn.Module,
    loader: DataLoader[Any],
    device: torch.device,
    num_classes: int = 2,
    max_batches: int = 0,
) -> dict[str, Any]:
    model.eval()
    cm = np.zeros((num_classes, num_classes), dtype=np.int64)
    for b_idx, (imgs, masks, _) in enumerate(loader):
        if max_batches > 0 and b_idx >= max_batches:
            break
        imgs = imgs.to(device, non_blocking=True)
        logits = model(imgs)
        preds = torch.argmax(logits, dim=1).cpu().numpy()
        cm += compute_confusion_matrix(preds, masks.numpy(), num_classes=num_classes)
    return metrics_from_confusion(cm)


def main() -> None:
    parser = argparse.ArgumentParser(description="Train DWSD v1 waste_pile segmentation model.")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--split-manifest", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--arch", type=str, default="fpn")
    parser.add_argument("--encoder", type=str, default="mobilenet_v2")
    parser.add_argument("--img-size", type=int, default=512)
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--num-workers", type=int, default=2)
    parser.add_argument("--amp", action="store_true")
    parser.add_argument("--max-batches", type=int, default=0)
    parser.add_argument("--checkpoint-copy-dir", type=Path, default=None)
    args = parser.parse_args()

    set_seed(args.seed)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    if args.checkpoint_copy_dir is not None:
        args.checkpoint_copy_dir.mkdir(parents=True, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    use_amp = bool(args.amp and device.type == "cuda")

    train_ds = DwsdSegDataset(
        args.data_dir, args.split_manifest, "train", img_size=args.img_size, augment=True, seed=args.seed
    )
    val_ds = DwsdSegDataset(
        args.data_dir, args.split_manifest, "val", img_size=args.img_size, augment=False, seed=args.seed
    )

    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=args.num_workers,
        pin_memory=(device.type == "cuda"),
    )
    val_loader = DataLoader(
        val_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=args.num_workers,
        pin_memory=(device.type == "cuda"),
    )

    class_weights = compute_class_weights(train_ds, num_classes=len(DWSD_CLASSES)).to(device)
    model = build_model(args.arch, args.encoder, num_classes=len(DWSD_CLASSES)).to(device)

    ce_loss = nn.CrossEntropyLoss(weight=class_weights)
    dice_loss = smp.losses.DiceLoss(mode="multiclass", from_logits=True)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs))
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    best_miou = -1.0
    history: list[dict[str, Any]] = []

    print(
        f"Training waste {args.arch}+{args.encoder} on {device} | train={len(train_ds)} val={len(val_ds)} "
        f"| img_size={args.img_size} | epochs={args.epochs} | amp={use_amp}"
    )

    for epoch in range(1, args.epochs + 1):
        t0 = time.perf_counter()
        model.train()
        running_loss = 0.0
        steps = 0

        for b_idx, (imgs, masks, _) in enumerate(tqdm(train_loader, desc=f"Epoch {epoch}/{args.epochs}")):
            if args.max_batches > 0 and b_idx >= args.max_batches:
                break
            imgs = imgs.to(device, non_blocking=True)
            masks = masks.to(device, non_blocking=True)
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=use_amp):
                logits = model(imgs)
                loss = 0.50 * ce_loss(logits, masks) + 0.50 * dice_loss(logits, masks)
            scaler.scale(loss).backward()
            scaler.step(optimizer)
            scaler.update()
            running_loss += float(loss.item())
            steps += 1

        scheduler.step()
        val_metrics = evaluate_loader(
            model, val_loader, device, num_classes=len(DWSD_CLASSES), max_batches=args.max_batches
        )
        elapsed = time.perf_counter() - t0
        avg_loss = running_loss / max(1, steps)
        val_miou = float(val_metrics["foreground_miou"])

        row = {
            "epoch": epoch,
            "train_loss": round(avg_loss, 5),
            "val_foreground_miou": val_miou,
            "val_pixel_accuracy": val_metrics["pixel_accuracy"],
            "elapsed_sec": round(elapsed, 2),
        }
        history.append(row)
        print(f"Epoch {epoch}: loss={avg_loss:.4f} val_waste_IoU={val_miou:.4f} ({elapsed:.1f}s)")

        ckpt = {
            "arch": args.arch,
            "encoder": args.encoder,
            "img_size": args.img_size,
            "classes": DWSD_CLASSES,
            "epoch": epoch,
            "seed": args.seed,
            "val_metrics": val_metrics,
            "model_state": model.state_dict(),
        }
        torch.save(ckpt, args.output_dir / "last.pt")
        if val_miou >= best_miou:
            best_miou = val_miou
            best_path = args.output_dir / "best.pt"
            torch.save(ckpt, best_path)
            if args.checkpoint_copy_dir is not None:
                shutil.copy2(best_path, args.checkpoint_copy_dir / "best.pt")

        (args.output_dir / "train_history.json").write_text(
            json.dumps(history, indent=2), encoding="utf-8"
        )


if __name__ == "__main__":
    main()
