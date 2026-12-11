import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  ArrowRight,
  CheckSquare,
  ClipboardCheck,
  Filter,
  Inbox,
  Search,
  ShieldAlert,
} from "lucide-react";
import { useMemo, useState } from "react";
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
  const [searchTerm, setSearchTerm] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sortBy, setSortBy] = useState<"newest" | "priority">("newest");
  const [showAllQueue, setShowAllQueue] = useState(false);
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
    queryKey: ["ops-queue", sortBy],
    queryFn: () => getOpsQueue(sortBy),
    enabled: staffAllowed,
  });

  const myAssignmentsQuery = useQuery({
    queryKey: ["ops-my-assignments"],
    queryFn: getMyAssignments,
    enabled: staffAllowed && isOperator,
  });

  const queueItems = queueQuery.data ?? [];
  const activeMine = (myAssignmentsQuery.data ?? []).filter((m) => !m.released_at);

  const filteredQueue = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return queueItems.filter((it) => {
      if (categoryFilter && it.category !== categoryFilter) return false;
      if (statusFilter && it.status !== statusFilter) return false;
      if (q) {
        const hay = `${it.public_ref} ${it.public_title ?? ""} ${it.category_label}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [queueItems, searchTerm, categoryFilter, statusFilter]);

  const visibleQueue = showAllQueue ? filteredQueue : filteredQueue.slice(0, 12);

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
        <Link to="/masuk" search={{ returnTo: "/ops" }} className="sk-btn-primary">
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
          Sesi internal Anda belum terverifikasi TOTP. Aktifkan atau selesaikan verifikasi MFA
          terlebih dahulu di gerbang akses petugas.
        </p>
        <Link to="/internal" search={{ returnTo: "/ops" }} className="sk-btn-primary">
          Verifikasi MFA
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="sk-page-header space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-xl font-bold tracking-tight text-[var(--sk-ink)]">
              Antrean Operasional Insiden
            </h1>
            <p className="text-sm text-[var(--sk-ink-muted)]">
              {isOperator
                ? "Ambil tanggung jawab atas insiden untuk meninjau laporan, memeriksa rekomendasi AI, dan memperbarui penanganannya."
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
        <section className="space-y-4">
          {queueItems.length > 0 && (
            <div className="sk-card grid grid-cols-1 gap-3 bg-slate-50/70 p-4 sm:grid-cols-4">
              <label className="text-xs font-semibold text-[var(--sk-ink)]">
                <span className="inline-flex items-center gap-1">
                  <Search className="h-3 w-3 text-[var(--sk-ink-muted)]" aria-hidden="true" />
                  Cari Ref / Judul
                </span>
                <input
                  type="search"
                  placeholder="Mis. SK-5BB0702A"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="sk-input mt-1 min-h-[38px] bg-white text-sm"
                />
              </label>

              <label className="text-xs font-semibold text-[var(--sk-ink)]">
                <span className="inline-flex items-center gap-1">
                  <Filter className="h-3 w-3 text-[var(--sk-ink-muted)]" aria-hidden="true" />
                  Kategori
                </span>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="sk-input mt-1 min-h-[38px] bg-white text-sm"
                >
                  <option value="">Semua Kategori</option>
                  <option value="road_damage">Jalan Rusak</option>
                  <option value="waste">Tumpukan Sampah</option>
                  <option value="drainage">Drainase Tersumbat</option>
                </select>
              </label>

              <label className="text-xs font-semibold text-[var(--sk-ink)]">
                Status
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="sk-input mt-1 min-h-[38px] bg-white text-sm"
                >
                  <option value="">Semua Status</option>
                  <option value="submitted">Diterima (Submitted)</option>
                  <option value="under_review">Ditinjau</option>
                  <option value="verified">Terverifikasi</option>
                  <option value="in_progress">Ditangani</option>
                  <option value="resolved">Selesai (Reopen Menunggu)</option>
                </select>
              </label>

              <label className="text-xs font-semibold text-[var(--sk-ink)]">
                Urutan Tampilan
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as "newest" | "priority")}
                  className="sk-input mt-1 min-h-[38px] bg-white text-sm"
                >
                  <option value="newest">Terbaru Masuk</option>
                  <option value="priority">Prioritas Antrean (BR-03)</option>
                </select>
              </label>
            </div>
          )}

          {visibleQueue.length === 0 ? (
            <div className="sk-card p-8 text-center text-sm text-[var(--sk-ink-muted)]">
              {queueItems.length === 0
                ? "Tidak ada insiden menunggu di antrean saat ini."
                : "Tidak ada insiden yang cocok dengan filter pencarian."}
            </div>
          ) : (
            <>
              <ul className="space-y-3" aria-label="Daftar antrean insiden">
                {visibleQueue.map((it) => (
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
                        {isOperator &&
                          it.status !== "rejected" &&
                          (it.status !== "resolved" || it.pending_reopen_count > 0) && (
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

              {filteredQueue.length > 12 && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setShowAllQueue((v) => !v)}
                    className="sk-btn-secondary min-h-[38px] text-xs"
                  >
                    {showAllQueue
                      ? "Ringkas ke 12 Antrean Pertama"
                      : `Tampilkan Semua Antrean (${filteredQueue.length})`}
                  </button>
                </div>
              )}
            </>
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
