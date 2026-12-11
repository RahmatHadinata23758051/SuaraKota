import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken } from "../lib/auth";
import { MyReportsPage } from "../routes/MyReportsPage";
import { ReportCreatePage } from "../routes/ReportCreatePage";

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
    useParams: () => ({ publicRef: "SK-DEMO1", reportId: "rpt-1" }),
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("SuaraKota M2 Citizen + GIS UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAccessToken("eyJhbGciOiJSUzI1NiJ9.mock.sig");
  });

  it("displays nearby GIS candidates without auto-merging and keeps keyboard coordinates accessible", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "cit-1",
                role: "citizen",
                email_verified: true,
                mfa_verified_in_session: false,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/categories")) {
          return new Response(
            JSON.stringify({
              data: [{ code: "road_damage", label: "Jalan Rusak", ai_enabled: true }],
              meta: { request_id: "r2" },
            })
          );
        }
        if (url.includes("/public/incidents/nearby")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  public_ref: "SK-NEAR1",
                  category: "road_damage",
                  title: "Lubang Jalan Ahmad Yani",
                  status: "verified",
                  location: { lat: -5.39714, lng: 105.26679 },
                  distance_m: 6.4,
                  created_at: "2026-12-07T00:00:00Z",
                },
              ],
              meta: { request_id: "r3", radius_m: 15 },
            })
          );
        }
        return new Response(JSON.stringify({ data: [] }));
      })
    );

    renderWithQuery(<ReportCreatePage />);

    const latitude = await screen.findByLabelText("Lintang (Latitude)");
    expect(screen.queryByText(/Konfirmasi laporan SK-NEAR1/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cari Laporan Terdekat" })).toBeDisabled();
    fireEvent.change(latitude, { target: { value: "-5.39715" } });

    await waitFor(() => {
      expect(screen.getByLabelText("Lintang (Latitude)")).toBeInTheDocument();
      expect(screen.getByLabelText("Bujur (Longitude)")).toBeInTheDocument();
      expect(
        screen.getByText(/Konfirmasi laporan SK-NEAR1: Lubang Jalan Ahmad Yani/i)
      ).toBeInTheDocument();
    });

    // Ensure "new incident" remains the default choice (never auto-merged)
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios[0].checked).toBe(true);
    expect(radios[1].checked).toBe(false);
  });

  it("renders citizen own report history including pending and rejected reasons", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/reopen-requests")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  reopen_request_id: "reop-1",
                  incident_id: "inc-2",
                  public_ref: "SK-DONE2",
                  incident_status: "resolved",
                  cycle: 1,
                  reason: "Lubang terbuka lagi setelah hujan",
                  status: "rejected",
                  decision_reason: "Lokasi foto berbeda",
                  decided_at: "2026-12-08T01:00:00Z",
                  created_at: "2026-12-07T03:00:00Z",
                },
              ],
              meta: { request_id: "r5" },
            })
          );
        }
        if (url.includes("/me/reports")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  report_id: "rpt-1",
                  reference: "RPT-0001",
                  category: "road_damage",
                  category_label: "Jalan Rusak",
                  review_state: "rejected",
                  review_reason: "Foto buram dan tidak menampilkan lokasi jalan.",
                  description: "Ada lubang di dekat tikungan.",
                  location: { lat: -5.4, lng: 105.25, accuracy_m: 10, source: "gps" },
                  created_at: "2026-12-07T02:00:00Z",
                  incident: {
                    public_ref: "SK-0001",
                    status: "rejected",
                    visibility: "private",
                    title: null,
                  },
                },
              ],
              meta: { request_id: "r4", next_cursor: null },
            })
          );
        }
        return new Response(JSON.stringify({ data: [] }));
      })
    );

    renderWithQuery(<MyReportsPage />);
    await waitFor(() => {
      expect(screen.getByText(/RPT-0001/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Foto buram dan tidak menampilkan lokasi jalan\./i)
      ).toBeInTheDocument();
      expect(
        screen.getByText(/Pengajuan Peninjauan Ulang \(Reopen\) Saya/i)
      ).toBeInTheDocument();
      expect(screen.getByText(/Lubang terbuka lagi setelah hujan/i)).toBeInTheDocument();
      expect(screen.getByText(/Lokasi foto berbeda/i)).toBeInTheDocument();
    });
  });
});
