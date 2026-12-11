import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  History,
  Image as ImageIcon,
  Layers,
  MapPin,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { AiAssessmentViewer } from "../components/AiAssessmentViewer";
import { AuthenticatedMediaImage } from "../components/AuthenticatedMediaImage";
import { StatusBadge } from "../components/StatusBadge";
import {
  claimIncident,
  decideReopenRequest,
  getActorContext,
  getOpsIncidentCandidates,
  getOpsIncidentDetail,
  moderateMedia,
  postIncidentUpdate,
  rejectIncident,
  releaseIncident,
  resolveIncident,
  reviewReport,
  revokePriorityOverride,
  setPriorityOverride,
  startIncident,
  uploadStagedMedia,
  verifyIncident,
} from "../lib/api";

export function OpsIncidentPage() {
  const { incidentId } = useParams({ strict: false }) as { incidentId: string };
  const queryClient = useQueryClient();

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const isOperator = Boolean(
    actorQuery.isSuccess && actorQuery.data.role === "operator" && actorQuery.data.mfa_verified_in_session
  );

  const detailQuery = useQuery({
    queryKey: ["ops-incident-detail", incidentId],
    queryFn: () => getOpsIncidentDetail(incidentId),
    enabled: Boolean(incidentId) && actorQuery.isSuccess,
    retry: false,
  });

  const candidatesQuery = useQuery({
    queryKey: ["ops-incident-candidates", incidentId],
    queryFn: () => getOpsIncidentCandidates(incidentId),
    enabled: Boolean(incidentId) && isOperator,
    retry: false,
  });

  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionOk, setActionOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [publicTitle, setPublicTitle] = useState("");
  const [publicSummary, setPublicSummary] = useState("");
  const [selectedApproveMediaIds, setSelectedApproveMediaIds] = useState<string[]>([]);
  const [rejectReason, setRejectReason] = useState("");
  const [publicWithdrawalReason, setPublicWithdrawalReason] = useState("");
  const [agencyText, setAgencyText] = useState("");
  const [startReason, setStartReason] = useState("");
  const [startSummary, setStartSummary] = useState("");
  const [updateVis, setUpdateVis] = useState<"internal" | "public">("internal");
  const [updateText, setUpdateText] = useState("");
  const [proofIds, setProofIds] = useState<string[]>([]);
  const [resolveSummary, setResolveSummary] = useState("");
  const [overrideScore, setOverrideScore] = useState("");
  const [overrideRisk, setOverrideRisk] = useState<"" | "low" | "moderate" | "high" | "critical">(
    ""
  );
  const [overrideCrit, setOverrideCrit] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [moderationReason, setModerationReason] = useState("");
  const [reopenDecisionReasons, setReopenDecisionReasons] = useState<Record<string, string>>({});

  async function runAction(label: string, fn: () => Promise<unknown>) {
    setActionErr(null);
    setActionOk(null);
    setBusy(true);
    try {
      await fn();
      setActionOk(label);
      await queryClient.invalidateQueries({ queryKey: ["ops-incident-detail", incidentId] });
      await queryClient.invalidateQueries({ queryKey: ["ops-incident-candidates", incidentId] });
      await queryClient.invalidateQueries({ queryKey: ["ops-queue"] });
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : "Operasi gagal.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadProof(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !detailQuery.data) return;
    await runAction("Foto bukti penyelesaian diunggah dan disetujui.", async () => {
      const staged = await uploadStagedMedia(file);
      await moderateMedia(staged.media_id, "approved", undefined, detailQuery.data.id);
      setProofIds((prev) => [...prev, staged.media_id]);
    });
  }

  if (actorQuery.isLoading || (actorQuery.isSuccess && detailQuery.isLoading)) {
    return (
      <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
        Memuat detail operasional insiden…
      </div>
    );
  }

  if (actorQuery.isError) {
    return (
      <div className="mx-auto max-w-lg space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-6 text-sm text-amber-950">
        <p>Masuk sebagai operator atau observer untuk melihat workspace operasional insiden.</p>
        <Link to="/masuk" search={{ returnTo: `/ops/insiden/${incidentId}` }} className="sk-btn-primary">
          Masuk ke Akun
        </Link>
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="space-y-3 rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-900">
        <p>Gagal memuat workspace insiden atau akses tidak diizinkan.</p>
        <Link to="/ops" className="sk-btn-secondary">
          Kembali ke Antrean
        </Link>
      </div>
    );
  }

  const inc = detailQuery.data;
  const isOwner = Boolean(isOperator && inc.active_assignment?.is_mine);
  const hasPendingReopen = inc.reopen_requests.some((rr) => rr.status === "pending");
  const canClaim = Boolean(
    isOperator &&
      !inc.active_assignment &&
      inc.status !== "rejected" &&
      (inc.status !== "resolved" || hasPendingReopen)
  );
  const approvedHandlingMedia = inc.media
    .filter(
      (m) =>
        m.kind === "handling_proof" &&
        m.incident_id === inc.id &&
        m.moderation_state === "approved"
    )
    .map((m) => m.id);
  const allProofIds = Array.from(new Set([...approvedHandlingMedia, ...proofIds]));
  const pendingReportMedia = inc.media.filter(
    (m) => m.kind === "report_photo" && m.moderation_state === "pending"
  );
  const approvedReportMediaCount = inc.media.filter(
    (m) => m.kind === "report_photo" && m.moderation_state === "approved"
  ).length;
  const nearbyCandidates = candidatesQuery.data ?? [];

  function toggleApproveMedia(mediaId: string) {
    setSelectedApproveMediaIds((prev) =>
      prev.includes(mediaId) ? prev.filter((id) => id !== mediaId) : [...prev, mediaId]
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/ops"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--sk-primary)] hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          Kembali ke Antrean Operasional
        </Link>
        {canClaim && (
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction("Insiden berhasil diambil.", () => claimIncident(inc.id, inc.revision))}
            className="sk-btn-primary text-xs"
          >
            Ambil Tugas Ini
          </button>
        )}
      </div>

      {actionErr && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3.5 text-sm text-red-900">
          {actionErr}
        </div>
      )}
      {actionOk && (
        <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3.5 text-sm text-emerald-900">
          {actionOk}
        </div>
      )}

      <section className="sk-page-header space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <span className="inline-block rounded bg-slate-100 px-2 py-0.5 text-xs font-mono font-medium text-slate-700">
              {inc.public_ref} · Siklus #{inc.cycle} · Revisi {inc.revision}
            </span>
            <h1 className="text-xl font-bold tracking-tight text-[var(--sk-ink)]">
              {inc.public_title ?? inc.category_label}
            </h1>
          </div>
          <StatusBadge status={inc.status} />
        </div>

        {!isOwner && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            Mode baca saja: hanya pemilik tugas aktif yang dapat melakukan mutasi status, moderasi,
            atau override prioritas.
          </div>
        )}

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Visibilitas Publik</dt>
            <dd className="mt-1 text-sm font-semibold">{inc.visibility}</dd>
          </div>
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Skor Sistem (AI)</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {inc.system_priority === null ? "Belum tersedia" : inc.system_priority.toFixed(1)}
            </dd>
          </div>
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Prioritas Efektif</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {inc.effective_priority === null ? "Belum tersedia" : inc.effective_priority.toFixed(1)}
              {inc.manual_override_active ? " (Manual)" : ""}
              {inc.critical_flag ? " · KRITIS" : ""}
            </dd>
          </div>
          <div className="sk-card-muted p-3">
            <dt className="text-xs text-[var(--sk-ink-muted)]">Penanggung Jawab</dt>
            <dd className="mt-1 font-mono text-xs break-all">
              {inc.active_assignment ? inc.active_assignment.operator_id : "Belum diambil"}
            </dd>
          </div>
        </dl>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section className="sk-card p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
                <Layers className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                Analisis AI (Indikatif / Advisory)
              </h2>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-[var(--sk-ink-muted)]">
                {(inc.assessments ?? []).length} hasil inferensi
              </span>
            </div>
            <p className="rounded-md border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-950">
              Hasil AI bersifat indikatif (advisory), bukan keputusan resmi atau pengukuran kedalaman/volume fisik.
              Keputusan verifikasi, penolakan, dan prioritas tetap berada di operator.
            </p>
            {(inc.assessments ?? []).length === 0 ? (
              <p className="text-xs text-[var(--sk-ink-muted)]">
                Belum ada hasil asesmen AI untuk insiden ini.
              </p>
            ) : (
              <ul className="space-y-4">
                {(inc.assessments ?? []).map((a) => {
                  const comp = a.features?.vsi_components;
                  const matchingMedia =
                    inc.media.find((m) => m.report_id === a.report_id) ?? inc.media[0] ?? null;
                  const vsiBadge =
                    a.visual_score === null
                      ? "Tidak dapat dinilai (tinjau manual)"
                      : `${a.visual_score.toFixed(1)} / 100 (${
                          a.visual_score < 40 ? "Rendah" : a.visual_score < 75 ? "Sedang" : "Tinggi"
                        })`;
                  return (
                    <li
                      key={a.id}
                      className="rounded-lg border border-[var(--sk-border)] bg-white p-4 text-xs space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[var(--sk-ink)]">
                          {a.model_version} · status: {a.status}
                        </span>
                        <span className="rounded-full bg-cyan-50 px-2.5 py-0.5 font-semibold text-[var(--sk-primary)] tabular-nums">
                          VSI: {vsiBadge}
                        </span>
                      </div>
                      <p className="text-sm text-[var(--sk-ink)]">{a.explanation}</p>

                      {matchingMedia && (
                        <AiAssessmentViewer assessment={a} media={matchingMedia} />
                      )}

                      {comp && (
                        <div className="flex flex-wrap gap-3 rounded-md bg-[var(--sk-surface-muted)] px-3 py-2 font-mono text-xs">
                          <span>A (luas ROI): {comp.A ?? "-"}</span>
                          <span>T (kelas): {comp.T ?? "-"}</span>
                          {comp.N !== undefined && <span>N (jumlah): {comp.N}</span>}
                          {comp.M !== undefined && <span>M (terbesar): {comp.M}</span>}
                          {comp.D !== undefined && <span>D (sebaran grid): {comp.D}</span>}
                        </div>
                      )}
                      {(a.objects ?? []).length > 0 && !matchingMedia && (
                        <div className="flex flex-wrap gap-1.5">
                          {(a.objects ?? []).map((obj, idx) => (
                            <span
                              key={`${a.id}-obj-${idx}`}
                              className="rounded border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] px-2 py-0.5 font-mono"
                            >
                              {obj.class} ({Math.round(obj.confidence * 100)}%)
                            </span>
                          ))}
                        </div>
                      )}
                      {(a.quality_flags ?? []).length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {(a.quality_flags ?? []).map((flag) => (
                            <span
                              key={`${a.id}-flag-${flag}`}
                              className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 font-mono text-amber-950"
                            >
                              {flag}
                            </span>
                          ))}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="sk-card p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
                <FileText className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                Laporan Warga & Media
              </h2>
              {isOwner && (
                <input
                  type="text"
                  aria-label="Alasan penolakan atau pencabutan (opsional)"
                  value={moderationReason}
                  onChange={(e) => setModerationReason(e.target.value)}
                  placeholder="Alasan tolak/cabut (opsional)"
                  className="sk-input max-w-xs text-xs"
                />
              )}
            </div>
            <ul className="space-y-2.5">
              {inc.reports.map((r) => (
                <li
                  key={r.id}
                  className="rounded-md border border-[var(--sk-border)] bg-white p-3.5 text-sm space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs text-[var(--sk-ink-muted)]">
                      {r.reference} · Siklus #{r.cycle} · Status review:{" "}
                      <strong className="text-[var(--sk-ink)]">{r.review_state}</strong>
                    </span>
                    {isOwner && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => runAction("Laporan diterima.", () => reviewReport(r.id, "accepted"))}
                          className="sk-btn-secondary min-h-[34px] text-xs"
                        >
                          Terima
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction("Laporan ditolak.", () =>
                              reviewReport(
                                r.id,
                                "rejected",
                                moderationReason.trim() || "Bukti laporan tidak memadai"
                              )
                            )
                          }
                          className="sk-btn-secondary min-h-[34px] text-xs text-red-900"
                        >
                          Tolak
                        </button>
                      </div>
                    )}
                  </div>
                  {r.description && <p className="text-sm text-[var(--sk-ink)]">{r.description}</p>}
                  {r.review_reason && (
                    <p className="text-xs text-[var(--sk-ink-muted)]">
                      Catatan review: {r.review_reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>

            <div className="space-y-3 border-t border-[var(--sk-border)] pt-4">
              <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--sk-ink)]">
                <ImageIcon className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                Moderasi Aset Media ({inc.media.length})
              </h3>
              {inc.media.map((m) => (
                <div
                  key={m.id}
                  className="rounded-md border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] p-3 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>
                      {m.kind} ({m.width}×{m.height}) · Moderasi:{" "}
                      <strong className="text-[var(--sk-ink)]">{m.moderation_state}</strong>
                    </span>
                    {isOwner && (
                      <div className="flex gap-3">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction("Media disetujui publik.", () => moderateMedia(m.id, "approved"))
                          }
                          className="font-semibold text-[var(--sk-primary)] underline cursor-pointer"
                        >
                          Setujui Publik
                        </button>
                        {m.moderation_state === "pending" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              runAction("Media ditolak.", () =>
                                moderateMedia(
                                  m.id,
                                  "rejected",
                                  moderationReason.trim() || "Media tidak layak publikasi"
                                )
                              )
                            }
                            className="font-semibold text-amber-900 underline cursor-pointer"
                          >
                            Tolak
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            runAction("Publikasi media dicabut.", () =>
                              moderateMedia(
                                m.id,
                                "revoked",
                                moderationReason.trim() || "Mengandung data pribadi"
                              )
                            )
                          }
                          className="font-semibold text-red-800 underline cursor-pointer"
                        >
                          Cabut
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="max-w-xs overflow-hidden rounded border border-[var(--sk-border)] bg-slate-900">
                    <AuthenticatedMediaImage
                      mediaId={m.id}
                      alt={`Foto ${m.kind} (${m.width}×${m.height})`}
                      className="h-36 w-full object-cover"
                    />
                  </div>
                </div>
              ))}
            </div>
          </section>

          {isOperator && (
            <section className="sk-card p-6 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
                  <MapPin className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                  Kandidat Insiden Terdekat (Internal &amp; Publik)
                </h2>
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-[var(--sk-ink-muted)]">
                  {nearbyCandidates.length} kandidat
                </span>
              </div>
              <p className="text-xs text-[var(--sk-ink-muted)]">
                Kedekatan koordinat tidak pernah menggabungkan insiden secara otomatis. Operator meninjau
                kandidat sebelum memverifikasi atau menolak laporan duplikat.
              </p>
              {candidatesQuery.isLoading ? (
                <p className="text-xs text-[var(--sk-ink-muted)]">Memeriksa kandidat terdekat…</p>
              ) : nearbyCandidates.length === 0 ? (
                <p className="text-xs text-[var(--sk-ink-muted)]">
                  Tidak ada insiden aktif kategori sama dalam radius pencarian internal (25 m).
                </p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {nearbyCandidates.map((cand) => (
                    <li
                      key={cand.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] px-3 py-2"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-[var(--sk-ink)]">
                            {cand.public_ref}
                          </span>
                          <span className="text-[var(--sk-ink-muted)]">
                            · ±{cand.distance_m.toFixed(1)} m · {cand.visibility}
                          </span>
                        </div>
                        <p className="text-[var(--sk-ink)]">
                          {cand.public_title ?? "Belum berjudul publik"}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusBadge status={cand.status} />
                        <Link
                          to="/ops/insiden/$incidentId"
                          params={{ incidentId: cand.id }}
                          className="font-semibold text-[var(--sk-primary)] underline"
                        >
                          Lihat
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section className="sk-card p-6 space-y-3">
            <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
              <History className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
              Jejak Audit Terbaru ({inc.audit_events.length})
            </h2>
            <ul className="space-y-1.5 text-xs font-mono text-[var(--sk-ink-muted)]">
              {inc.audit_events.slice(0, 15).map((ae) => (
                <li
                  key={ae.id}
                  className="rounded bg-[var(--sk-surface-muted)] px-2.5 py-1.5 break-all"
                >
                  {ae.occurred_at} · {ae.action} · {ae.actor_role} ({ae.actor_subject ?? "-"})
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="space-y-6 lg:col-span-5">
          {inc.priority_breakdown && (
            <section className="sk-card p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
                  <Scale className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                  Rincian Prioritas Independen ({inc.priority_breakdown.scoring_version})
                </h2>
              </div>
              <div className="rounded-md border border-[var(--sk-border)] bg-[var(--sk-surface-muted)] px-3 py-2 text-xs font-semibold text-[var(--sk-primary)] tabular-nums">
                {inc.priority_breakdown.incomplete
                  ? `Belum lengkap — triase manual (kurang: ${inc.priority_breakdown.missing_components.join(", ")})`
                  : `P: ${inc.priority_breakdown.priority?.toFixed(2)} (${inc.priority_breakdown.level})`}
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs font-mono tabular-nums">
                <div className="sk-card-muted p-3">
                  <span className="block text-[var(--sk-ink-muted)]">S (VSI Maks Siklus)</span>
                  <strong className="mt-1 block text-sm text-[var(--sk-ink)]">
                    {inc.priority_breakdown.s_visual === null
                      ? "Belum ada"
                      : inc.priority_breakdown.s_visual.toFixed(2)}
                  </strong>
                </div>
                <div className="sk-card-muted p-3">
                  <span className="block text-[var(--sk-ink-muted)]">
                    C ({inc.priority_breakdown.distinct_accepted_citizens} akun unik)
                  </span>
                  <strong className="mt-1 block text-sm text-[var(--sk-ink)]">
                    {inc.priority_breakdown.c_confirmation.toFixed(2)}
                  </strong>
                </div>
                <div className="sk-card-muted p-3">
                  <span className="block text-[var(--sk-ink-muted)]">
                    R (Risiko: {inc.priority_breakdown.risk_level ?? "belum diisi"})
                  </span>
                  <strong className="mt-1 block text-sm text-[var(--sk-ink)]">
                    {inc.priority_breakdown.r_risk === null
                      ? "Belum diisi"
                      : inc.priority_breakdown.r_risk.toFixed(0)}
                  </strong>
                </div>
                <div className="sk-card-muted p-3">
                  <span className="block text-[var(--sk-ink-muted)]">
                    W ({inc.priority_breakdown.elapsed_open_days.toFixed(1)} hari)
                  </span>
                  <strong className="mt-1 block text-sm text-[var(--sk-ink)]">
                    {inc.priority_breakdown.w_aging.toFixed(2)}
                  </strong>
                </div>
              </div>
            </section>
          )}

          {isOwner && (
            <section className="sk-card p-6 space-y-5">
              <h2 className="inline-flex items-center gap-2 text-base font-semibold text-[var(--sk-ink)]">
                <ClipboardCheck className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                Aksi Siklus Penanganan
              </h2>

              {inc.status === "under_review" && (
                <div className="space-y-4">
                  <form
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      void runAction("Insiden diverifikasi & dipublikasikan.", async () => {
                        await verifyIncident(inc.id, {
                          revision: inc.revision,
                          public_title: publicTitle.trim(),
                          public_summary: publicSummary.trim(),
                          approve_report_ids: inc.reports
                            .filter((r) => r.review_state === "pending")
                            .map((r) => r.id),
                          approve_media_ids: selectedApproveMediaIds,
                        });
                        setSelectedApproveMediaIds([]);
                      });
                    }}
                    className="space-y-2.5 rounded-md border border-[var(--sk-border)] p-4"
                  >
                    <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold">
                      <CheckCircle2 className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                      Verifikasi & Publikasikan
                    </h3>
                    <input
                      required
                      value={publicTitle}
                      onChange={(e) => setPublicTitle(e.target.value)}
                      placeholder="Judul publik aman (tanpa PII)"
                      className="sk-input text-sm"
                    />
                    <input
                      required
                      value={publicSummary}
                      onChange={(e) => setPublicSummary(e.target.value)}
                      placeholder="Ringkasan verifikasi untuk warga"
                      className="sk-input text-sm"
                    />
                    <div className="rounded bg-[var(--sk-surface-muted)] p-2.5 text-xs space-y-1.5">
                      <p className="font-medium text-[var(--sk-ink)]">
                        Foto publik terpilih saat verifikasi (sudah disetujui: {approvedReportMediaCount}, baru dipilih:{" "}
                        {selectedApproveMediaIds.length})
                      </p>
                      {pendingReportMedia.length > 0 && (
                        <ul className="space-y-1">
                          {pendingReportMedia.map((pm, idx) => (
                            <li key={pm.id}>
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={selectedApproveMediaIds.includes(pm.id)}
                                  onChange={() => toggleApproveMedia(pm.id)}
                                />
                                <span>
                                  Setujui Foto Laporan #{idx + 1} ({pm.width}×{pm.height}) untuk publik
                                </span>
                              </label>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <button type="submit" disabled={busy} className="sk-btn-primary w-full text-xs">
                      Verifikasi & Publikasikan
                    </button>
                  </form>

                  <form
                    onSubmit={(e: FormEvent) => {
                      e.preventDefault();
                      void runAction("Insiden ditolak.", () =>
                        rejectIncident(inc.id, {
                          revision: inc.revision,
                          reason: rejectReason.trim(),
                          public_withdrawal_reason: publicWithdrawalReason.trim() || undefined,
                        })
                      );
                    }}
                    className="space-y-2.5 rounded-md border border-[var(--sk-border)] p-4"
                  >
                    <h3 className="text-sm font-semibold">Tolak Insiden</h3>
                    <input
                      required
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Alasan penolakan wajib"
                      className="sk-input text-sm"
                    />
                    {inc.visibility === "published" && (
                      <input
                        value={publicWithdrawalReason}
                        onChange={(e) => setPublicWithdrawalReason(e.target.value)}
                        placeholder="Ringkasan pencabutan publik (aman tanpa PII)"
                        className="sk-input text-sm"
                      />
                    )}
                    <button type="submit" disabled={busy} className="sk-btn-secondary w-full text-xs text-red-900">
                      Tolak Insiden
                    </button>
                  </form>
                </div>
              )}

              {inc.status === "verified" && (
                <form
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void runAction("Penanganan insiden dimulai.", () =>
                      startIncident(inc.id, {
                        revision: inc.revision,
                        agency_text: agencyText.trim() || undefined,
                        reason: startReason.trim() || undefined,
                        public_summary: startSummary.trim() || undefined,
                      })
                    );
                  }}
                  className="space-y-2.5 rounded-md border border-[var(--sk-border)] p-4"
                >
                  <h3 className="text-sm font-semibold">Mulai Penanganan (verified → in_progress)</h3>
                  <input
                    value={agencyText}
                    onChange={(e) => setAgencyText(e.target.value)}
                    placeholder="Keterangan dinas/unit pelaksana (atau isi alasan di bawah)"
                    className="sk-input text-sm"
                  />
                  <input
                    value={startReason}
                    onChange={(e) => setStartReason(e.target.value)}
                    placeholder="Alasan / keterangan penugasan (jika dinas belum tersedia)"
                    className="sk-input text-sm"
                  />
                  <input
                    value={startSummary}
                    onChange={(e) => setStartSummary(e.target.value)}
                    placeholder="Ringkasan publik opsional"
                    className="sk-input text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busy || (!agencyText.trim() && !startReason.trim())}
                    className="sk-btn-primary w-full text-xs"
                  >
                    Mulai Penanganan
                  </button>
                </form>
              )}

              {inc.status === "in_progress" && (
                <form
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    void runAction("Insiden diselesaikan.", () =>
                      resolveIncident(inc.id, {
                        revision: inc.revision,
                        proof_media_ids: allProofIds,
                        public_summary: resolveSummary.trim(),
                      })
                    );
                  }}
                  className="space-y-3 rounded-md border border-[var(--sk-border)] p-4"
                >
                  <h3 className="text-sm font-semibold">Selesaikan Insiden (Wajib Bukti Disetujui)</h3>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleUploadProof}
                    disabled={busy}
                    className="block w-full text-xs"
                  />
                  <p className="text-xs text-[var(--sk-ink-muted)]">
                    Foto bukti penyelesaian disetujui: {allProofIds.length} aset
                  </p>
                  <input
                    required
                    value={resolveSummary}
                    onChange={(e) => setResolveSummary(e.target.value)}
                    placeholder="Ringkasan penyelesaian untuk publik"
                    className="sk-input text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busy || allProofIds.length === 0}
                    className="sk-btn-primary w-full text-xs"
                  >
                    Tandai Selesai
                  </button>
                </form>
              )}

              {inc.reopen_requests.some((rr) => rr.status === "pending") && (
                <div className="space-y-3 rounded-md border border-amber-300 bg-amber-50 p-4">
                  <h3 className="text-sm font-semibold">Tinjau Permintaan Reopen</h3>
                  {inc.reopen_requests
                    .filter((rr) => rr.status === "pending")
                    .map((rr) => {
                      const rrReason = reopenDecisionReasons[rr.id] ?? "";
                      const rrPhotos = inc.media.filter((m) => m.reopen_request_id === rr.id);
                      return (
                        <div key={rr.id} className="space-y-2 text-sm">
                          <p>Alasan warga: {rr.reason}</p>
                          {rrPhotos.length > 0 && (
                            <div className="grid grid-cols-2 gap-2">
                              {rrPhotos.map((pm) => (
                                <div
                                  key={pm.id}
                                  className="overflow-hidden rounded border border-[var(--sk-border)] bg-slate-900"
                                >
                                  <AuthenticatedMediaImage
                                    mediaId={pm.id}
                                    alt={`Foto bukti reopen (${pm.width}×${pm.height})`}
                                    className="h-24 w-full object-cover"
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                          <input
                            value={rrReason}
                            onChange={(e) =>
                              setReopenDecisionReasons((prev) => ({
                                ...prev,
                                [rr.id]: e.target.value,
                              }))
                            }
                            placeholder="Alasan keputusan reopen"
                            className="sk-input bg-white text-sm"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy || !rrReason.trim()}
                              onClick={() =>
                                runAction("Reopen disetujui; siklus baru dibuka.", () =>
                                  decideReopenRequest(rr.id, {
                                    revision: inc.revision,
                                    decision: "approved",
                                    reason: rrReason.trim(),
                                  })
                                )
                              }
                              className="sk-btn-primary text-xs"
                            >
                              Setujui Reopen
                            </button>
                            <button
                              type="button"
                              disabled={busy || !rrReason.trim()}
                              onClick={() =>
                                runAction("Permintaan reopen ditolak.", () =>
                                  decideReopenRequest(rr.id, {
                                    revision: inc.revision,
                                    decision: "rejected",
                                    reason: rrReason.trim(),
                                  })
                                )
                              }
                              className="sk-btn-secondary text-xs text-red-900"
                            >
                              Tolak Reopen
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void runAction("Catatan pembaruan tersimpan.", () =>
                    postIncidentUpdate(inc.id, {
                      revision: inc.revision,
                      visibility: updateVis,
                      summary: updateText.trim(),
                    })
                  );
                }}
                className="space-y-2.5 rounded-md border border-[var(--sk-border)] p-4"
              >
                <h3 className="text-sm font-semibold">Kirim Pembaruan / Catatan Internal</h3>
                <select
                  value={updateVis}
                  onChange={(e) => setUpdateVis(e.target.value as "internal" | "public")}
                  className="sk-input text-sm"
                >
                  <option value="internal">Catatan Internal Saja</option>
                  <option value="public">Ringkasan Publik (Jika Sudah Tayang)</option>
                </select>
                <input
                  required
                  value={updateText}
                  onChange={(e) => setUpdateText(e.target.value)}
                  placeholder="Isi catatan atau pembaruan"
                  className="sk-input text-sm"
                />
                <button type="submit" disabled={busy} className="sk-btn-secondary text-xs">
                  Simpan Pembaruan
                </button>
              </form>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void runAction("Prioritas dan rubrik risiko tersimpan.", () =>
                    setPriorityOverride(inc.id, {
                      revision: inc.revision,
                      score: overrideScore.trim() ? Number(overrideScore) : null,
                      risk: overrideRisk || null,
                      critical_flag: overrideCrit,
                      reason: overrideReason.trim(),
                    })
                  );
                }}
                className="space-y-2.5 rounded-md border border-[var(--sk-border)] p-4"
              >
                <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold">
                  <ShieldCheck className="h-4 w-4 text-[var(--sk-primary)]" aria-hidden="true" />
                  Rubrik Risiko & Override Prioritas
                </h3>
                <select
                  aria-label="Rubrik Risiko Lapangan"
                  value={overrideRisk}
                  onChange={(e) =>
                    setOverrideRisk(
                      e.target.value as "" | "low" | "moderate" | "high" | "critical"
                    )
                  }
                  className="sk-input text-sm"
                >
                  <option value="">-- Risiko Lapangan (R) opsional --</option>
                  <option value="low">Low (R=25)</option>
                  <option value="moderate">Moderate (R=60)</option>
                  <option value="high">High (R=85)</option>
                  <option value="critical">Critical (R=100)</option>
                </select>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="any"
                    value={overrideScore}
                    onChange={(e) => setOverrideScore(e.target.value)}
                    placeholder="Skor override (kosong = hitung S/C/R/W)"
                    className="sk-input text-sm"
                  />
                  <label className="flex shrink-0 items-center gap-1.5 text-xs font-medium">
                    <input
                      type="checkbox"
                      checked={overrideCrit}
                      onChange={(e) => setOverrideCrit(e.target.checked)}
                    />
                    Kritis
                  </label>
                </div>
                <input
                  required
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  placeholder="Alasan override wajib"
                  className="sk-input text-sm"
                />
                <div className="flex flex-wrap gap-2">
                  <button type="submit" disabled={busy} className="sk-btn-secondary text-xs">
                    Terapkan Override
                  </button>
                  {inc.manual_override_active && (
                    <button
                      type="button"
                      disabled={busy || !overrideReason.trim()}
                      onClick={() =>
                        runAction("Override dicabut.", () =>
                          revokePriorityOverride(inc.id, inc.revision, overrideReason.trim())
                        )
                      }
                      className="sk-btn-secondary text-xs"
                    >
                      Cabut Override
                    </button>
                  )}
                </div>
              </form>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void runAction("Tugas dilepas ke antrean.", () =>
                    releaseIncident(inc.id, inc.revision, releaseReason.trim())
                  );
                }}
                className="flex flex-wrap items-center gap-2 border-t border-[var(--sk-border)] pt-4"
              >
                <input
                  required
                  value={releaseReason}
                  onChange={(e) => setReleaseReason(e.target.value)}
                  placeholder="Alasan melepas tugas ke antrean"
                  className="sk-input text-sm"
                />
                <button type="submit" disabled={busy} className="sk-btn-secondary text-xs">
                  Lepas Tugas (Release)
                </button>
              </form>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
