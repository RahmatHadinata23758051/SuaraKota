"""Pure-NumPy post-processing, order-invariant detection parity, and mAP@0.5 helpers for RT-DETR."""

from __future__ import annotations

from typing import Any

import numpy as np


def cxcywh_to_xyxy(boxes: np.ndarray) -> np.ndarray:
    arr = np.asarray(boxes, dtype=np.float32)
    if arr.size == 0:
        return arr.reshape(0, 4)
    out = np.empty_like(arr, dtype=np.float32)
    out[:, 0] = arr[:, 0] - 0.5 * arr[:, 2]
    out[:, 1] = arr[:, 1] - 0.5 * arr[:, 3]
    out[:, 2] = arr[:, 0] + 0.5 * arr[:, 2]
    out[:, 3] = arr[:, 1] + 0.5 * arr[:, 3]
    return np.clip(out, 0.0, 1.0)


def iou_matrix(a: np.ndarray, b: np.ndarray) -> np.ndarray:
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


def nms_xyxy(boxes: np.ndarray, scores: np.ndarray, iou_thr: float = 0.50) -> list[int]:
    order = np.argsort(-scores)
    keep: list[int] = []
    while len(order) > 0:
        cur = int(order[0])
        keep.append(cur)
        if len(order) == 1:
            break
        ious = iou_matrix(boxes[cur : cur + 1], boxes[order[1:]])[0]
        order = order[1:][ious <= iou_thr]
    return keep


def voc_ap(rec: np.ndarray, prec: np.ndarray) -> float:
    mrec = np.concatenate(([0.0], rec, [1.0]))
    mpre = np.concatenate(([0.0], prec, [0.0]))
    for i in range(len(mpre) - 2, -1, -1):
        mpre[i] = max(mpre[i], mpre[i + 1])
    idx = np.where(mrec[1:] != mrec[:-1])[0]
    return float(np.sum((mrec[idx + 1] - mrec[idx]) * mpre[idx + 1]))


def decode_rtdetr_outputs(
    logits: np.ndarray,
    pred_boxes: np.ndarray,
    conf_thr: float = 0.35,
    iou_thr: float = 0.50,
) -> list[tuple[int, float, np.ndarray]]:
    """Decode `(Q, C)` logits & `(Q, 4)` cxcywh boxes into NMS-filtered `(cls_id, score, xyxy)`."""
    logits_arr = np.asarray(logits, dtype=np.float32)
    boxes_arr = cxcywh_to_xyxy(np.asarray(pred_boxes, dtype=np.float32))
    probs = 1.0 / (1.0 + np.exp(-np.clip(logits_arr, -40.0, 40.0)))
    cids = np.argmax(probs, axis=1)
    scores = probs[np.arange(len(cids)), cids]
    mask = scores >= conf_thr
    if not np.any(mask):
        return []

    num_classes = probs.shape[1]
    detections: list[tuple[int, float, np.ndarray]] = []
    for c in range(num_classes):
        cmask = mask & (cids == c)
        if not np.any(cmask):
            continue
        cb = boxes_arr[cmask]
        cs = scores[cmask]
        for k in nms_xyxy(cb, cs, iou_thr=iou_thr):
            detections.append((int(c), float(cs[k]), cb[k].astype(np.float32)))
    return detections


