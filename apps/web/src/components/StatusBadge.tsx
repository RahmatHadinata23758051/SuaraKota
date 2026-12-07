interface StatusConfig {
  label: string;
  bgVar: string;
  fgVar: string;
}

const STATUS_MAP: Record<string, StatusConfig> = {
  submitted: {
    label: "Diterima",
    bgVar: "var(--sk-status-submitted-bg)",
    fgVar: "var(--sk-status-submitted-fg)",
  },
  under_review: {
    label: "Ditinjau",
    bgVar: "var(--sk-status-review-bg)",
    fgVar: "var(--sk-status-review-fg)",
  },
  verified: {
    label: "Terverifikasi",
    bgVar: "var(--sk-status-verified-bg)",
    fgVar: "var(--sk-status-verified-fg)",
  },
  in_progress: {
    label: "Ditangani",
    bgVar: "var(--sk-status-progress-bg)",
    fgVar: "var(--sk-status-progress-fg)",
  },
  resolved: {
    label: "Selesai",
    bgVar: "var(--sk-status-resolved-bg)",
    fgVar: "var(--sk-status-resolved-fg)",
  },
  rejected: {
    label: "Ditolak",
    bgVar: "var(--sk-status-rejected-bg)",
    fgVar: "var(--sk-status-rejected-fg)",
  },
};

export function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_MAP[status] ?? {
    label: status,
    bgVar: "var(--sk-surface-muted)",
    fgVar: "var(--sk-ink)",
  };

  return (
    <span
      className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold"
      style={{ backgroundColor: cfg.bgVar, color: cfg.fgVar }}
    >
      {cfg.label}
    </span>
  );
}
