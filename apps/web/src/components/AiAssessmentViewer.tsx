import { Eye, Layers, ScanSearch } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { OpsAssessment } from "../lib/types";
import { AuthenticatedMediaImage } from "./AuthenticatedMediaImage";

interface ClassPalette {
  stroke: string;
  fillRgba: [number, number, number, number];
  badgeBg: string;
  labelId: string;
}

const CLASS_STYLES: Record<string, ClassPalette> = {
  pothole: {
    stroke: "#dc2626",
    fillRgba: [220, 38, 38, 105],
    badgeBg: "#991b1b",
    labelId: "pothole (lubang jalan)",
  },
  rutting: {
    stroke: "#d97706",
    fillRgba: [217, 119, 6, 100],
    badgeBg: "#92400e",
    labelId: "rutting (alur ban)",
  },
  upheaval: {
    stroke: "#b45309",
    fillRgba: [180, 83, 9, 100],
    badgeBg: "#78350f",
    labelId: "upheaval (jembul)",
  },
  depression: {
    stroke: "#0284c7",
    fillRgba: [2, 132, 199, 100],
    badgeBg: "#075985",
    labelId: "depression (ambles)",
  },
  patching: {
    stroke: "#475569",
    fillRgba: [71, 85, 105, 95],
    badgeBg: "#334155",
    labelId: "patching (tambalan)",
  },
  waste_pile: {
    stroke: "#0f766e",
    fillRgba: [15, 118, 110, 105],
    badgeBg: "#115e59",
    labelId: "waste_pile (tumpukan sampah)",
  },
};

function getPalette(cls: string): ClassPalette {
  return (
    CLASS_STYLES[cls] ?? {
      stroke: "#0f4c5c",
      fillRgba: [15, 76, 92, 100],
      badgeBg: "#0f4c5c",
      labelId: cls,
    }
  );
}

export interface AiAssessmentViewerProps {
  assessment: OpsAssessment;
  media?: {
    id: string;
    width: number;
    height: number;
    kind: string;
  } | null;
}

