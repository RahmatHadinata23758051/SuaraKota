"""Fine-tune RT-DETR (Apache-2.0) on RDD2022 for SuaraKota road damage bounding-box detection."""

from __future__ import annotations

import argparse
import json
import random
import shutil
import time
from pathlib import Path
from typing import Any

import numpy as np
import torch
from torch.utils.data import DataLoader
from tqdm import tqdm
from transformers import RTDetrConfig, RTDetrForObjectDetection

from rdd2022_dataset import (
    RDD2022_CLASSES,
    Rdd2022DetectionDataset,
    build_stage2_mixed_splits,
    collate_rtdetr,
    discover_extra_pothole_samples,
    discover_rdd2022_samples,
)


def set_seed(seed: int) -> None:
    random.seed(seed)
    np.random.seed(seed)
    torch.manual_seed(seed)
    torch.cuda.manual_seed_all(seed)


def _cxcywh_to_xyxy(boxes: np.ndarray) -> np.ndarray:
    if len(boxes) == 0:
        return boxes.reshape(0, 4)
    out = np.empty_like(boxes, dtype=np.float32)
    out[:, 0] = boxes[:, 0] - 0.5 * boxes[:, 2]
    out[:, 1] = boxes[:, 1] - 0.5 * boxes[:, 3]
    out[:, 2] = boxes[:, 0] + 0.5 * boxes[:, 2]
    out[:, 3] = boxes[:, 1] + 0.5 * boxes[:, 3]
    return np.clip(out, 0.0, 1.0)


def _iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    if len(a) == 0 or len(b) == 0:
        return np.zeros((len(a), len(b)), dtype=np.float32)
    ix1 = np.maximum(a[:, None, 0], b[None, :, 0])
    iy1 = np.maximum(a[:, None, 1], b[None, :, 1])
    ix2 = np.minimum(a[:, None, 2], b[None, :, 2])
    iy2 = np.minimum(a[:, None, 3], b[None, :, 3])
    inter = np.maximum(0.0, ix2 - ix1) * np.maximum(0.0, iy2 - iy1)
    area_a = np.maximum(1e-8, (a[:, 2] - a[:, 0]) * (a[:, 3] - a[:, 1]))
    area_b = np.maximum(1e-8, (b[:, 2] - b[:, 0]) * (b[:, 3] - b[:, 1]))
    return inter / (area_a[:, None] + area_b[None, :] - inter)


def _nms_xyxy(boxes: np.ndarray, scores: np.ndarray, iou_thr: float = 0.5) -> list[int]:
    order = np.argsort(-scores)
    keep: list[int] = []
    while len(order) > 0:
        cur = int(order[0])
        keep.append(cur)
        if len(order) == 1:
            break
        ious = _iou_matrix(boxes[cur : cur + 1], boxes[order[1:]])[0]
        order = order[1:][ious <= iou_thr]
    return keep


def _voc_ap(rec: np.ndarray, prec: np.ndarray) -> float:
    mrec = np.concatenate(([0.0], rec, [1.0]))
    mpre = np.concatenate(([0.0], prec, [0.0]))
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    idx = np.where(mrec[1:] != mrec[:-1])[0]
    return float(np.sum((mrec[idx + 1] - mrec[idx]) * mpre[idx + 1]))


