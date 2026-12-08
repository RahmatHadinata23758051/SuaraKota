"""Server-side EXIF-stripped annotated image rendering for AI detections and segmentation masks."""

from __future__ import annotations

import io
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

CLASS_PALETTE: dict[str, tuple[int, int, int]] = {
    # Road damage
    "pothole": (220, 38, 38),
    "alligator_crack": (217, 119, 6),
    "rutting": (217, 119, 6),
    "upheaval": (217, 119, 6),
    "depression": (37, 99, 235),
    "patching": (37, 99, 235),
    "longitudinal_crack": (37, 99, 235),
    "transverse_crack": (37, 99, 235),
    # Waste
    "bulky_waste": (220, 38, 38),
    "waste_pile": (234, 88, 12),
    "plastic": (37, 99, 235),
    "organic": (5, 150, 105),
    "mixed_litter": (124, 58, 237),
}

DEFAULT_COLOR = (29, 78, 216)


def decode_mask_rle(mask_rle: dict[str, Any] | None) -> np.ndarray | None:
    """Decode `coco_row_major_rle_v1` (`size: [h, w]`, `counts: list[int]`) to a 2D boolean mask."""
    if not isinstance(mask_rle, dict):
        return None
    if mask_rle.get("encoding") not in (None, "coco_row_major_rle_v1"):
        return None
    size = mask_rle.get("size")
    counts = mask_rle.get("counts")
    if (
        not isinstance(size, (list, tuple))
        or len(size) != 2
        or not isinstance(counts, (list, tuple))
    ):
        return None
    h, w = int(size[0]), int(size[1])
    if h <= 0 or w <= 0:
        return None

    total = h * w
    flat = np.zeros(total, dtype=bool)
    pos = 0
    val = False
    for run in counts:
        length = int(run)
        if length < 0:
            return None
        end = min(pos + length, total)
        if val and end > pos:
            flat[pos:end] = True
        pos = end
        val = not val
        if pos >= total:
            break
    return flat.reshape((h, w))


def _load_label_font(target_px: int) -> ImageFont.ImageFont | ImageFont.FreeTypeFont:
    try:
        return ImageFont.load_default(size=target_px)
    except TypeError:
        return ImageFont.load_default()


def render_annotated_image(
    raw_bytes: bytes,
    objects: list[dict[str, Any]],
    max_edge: int = 1600,
) -> tuple[bytes, int, int]:
    """Render masks, bounding boxes, and compact labels onto an EXIF-stripped RGB JPEG."""
    with Image.open(io.BytesIO(raw_bytes)) as src:
        base = ImageOps.exif_transpose(src).convert("RGBA")

    orig_w, orig_h = base.size
    longest = max(orig_w, orig_h)
    if max_edge > 0 and longest > max_edge:
        scale = float(max_edge) / float(longest)
        out_w = max(1, int(round(orig_w * scale)))
        out_h = max(1, int(round(orig_h * scale)))
        base = base.resize((out_w, out_h), Image.Resampling.BILINEAR)
    else:
        scale = 1.0
        out_w, out_h = orig_w, orig_h

    mask_layer = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
    stroke_w = max(2, min(out_w, out_h) // 220)
    font = _load_label_font(max(12, min(out_w, out_h) // 36))

    # 1. Composite semi-transparent segmentation masks first so boxes & labels stay sharp above.
    for obj in objects:
        cls_name = str(obj.get("class") or "obj")
        color = CLASS_PALETTE.get(cls_name, DEFAULT_COLOR)
        mask = decode_mask_rle(obj.get("mask_rle"))
        if mask is not None and bool(np.any(mask)):
            mask_u8 = mask.astype(np.uint8) * 85
            alpha_img = Image.fromarray(mask_u8, mode="L").resize(
                (out_w, out_h), Image.Resampling.NEAREST
            )
            fill_img = Image.new("RGBA", (out_w, out_h), (*color, 255))
            fill_img.putalpha(alpha_img)
            mask_layer = Image.alpha_composite(mask_layer, fill_img)

    canvas = Image.alpha_composite(base, mask_layer)
    draw = ImageDraw.Draw(canvas, "RGBA")

    # 2. Draw crisp bounding boxes and solid pill labels.
    for obj in objects:
        cls_name = str(obj.get("class") or "obj")
        color = CLASS_PALETTE.get(cls_name, DEFAULT_COLOR)
        conf_pct = int(round(float(obj.get("confidence") or 0.0) * 100))
        label = f"{cls_name} {conf_pct}%"

        bbox = obj.get("bbox_xyxy")
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        x1 = max(0, min(out_w - 1, int(round(float(bbox[0]) * scale))))
        y1 = max(0, min(out_h - 1, int(round(float(bbox[1]) * scale))))
        x2 = max(x1 + 1, min(out_w - 1, int(round(float(bbox[2]) * scale))))
        y2 = max(y1 + 1, min(out_h - 1, int(round(float(bbox[3]) * scale))))

        draw.rectangle([x1, y1, x2, y2], outline=(*color, 255), width=stroke_w)

        tb = draw.textbbox((0, 0), label, font=font)
        tw = max(1, tb[2] - tb[0])
        th = max(1, tb[3] - tb[1])
        pad_x, pad_y = 6, 3
        pill_w = tw + pad_x * 2
        pill_h = th + pad_y * 2

        lx = max(0, min(out_w - pill_w, x1))
        ly = y1 - pill_h - 2 if y1 >= pill_h + 2 else min(out_h - pill_h, y1 + stroke_w + 2)

        draw.rounded_rectangle(
            [lx, ly, lx + pill_w, ly + pill_h],
            radius=4,
            fill=(*color, 240),
        )
        draw.text((lx + pad_x, ly + pad_y - tb[1]), label, font=font, fill=(255, 255, 255, 255))

    # 3. Export EXIF-stripped JPEG derivative.
    out = io.BytesIO()
    canvas.convert("RGB").save(out, format="JPEG", quality=88, optimize=True)
    return out.getvalue(), out_w, out_h
