import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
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
      <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-sm">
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
      <div role="alert" className="mx-auto max-w-lg rounded-lg border border-red-300 bg-red-50 p-6 text-sm text-red-900">
        <h1 className="text-lg font-bold">Akses Ditolak (403)</h1>
        <p className="mt-1">Halaman antrean internal hanya tersedia untuk operator dan observer.</p>
      </div>
    );
  }

  if (!actor.mfa_verified_in_session) {
    return (
      <div role="alert" className="mx-auto max-w-lg rounded-lg border border-amber-300 bg-amber-50 p-6 space-y-3 text-sm text-amber-950">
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
  const mineItems = myAssignmentsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">Antrean Operasional Insiden</h1>
            <p className="text-sm text-[var(--sk-ink-muted)]">
              {isOperator
                ? "Ambil insiden secara atomik sebelum melakukan verifikasi, moderasi, atau penyelesaian."
                : "Mode Observer (hanya baca): Anda dapat meninjau antrean tanpa dapat mengambil atau mengubah insiden."}
            </p>
          </div>
          <span className="rounded bg-[var(--sk-surface-muted)] px-3 py-1 text-xs font-semibold">
            Peran: {actor.role} (MFA Aktif)
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setTab("queue")}
            className={tab === "queue" ? "sk-btn-primary" : "sk-btn-secondary"}
          >
            Antrean Belum Diambil ({queueItems.length})
          </button>
          {isOperator && (
            <button
              type="button"
              onClick={() => setTab("mine")}
              className={tab === "mine" ? "sk-btn-primary" : "sk-btn-secondary"}
            >
              Tugas Saya ({mineItems.filter((m) => !m.released_at).length})
            </button>
          )}
        </div>
      </section>

      {claimError && (
        <div role="alert" className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900">
          {claimError}
        </div>
      )}

      {tab === "queue" && (
        <section className="space-y-3">
          {queueItems.length === 0 ? (
            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-center text-sm text-[var(--sk-ink-muted)]">
              Tidak ada insiden menunggu di antrean saat ini.
            </div>
          ) : (
            <ul className="space-y-3" aria-label="Daftar antrean insiden">
              {queueItems.map((it) => (
                <li
                  key={it.id}
                  className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--sk-ink-muted)]">
                        <span className="font-mono">{it.public_ref}</span>
                        <span>· {it.category_label}</span>
                        <span>· Siklus #{it.cycle}</span>
                        <span>· Rev {it.revision}</span>
                        {it.critical_flag && (
                          <span className="rounded bg-red-100 px-2 py-0.5 font-semibold text-red-900">
                            Kritis
                          </span>
                        )}
                        {it.pending_reopen_count > 0 && (
                          <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-950">
                            Reopen Menunggu ({it.pending_reopen_count})
                          </span>
                        )}
                      </div>
                      <h2 className="mt-1 text-base font-semibold">
                        <Link
                          to="/ops/insiden/$incidentId"
                          params={{ incidentId: it.id }}
                          className="hover:underline"
                        >
                          {it.public_title ?? `${it.category_label} (${it.public_ref})`}
                        </Link>
                      </h2>
                    </div>
                    <StatusBadge status={it.status} />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--sk-ink-muted)]">
                    <div className="flex flex-wrap gap-3">
                      <span>
                        Prioritas:{" "}
                        {it.unknown_score
                          ? "Skor belum tersedia"
                          : `${it.effective_priority?.toFixed(1)}/100`}
                      </span>
                      <span>Laporan warga: {it.report_count}</span>
                    </div>

                    <div className="flex items-center gap-2">
                      <Link
                        to="/ops/insiden/$incidentId"
                        params={{ incidentId: it.id }}
                        className="sk-btn-secondary text-xs"
                      >
                        Lihat Detail
                      </Link>
                      {isOperator && (
                        <button
                          type="button"
                          disabled={claimingId === it.id}
                          onClick={() => handleClaim(it.id, it.revision)}
                          className="sk-btn-primary text-xs"
                        >
                          {claimingId === it.id ? "Mengambil…" : "Ambil Tugas"}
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
          {mineItems.length === 0 ? (
            <div className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-6 text-center text-sm text-[var(--sk-ink-muted)]">
              Belum ada penugasan pada akun Anda.
            </div>
          ) : (
            <ul className="space-y-3" aria-label="Daftar tugas saya">
              {mineItems.map((asg) => (
                <li
                  key={asg.assignment_id}
                  className="rounded-lg border border-[var(--sk-border)] bg-[var(--sk-surface)] p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-xs font-mono text-[var(--sk-ink-muted)]">
                      {asg.public_ref} · {asg.purpose} · {asg.released_at ? "Dilepas" : "Aktif"}
                    </div>
                    <div className="font-semibold">
                      {asg.public_title ?? asg.category_label}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={asg.status} />
                    <Link
                      to="/ops/insiden/$incidentId"
                      params={{ incidentId: asg.incident_id }}
                      className="sk-btn-primary text-xs"
                    >
                      Buka Workspace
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