@torch.no_grad()
def evaluate_map50(
    model: torch.nn.Module,
    loader: DataLoader,
    device: torch.device,
    conf_thr: float = 0.25,
    iou_thr: float = 0.50,
    max_batches: int | None = None,
    amp: bool = False,
) -> dict[str, Any]:
    """Compute pure-NumPy COCO/VOC mAP@0.5 across all 4 RDD2022 classes."""
    model.eval()
    num_classes = len(RDD2022_CLASSES)
    preds_by_cls: dict[int, list[tuple[float, int, np.ndarray]]] = {c: [] for c in range(num_classes)}
    gts_by_cls_img: dict[int, dict[int, list[np.ndarray]]] = {c: {} for c in range(num_classes)}
    total_gts = {c: 0 for c in range(num_classes)}

    img_counter = 0
    for b_idx, (pixel_values, targets) in enumerate(loader):
        if max_batches is not None and b_idx >= max_batches:
            break
        with torch.amp.autocast("cuda", enabled=(amp and device.type == "cuda")):
            outputs = model(pixel_values=pixel_values.to(device, non_blocking=True))
        logits_b = torch.sigmoid(outputs.logits).float().cpu().numpy()
        boxes_b = outputs.pred_boxes.float().cpu().numpy()

        for i in range(len(targets)):
            img_id = img_counter
            img_counter += 1
            gt_cls = targets[i]["class_labels"].numpy()
            gt_xyxy = _cxcywh_to_xyxy(targets[i]["boxes"].numpy())
            for gc, gb in zip(gt_cls.tolist(), gt_xyxy):
                gts_by_cls_img[gc].setdefault(img_id, []).append(gb)
                total_gts[gc] += 1

            probs = logits_b[i]
            bxs = _cxcywh_to_xyxy(boxes_b[i])
            cids = np.argmax(probs, axis=1)
            scores = probs[np.arange(len(cids)), cids]
            mask = scores >= conf_thr
            if not np.any(mask):
                continue
            for c in range(num_classes):
                cmask = mask & (cids == c)
                if not np.any(cmask):
                    continue
                cb = bxs[cmask]
                cs = scores[cmask]
                for k in _nms_xyxy(cb, cs, iou_thr=0.50):
                    preds_by_cls[c].append((float(cs[k]), img_id, cb[k]))

    per_class_ap: dict[str, float] = {}
    valid_aps: list[float] = []
    for c, name in enumerate(RDD2022_CLASSES):
        npos = total_gts[c]
        if npos == 0:
            per_class_ap[name] = 0.0
            continue
        det_list = sorted(preds_by_cls[c], key=lambda x: x[0], reverse=True)
        if not det_list:
            per_class_ap[name] = 0.0
            valid_aps.append(0.0)
            continue
        matched: dict[int, np.ndarray] = {
            img_id: np.zeros(len(arr), dtype=bool)
            for img_id, arr in gts_by_cls_img[c].items()
        }
        tp = np.zeros(len(det_list), dtype=np.float32)
        fp = np.zeros(len(det_list), dtype=np.float32)
        for d_idx, (_, img_id, pbox) in enumerate(det_list):
            gt_list = gts_by_cls_img[c].get(img_id)
            if not gt_list:
                fp[d_idx] = 1.0
                continue
            gt_arr = np.stack(gt_list, axis=0)
            ious = _iou_matrix(pbox[None, :], gt_arr)[0]
            best_gt = int(np.argmax(ious))
            if ious[best_gt] >= iou_thr and not matched[img_id][best_gt]:
                tp[d_idx] = 1.0
                matched[img_id][best_gt] = True
            else:
                fp[d_idx] = 1.0
        tp_cum = np.cumsum(tp)
        fp_cum = np.cumsum(fp)
        rec = tp_cum / float(npos)
        prec = tp_cum / np.maximum(1e-8, tp_cum + fp_cum)
        ap = _voc_ap(rec, prec)
        per_class_ap[name] = round(ap, 4)
        valid_aps.append(ap)

    map50 = float(np.mean(valid_aps)) if valid_aps else 0.0
    return {
        "map50": round(map50, 4),
        "per_class_ap50": per_class_ap,
        "gt_counts": {RDD2022_CLASSES[c]: total_gts[c] for c in range(num_classes)},
        "eval_images": img_counter,
    }


def build_rtdetr_model(
    pretrained_id: str,
    attn_implementation: str | None = None,
) -> RTDetrForObjectDetection:
    id2label = {idx: name for idx, name in enumerate(RDD2022_CLASSES)}
    label2id = {name: idx for idx, name in enumerate(RDD2022_CLASSES)}
    kwargs: dict[str, Any] = {
        "num_labels": len(RDD2022_CLASSES),
        "id2label": id2label,
        "label2id": label2id,
        "ignore_mismatched_sizes": True,
    }
    if attn_implementation is not None:
        kwargs["attn_implementation"] = attn_implementation
    try:
        return RTDetrForObjectDetection.from_pretrained(pretrained_id, **kwargs)
    except TypeError:
        kwargs.pop("attn_implementation", None)
        return RTDetrForObjectDetection.from_pretrained(pretrained_id, **kwargs)
    except Exception:
        cfg = RTDetrConfig(
            num_labels=len(RDD2022_CLASSES),
            id2label=id2label,
            label2id=label2id,
        )
        return RTDetrForObjectDetection(cfg)


