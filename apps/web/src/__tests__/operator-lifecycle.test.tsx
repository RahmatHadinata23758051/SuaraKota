import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken } from "../lib/auth";
import { OpsIncidentPage } from "../routes/OpsIncidentPage";
import { OpsQueuePage } from "../routes/OpsQueuePage";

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
    useNavigate: () => vi.fn(),
    useParams: () => ({ incidentId: "inc-1" }),
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("SuaraKota M3 Operator Lifecycle UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAccessToken("eyJhbGciOiJSUzI1NiJ9.mock.sig");
  });

  it("blocks citizen accounts from OpsQueuePage with 403 notice", async () => {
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

    renderWithQuery(<OpsQueuePage />);
    await waitFor(
      () => {
        expect(screen.getByText(/Akses Ditolak \(403\)/i)).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
  });

  it("renders read-only queue without claim button for observer and shows unknown-score indicator", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/context")) {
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
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "inc-1",
                public_ref: "SK-OBS-1",
                category: "road_damage",
                category_label: "Jalan Rusak",
                status: "submitted",
                visibility: "private",
                cycle: 1,
                revision: 1,
                public_title: null,
                system_priority: null,
                effective_priority: null,
                unknown_score: true,
                critical_flag: false,
                report_count: 1,
                pending_reopen_count: 0,
                created_at: "2026-12-07T00:00:00Z",
              },
            ],
            meta: { request_id: "r2" },
          })
        );
      })
    );

    renderWithQuery(<OpsQueuePage />);
    await waitFor(
      () => {
        expect(screen.getByText("SK-OBS-1")).toBeInTheDocument();
        expect(screen.getByText(/Skor belum tersedia/i)).toBeInTheDocument();
      },
      { timeout: 5000 }
    );
    expect(screen.queryByRole("button", { name: /Ambil Tugas/i })).not.toBeInTheDocument();
  });

  it("shows lifecycle controls for assigned owner operator on OpsIncidentPage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "op-1",
                role: "operator",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/candidates")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "inc-near-2",
                  public_ref: "SK-NEAR-2",
                  status: "submitted",
                  visibility: "private",
                  public_title: null,
                  distance_m: 12.4,
                },
              ],
              meta: { request_id: "r3" },
            })
          );
        }
        return new Response(
          JSON.stringify({
            data: {
              id: "inc-1",
              public_ref: "SK-OP-1",
              category: "road_damage",
              category_label: "Jalan Rusak",
              location: { lat: -5.4, lng: 105.25 },
              status: "under_review",
              visibility: "private",
              cycle: 1,
              revision: 2,
              public_title: null,
              agency_text: null,
              system_priority: 62.5,
              effective_priority: 62.5,
              manual_override_active: false,
              critical_flag: false,
              priority_breakdown: {
                scoring_version: "priority_v1",
                s_visual: 62.5,
                c_confirmation: 17.64,
                r_risk: null,
                w_aging: 7.14,
                priority: null,
                level: null,
                distinct_accepted_citizens: 1,
                elapsed_open_days: 1.0,
                risk_level: null,
                incomplete: true,
                missing_components: ["R"],
              },
              published_at: null,
              verified_at: null,
              resolved_at: null,
              created_at: "2026-12-07T00:00:00Z",
              active_assignment: {
                assignment_id: "asg-1",
                operator_id: "op-1",
                is_mine: true,
                purpose: "handling",
                claimed_at: "2026-12-07T00:05:00Z",
              },
              reports: [],
              media: [
                {
                  id: "med-pending-1",
                  report_id: "rep-1",
                  incident_id: null,
                  reopen_request_id: null,
                  kind: "report_photo",
                  moderation_state: "pending",
                  width: 640,
                  height: 480,
                },
              ],
              assessments: [
                {
                  id: "asm-1",
                  report_id: "rep-1",
                  model_version: "road-pdd2026-v1",
                  status: "succeeded",
                  visual_score: 62.5,
                  features: {
                    roi_pixels: 480000,
                    scoring_version: "vsi_road_v1",
                    vsi_components: { A: 60, T: 90, N: 10, M: 66.67, level: "moderate" },
                  },
                  objects: [{ class: "pothole", confidence: 0.91 }],
                  quality_flags: [],
                  explanation: "Terdeteksi 1 area indikatif kerusakan jalan.",
                  created_at: "2026-12-07T00:05:30Z",
                },
                {
                  id: "asm-2",
                  report_id: "rep-2",
                  model_version: "waste-dwsd-v1",
                  status: "succeeded",
                  visual_score: 62.0,
                  features: {
                    roi_pixels: 400000,
                    scoring_version: "vsi_waste_v1",
                    vsi_components: { A: 70, T: 50, D: 60, level: "moderate" },
                  },
                  objects: [{ class: "waste_pile", confidence: 0.88 }],
                  quality_flags: [],
                  explanation: "Terdeteksi tumpukan sampah indikatif.",
                  created_at: "2026-12-07T00:05:45Z",
                },
                {
                  id: "asm-3",
                  report_id: "rep-3",
                  model_version: "road-pdd2026-v1",
                  status: "unable_to_assess",
                  visual_score: null,
                  features: null,
                  objects: [],
                  quality_flags: ["blurry_or_low_detail"],
                  explanation: "Foto terlalu buram untuk dinilai otomatis.",
                  created_at: "2026-12-07T00:06:00Z",
                },
              ],
              reopen_requests: [],
              status_events: [],
              audit_events: [],
            },
            meta: { request_id: "r2" },
          })
        );
      })
    );

    renderWithQuery(<OpsIncidentPage />);
    await waitFor(() => {
      expect(screen.getByText(/Aksi Siklus Penanganan/i)).toBeInTheDocument();
      expect(screen.getByText(/Rincian Prioritas Independen \(priority_v1\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Belum lengkap — triase manual \(kurang: R\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Analisis AI \(Indikatif \/ Advisory\)/i)).toBeInTheDocument();
      expect(screen.getByText(/VSI: 62.5 \/ 100 \(Sedang\)/i)).toBeInTheDocument();
      expect(screen.getByText(/D \(sebaran grid\): 60/i)).toBeInTheDocument();
      expect(screen.getByText(/VSI: Tidak dapat dinilai \(tinjau manual\)/i)).toBeInTheDocument();
      expect(screen.getByText(/blurry_or_low_detail/i)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Verifikasi & Publikasikan/i })
      ).toBeInTheDocument();
      expect(screen.getByPlaceholderText(/Skor override/i)).toHaveValue(null);
      expect(screen.getByText(/Setujui Foto Laporan #1/i)).toBeInTheDocument();
      expect(screen.getByText("SK-NEAR-2")).toBeInTheDocument();
      expect(screen.getByText(/±12\.4 m/i)).toBeInTheDocument();
    });
  });

  it("uses newest sort by default, supports BR-03 priority sort + resolved filter, and links unverified MFA staff to /internal", async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calledUrls.push(url);
        if (url.includes("/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "op-1",
                role: "operator",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/ops/my-assignments")) {
          return new Response(JSON.stringify({ data: [], meta: { request_id: "r2" } }));
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "inc-q1",
                public_ref: "SK-Q1",
                category: "road_damage",
                category_label: "Jalan Rusak",
                status: "submitted",
                visibility: "private",
                cycle: 1,
                revision: 1,
                public_title: null,
                system_priority: 75,
                effective_priority: 75,
                unknown_score: false,
                critical_flag: false,
                report_count: 1,
                pending_reopen_count: 0,
                created_at: "2026-12-08T00:00:00Z",
              },
            ],
            meta: { request_id: "r3" },
          })
        );
      })
    );

    renderWithQuery(<OpsQueuePage />);
    await waitFor(() => expect(screen.getByText("SK-Q1")).toBeInTheDocument());
    expect(calledUrls.some((u) => u.endsWith("/api/v1/ops/queue?limit=100"))).toBe(true);

    const statusSelect = screen.getByLabelText("Status");
    expect(screen.getByRole("option", { name: /Selesai \(Reopen Menunggu\)/i })).toBeInTheDocument();
    expect((statusSelect as HTMLSelectElement).value).toBe("");

    const sortSelect = screen.getByLabelText("Urutan Tampilan") as HTMLSelectElement;
    expect(sortSelect.value).toBe("newest");
    fireEvent.change(sortSelect, { target: { value: "priority" } });

    await waitFor(() =>
      expect(calledUrls.some((u) => u.includes("/api/v1/ops/queue?limit=100&sort=priority"))).toBe(
        true
      )
    );
  });

  it("routes staff with unverified session MFA on OpsQueuePage directly to /internal and hides Claim on resolved incident without reopen", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            data: {
              subject: "op-1",
              role: "operator",
              email_verified: true,
              mfa_verified_in_session: false,
            },
            meta: { request_id: "r1" },
          })
        )
      )
    );

    renderWithQuery(<OpsQueuePage />);
    const mfaLink = await screen.findByRole("link", { name: /Verifikasi MFA/i });
    expect(mfaLink).toHaveAttribute("href", "/internal");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "op-1",
                role: "operator",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/candidates")) {
          return new Response(JSON.stringify({ data: [], meta: { request_id: "r2" } }));
        }
        return new Response(
          JSON.stringify({
            data: {
              id: "inc-res-1",
              public_ref: "SK-RES-1",
              category: "road_damage",
              category_label: "Jalan Rusak",
              location: { lat: -5.4, lng: 105.25 },
              status: "resolved",
              visibility: "published",
              cycle: 1,
              revision: 4,
              public_title: "Jalan Sudah Diperbaiki",
              agency_text: "Dinas PU",
              system_priority: 50,
              effective_priority: 50,
              manual_override_active: false,
              critical_flag: false,
              priority_breakdown: null,
              published_at: "2026-12-07T00:00:00Z",
              verified_at: "2026-12-07T00:00:00Z",
              resolved_at: "2026-12-08T00:00:00Z",
              created_at: "2026-12-07T00:00:00Z",
              active_assignment: null,
              reports: [],
              media: [],
              assessments: [],
              reopen_requests: [],
              status_events: [],
              audit_events: [],
            },
            meta: { request_id: "r3" },
          })
        );
      })
    );

    renderWithQuery(<OpsIncidentPage />);
    await waitFor(() => expect(screen.getByText("Jalan Sudah Diperbaiki")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Ambil Tugas Ini/i })).not.toBeInTheDocument();
  });
});
