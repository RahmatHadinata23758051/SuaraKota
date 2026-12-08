import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../components/AppShell";
import { setAccessToken } from "../lib/auth";
import { HomePage } from "../routes/HomePage";
import { NotificationsPage } from "../routes/NotificationsPage";
import { ObserverAnalyticsPage } from "../routes/ObserverAnalyticsPage";
import { ReportCreatePage } from "../routes/ReportCreatePage";
import { StaffGatePage } from "../routes/StaffGatePage";

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router"
  );
  return {
    ...actual,
    Link: ({
      children,
      to,
      className,
    }: {
      children: ReactNode;
      to?: string;
      className?: string;
      params?: Record<string, string>;
    }) => (
      <a href={to ?? "#"} className={className}>
        {children}
      </a>
    ),
    useNavigate: () => vi.fn(),
    useParams: () => ({ publicRef: "SK-DEMO1", reportId: "rpt-1" }),
    useLocation: () => ({ pathname: "/" }),
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("SuaraKota M7 Accessibility & Resilience Hardening (T22 / NFR-06)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setAccessToken("eyJhbGciOiJSUzI1NiJ9.mock.sig");
  });

  it("provides a skip-to-content link and main landmark in AppShell", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }))
    );

    renderWithQuery(
      <AppShell>
        <p>Konten Portal Warga</p>
      </AppShell>
    );

    const skipLink = screen.getByRole("link", { name: /Langsung ke konten utama/i });
    expect(skipLink).toHaveAttribute("href", "#main-content");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(screen.getByText(/Konten Portal Warga/i)).toBeInTheDocument();
  });

  it("renders non-map list fallback and non-WebGL map region on HomePage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/categories")) {
          return new Response(
            JSON.stringify({
              data: [{ code: "road_damage", label: "Jalan Rusak", ai_enabled: true }],
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/public/summary")) {
          return new Response(
            JSON.stringify({
              data: {
                open_incidents: 1,
                verified_incidents: 1,
                in_progress_incidents: 0,
                resolved_incidents: 0,
              },
              meta: { request_id: "r2" },
            })
          );
        }
        if (url.includes("/public/incidents")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  public_ref: "SK-A11Y1",
                  category: "road_damage",
                  title: "Lubang Jalan Jenderal Sudirman",
                  status: "verified",
                  location: { lat: -5.39714, lng: 105.26679 },
                  created_at: "2026-12-07T00:00:00Z",
                },
              ],
              meta: { request_id: "r3", next_cursor: null },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    renderWithQuery(<HomePage />);

    await waitFor(() =>
      expect(screen.getByText(/Lubang Jalan Jenderal Sudirman/i)).toBeInTheDocument()
    );
    expect(
      screen.getByText(/Peta interaktif tidak tersedia pada peramban ini \(WebGL nonaktif\)/i)
    ).toBeInTheDocument();
    expect(screen.getByRole("region")).toBeInTheDocument();
  });

  it("associates explicit labels with every form control in ReportCreatePage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "cit-a11y",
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
              data: [],
              meta: { request_id: "r3", radius_m: 15 },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    renderWithQuery(<ReportCreatePage />);

    await waitFor(() =>
      expect(screen.getByLabelText(/Kategori Masalah/i)).toBeInTheDocument()
    );
    expect(screen.getByLabelText(/Lintang \(Latitude\)/i)).toHaveAttribute("id", "report-lat");
    expect(screen.getByLabelText(/Bujur \(Longitude\)/i)).toHaveAttribute("id", "report-lng");
    expect(screen.getByLabelText(/Unggah Foto/i)).toHaveAttribute("id", "report-photo");
    expect(screen.getByLabelText(/Deskripsi Tambahan/i)).toHaveAttribute(
      "id",
      "report-description"
    );
  });

  it("exposes accessible alert fallbacks on NotificationsPage and ObserverAnalyticsPage when unauthenticated", async () => {
    setAccessToken(null);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 }))
    );

    renderWithQuery(<NotificationsPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(
      screen.getByText(/Silakan masuk dengan akun warga untuk melihat pembaruan status laporan/i)
    ).toBeInTheDocument();

    renderWithQuery(<ObserverAnalyticsPage />);
    await waitFor(() =>
      expect(
        screen.getByText(/Anda harus masuk sebagai Observer atau Operator dengan MFA aktif/i)
      ).toBeInTheDocument()
    );
    expect(screen.getByRole("link", { name: /Masuk ke Portal/i })).toBeInTheDocument();
  });

  it("allows unverified operator to enroll and verify TOTP MFA directly on StaffGatePage", async () => {
    let mfaVerified = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/v1/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "op-mfa-test",
                role: "operator",
                email_verified: true,
                mfa_verified_in_session: mfaVerified,
              },
              meta: { request_id: "r1" },
            })
          );
        }
        if (url.includes("/api/auth/two-factor/enable")) {
          return new Response(
            JSON.stringify({
              totpURI: "otpauth://totp/SuaraKota:op?secret=JBSWY3DPEHPK3PXP&issuer=SuaraKota",
              backupCodes: ["11111-22222"],
            })
          );
        }
        if (url.includes("/api/auth/two-factor/verify-totp")) {
          mfaVerified = true;
          return new Response(JSON.stringify({ status: true }));
        }
        if (url.includes("/api/auth/token")) {
          return new Response(JSON.stringify({ token: "eyJhbGciOiJSUzI1NiJ9.fresh.sig" }));
        }
        return new Response("Not Found", { status: 404 });
      })
    );

    renderWithQuery(<StaffGatePage />);

    await waitFor(() =>
      expect(screen.getByLabelText(/Konfirmasi Kata Sandi Akun untuk Buat Kunci TOTP/i)).toBeInTheDocument()
    );

    fireEvent.change(
      screen.getByLabelText(/Konfirmasi Kata Sandi Akun untuk Buat Kunci TOTP/i),
      { target: { value: "OperatorUji!2026" } }
    );
    fireEvent.click(screen.getByRole("button", { name: /Buat Kunci TOTP/i }));

    await waitFor(() => expect(screen.getByText("JBSWY3DPEHPK3PXP")).toBeInTheDocument());
    fireEvent.change(
      screen.getByLabelText(/Masukkan Kode Authenticator \(6 digit TOTP\)/i),
      { target: { value: "123456" } }
    );
    fireEvent.click(screen.getByRole("button", { name: /Verifikasi & Aktifkan Sesi MFA/i }));

    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Buka Antrean Operasional/i })).toBeInTheDocument()
    );
  });
});
