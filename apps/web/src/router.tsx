import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { AppShell } from "./components/AppShell";
import { HomePage } from "./routes/HomePage";
import { IncidentDetailPage } from "./routes/IncidentDetailPage";
import { LoginPage } from "./routes/LoginPage";
import { MyReportDetailPage } from "./routes/MyReportDetailPage";
import { MyReportsPage } from "./routes/MyReportsPage";
import { RegisterPage } from "./routes/RegisterPage";
import { ReportCreatePage } from "./routes/ReportCreatePage";
import { StaffGatePage } from "./routes/StaffGatePage";

const rootRoute = createRootRoute({
  component: () => (
    <AppShell>
      <Outlet />
    </AppShell>
  ),
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: HomePage,
});

const incidentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/insiden/$publicRef",
  component: IncidentDetailPage,
});

const reportCreateRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/lapor",
  component: ReportCreatePage,
});

const myReportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/laporan-saya",
  component: MyReportsPage,
});

const myReportDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/laporan-saya/$reportId",
  component: MyReportDetailPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/masuk",
  component: LoginPage,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daftar",
  component: RegisterPage,
});

const internalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/internal",
  component: StaffGatePage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  incidentDetailRoute,
  reportCreateRoute,
  myReportsRoute,
  myReportDetailRoute,
  loginRoute,
  registerRoute,
  internalRoute,
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