export function AiAssessmentViewer({ assessment, media }: AiAssessmentViewerProps) {
  const objects = assessment.objects ?? [];
  const hasMasks = objects.some((o) => o.mask_rle?.counts && o.mask_rle?.size);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showMasks, setShowMasks] = useState(true);
  const [naturalDims, setNaturalDims] = useState<{ w: number; h: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const boxWidth = media?.width && media.width > 0 ? media.width : (naturalDims?.w ?? 512);
  const boxHeight = media?.height && media.height > 0 ? media.height : (naturalDims?.h ?? 512);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const firstSized = objects.find((o) => o.mask_rle?.size && o.mask_rle.size.length === 2);
    const maskH = firstSized?.mask_rle?.size?.[0] ?? 512;
    const maskW = firstSized?.mask_rle?.size?.[1] ?? 512;
    canvas.width = maskW;
    canvas.height = maskH;
    ctx.clearRect(0, 0, maskW, maskH);

    if (!showMasks || !hasMasks) return;

    const imgData = ctx.createImageData(maskW, maskH);
    const data = imgData.data;

    for (const obj of objects) {
      const rle = obj.mask_rle;
      if (!rle?.counts || !rle.size || rle.size[0] !== maskH || rle.size[1] !== maskW) continue;
      const [r, g, b, a] = getPalette(obj.class).fillRgba;
      let idx = 0;
      let val = 0;
      for (const runLen of rle.counts) {
        if (val === 1) {
          const end = Math.min(idx + runLen, maskW * maskH);
          for (let p = idx; p < end; p++) {
            const off = p * 4;
            data[off] = r;
            data[off + 1] = g;
            data[off + 2] = b;
            data[off + 3] = a;
          }
        }
        idx += runLen;
        val = val === 0 ? 1 : 0;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  }, [objects, showMasks, hasMasks]);

  if (!media) {
    return null;
  }

  const labelFontSize = Math.max(12, Math.round(boxWidth * 0.024));
  const strokeWidth = Math.max(2, Math.round(boxWidth * 0.0045));

  return (
    <div className="space-y-3 rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sk-ink)]">
          <ScanSearch className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
          Visualisasi Deteksi AI ({objects.length} objek)
        </span>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            aria-pressed={showBoxes}
            onClick={() => setShowBoxes((v) => !v)}
            className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
              showBoxes
                ? "border-[var(--sk-primary)] bg-[var(--sk-primary)] text-white"
                : "border-[var(--sk-border-strong)] bg-white text-[var(--sk-ink)]"
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Kotak Deteksi
          </button>
          {hasMasks && (
            <button
              type="button"
              aria-pressed={showMasks}
              onClick={() => setShowMasks((v) => !v)}
              className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                showMasks
                  ? "border-[var(--sk-primary)] bg-[var(--sk-primary)] text-white"
                  : "border-[var(--sk-border-strong)] bg-white text-[var(--sk-ink)]"
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              Mask Segmentasi
            </button>
          )}
        </div>
      </div>

      <div className="relative mx-auto w-full max-w-2xl overflow-hidden rounded-md border border-[var(--sk-border-strong)] bg-slate-900">
        <AuthenticatedMediaImage
          mediaId={media.id}
          alt={`Pratinjau foto ${media.kind} dengan overlay deteksi AI`}
          className="block h-auto w-full select-none"
          onImageLoad={({ naturalWidth, naturalHeight }) =>
            setNaturalDims({ w: naturalWidth, h: naturalHeight })
          }
        />

        {hasMasks && (
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 h-full w-full ${
              showMasks ? "opacity-100" : "opacity-0"
            }`}
          />
        )}

        {showBoxes && objects.length > 0 && (
          <svg
            aria-label="Overlay kotak deteksi AI"
            viewBox={`0 0 ${boxWidth} ${boxHeight}`}
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            {objects.map((obj, idx) => {
              const bbox = obj.bbox_xyxy;
              if (!bbox || bbox.length !== 4) return null;
              const [x1, y1, x2, y2] = bbox;
              const rectW = Math.max(1, x2 - x1);
              const rectH = Math.max(1, y2 - y1);
              const palette = getPalette(obj.class);
              const tagText = `${obj.class} ${Math.round(obj.confidence * 100)}%`;
              const tagWidth = Math.max(84, tagText.length * (labelFontSize * 0.6) + 12);
              const tagHeight = labelFontSize + 8;
              const tagY = y1 >= tagHeight + 2 ? y1 - tagHeight : y1;

              return (
                <g key={`${assessment.id}-bbox-${idx}`}>
                  <rect
                    x={x1}
                    y={y1}
                    width={rectW}
                    height={rectH}
                    fill="none"
                    stroke={palette.stroke}
                    strokeWidth={strokeWidth}
                    rx={3}
                  />
                  <rect
                    x={x1}
                    y={tagY}
                    width={tagWidth}
                    height={tagHeight}
                    fill={palette.badgeBg}
                    rx={3}
                  />
                  <text
                    x={x1 + 6}
                    y={tagY + labelFontSize + 1}
                    fill="#ffffff"
                    fontSize={labelFontSize}
                    fontWeight="600"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {tagText}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {objects.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {objects.map((obj, idx) => {
            const palette = getPalette(obj.class);
            return (
              <span
                key={`${assessment.id}-pill-${idx}`}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--sk-border)] bg-white px-2.5 py-1 text-xs font-mono text-[var(--sk-ink)]"
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-sm"
                  style={{ backgroundColor: palette.stroke }}
                />
                <span>{palette.labelId}</span>
                <strong>{Math.round(obj.confidence * 100)}%</strong>
                {obj.area_pixels !== undefined && (
                  <span className="text-[var(--sk-ink-muted)]">· {obj.area_pixels} px</span>
                )}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
