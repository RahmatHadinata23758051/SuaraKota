import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowRight, CheckSquare, ClipboardCheck, Inbox, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "../components/StatusBadge";
import {
  claimIncident,
  getActorContext,
  getMyAssignments,
  getOpsQueue,
} from "../lib/api";

export function OpsQueuePage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"queue" | "mine">("queue");
  const [claimError, setClaimError] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);

  const actorQuery = useQuery({
    queryKey: ["me-context"],
    queryFn: getActorContext,
    retry: false,
  });

  const staffAllowed =
    actorQuery.isSuccess &&
    (actorQuery.data.role === "operator" || actorQuery.data.role === "observer") &&
    actorQuery.data.mfa_verified_in_session;

  const isOperator = actorQuery.isSuccess && actorQuery.data.role === "operator";

  const queueQuery = useQuery({
    queryKey: ["ops-queue"],
    queryFn: getOpsQueue,
    enabled: staffAllowed,
  });

  const myAssignmentsQuery = useQuery({
    queryKey: ["ops-my-assignments"],
    queryFn: getMyAssignments,
    enabled: staffAllowed && isOperator,
  });

  async function handleClaim(incidentId: string, revision: number) {
    setClaimError(null);
    setClaimingId(incidentId);
    try {
      await claimIncident(incidentId, revision);
      await queryClient.invalidateQueries({ queryKey: ["ops-queue"] });
      await queryClient.invalidateQueries({ queryKey: ["ops-my-assignments"] });
      void navigate({ to: "/ops/insiden/$incidentId", params: { incidentId } });
    } catch (err) {
      setClaimError(err instanceof Error ? err.message : "Gagal mengambil insiden.");
      await queryClient.invalidateQueries({ queryKey: ["ops-queue"] });
    } finally {
      setClaimingId(null);
    }
  }

  if (actorQuery.isLoading) {
    return (
      <div className="sk-card p-6 text-sm text-[var(--sk-ink-muted)]">
        Memeriksa sesi internal & MFA…
      </div>
    );
  }

  if (actorQuery.isError) {
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-3 text-sm text-amber-950">
        <h1 className="text-lg font-bold">Akses Terbatas Petugas</h1>
        <p>Masuk dengan akun operator atau observer serta selesaikan MFA TOTP.</p>
        <Link to="/masuk" className="sk-btn-primary">
          Masuk ke Akun
        </Link>
      </div>
    );
  }

  const actor = actorQuery.data;
  if (!actor || (actor.role !== "operator" && actor.role !== "observer")) {
    return (
      <div
        role="alert"
        className="mx-auto max-w-lg rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-900"
      >
        <h1 className="text-lg font-bold">Akses Ditolak (403)</h1>
        <p className="mt-1">Halaman antrean internal hanya tersedia untuk operator dan observer.</p>
      </div>
    );
  }

  if (!actor.mfa_verified_in_session) {
    return (
      <div
        role="alert"
        className="mx-auto max-w-lg rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-3 text-sm text-amber-950"
      >
        <h1 className="text-lg font-bold">Verifikasi MFA Diperlukan</h1>
        <p>
          Sesi internal Anda belum terverifikasi TOTP. Selesaikan verifikasi MFA pada halaman masuk.
        </p>
        <Link to="/masuk" className="sk-btn-primary">
          Verifikasi MFA
        </Link>
      </div>
    );
  }

  const queueItems = queueQuery.data ?? [];
  const activeMine = (myAssignmentsQuery.data ?? []).filter((m) => !m.released_at);

  return (
    <div className="space-y-6">
      <section className="sk-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight text-[var(--sk-ink)]">
              Antrean Operasional Insiden
            </h1>
            <p className="text-sm text-[var(--sk-ink-muted)]">
              {isOperator
                ? "Ambil insiden secara atomik sebelum melakukan verifikasi, moderasi foto, inspeksi AI, atau penyelesaian."
                : "Mode Observer (hanya baca): Anda dapat meninjau antrean tanpa dapat mengambil atau mengubah insiden."}
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-900">
            <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
            Peran: {actor.role} (MFA Aktif)
          </span>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-[var(--sk-border)] pt-4">
          <button
            type="button"
            onClick={() => setTab("queue")}
            className={tab === "queue" ? "sk-btn-primary" : "sk-btn-secondary"}
          >
            <Inbox className="h-4 w-4" aria-hidden="true" />
            Antrean Belum Diambil ({queueItems.length})
          </button>
          {isOperator && (
            <button
              type="button"
              onClick={() => setTab("mine")}
              className={tab === "mine" ? "sk-btn-primary" : "sk-btn-secondary"}
            >
              <CheckSquare className="h-4 w-4" aria-hidden="true" />
              Tugas Saya ({activeMine.length})
            </button>
          )}
        </div>
      </section>

      {claimError && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3.5 text-sm text-red-900">
          {claimError}
        </div>
      )}

      {tab === "queue" && (
        <section className="space-y-3">
          {queueItems.length === 0 ? (
            <div className="sk-card p-8 text-center text-sm text-[var(--sk-ink-muted)]">
              Tidak ada insiden menunggu di antrean saat ini.
            </div>
          ) : (
            <ul className="space-y-3" aria-label="Daftar antrean insiden">
              {queueItems.map((it) => (
                <li
                  key={it.id}
                  className="sk-card p-4 transition-colors hover:border-slate-300"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-800">
                          {it.public_ref}
                        </span>
                        <span className="font-medium text-slate-700">· {it.category_label}</span>
                        <span>· Siklus #{it.cycle}</span>
                        <span>· Rev {it.revision}</span>
                        {it.critical_flag && (
                          <span className="rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-900">
                            Kritis
                          </span>
                        )}
                        {it.pending_reopen_count > 0 && (
                          <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-950">
                            Reopen Menunggu ({it.pending_reopen_count})
                          </span>
                        )}
                      </div>
                      <h2 className="text-base font-semibold text-[var(--sk-ink)]">
                        {it.public_title ?? `${it.category_label} (menunggu verifikasi)`}
                      </h2>
                      <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--sk-ink-muted)]">
                        <span className="tabular-nums">
                          {it.report_count} laporan ({it.distinct_accepted_citizens ?? 0} akun disetujui)
                        </span>
                        <span className="tabular-nums">· Usia {it.elapsed_open_days ?? 0} hari</span>
                        <span className="font-semibold text-[var(--sk-ink)] tabular-nums">
                          ·{" "}
                          {it.unknown_score || it.effective_priority === null
                            ? "Skor belum tersedia (tinjau manual)"
                            : `Prioritas: ${it.effective_priority.toFixed(1)}`}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={it.status} />
                      <Link
                        to="/ops/insiden/$incidentId"
                        params={{ incidentId: it.id }}
                        className="sk-btn-secondary min-h-[38px] text-xs"
                      >
                        Buka Detail
                      </Link>
                      {isOperator && it.status !== "rejected" && (
                        <button
                          type="button"
                          disabled={claimingId === it.id}
                          onClick={() => handleClaim(it.id, it.revision)}
                          className="sk-btn-primary min-h-[38px] text-xs"
                        >
                          {claimingId === it.id ? "Mengambil…" : "Ambil Tugas"}
                          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {tab === "mine" && isOperator && (
        <section className="space-y-3">
          {activeMine.length === 0 ? (
            <div className="sk-card p-8 text-center text-sm text-[var(--sk-ink-muted)]">
              Anda belum memegang tugas aktif saat ini.
            </div>
          ) : (
            <ul className="space-y-3" aria-label="Daftar tugas aktif saya">
              {activeMine.map((m) => (
                <li
                  key={m.assignment_id}
                  className="sk-card flex flex-wrap items-center justify-between gap-3 p-4"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono font-medium text-slate-800">
                        {m.public_ref}
                      </span>
                      <span>· {m.category_label}</span>
                      <span>· Rev {m.revision}</span>
                    </div>
                    <div className="text-base font-semibold text-[var(--sk-ink)]">
                      {m.public_title ?? `${m.category_label} (dalam peninjauan)`}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={m.status} />
                    <Link
                      to="/ops/insiden/$incidentId"
                      params={{ incidentId: m.incident_id }}
                      className="sk-btn-primary min-h-[38px] text-xs"
                    >
                      <ClipboardCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      Kelola Insiden
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
