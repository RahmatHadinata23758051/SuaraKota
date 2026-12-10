import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppShell } from "../components/AppShell";
import { AiAssessmentViewer } from "../components/AiAssessmentViewer";
import { setAccessToken } from "../lib/auth";
import { HomePage } from "../routes/HomePage";
import { NotificationsPage } from "../routes/NotificationsPage";
import { ObserverAnalyticsPage } from "../routes/ObserverAnalyticsPage";
import { ReportCreatePage } from "../routes/ReportCreatePage";
import { StaffGatePage } from "../routes/StaffGatePage";

let currentPath = "/";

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
    useSearch: () => ({}),
    useParams: () => ({ publicRef: "SK-DEMO1", reportId: "rpt-1" }),
    useLocation: () => ({ pathname: currentPath }),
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
    currentPath = "/";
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
    expect(screen.getByRole("navigation", { name: "Navigasi utama" })).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
    expect(screen.getByText(/Konten Portal Warga/i)).toBeInTheDocument();
  });

  it("opens the mobile navigation and returns focus when Escape closes it", () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Unauthorized", { status: 401 })));
    renderWithQuery(<AppShell><p>Konten warga</p></AppShell>);
    const trigger = screen.getByRole("button", { name: "Buka menu navigasi" });
    expect(screen.queryByRole("navigation", { name: "Navigasi seluler" })).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const navigation = screen.getByRole("navigation", { name: "Navigasi seluler" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(navigation).toBeInTheDocument();
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("keeps authentication outside workspace navigation", () => {
    currentPath = "/masuk";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Unauthorized", { status: 401 })));
    renderWithQuery(<AppShell><h1>Masuk ke akun warga</h1></AppShell>);
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Sidebar navigasi" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Buka menu navigasi" })).not.toBeInTheDocument();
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
    expect(screen.getByRole("region", { name: "Peta sebaran insiden publik" })).toBeInTheDocument();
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

  it("renders visual bounding box SVG overlay and toggles for AI objects in AiAssessmentViewer", async () => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: vi.fn(() => "blob:http://localhost/mock-image"),
      revokeObjectURL: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Blob(["mock-jpeg"], { type: "image/jpeg" }), { status: 200 }))
    );

    render(
      <AiAssessmentViewer
        media={{ id: "media-jfif-1", width: 600, height: 338, kind: "citizen_evidence" }}
        assessment={{
          id: "assess-1",
          report_id: "rep-1",
          model_version: "road-pdd2026-v1",
          status: "succeeded",
          visual_score: 30.66,
          features: { road_roi_ratio: 0.962 },
          objects: [
            {
              class: "pothole",
              confidence: 0.9138,
              bbox_xyxy: [268, 284, 361, 311],
              area_pixels: 1133,
              mask_rle: { encoding: "coco_row_major_rle_v1", size: [512, 512], counts: [100, 10, 262034] },
            },
          ],
          quality_flags: [],
          explanation: "Terdeteksi 1 area indikatif kerusakan jalan.",
          created_at: "2026-12-08T03:07:55Z",
        }}
      />
    );

    expect(screen.getByText(/Visualisasi Deteksi AI \(1 objek\)/i)).toBeInTheDocument();
    const boxToggle = screen.getByRole("button", { name: /Kotak Deteksi/i });
    expect(boxToggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Mask Segmentasi/i })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const svgOverlay = await waitFor(() => screen.getByLabelText(/Overlay kotak deteksi AI/i));
    expect(svgOverlay).toHaveAttribute("viewBox", "0 0 600 338");
    expect(screen.getByText(/pothole 91%/i)).toBeInTheDocument();

    fireEvent.click(boxToggle);
    expect(boxToggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByLabelText(/Overlay kotak deteksi AI/i)).not.toBeInTheDocument();
  });

  it("splits AppShell navigation strictly by authorization role (guest, citizen, operator, observer)", async () => {
    // 1. Guest (401 on /me/context)
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 }))
    );
    const view = renderWithQuery(
      <AppShell>
        <div>Isi Guest</div>
      </AppShell>
    );
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Daftar warga/i })).toBeInTheDocument()
    );
    expect(screen.getByRole("link", { name: "Masuk" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Antrean operasional/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Analitik kota" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Laporan saya/i })).not.toBeInTheDocument();

    // 2. Citizen
    view.unmount();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/api/v1/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "cit-nav",
                role: "citizen",
                email_verified: true,
                mfa_verified_in_session: false,
              },
              meta: { request_id: "nav-cit" },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );
    const citView = renderWithQuery(
      <AppShell>
        <div>Isi Citizen</div>
      </AppShell>
    );
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Laporan saya/i })).toBeInTheDocument()
    );
    expect(screen.getByRole("link", { name: "Notifikasi" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keluar" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Antrean operasional/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Analitik kota" })).not.toBeInTheDocument();

    // 3. Operator in the operational workspace
    currentPath = "/ops";
    citView.unmount();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/api/v1/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "op-nav",
                role: "operator",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "nav-op" },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );
    const opView = renderWithQuery(
      <AppShell>
        <div>Isi Operator</div>
      </AppShell>
    );
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Antrean operasional/i })).toBeInTheDocument()
    );
    expect(screen.getByRole("link", { name: "Analitik kota" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Status akses/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Portal publik/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Lapor masalah/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Notifikasi" })).not.toBeInTheDocument();

    // 4. Observer in the analytics workspace
    currentPath = "/analitik";
    opView.unmount();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes("/api/v1/me/context")) {
          return new Response(
            JSON.stringify({
              data: {
                subject: "obs-nav",
                role: "observer",
                email_verified: true,
                mfa_verified_in_session: true,
              },
              meta: { request_id: "nav-obs" },
            })
          );
        }
        return new Response("Not Found", { status: 404 });
      })
    );
    renderWithQuery(
      <AppShell>
        <div>Isi Observer</div>
      </AppShell>
    );
    await waitFor(() =>
      expect(screen.getByRole("link", { name: "Analitik kota" })).toBeInTheDocument()
    );
    expect(screen.getByRole("link", { name: /Antrean.*hanya baca/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Status akses/i })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Lapor masalah/i })).not.toBeInTheDocument();
  });
});