def compute_detection_parity(
    pt_pairs: list[tuple[np.ndarray, np.ndarray]],
    ort_pairs: list[tuple[np.ndarray, np.ndarray]],
    conf_thr: float = 0.35,
    iou_match_thr: float = 0.50,
) -> dict[str, Any]:
    """Compare PyTorch vs ONNX outputs via both raw tensor diff and order-invariant detection matching."""
    raw_max_logit_diff = 0.0
    raw_max_box_diff = 0.0
    pt_total = 0
    ort_total = 0
    matched = 0
    matched_ious: list[float] = []
    matched_score_diffs: list[float] = []

    for (pt_l, pt_b), (ort_l, ort_b) in zip(pt_pairs, ort_pairs):
        pt_l_arr = np.asarray(pt_l, dtype=np.float32)
        ort_l_arr = np.asarray(ort_l, dtype=np.float32)
        pt_b_arr = np.asarray(pt_b, dtype=np.float32)
        ort_b_arr = np.asarray(ort_b, dtype=np.float32)

        raw_max_logit_diff = max(raw_max_logit_diff, float(np.abs(pt_l_arr - ort_l_arr).max()))
        raw_max_box_diff = max(raw_max_box_diff, float(np.abs(pt_b_arr - ort_b_arr).max()))

        pt_dets = decode_rtdetr_outputs(pt_l_arr, pt_b_arr, conf_thr=conf_thr, iou_thr=0.50)
        ort_dets = decode_rtdetr_outputs(ort_l_arr, ort_b_arr, conf_thr=conf_thr, iou_thr=0.50)
        pt_total += len(pt_dets)
        ort_total += len(ort_dets)

        used_ort: set[int] = set()
        # Match highest-confidence PyTorch detections first to highest-IoU same-class ONNX detection
        for pt_cls, pt_score, pt_box in sorted(pt_dets, key=lambda d: -d[1]):
            best_idx = -1
            best_iou = -1.0
            for idx, (ort_cls, _, ort_box) in enumerate(ort_dets):
                if idx in used_ort or ort_cls != pt_cls:
                    continue
                iou = float(iou_matrix(pt_box[None, :], ort_box[None, :])[0, 0])
                if iou >= iou_match_thr and iou > best_iou:
                    best_iou = iou
                    best_idx = idx
            if best_idx >= 0:
                used_ort.add(best_idx)
                matched += 1
                matched_ious.append(best_iou)
                matched_score_diffs.append(abs(pt_score - ort_dets[best_idx][1]))

    if pt_total == 0 and ort_total == 0:
        detection_f1 = 1.0
        mean_matched_iou = 1.0
        min_matched_iou = 1.0
        max_matched_score_diff = 0.0
    else:
        denom = pt_total + ort_total
        detection_f1 = (2.0 * matched / float(denom)) if denom > 0 else 0.0
        mean_matched_iou = float(np.mean(matched_ious)) if matched_ious else 0.0
        min_matched_iou = float(np.min(matched_ious)) if matched_ious else 0.0
        max_matched_score_diff = float(np.max(matched_score_diffs)) if matched_score_diffs else 1.0

    return {
        "raw_max_logits_abs_diff": round(raw_max_logit_diff, 6),
        "raw_max_boxes_abs_diff": round(raw_max_box_diff, 6),
        "pt_total_detections": pt_total,
        "ort_total_detections": ort_total,
        "matched_detections": matched,
        "detection_f1": round(detection_f1, 6),
        "mean_matched_iou": round(mean_matched_iou, 6),
        "min_matched_iou": round(min_matched_iou, 6),
        "max_matched_score_diff": round(max_matched_score_diff, 6),
    }


def evaluate_map50_from_arrays(
    predictions_by_img: dict[int, list[tuple[int, float, np.ndarray]]],
    gts_by_img: dict[int, list[tuple[int, np.ndarray]]],
    num_classes: int = 4,
    iou_thr: float = 0.50,
) -> float:
    """Compute VOC mAP@0.5 across classes from decoded prediction & ground-truth boxes."""
    preds_by_cls: dict[int, list[tuple[float, int, np.ndarray]]] = {c: [] for c in range(num_classes)}
    gts_by_cls_img: dict[int, dict[int, list[np.ndarray]]] = {c: {} for c in range(num_classes)}
    total_gts = {c: 0 for c in range(num_classes)}

    for img_id, gt_items in gts_by_img.items():
        for gc, gb in gt_items:
            if 0 <= gc < num_classes:
                gts_by_cls_img[gc].setdefault(img_id, []).append(gb)
                total_gts[gc] += 1

    for img_id, pred_items in predictions_by_img.items():
        for pc, pscore, pbox in pred_items:
            if 0 <= pc < num_classes:
                preds_by_cls[pc].append((pscore, img_id, pbox))

    valid_aps: list[float] = []
    for c in range(num_classes):
        npos = total_gts[c]
        if npos == 0:
            continue
        det_list = sorted(preds_by_cls[c], key=lambda x: x[0], reverse=True)
        if not det_list:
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
            ious = iou_matrix(pbox[None, :], gt_arr)[0]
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
        valid_aps.append(voc_ap(rec, prec))

    return round(float(np.mean(valid_aps)) if valid_aps else 0.0, 4)
