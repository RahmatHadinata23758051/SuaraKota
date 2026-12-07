import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState, type ChangeEvent, type FormEvent } from "react";
import { StatusBadge } from "../components/StatusBadge";
import {
  claimIncident,
  decideReopenRequest,
  getActorContext,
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

  const detailQuery = useQuery({
    queryKey: ["ops-incident-detail", incidentId],
    queryFn: () => getOpsIncidentDetail(incidentId),
    enabled: Boolean(incidentId) && actorQuery.isSuccess,
    retry: false,
  });

  const [actionErr, setActionErr] = useState<string | null>(null);
  const [actionOk, setActionOk] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [publicTitle, setPublicTitle] = useState("");
  const [publicSummary, setPublicSummary] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [agencyText, setAgencyText] = useState("");
  const [startSummary, setStartSummary] = useState("");
  const [updateVis, setUpdateVis] = useState<"internal" | "public">("internal");
  const [updateText, setUpdateText] = useState("");
  const [proofIds, setProofIds] = useState<string[]>([]);
  const [resolveSummary, setResolveSummary] = useState("");
  const [overrideScore, setOverrideScore] = useState("80");
  const [overrideRisk, setOverrideRisk] = useState<"" | "low" | "moderate" | "high" | "critical">(
    ""
  );
  const [overrideCrit, setOverrideCrit] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [releaseReason, setReleaseReason] = useState("");
  const [reopenDecisionReason, setReopenDecisionReason] = useState("");

  async function runAction(label: string, fn: () => Promise<unknown>) {
    setActionErr(null);
    setActionOk(null);
    setBusy(true);
    try {
      await fn();
      setActionOk(label);
      await queryClient.invalidateQueries({ queryKey: ["ops-incident-detail", incidentId] });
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

  if (detailQuery.isLoading) {
    return (
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
        Memuat detail operasional insiden…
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
  const isOperator = actorQuery.data?.role === "operator" && actorQuery.data.mfa_verified_in_session;
  const isOwner = Boolean(isOperator && inc.active_assignment?.is_mine);
  const approvedHandlingMedia = inc.media
    .filter((m) => m.incident_id === inc.id && m.moderation_state === "approved")
    .map((m) => m.id);
  const allProofIds = Array.from(new Set([...approvedHandlingMedia, ...proofIds]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to="/ops" className="text-sm font-medium text-[var(--sk-primary)] underline">
          ← Kembali ke Antrean Operasional
        </Link>
        {isOperator && !inc.active_assignment && inc.status !== "rejected" && (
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
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {actionErr}
        </div>
      )}
      {actionOk && (
        <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm text-green-900">
          {actionOk}
        </div>
      )}

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <span className="text-xs font-mono text-[var(--sk-ink-muted)]">
              {inc.public_ref} · Siklus #{inc.cycle} · Revisi {inc.revision}
            </span>
            <h1 className="text-xl font-bold">{inc.public_title ?? inc.category_label}</h1>
          </div>
          <StatusBadge status={inc.status} />
        </div>

        {!isOwner && (
          <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            Mode baca saja: hanya pemilik tugas aktif yang dapat melakukan mutasi status, moderasi,
            atau override prioritas.
          </div>
        )}

        <dl className="grid grid-cols-1 gap-3 rounded bg-[var(--sk-surface-muted)] p-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Visibilitas Publik</dt>
            <dd className="font-semibold">{inc.visibility}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Skor Sistem (AI)</dt>
            <dd className="font-semibold">
              {inc.system_priority === null ? "Belum tersedia" : inc.system_priority.toFixed(1)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Prioritas Efektif</dt>
            <dd className="font-semibold">
              {inc.effective_priority === null ? "Belum tersedia" : inc.effective_priority.toFixed(1)}
              {inc.manual_override_active ? " (Manual)" : ""}
              {inc.critical_flag ? " · KRITIS" : ""}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--sk-ink-muted)]">Penanggung Jawab</dt>
            <dd className="font-mono text-xs">
              {inc.active_assignment ? inc.active_assignment.operator_id : "Belum diambil"}
            </dd>
          </div>
        </dl>
      </section>

      {inc.priority_breakdown && (
        <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold">
              Rincian Prioritas Independen ({inc.priority_breakdown.scoring_version})
            </h2>
            <span className="text-xs font-semibold text-[var(--sk-primary)]">
              {inc.priority_breakdown.incomplete
                ? `Belum lengkap — triase manual (kurang: ${inc.priority_breakdown.missing_components.join(", ")})`
                : `P: ${inc.priority_breakdown.priority?.toFixed(2)} (${inc.priority_breakdown.level})`}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3 rounded bg-[var(--sk-surface-muted)] p-3 text-xs sm:grid-cols-4 font-mono">
            <div>
              <span className="block text-[var(--sk-ink-muted)]">S (VSI Maks Siklus)</span>
              <strong>
                {inc.priority_breakdown.s_visual === null
                  ? "Belum ada"
                  : inc.priority_breakdown.s_visual.toFixed(2)}
              </strong>
            </div>
            <div>
              <span className="block text-[var(--sk-ink-muted)]">
                C ({inc.priority_breakdown.distinct_accepted_citizens} akun unik)
              </span>
              <strong>{inc.priority_breakdown.c_confirmation.toFixed(2)}</strong>
            </div>
            <div>
              <span className="block text-[var(--sk-ink-muted)]">
                R (Risiko: {inc.priority_breakdown.risk_level ?? "belum diisi"})
              </span>
              <strong>
                {inc.priority_breakdown.r_risk === null
                  ? "Belum diisi"
                  : inc.priority_breakdown.r_risk.toFixed(0)}
              </strong>
            </div>
            <div>
              <span className="block text-[var(--sk-ink-muted)]">
                W ({inc.priority_breakdown.elapsed_open_days.toFixed(1)} hari)
              </span>
              <strong>{inc.priority_breakdown.w_aging.toFixed(2)}</strong>
            </div>
          </div>
        </section>
      )}

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Analisis AI (Indikatif / Advisory)</h2>
          <span className="text-xs text-[var(--sk-ink-muted)]">
            {(inc.assessments ?? []).length} hasil inferensi
          </span>
        </div>
        <p className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950">
          Hasil AI bersifat indikatif (advisory), bukan keputusan resmi atau pengukuran kedalaman/volume fisik.
          Keputusan verifikasi, penolakan, dan prioritas tetap berada di operator.
        </p>
        {(inc.assessments ?? []).length === 0 ? (
          <p className="text-xs text-[var(--sk-ink-muted)]">
            Belum ada hasil asesmen AI untuk insiden ini.
          </p>
        ) : (
          <ul className="space-y-3">
            {(inc.assessments ?? []).map((a) => {
              const comp = a.features?.vsi_components;
              const vsiBadge =
                a.visual_score === null
                  ? "Tidak dapat dinilai (tinjau manual)"
                  : `${a.visual_score.toFixed(1)} / 100 (${
                      a.visual_score < 40 ? "Rendah" : a.visual_score < 75 ? "Sedang" : "Tinggi"
                    })`;
              return (
                <li
                  key={a.id}
                  className="rounded border border-[var(--sk-border)] p-3 text-xs space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-semibold">
                      {a.model_version} · status: {a.status}
                    </span>
                    <span className="font-semibold text-[var(--sk-primary)]">
                      VSI: {vsiBadge}
                    </span>
                  </div>
                  <p className="text-[var(--sk-ink)]">{a.explanation}</p>
                  {comp && (
                    <div className="flex flex-wrap gap-3 rounded bg-[var(--sk-surface-muted)] px-2.5 py-1.5 font-mono">
                      <span>A (luas ROI): {comp.A ?? "-"}</span>
                      <span>T (kelas): {comp.T ?? "-"}</span>
                      {comp.N !== undefined && <span>N (jumlah): {comp.N}</span>}
                      {comp.M !== undefined && <span>M (terbesar): {comp.M}</span>}
                      {comp.D !== undefined && <span>D (sebaran grid): {comp.D}</span>}
                    </div>
                  )}
                  {(a.objects ?? []).length > 0 && (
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

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <h2 className="text-base font-semibold">Laporan Warga & Media</h2>
        <ul className="space-y-2">
          {inc.reports.map((r) => (
            <li key={r.id} className="rounded border border-[var(--sk-border)] p-3 text-sm space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs">
                  {r.reference} · Siklus #{r.cycle} · Status review: <strong>{r.review_state}</strong>
                </span>
                {isOwner && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => runAction("Laporan diterima.", () => reviewReport(r.id, "accepted"))}
                      className="sk-btn-secondary text-xs"
                    >
                      Terima
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        runAction("Laporan ditolak.", () =>
                          reviewReport(r.id, "rejected", "Bukti laporan tidak memadai")
                        )
                      }
                      className="sk-btn-secondary text-xs text-red-900"
                    >
                      Tolak
                    </button>
                  </div>
                )}
              </div>
              {r.description && <p className="text-xs text-[var(--sk-ink)]">{r.description}</p>}
            </li>
          ))}
        </ul>

        <div className="space-y-2 pt-2">
          <h3 className="text-sm font-semibold">Moderasi Aset Media ({inc.media.length})</h3>
          {inc.media.map((m) => (
            <div
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-[var(--sk-border)] px-3 py-2 text-xs"
            >
              <span>
                {m.kind} ({m.width}×{m.height}) · Moderasi: <strong>{m.moderation_state}</strong>
              </span>
              {isOwner && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => runAction("Media disetujui publik.", () => moderateMedia(m.id, "approved"))}
                    className="underline font-semibold text-[var(--sk-primary)]"
                  >
                    Setujui Publik
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      runAction("Publikasi media dicabut.", () =>
                        moderateMedia(m.id, "revoked", "Mengandung data pribadi")
                      )
                    }
                    className="underline font-semibold text-red-800"
                  >
                    Cabut
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>

      {isOwner && (
        <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-5">
          <h2 className="text-base font-semibold">Aksi Siklus Penanganan</h2>

          {inc.status === "under_review" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void runAction("Insiden diverifikasi & dipublikasikan.", () =>
                    verifyIncident(inc.id, {
                      revision: inc.revision,
                      public_title: publicTitle.trim(),
                      public_summary: publicSummary.trim(),
                      approve_report_ids: inc.reports
                        .filter((r) => r.review_state === "pending")
                        .map((r) => r.id),
                      approve_media_ids: [],
                    })
                  );
                }}
                className="space-y-2 rounded border border-[var(--sk-border)] p-4"
              >
                <h3 className="text-sm font-semibold">Verifikasi & Publikasikan</h3>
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
                <button type="submit" disabled={busy} className="sk-btn-primary text-xs">
                  Verifikasi & Publikasikan
                </button>
              </form>

              <form
                onSubmit={(e: FormEvent) => {
                  e.preventDefault();
                  void runAction("Insiden ditolak.", () =>
                    rejectIncident(inc.id, { revision: inc.revision, reason: rejectReason.trim() })
                  );
                }}
                className="space-y-2 rounded border border-[var(--sk-border)] p-4"
              >
                <h3 className="text-sm font-semibold">Tolak Insiden</h3>
                <input
                  required
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Alasan penolakan wajib"
                  className="sk-input text-sm"
                />
                <button type="submit" disabled={busy} className="sk-btn-secondary text-xs text-red-900">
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
                    public_summary: startSummary.trim() || undefined,
                  })
                );
              }}
              className="space-y-2 rounded border border-[var(--sk-border)] p-4"
            >
              <h3 className="text-sm font-semibold">Mulai Penanganan (verified → in_progress)</h3>
              <input
                required
                value={agencyText}
                onChange={(e) => setAgencyText(e.target.value)}
                placeholder="Keterangan dinas/unit pelaksana"
                className="sk-input text-sm"
              />
              <input
                value={startSummary}
                onChange={(e) => setStartSummary(e.target.value)}
                placeholder="Ringkasan publik opsional"
                className="sk-input text-sm"
              />
              <button type="submit" disabled={busy} className="sk-btn-primary text-xs">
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
              className="space-y-3 rounded border border-[var(--sk-border)] p-4"
            >
              <h3 className="text-sm font-semibold">Selesaikan Insiden (Wajib Bukti Disetujui)</h3>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleUploadProof}
                disabled={busy}
                className="block text-xs"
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
              <button type="submit" disabled={busy || allProofIds.length === 0} className="sk-btn-primary text-xs">
                Tandai Selesai
              </button>
            </form>
          )}

          {inc.reopen_requests.some((rr) => rr.status === "pending") && (
            <div className="space-y-3 rounded border border-amber-300 bg-amber-50 p-4">
              <h3 className="text-sm font-semibold">Tinjau Permintaan Reopen</h3>
              {inc.reopen_requests
                .filter((rr) => rr.status === "pending")
                .map((rr) => (
                  <div key={rr.id} className="space-y-2 text-sm">
                    <p>Alasan warga: {rr.reason}</p>
                    <input
                      value={reopenDecisionReason}
                      onChange={(e) => setReopenDecisionReason(e.target.value)}
                      placeholder="Alasan keputusan reopen"
                      className="sk-input text-sm"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy || !reopenDecisionReason.trim()}
                        onClick={() =>
                          runAction("Reopen disetujui; siklus baru dibuka.", () =>
                            decideReopenRequest(rr.id, {
                              revision: inc.revision,
                              decision: "approved",
                              reason: reopenDecisionReason.trim(),
                            })
                          )
                        }
                        className="sk-btn-primary text-xs"
                      >
                        Setujui Reopen
                      </button>
                      <button
                        type="button"
                        disabled={busy || !reopenDecisionReason.trim()}
                        onClick={() =>
                          runAction("Permintaan reopen ditolak.", () =>
                            decideReopenRequest(rr.id, {
                              revision: inc.revision,
                              decision: "rejected",
                              reason: reopenDecisionReason.trim(),
                            })
                          )
                        }
                        className="sk-btn-secondary text-xs text-red-900"
                      >
                        Tolak Reopen
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
              className="space-y-2 rounded border border-[var(--sk-border)] p-4"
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
              className="space-y-2 rounded border border-[var(--sk-border)] p-4"
            >
              <h3 className="text-sm font-semibold">Rubrik Risiko & Override Prioritas</h3>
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
              <div className="flex gap-2">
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
                <label className="flex items-center gap-1 text-xs">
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
          </div>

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
              className="sk-input max-w-md text-sm"
            />
            <button type="submit" disabled={busy} className="sk-btn-secondary text-xs">
              Lepas Tugas (Release)
            </button>
          </form>
        </section>
      )}

      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-2">
        <h2 className="text-base font-semibold">Jejak Audit Terbaru ({inc.audit_events.length})</h2>
        <ul className="space-y-1 text-xs font-mono text-[var(--sk-ink-muted)]">
          {inc.audit_events.slice(0, 15).map((ae) => (
            <li key={ae.id}>
              {ae.occurred_at} · {ae.action} · {ae.actor_role} ({ae.actor_subject ?? "-"})
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
