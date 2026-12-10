import { useState } from "react";
import type {
  AnalyticsCategoryItem,
  AnalyticsOverview,
  AnalyticsTimeseriesPoint,
} from "../lib/types";

export function ResolutionRing({
  rate,
  resolvedCount,
  denominator,
}: {
  rate: number | null;
  resolvedCount: number;
  denominator: number;
}) {
  const pct = rate === null ? 0 : Math.max(0, Math.min(100, rate * 100));
  const r = 24;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - pct / 100);

  return (
    <div className="flex items-center gap-3">
      <svg
        width="60"
        height="60"
        viewBox="0 0 60 60"
        role="img"
        aria-label={
          rate === null
            ? "Tingkat penyelesaian belum tersedia karena denominator nol"
            : `Tingkat penyelesaian ${pct.toFixed(1)} persen`
        }
        className="shrink-0"
      >
        <circle cx="30" cy="30" r={r} fill="none" stroke="#e2e8f0" strokeWidth="6" />
        {rate !== null && (
          <circle
            cx="30"
            cy="30"
            r={r}
            fill="none"
            stroke="var(--sk-chart-emerald)"
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={circ}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 30 30)"
          />
        )}
        <text
          x="30"
          y="34"
          textAnchor="middle"
          fontSize="12"
          fontWeight="700"
          fill="#0f172a"
          className="tabular-nums"
        >
          {rate === null ? "N/A" : `${pct.toFixed(0)}%`}
        </text>
      </svg>
      <div className="min-w-0">
        <div className="text-sm font-bold tabular-nums text-[var(--sk-ink)]">
          {rate === null ? "Belum tersedia (denominator = 0)" : `${pct.toFixed(1)}%`}
        </div>
        <div className="text-xs text-[var(--sk-ink-muted)] tabular-nums">
          {resolvedCount} selesai / {denominator} non-rejected
        </div>
      </div>
    </div>
  );
}

export function StackedBar({
  segments,
  total,
  ariaLabel,
}: {
  segments: Array<{ label: string; value: number; color: string }>;
  total: number;
  ariaLabel: string;
}) {
  const safeTotal = total > 0 ? total : 1;
  return (
    <div
      role="img"
      aria-label={ariaLabel}
      className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-200"
    >
      {total > 0 &&
        segments.map((seg) => {
          if (seg.value <= 0) return null;
          const pct = (seg.value / safeTotal) * 100;
          return (
            <div
              key={seg.label}
              title={`${seg.label}: ${seg.value}`}
              style={{ width: `${pct}%`, backgroundColor: seg.color }}
            />
          );
        })}
    </div>
  );
}

