import { createRootRoute, createRoute, createRouter, Outlet } from "@tanstack/react-router";
import { AppShell } from "./components/AppShell";
import { parseAuthSearch } from "./lib/login-flow";
import { HomePage } from "./routes/HomePage";
import { IncidentDetailPage } from "./routes/IncidentDetailPage";
import { LoginPage } from "./routes/LoginPage";
import { MyReportDetailPage } from "./routes/MyReportDetailPage";
import { MyReportsPage } from "./routes/MyReportsPage";
import { NotificationsPage } from "./routes/NotificationsPage";
import { ObserverAnalyticsPage } from "./routes/ObserverAnalyticsPage";
import { ObserverIncidentDetailPage } from "./routes/ObserverIncidentDetailPage";
import { OpsIncidentPage } from "./routes/OpsIncidentPage";
import { OpsQueuePage } from "./routes/OpsQueuePage";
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
  validateSearch: parseAuthSearch,
  component: LoginPage,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/daftar",
  validateSearch: parseAuthSearch,
  component: RegisterPage,
});

const internalRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/internal",
  validateSearch: parseAuthSearch,
  component: StaffGatePage,
});

const opsQueueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ops",
  component: OpsQueuePage,
});

const opsIncidentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/ops/insiden/$incidentId",
  component: OpsIncidentPage,
});

const notificationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/notifikasi",
  component: NotificationsPage,
});

const observerAnalyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analitik",
  component: ObserverAnalyticsPage,
});

const observerIncidentDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/analitik/insiden/$incidentId",
  component: ObserverIncidentDetailPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  incidentDetailRoute,
  reportCreateRoute,
  myReportsRoute,
  myReportDetailRoute,
  notificationsRoute,
  loginRoute,
  registerRoute,
  internalRoute,
  opsQueueRoute,
  opsIncidentRoute,
  observerAnalyticsRoute,
  observerIncidentDetailRoute,
]);

export const router = createRouter({ routeTree });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
