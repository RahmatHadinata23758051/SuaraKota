import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken } from "../lib/auth";
import { NotificationsPage } from "../routes/NotificationsPage";
import { ObserverAnalyticsPage } from "../routes/ObserverAnalyticsPage";

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router"
  );
  return {
    ...actual,
    Link: ({
      children,
      to,
    }: {
      children: ReactNode;
      to?: string;
      params?: Record<string, string>;
    }) => <a href={to ?? "#"}>{children}</a>,
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("SuaraKota M6 Citizen Notifications & Observer Analytics UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAccessToken("eyJhbGciOiJSUzI1NiJ9.mock.sig");
  });

  it("renders citizen notifications, unread count, and calls markNotificationRead", async () => {
    let unread = 1;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/v1/me/notifications") && init?.method === "POST") {
        unread = 0;
        return new Response(
          JSON.stringify({
            data: { id: "note-1", read_at: "2026-12-08T01:05:00Z" },
            meta: { request_id: "r2" },
          })
        );
      }
      if (url.includes("/api/v1/me/notifications")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "note-1",
                incident_id: "inc-1",
                public_ref: "SK-0042",
                kind: "incident_verified",
                title: "Laporan Terverifikasi",
                message: "Insiden SK-0042 telah diverifikasi.",
                safe_payload: { public_ref: "SK-0042", status: "verified" },
                read_at: unread === 1 ? null : "2026-12-08T01:05:00Z",
                created_at: "2026-12-08T01:00:00Z",
              },
            ],
            meta: { request_id: "r1", next_cursor: null, unread_count: unread },
          })
        );
      }
      return new Response("Not Found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithQuery(<NotificationsPage />);

    await waitFor(() => expect(screen.getByText(/Laporan Terverifikasi/i)).toBeInTheDocument());
    expect(screen.getByText(/Belum dibaca: 1/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Tandai Dibaca/i }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/me/notifications/note-1/read",
        expect.objectContaining({ method: "POST" })
      )
    );
  });

  it("renders unauthenticated citizen notice on NotificationsPage", async () => {
    setAccessToken(null);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { code: "UNAUTH", message: "No" } }), { status: 401 }))
    );

    renderWithQuery(<NotificationsPage />);
    await waitFor(() =>
      expect(screen.getByText(/Silakan masuk dengan akun warga/i)).toBeInTheDocument()
    );
  });

  it("blocks citizen accounts from ObserverAnalyticsPage with 403 notice", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              subject: "cit-1",
              role: "citizen",
              email_verified: true,
              mfa_verified_in_session: false,
            },
            meta: { request_id: "r1" },
          })
        )
      )
    );

    renderWithQuery(<ObserverAnalyticsPage />);
    await waitFor(() => expect(screen.getByText(/Akses Ditolak \(403 Forbidden\)/i)).toBeInTheDocument());
  });

  it("renders separated counts, null denominator resolution text, spatial table, and CSV export button for Observer without mutation controls", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/api/v1/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "obs-1",
                role: "observer",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/api/v1/analytics/overview")) {
          return new Response(
            JSON.stringify({
              data: {
                cohort: {
                  from_utc: "2026-11-08T17:00:00Z",
                  to_utc: "2026-12-08T17:00:00Z",
                  from_label: "2026-11-09",
                  to_label: "2026-12-08",
                  timezone: "Asia/Jakarta",
                  category: null,
                  status: null,
                  bbox: null,
                },
                incidents_created: 2,
                reports_received: { total: 5, pending: 1, accepted: 3, rejected: 1 },
                open_backlog: { total: 2, unassigned: 1, by_status: { submitted: 1, in_progress: 1 } },
                resolution: {
                  resolved_count: 0,
                  denominator: 0,
                  resolution_rate: null,
                  cutoff_utc: "2026-12-08T17:00:00Z",
                },
                time_to_verify: { sample_size: 1, coverage_total: 2, median_hours: 1.5, p90_hours: 1.5 },
                time_to_resolve: {
                  sample_size: 0,
                  cycle_1_sample_size: 0,
                  reopen_cycle_sample_size: 0,
                  median_hours: null,
                  p90_hours: null,
                },
                reopen_summary: {
                  total_requests: 1,
                  pending: 0,
                  approved: 1,
                  rejected: 0,
                  incidents_with_reopen_cycles: 1,
                },
              },
              meta: { request_id: "r2" },
            })
          );
        }
        if (url.includes("/api/v1/analytics/timeseries")) {
          return new Response(
            JSON.stringify({
              data: {
                timezone: "Asia/Jakarta",
                series: [
                  {
                    date: "2026-12-08",
                    incidents_created: 2,
                    reports_received: 5,
                    incidents_verified: 1,
                    incidents_resolved: 0,
                  },
                ],
              },
              meta: { request_id: "r3" },
            })
          );
        }
        if (url.includes("/api/v1/analytics/categories")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  category: "waste",
                  label: "Tumpukan Sampah",
                  ai_enabled: true,
                  incidents_created: 2,
                  reports_received: 5,
                  open_backlog: 2,
                  resolved_count: 0,
                  resolution_denominator: 0,
                  resolution_rate: null,
                  by_status: { submitted: 1, in_progress: 1 },
                },
              ],
              meta: { request_id: "r4" },
            })
          );
        }
        if (url.includes("/api/v1/analytics/geospatial")) {
          return new Response(
            JSON.stringify({
              data: {
                cell_deg: 0.005,
                cells: [
                  {
                    min_lat: -6.55,
                    min_lng: 106.75,
                    max_lat: -6.545,
                    max_lng: 106.755,
                    center_lat: -6.5475,
                    center_lng: 106.7525,
                    incident_count: 2,
                    open_count: 2,
                    resolved_count: 0,
                  },
                ],
                published_points: [],
              },
              meta: { request_id: "r5" },
            })
          );
        }
        if (url.includes("/api/v1/analytics/operators")) {
          return new Response(
            JSON.stringify({
              data: {
                operators: [
                  {
                    operator_ref: "OP-1A2B3C4D",
                    active_assignments: 1,
                    completed_assignments: 0,
                    released_assignments: 0,
                    total_assignments: 1,
                    duration_sample_size: 0,
                    median_handling_hours: null,
                    p90_handling_hours: null,
                  },
                ],
                caveat: "Metrik beban kerja dihitung per penugasan.",
              },
              meta: { request_id: "r6" },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    renderWithQuery(<ObserverAnalyticsPage />);

    await waitFor(() =>
      expect(screen.getByText(/Analitik kondisi kota/i)).toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: /Ekspor CSV Non-PII/i })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByText(/Belum tersedia \(denominator = 0\)/i).length).toBeGreaterThanOrEqual(1)
    );
    await waitFor(() => expect(screen.getByText(/OP-1A2B3C4D/i)).toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("table", { name: /Alternatif daftar sel geospasial/i })).toBeInTheDocument()
    );
    expect(screen.queryByRole("button", { name: /Klaim/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Verifikasi/i })).not.toBeInTheDocument();
  });

  it("links rejected incident and report notifications to personal report history instead of public 404 route", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/v1/me/notifications")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "note-rej-rep",
                  incident_id: "inc-1",
                  public_ref: "SK-PRIV1",
                  kind: "report_rejected",
                  title: "Laporan Ditolak",
                  message: "Laporan Anda ditolak.",
                  safe_payload: {
                    public_ref: "SK-PRIV1",
                    report_id: "rep-123",
                    reason: "Foto tidak fokus",
                  },
                  read_at: null,
                  created_at: "2026-12-08T01:00:00Z",
                },
                {
                  id: "note-rej-inc",
                  incident_id: "inc-2",
                  public_ref: "SK-PRIV2",
                  kind: "incident_rejected",
                  title: "Insiden Ditolak",
                  message: "Insiden ditolak saat verifikasi.",
                  safe_payload: { public_ref: "SK-PRIV2" },
                  read_at: null,
                  created_at: "2026-12-08T02:00:00Z",
                },
              ],
              meta: { request_id: "r1", next_cursor: null, unread_count: 2 },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    renderWithQuery(<NotificationsPage />);

    const detailLink = await screen.findByRole("link", { name: /Lihat Detail Laporan Saya/i });
    expect(detailLink).toHaveAttribute("href", "/laporan-saya/$reportId");

    const historyLink = await screen.findByRole("link", { name: /Lihat Riwayat Laporan Saya/i });
    expect(historyLink).toHaveAttribute("href", "/laporan-saya");
    expect(screen.queryByRole("link", { name: /Lihat Halaman Publik Insiden/i })).not.toBeInTheDocument();
  });
});
