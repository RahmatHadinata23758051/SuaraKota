interface StatusConfig {
  label: string;
  bgVar: string;
  fgVar: string;
  dotColor: string;
}

const STATUS_MAP: Record<string, StatusConfig> = {
  submitted: {
    label: "Diterima",
    bgVar: "var(--sk-status-submitted-bg)",
    fgVar: "var(--sk-status-submitted-fg)",
    dotColor: "#475569",
  },
  under_review: {
    label: "Ditinjau",
    bgVar: "var(--sk-status-review-bg)",
    fgVar: "var(--sk-status-review-fg)",
    dotColor: "#d97706",
  },
  verified: {
    label: "Terverifikasi",
    bgVar: "var(--sk-status-verified-bg)",
    fgVar: "var(--sk-status-verified-fg)",
    dotColor: "#0284c7",
  },
  in_progress: {
    label: "Ditangani",
    bgVar: "var(--sk-status-progress-bg)",
    fgVar: "var(--sk-status-progress-fg)",
    dotColor: "#4f46e5",
  },
  resolved: {
    label: "Selesai",
    bgVar: "var(--sk-status-resolved-bg)",
    fgVar: "var(--sk-status-resolved-fg)",
    dotColor: "#16a34a",
  },
  rejected: {
    label: "Ditolak",
    bgVar: "var(--sk-status-rejected-bg)",
    fgVar: "var(--sk-status-rejected-fg)",
    dotColor: "#dc2626",
  },
};

export function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_MAP[status] ?? {
    label: status,
    bgVar: "var(--sk-surface-muted)",
    fgVar: "var(--sk-ink)",
    dotColor: "#64748b",
  };

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/80 px-2.5 py-0.5 text-xs font-semibold"
      style={{ backgroundColor: cfg.bgVar, color: cfg.fgVar }}
    >
      <span
        aria-hidden="true"
        className="h-1.5 w-1.5 rounded-full"
        style={{ backgroundColor: cfg.dotColor }}
      />
      {cfg.label}
    </span>
  );
}
