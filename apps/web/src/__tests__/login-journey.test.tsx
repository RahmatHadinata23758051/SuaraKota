import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearAccessToken } from "../lib/auth";
import { loginDestination, parseAuthSearch, safeReturnTo } from "../lib/login-flow";
import type { ActorContext } from "../lib/types";
import { LoginPage } from "../routes/LoginPage";
import { RegisterPage } from "../routes/RegisterPage";

const routing = vi.hoisted(() => ({ search: {} as Record<string, unknown>, navigate: vi.fn(async () => {}) }));
vi.mock("@tanstack/react-router", async () => ({
  ...(await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router")),
  useSearch: () => routing.search,
  useNavigate: () => routing.navigate,
  Link: ({ children, to, search, ...rest }: { children: ReactNode; to: string; search?: Record<string, unknown>; className?: string }) => {
    const params = new URLSearchParams(Object.entries(search ?? {}).filter(([,v]) => v !== undefined).map(([k,v]) => [k,String(v)]));
    return <a {...rest} href={`${to}${params.size ? `?${params}` : ""}`}>{children}</a>;
  },
}));
const actor = (role: ActorContext["role"], mfa = false): ActorContext => ({ subject: "synthetic-user", role, email_verified: true, mfa_verified_in_session: mfa });
function renderPage(page: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={queryClient}>{page}</QueryClientProvider>);
}
function stubIdentity(account: ActorContext, options: { challenge?: boolean; reject?: boolean } = {}) {
  let signedIn = false;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/sign-in/email")) {
      if (options.reject) return new Response(JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD" }), { status: 401 });
      signedIn = !options.challenge;
      return new Response(JSON.stringify({ twoFactorRedirect: Boolean(options.challenge) }));
    }
    if (path.endsWith("/verify-totp")) { signedIn = true; return new Response("{}"); }
    if (path.endsWith("/token")) return signedIn ? new Response(JSON.stringify({ token: "synthetic-token" })) : new Response("Unauthorized", { status: 401 });
    if (path.endsWith("/me/context")) return new Response(JSON.stringify({ data: account }));
    return new Response("{}");
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
async function fillLogin() {
  await waitFor(() => expect(screen.getByRole("button", { name: "Masuk dan lanjutkan" })).toBeEnabled());
  fireEvent.change(screen.getByLabelText("Alamat Email"), { target: { value: "warga@example.test" } });
  fireEvent.change(screen.getByLabelText("Kata Sandi"), { target: { value: "SyntheticPassword123!" } });
  fireEvent.click(screen.getByRole("button", { name: "Masuk dan lanjutkan" }));
}

beforeEach(() => { vi.restoreAllMocks(); clearAccessToken(); routing.search = {}; routing.navigate.mockClear(); });

describe("safe account journeys", () => {
  it.each(["https://evil.test", "//evil.test", "/\\evil.test", "/%2fevil", "/masuk", "/ops?next=https://evil.test", "/lapor#external"])("rejects unsafe or recursive return target %s", target => {
    expect(safeReturnTo(target)).toBeUndefined();
  });
  it("uses current server role and MFA assurance for the destination", () => {
    expect(loginDestination(actor("citizen"), "/ops")).toBe("/laporan-saya");
    expect(loginDestination(actor("citizen"), "/lapor")).toBe("/lapor");
    expect(loginDestination(actor("operator"), "/ops/insiden/abc")).toBe("/internal");
    expect(loginDestination(actor("operator", true))).toBe("/ops");
    expect(loginDestination(actor("observer", true), "/lapor")).toBe("/analitik");
    expect(loginDestination(actor("citizen"), "/insiden/SK-001")).toBe("/insiden/SK-001");
    expect(parseAuthSearch({ returnTo: "https://evil.test", access: "admin" })).toMatchObject({ returnTo: undefined });
  });
  it("routes a verified citizen to the role landing page after login", async () => {
    routing.search = { returnTo: "/lapor" };
    stubIdentity(actor("citizen")); renderPage(<LoginPage />);
    await fillLogin();
    await waitFor(() => expect(routing.navigate).toHaveBeenCalledWith({ to: "/laporan-saya", replace: true }));
  });
  it("keeps authentication errors actionable, focused, and on the current page", async () => {
    stubIdentity(actor("citizen"), { reject: true }); renderPage(<LoginPage />);
    await fillLogin();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Email atau kata sandi belum sesuai");
    await waitFor(() => expect(alert).toHaveFocus());
    expect(routing.navigate).not.toHaveBeenCalled();
  });
  it("ignores the legacy access query and presents one neutral login", async () => {
    routing.search = { access: "staff" };
    stubIdentity(actor("citizen")); renderPage(<LoginPage />);
    expect(screen.getByRole("heading", { name: "Masuk ke SuaraKota" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Masuk petugas" })).not.toBeInTheDocument();
    expect(parseAuthSearch(routing.search)).not.toHaveProperty("access");
    await fillLogin();
    await waitFor(() => expect(routing.navigate).toHaveBeenCalledWith({ to: "/laporan-saya", replace: true }));
  });
  it("offers verification recovery without treating a query flag as verified identity", async () => {
    routing.search = { verified: "true", returnTo: "/lapor" };
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input); calls.push(url);
      if (url.endsWith("/sign-in/email")) return new Response(JSON.stringify({ code: "EMAIL_NOT_VERIFIED" }), { status: 403 });
      if (url.endsWith("/send-verification-email")) return new Response("{}");
      return new Response("Unauthorized", { status: 401 });
    }));
    renderPage(<LoginPage />); await fillLogin();
    await screen.findByRole("heading", { name: "Verifikasi email Anda" });
    expect(routing.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Kirim ulang tautan verifikasi" }));
    await screen.findByText(/tautan baru telah diminta/i);
    expect(calls).toContain("/api/auth/send-verification-email");
  });
  it("waits for the authenticator step before entering the observer workspace", async () => {
    routing.search = {};
    stubIdentity(actor("observer", true), { challenge: true }); renderPage(<LoginPage />);
    await fillLogin();
    const code = await screen.findByLabelText("Kode autentikator");
    expect(code).toHaveFocus();
    expect(routing.navigate).not.toHaveBeenCalled();
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Verifikasi dan lanjutkan" }));
    await waitFor(() => expect(routing.navigate).toHaveBeenCalledWith({ to: "/analitik", replace: true }));
  });
  it("directs staff without current MFA to the existing verification gate", async () => {
    stubIdentity(actor("operator", false)); renderPage(<LoginPage />);
    await fillLogin();
    await waitFor(() => expect(routing.navigate).toHaveBeenCalledWith({ to: "/internal", replace: true }));
  });
  it.each([['operator', '/ops'], ['observer', '/analitik']] as const)("routes %s from the neutral login without inventing a TOTP challenge", async (role, destination) => {
    stubIdentity(actor(role, true)); renderPage(<LoginPage />);
    await fillLogin();
    await waitFor(() => expect(routing.navigate).toHaveBeenCalledWith({ to: destination, replace: true }));
    expect(screen.queryByLabelText("Kode autentikator")).not.toBeInTheDocument();
  });
  it("allows password inspection without submitting or changing the value", async () => {
    stubIdentity(actor("citizen")); renderPage(<LoginPage />);
    const password = screen.getByLabelText("Kata Sandi");
    fireEvent.change(password, { target: { value: "SyntheticPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Tampilkan kata sandi" }));
    expect(password).toHaveAttribute("type", "text");
    expect(password).toHaveValue("SyntheticPassword123!");
    expect(routing.navigate).not.toHaveBeenCalled();
  });
  it("preserves registration intent in verification callback and explains the next step", async () => {
    routing.search = { returnTo: "/lapor" };
    const requests: Array<{url:string; body:Record<string,unknown>}> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({url:String(input),body:JSON.parse(String(init?.body ?? "{}"))}); return new Response("{}");
    }));
    renderPage(<RegisterPage />);
    fireEvent.change(screen.getByLabelText("Nama Lengkap"),{target:{value:"Warga Sintetis"}});
    fireEvent.change(screen.getByLabelText("Alamat Email"),{target:{value:"warga@example.test"}});
    fireEvent.change(screen.getByLabelText("Nomor Telepon Kontak"),{target:{value:"081234567890"}});
    fireEvent.change(screen.getByLabelText("Kata Sandi (minimal 8 karakter)"),{target:{value:"SyntheticPassword123!"}});
    fireEvent.click(screen.getByRole("button",{name:"Buat akun warga"}));
    await screen.findByRole("heading",{name:"Periksa email Anda"});
    const callback = new URL(String(requests[0].body.callbackURL));
    expect(callback.origin).toBe(window.location.origin);
    expect(callback.searchParams.get("returnTo")).toBe("/lapor");
    expect(requests[0].body).not.toHaveProperty("role");
    expect(screen.getByRole("link",{name:"Masuk setelah verifikasi"})).toHaveAttribute("href","/masuk?returnTo=%2Flapor");
    expect(screen.getByText(/Pendaftaran akun belum mengirimkan laporan/i)).toBeInTheDocument();
  });
});