def main() -> None:
    parser = argparse.ArgumentParser(description="Fine-tune RT-DETR on RDD2022 (+ optional Stage-2 datasets)")
    parser.add_argument("--data-dir", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--pretrained-id", type=str, default="PekingU/rtdetr_r18vd")
    parser.add_argument("--init-checkpoint", type=Path, default=None)
    parser.add_argument("--extra-pothole-dirs", nargs="*", type=Path, default=None)
    parser.add_argument("--extra-oversample", type=int, default=3)
    parser.add_argument("--rdd-replay-max", type=int, default=0)
    parser.add_argument("--strong-aug", action="store_true")
    parser.add_argument("--countries", nargs="*", default=None)
    parser.add_argument("--img-size", type=int, default=640)
    parser.add_argument("--epochs", type=int, default=20)
    parser.add_argument("--batch-size", type=int, default=8)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--num-workers", type=int, default=2)
    parser.add_argument("--max-train-samples", type=int, default=0)
    parser.add_argument("--val-max-batches", type=int, default=0)
    parser.add_argument("--amp", action="store_true")
    parser.add_argument("--checkpoint-copy-dir", type=Path, default=None)
    args = parser.parse_args()

    set_seed(args.seed)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    if args.checkpoint_copy_dir is not None:
        args.checkpoint_copy_dir.mkdir(parents=True, exist_ok=True)

    rdd_splits, audit = discover_rdd2022_samples(args.data_dir, countries=args.countries)
    extra_audits: list[dict[str, Any]] = []
    mixed_audit: dict[str, Any] | None = None

    if args.extra_pothole_dirs:
        extra_splits: list[dict[str, Any]] = []
        for edir in args.extra_pothole_dirs:
            esp, eaud = discover_extra_pothole_samples(edir)
            extra_splits.append(esp)
            extra_audits.append(eaud)
        mixed, mixed_audit = build_stage2_mixed_splits(
            rdd_splits=rdd_splits,
            extra_split_list=extra_splits,
            rdd_replay_max=args.rdd_replay_max,
            extra_oversample=args.extra_oversample,
            seed=args.seed,
        )
        train_samples = mixed["train"]
        val_rdd_samples = mixed["val_rdd"]
        val_extra_samples = mixed["val_extra"]
    else:
        train_samples = rdd_splits["train"]
        val_rdd_samples = rdd_splits["val"]
        val_extra_samples = []

    if args.max_train_samples > 0 and len(train_samples) > args.max_train_samples:
        train_samples = train_samples[: args.max_train_samples]

    train_ds = Rdd2022DetectionDataset(
        train_samples,
        img_size=args.img_size,
        augment=True,
        strong_aug=args.strong_aug,
    )
    val_rdd_ds = Rdd2022DetectionDataset(val_rdd_samples, img_size=args.img_size, augment=False)
    val_extra_ds = (
        Rdd2022DetectionDataset(val_extra_samples, img_size=args.img_size, augment=False)
        if val_extra_samples
        else None
    )

    persistent = args.num_workers > 0
    train_loader = DataLoader(
        train_ds,
        batch_size=args.batch_size,
        shuffle=True,
        num_workers=args.num_workers,
        collate_fn=collate_rtdetr,
        pin_memory=torch.cuda.is_available(),
        persistent_workers=persistent,
    )
    val_rdd_loader = DataLoader(
        val_rdd_ds,
        batch_size=args.batch_size,
        shuffle=False,
        num_workers=args.num_workers,
        collate_fn=collate_rtdetr,
        pin_memory=torch.cuda.is_available(),
        persistent_workers=persistent,
    )
    val_extra_loader = (
        DataLoader(
            val_extra_ds,
            batch_size=args.batch_size,
            shuffle=False,
            num_workers=args.num_workers,
            collate_fn=collate_rtdetr,
            pin_memory=torch.cuda.is_available(),
            persistent_workers=persistent,
        )
        if val_extra_ds is not None
        else None
    )

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = build_rtdetr_model(args.pretrained_id).to(device)
    if args.init_checkpoint is not None:
        init_ckpt = torch.load(args.init_checkpoint, map_location="cpu", weights_only=False)
        model.load_state_dict(init_ckpt["model_state"])
        model.to(device)

    backbone_params = []
    head_params = []
    for name, param in model.named_parameters():
        if not param.requires_grad:
            continue
        if "backbone" in name:
            backbone_params.append(param)
        else:
            head_params.append(param)

    optimizer = torch.optim.AdamW(
        [
            {"params": backbone_params, "lr": args.lr * 0.1},
            {"params": head_params, "lr": args.lr},
        ],
        weight_decay=1e-4,
    )
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs))
    scaler = torch.amp.GradScaler("cuda", enabled=(args.amp and device.type == "cuda"))

    best_score = -1.0
    history: list[dict[str, Any]] = []
    best_path = args.output_dir / "best.pt"
    last_path = args.output_dir / "last.pt"
    val_max_batches = args.val_max_batches if args.val_max_batches > 0 else None

    print(
        json.dumps(
            {
                "device": str(device),
                "pretrained_id": args.pretrained_id,
                "init_checkpoint": str(args.init_checkpoint) if args.init_checkpoint else None,
                "train_images": len(train_ds),
                "val_rdd_images": len(val_rdd_ds),
                "val_extra_images": len(val_extra_ds) if val_extra_ds is not None else 0,
                "strong_aug": args.strong_aug,
                "countries": args.countries or "ALL",
                "audit_split_counts": audit["split_counts"],
                "stage2_mixed": mixed_audit,
            },
            indent=2,
        )
    )

    for epoch in range(1, args.epochs + 1):
        t0 = time.time()
        model.train()
        running_loss = 0.0
        steps = 0

        for pixel_values, targets in tqdm(train_loader, desc=f"Epoch {epoch}/{args.epochs}", leave=False):
            pixel_values = pixel_values.to(device, non_blocking=True)
            gpu_targets = [
                {
                    "class_labels": t["class_labels"].to(device, non_blocking=True),
                    "boxes": t["boxes"].to(device, non_blocking=True),
                }
                for t in targets
            ]
            optimizer.zero_grad(set_to_none=True)
            with torch.amp.autocast("cuda", enabled=(args.amp and device.type == "cuda")):
                out = model(pixel_values=pixel_values, labels=gpu_targets)
                loss = out.loss
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=0.1)
            scaler.step(optimizer)
            scaler.update()

            running_loss += float(loss.detach().cpu().item())
            steps += 1

        scheduler.step()
        val_rdd = evaluate_map50(
            model,
            val_rdd_loader,
            device=device,
            conf_thr=0.25,
            max_batches=val_max_batches,
            amp=args.amp,
        )
        avg_loss = round(running_loss / max(1, steps), 4)

        if val_extra_loader is not None:
            val_extra = evaluate_map50(
                model,
                val_extra_loader,
                device=device,
                conf_thr=0.25,
                max_batches=val_max_batches,
                amp=args.amp,
            )
            closeup_ap50 = float(val_extra["per_class_ap50"].get("pothole", val_extra["map50"]))
            selection_score = round(0.5 * float(val_rdd["map50"]) + 0.5 * closeup_ap50, 4)
        else:
            val_extra = None
            closeup_ap50 = None
            selection_score = float(val_rdd["map50"])

        elapsed = round(time.time() - t0, 1)
        rec = {
            "epoch": epoch,
            "train_loss": avg_loss,
            "val_map50": val_rdd["map50"],
            "val_per_class_ap50": val_rdd["per_class_ap50"],
            "val_extra_pothole_ap50": round(closeup_ap50, 4) if closeup_ap50 is not None else None,
            "selection_score": selection_score,
            "elapsed_sec": elapsed,
        }
        history.append(rec)
        if closeup_ap50 is not None:
            print(
                f"Epoch {epoch:02d}/{args.epochs:02d} | loss={avg_loss:.4f} | "
                f"rdd_mAP50={val_rdd['map50']:.4f} | closeup_pothole_AP50={closeup_ap50:.4f} | "
                f"score={selection_score:.4f} | {elapsed}s"
            )
        else:
            print(
                f"Epoch {epoch:02d}/{args.epochs:02d} | loss={avg_loss:.4f} | "
                f"val_mAP50={val_rdd['map50']:.4f} | {elapsed}s"
            )

        ckpt = {
            "epoch": epoch,
            "pretrained_id": args.pretrained_id,
            "init_checkpoint": str(args.init_checkpoint) if args.init_checkpoint else None,
            "img_size": args.img_size,
            "countries": args.countries,
            "extra_sources": [a["source"] for a in extra_audits],
            "classes": RDD2022_CLASSES,
            "val_metrics": val_rdd,
            "val_extra_metrics": val_extra,
            "selection_score": selection_score,
            "model_state": model.state_dict(),
        }
        torch.save(ckpt, last_path)
        if selection_score >= best_score:
            best_score = selection_score
            torch.save(ckpt, best_path)
            if args.checkpoint_copy_dir is not None:
                shutil.copy2(best_path, args.checkpoint_copy_dir / "best.pt")

        (args.output_dir / "train_history.json").write_text(
            json.dumps(history, indent=2), encoding="utf-8"
        )
        if args.checkpoint_copy_dir is not None:
            shutil.copy2(
                args.output_dir / "train_history.json",
                args.checkpoint_copy_dir / "train_history.json",
            )


if __name__ == "__main__":
    main()
