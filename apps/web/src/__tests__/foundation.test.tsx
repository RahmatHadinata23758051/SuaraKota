import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StatusBadge } from "../components/StatusBadge";
import { clearAccessToken, getAccessToken, setAccessToken } from "../lib/auth";
import { HomePage } from "../routes/HomePage";
import { RegisterPage } from "../routes/RegisterPage";

vi.mock("@tanstack/react-router", async () => {
  const actual = await vi.importActual<typeof import("@tanstack/react-router")>(
    "@tanstack/react-router"
  );
  return {
    ...actual,
    useSearch: () => ({}),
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

describe("SuaraKota M1 Frontend Foundations", () => {
  beforeEach(() => {
    clearAccessToken();
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("keeps bearer JWT strictly in module memory and never writes to Web Storage", () => {
    setAccessToken("eyJhbGciOiJSUzI1NiJ9.mock.sig");
    expect(getAccessToken()).toBe("eyJhbGciOiJSUzI1NiJ9.mock.sig");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    clearAccessToken();
    expect(getAccessToken()).toBeNull();
  });

  it("renders Indonesian lifecycle status badges accurately", () => {
    render(
      <div>
        <StatusBadge status="submitted" />
        <StatusBadge status="verified" />
        <StatusBadge status="in_progress" />
        <StatusBadge status="resolved" />
      </div>
    );
    expect(screen.getByText("Diterima")).toBeInTheDocument();
    expect(screen.getByText("Terverifikasi")).toBeInTheDocument();
    expect(screen.getByText("Ditangani")).toBeInTheDocument();
    expect(screen.getByText("Selesai")).toBeInTheDocument();
  });

  it("renders honest empty state when zero published incidents exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/categories")) {
          return new Response(
            JSON.stringify({
              data: [{ code: "road_damage", label: "Jalan Rusak", ai_enabled: true }],
              meta: { request_id: "req-1" },
            })
          );
        }
        if (url.includes("/public/summary")) {
          return new Response(
            JSON.stringify({
              data: {
                total_published: 0,
                by_status: { verified: 0, in_progress: 0, resolved: 0 },
                generated_at: "2026-12-07T00:00:00Z",
              },
              meta: { request_id: "req-2" },
            })
          );
        }
        return new Response(
          JSON.stringify({
            data: [],
            meta: { request_id: "req-3", next_cursor: null },
          })
        );
      })
    );

    renderWithQuery(<HomePage />);
    await waitFor(() => {
      expect(
        screen.getByText("Belum ada laporan terverifikasi yang dipublikasikan.")
      ).toBeInTheDocument();
    });
  });

  it("renders accessible citizen registration labels with explicit phone no-OTP notice", () => {
    renderWithQuery(<RegisterPage />);
    expect(screen.getByLabelText("Nama Lengkap")).toBeInTheDocument();
    expect(screen.getByLabelText("Alamat Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Nomor Telepon Kontak")).toBeInTheDocument();
    expect(screen.getByText(/tanpa verifikasi SMS OTP/i)).toBeInTheDocument();
  });

  it("distinguishes unavailable summary data from actual zero counts", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/public/summary")) return new Response("Unavailable", { status: 503 });
      return new Response(JSON.stringify({ data: [], meta: { request_id: "summary-error" } }));
    }));
    renderWithQuery(<HomePage />);
    await screen.findByText(/Ringkasan belum tersedia/i);
    const summary = within(screen.getByRole("region", { name: "Ringkasan insiden yang dipublikasikan" }));
    expect(summary.getAllByText("—")).toHaveLength(4);
    expect(summary.queryByText("0")).not.toBeInTheDocument();
    expect(summary.getByRole("button", { name: "Coba lagi" })).toBeInTheDocument();
  });
});