export function DailyTrendChart({ series }: { series: AnalyticsTimeseriesPoint[] }) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const windowSeries = series.slice(-14);

  if (windowSeries.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-[var(--sk-border-strong)] bg-[var(--sk-surface-muted)] p-6 text-center text-xs text-[var(--sk-ink-muted)]">
        Belum ada titik deret waktu pada rentang tanggal yang dipilih.
      </div>
    );
  }

  const width = 680;
  const height = 220;
  const padL = 36;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxVal = Math.max(
    4,
    ...windowSeries.flatMap((d) => [
      d.reports_received,
      d.incidents_created,
      d.incidents_verified,
      d.incidents_resolved,
    ])
  );
  const yMax = Math.ceil(maxVal * 1.15);
  const yTicks = [0, Math.round(yMax / 2), yMax];

  const slotW = Math.min(96, plotW / windowSeries.length);
  const barW = Math.max(5, Math.min(14, (slotW - 8) / 3));

  const yPos = (val: number) => padT + plotH - (val / yMax) * plotH;
  const activePoint = hoveredIdx !== null ? windowSeries[hoveredIdx] : windowSeries[windowSeries.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--sk-ink)]">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--sk-chart-sky)]" aria-hidden="true" />
            Laporan Masuk
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--sk-ink)]">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--sk-chart-blue)]" aria-hidden="true" />
            Insiden Dibuat
          </span>
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--sk-ink)]">
            <span className="h-2.5 w-2.5 rounded-sm bg-[var(--sk-chart-emerald)]" aria-hidden="true" />
            Selesai
          </span>
        </div>
        {activePoint && (
          <div className="rounded-md border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] px-2.5 py-1 font-mono text-xs text-[var(--sk-ink)] tabular-nums">
            <strong>{activePoint.date}</strong> · Laporan: {activePoint.reports_received} · Insiden:{" "}
            {activePoint.incidents_created} · Verifikasi: {activePoint.incidents_verified} · Selesai:{" "}
            {activePoint.incidents_resolved}
          </div>
        )}
      </div>

      <p className="text-xs text-[var(--sk-ink-muted)]">Geser horizontal untuk melihat seluruh grafik. Data angka juga tersedia pada tabel di bawah.</p>
      <div className="sk-scroll-region w-full overflow-x-auto" role="region" aria-label="Grafik tren harian, dapat digeser horizontal" tabIndex={0}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Grafik batang tren harian laporan dan insiden"
          className="h-auto w-full min-w-[680px]"
        >
          {yTicks.map((tick) => {
            const y = yPos(tick);
            return (
              <g key={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={width - padR}
                  y2={y}
                  stroke="#e2e8f0"
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                />
                <text
                  x={padL - 6}
                  y={y + 4}
                  textAnchor="end"
                  fontSize="14"
                  fill="#64748b"
                  fontFamily="ui-monospace, monospace"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {windowSeries.map((pt, idx) => {
            const slotX = padL + idx * slotW;
            const centerX = slotX + slotW / 2;
            const groupW = barW * 3 + 4;
            const startX = centerX - groupW / 2;
            const isHovered = hoveredIdx === idx;
            const labelStep = windowSeries.length > 8 ? 2 : 1;
            const showDate = idx % labelStep === 0 || idx === windowSeries.length - 1;

            const hReports = plotH - (yPos(pt.reports_received) - padT);
            const hInc = plotH - (yPos(pt.incidents_created) - padT);
            const hRes = plotH - (yPos(pt.incidents_resolved) - padT);

            return (
              <g
                key={pt.date}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="cursor-pointer"
              >
                <rect
                  x={slotX + 1}
                  y={padT}
                  width={Math.max(10, slotW - 2)}
                  height={plotH}
                  fill={isHovered ? "rgb(37 99 235 / 0.08)" : "transparent"}
                  rx={4}
                />
                <rect
                  x={startX}
                  y={yPos(pt.reports_received)}
                  width={barW}
                  height={Math.max(0, hReports)}
                  fill="var(--sk-chart-sky)"
                  rx={2}
                />
                <rect
                  x={startX + barW + 2}
                  y={yPos(pt.incidents_created)}
                  width={barW}
                  height={Math.max(0, hInc)}
                  fill="var(--sk-chart-blue)"
                  rx={2}
                />
                <rect
                  x={startX + (barW + 2) * 2}
                  y={yPos(pt.incidents_resolved)}
                  width={barW}
                  height={Math.max(0, hRes)}
                  fill="var(--sk-chart-emerald)"
                  rx={2}
                />
                {showDate && (
                  <text
                    x={centerX}
                    y={height - 10}
                    textAnchor="middle"
                    fontSize="14"
                    fill="#475569"
                    fontFamily="ui-monospace, monospace"
                  >
                    {pt.date.slice(5)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export function CategoryComparisonBars({ categories }: { categories: AnalyticsCategoryItem[] }) {
  if (categories.length === 0) {
    return (
      <div className="text-xs text-[var(--sk-ink-muted)]">
        Belum ada data kategori pada kohort terpilih.
      </div>
    );
  }

  const maxCount = Math.max(
    1,
    ...categories.map((c) => Math.max(c.reports_received, c.incidents_created))
  );

  return (
    <div className="space-y-3" aria-label="Grafik perbandingan volume kategori">
      {categories.map((cat) => {
        const incPct = Math.min(100, (cat.incidents_created / maxCount) * 100);
        const repPct = Math.min(100, (cat.reports_received / maxCount) * 100);
        const resolvedPct =
          cat.resolution_rate === null ? null : Math.round(cat.resolution_rate * 1000) / 10;

        return (
          <div key={cat.category} className="space-y-1.5 rounded-md border border-[var(--sk-border)] bg-slate-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[var(--sk-ink)]">{cat.label}</span>
                {cat.ai_enabled && (
                  <span className="rounded bg-blue-100 px-1.5 py-0.5 text-xs font-semibold text-blue-900">
                    AI Aktif
                  </span>
                )}
              </div>
              <div className="font-mono text-xs text-[var(--sk-ink-muted)] tabular-nums">
                Selesai:{" "}
                <strong className="text-[var(--sk-ink)]">
                  {resolvedPct === null ? "N/A (denom=0)" : `${resolvedPct}%`}
                </strong>{" "}
                · Backlog: <strong>{cat.open_backlog}</strong>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 text-[var(--sk-ink-muted)]">Laporan ({cat.reports_received})</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-[var(--sk-chart-sky)]"
                    style={{ width: `${repPct}%` }}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0 text-[var(--sk-ink-muted)]">Insiden ({cat.incidents_created})</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-[var(--sk-chart-blue)]"
                    style={{ width: `${incPct}%` }}
                  />
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SlaComparisonBars({ overview }: { overview: AnalyticsOverview }) {
  const verifyMed = overview.time_to_verify.median_hours ?? 0;
  const verifyP90 = overview.time_to_verify.p90_hours ?? 0;
  const resolveMed = overview.time_to_resolve.median_hours ?? 0;
  const resolveP90 = overview.time_to_resolve.p90_hours ?? 0;
  const maxHours = Math.max(1, verifyMed, verifyP90, resolveMed, resolveP90);

  const rows = [
    {
      label: "Verifikasi Median",
      val: overview.time_to_verify.median_hours,
      color: "var(--sk-chart-blue)",
    },
    {
      label: "Verifikasi P90",
      val: overview.time_to_verify.p90_hours,
      color: "var(--sk-chart-indigo)",
    },
    {
      label: "Penyelesaian Median",
      val: overview.time_to_resolve.median_hours,
      color: "var(--sk-chart-emerald)",
    },
    {
      label: "Penyelesaian P90",
      val: overview.time_to_resolve.p90_hours,
      color: "var(--sk-chart-amber)",
    },
  ];

  return (
    <div className="space-y-2.5">
      {rows.map((r) => {
        const w = r.val === null ? 0 : Math.min(100, (r.val / maxHours) * 100);
        return (
          <div key={r.label} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[var(--sk-ink-muted)]">{r.label}</span>
              <strong className="font-mono tabular-nums text-[var(--sk-ink)]">
                {r.val === null ? "—" : `${r.val.toFixed(2)} jam`}
              </strong>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full" style={{ width: `${w}%`, backgroundColor: r.color }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
