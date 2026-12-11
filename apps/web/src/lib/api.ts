import { getAccessToken, refreshAccessToken } from "./auth";
import type {
  ActorContext,
  AnalyticsCategoryItem,
  AnalyticsFilterParams,
  AnalyticsGeospatial,
  AnalyticsIncidentDetail,
  AnalyticsOperatorsResponse,
  AnalyticsOverview,
  AnalyticsTimeseries,
  ApiCollection,
  ApiErrorEnvelope,
  ApiSuccess,
  CitizenReopenSummary,
  CitizenReportDetail,
  CitizenReportSummary,
  CreateReportPayload,
  CreateReportResponse,
  NearbyCandidate,
  NotificationCollection,
  OpsAssignmentSummary,
  OpsCandidateItem,
  OpsIncidentDetail,
  OpsQueueItem,
  PublicCategory,
  PublicIncidentDetail,
  PublicIncidentSummary,
  PublicSummary,
  StagedMediaResult,
} from "./types";

export class ApiRequestError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const raw = await res.text();
    try {
      const err = JSON.parse(raw) as ApiErrorEnvelope;
      throw new ApiRequestError(
        res.status,
        err.error?.code ?? "HTTP_ERROR",
        err.error?.message ?? `Permintaan gagal (${res.status})`
      );
    } catch (inner) {
      if (inner instanceof ApiRequestError) throw inner;
      throw new ApiRequestError(res.status, "HTTP_ERROR", raw || `Permintaan gagal (${res.status})`);
    }
  }
  return (await res.json()) as T;
}

async function requireBearerToken(): Promise<string> {
  let token = getAccessToken();
  if (!token) {
    token = await refreshAccessToken();
  }
  if (!token) {
    throw new ApiRequestError(401, "UNAUTHENTICATED", "Anda belum masuk ke akun SuaraKota.");
  }
  return token;
}

export async function getCategories(): Promise<PublicCategory[]> {
  const res = await fetchJson<ApiSuccess<PublicCategory[]>>("/api/v1/categories");
  return res.data;
}

export async function getPublicSummary(): Promise<PublicSummary> {
  const res = await fetchJson<ApiSuccess<PublicSummary>>("/api/v1/public/summary");
  return res.data;
}

export async function getPublicIncidents(params?: {
  category?: string;
  status?: string;
  bbox?: string;
  limit?: number;
  cursor?: string;
}): Promise<ApiCollection<PublicIncidentSummary>> {
  const search = new URLSearchParams();
  if (params?.category) search.set("category", params.category);
  if (params?.status) search.set("status", params.status);
  if (params?.bbox) search.set("bbox", params.bbox);
  if (params?.limit) search.set("limit", String(params.limit));
  if (params?.cursor) search.set("cursor", params.cursor);
  const qs = search.toString();
  return fetchJson<ApiCollection<PublicIncidentSummary>>(
    qs ? `/api/v1/public/incidents?${qs}` : "/api/v1/public/incidents"
  );
}

export async function getPublicIncidentDetail(publicRef: string): Promise<PublicIncidentDetail> {
  const res = await fetchJson<ApiSuccess<PublicIncidentDetail>>(
    `/api/v1/public/incidents/${encodeURIComponent(publicRef)}`
  );
  return res.data;
}

export async function getNearbyCandidates(params: {
  lat: number;
  lng: number;
  category: string;
  radius_m?: number;
}): Promise<NearbyCandidate[]> {
  const search = new URLSearchParams({
    lat: String(params.lat),
    lng: String(params.lng),
    category: params.category,
  });
  if (params.radius_m !== undefined) {
    search.set("radius_m", String(params.radius_m));
  }
  const res = await fetchJson<{ data: NearbyCandidate[] }>(
    `/api/v1/public/incidents/nearby?${search.toString()}`
  );
  return res.data;
}

export async function getActorContext(): Promise<ActorContext> {
  const token = await requireBearerToken();
  const res = await fetchJson<ApiSuccess<ActorContext>>("/api/v1/me/context", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  return res.data;
}

export async function uploadStagedMedia(file: File): Promise<StagedMediaResult> {
  const token = await requireBearerToken();
  const form = new FormData();
  form.append("file", file);
  const res = await fetchJson<ApiSuccess<StagedMediaResult>>("/api/v1/media/staged", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });
  return res.data;
}

export async function submitReport(
  payload: CreateReportPayload,
  idempotencyKey: string
): Promise<CreateReportResponse> {
  const token = await requireBearerToken();
  const res = await fetchJson<ApiSuccess<CreateReportResponse>>("/api/v1/reports", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(payload),
  });
  return res.data;
}

export async function getMyReports(params?: {
  limit?: number;
  cursor?: string;
}): Promise<ApiCollection<CitizenReportSummary>> {
  const token = await requireBearerToken();
  const search = new URLSearchParams();
  if (params?.limit) search.set("limit", String(params.limit));
  if (params?.cursor) search.set("cursor", params.cursor);
  const qs = search.toString();
  return fetchJson<ApiCollection<CitizenReportSummary>>(
    qs ? `/api/v1/me/reports?${qs}` : "/api/v1/me/reports",
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
}

export async function getMyReportDetail(reportId: string): Promise<CitizenReportDetail> {
  const token = await requireBearerToken();
  const res = await fetchJson<ApiSuccess<CitizenReportDetail>>(
    `/api/v1/me/reports/${encodeURIComponent(reportId)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return res.data;
}

export async function fetchAuthorizedMediaObjectUrl(mediaId: string): Promise<string> {
  const token = getAccessToken();
  const headers: Record<string, string> = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`/api/v1/media/${encodeURIComponent(mediaId)}`, { headers });
  if (!res.ok) {
    throw new ApiRequestError(res.status, "MEDIA_FETCH_FAILED", "Gagal memuat media.");
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

async function authJson<T>(
  url: string,
  method: "GET" | "POST",
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<T> {
  const token = await requireBearerToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    ...(extraHeaders ?? {}),
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetchJson<ApiSuccess<T>>(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return res.data;
}

export async function createReopenRequest(
  publicRef: string,
  payload: { reason: string; media_ids: string[] },
  idempotencyKey: string
): Promise<{
  reopen_request_id: string;
  incident_id: string;
  public_ref: string;
  cycle: number;
  status: string;
  incident_status: string;
}> {
  return authJson(
    `/api/v1/public/incidents/${encodeURIComponent(publicRef)}/reopen-requests`,
    "POST",
    payload,
    { "Idempotency-Key": idempotencyKey }
  );
}

export async function getMyReopenRequests(): Promise<CitizenReopenSummary[]> {
  return authJson<CitizenReopenSummary[]>("/api/v1/me/reopen-requests", "GET");
}

export async function getOpsQueue(sort?: "newest" | "priority"): Promise<OpsQueueItem[]> {
  const qs = sort === "priority" ? "?limit=100&sort=priority" : "?limit=100";
  return authJson<OpsQueueItem[]>(`/api/v1/ops/queue${qs}`, "GET");
}

export async function getMyAssignments(): Promise<OpsAssignmentSummary[]> {
  return authJson<OpsAssignmentSummary[]>("/api/v1/ops/my-assignments", "GET");
}

export async function getOpsIncidentDetail(incidentId: string): Promise<OpsIncidentDetail> {
  return authJson<OpsIncidentDetail>(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}`,
    "GET"
  );
}

export async function getOpsIncidentCandidates(
  incidentId: string,
  radiusM?: number
): Promise<OpsCandidateItem[]> {
  const qs = radiusM !== undefined ? `?radius_m=${encodeURIComponent(String(radiusM))}` : "";
  return authJson<OpsCandidateItem[]>(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/candidates${qs}`,
    "GET"
  );
}

export async function claimIncident(incidentId: string, revision: number): Promise<unknown> {
  return authJson(`/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/claim`, "POST", {
    revision,
  });
}

export async function releaseIncident(
  incidentId: string,
  revision: number,
  reason: string
): Promise<unknown> {
  return authJson(`/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/release`, "POST", {
    revision,
    reason,
  });
}

export async function reviewReport(
  reportId: string,
  decision: "accepted" | "rejected",
  reason?: string
): Promise<unknown> {
  return authJson(`/api/v1/ops/reports/${encodeURIComponent(reportId)}/review`, "POST", {
    decision,
    reason: reason ?? null,
  });
}

export async function moderateMedia(
  mediaId: string,
  decision: "approved" | "rejected" | "revoked",
  reason?: string,
  incidentId?: string
): Promise<unknown> {
  return authJson(`/api/v1/ops/media/${encodeURIComponent(mediaId)}/moderate`, "POST", {
    decision,
    reason: reason ?? null,
    incident_id: incidentId ?? null,
  });
}

export async function verifyIncident(
  incidentId: string,
  payload: {
    revision: number;
    public_title: string;
    public_summary: string;
    approve_report_ids: string[];
    approve_media_ids: string[];
  }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/verify`,
    "POST",
    payload
  );
}

export async function rejectIncident(
  incidentId: string,
  payload: { revision: number; reason: string; public_withdrawal_reason?: string }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/reject`,
    "POST",
    payload
  );
}

export async function startIncident(
  incidentId: string,
  payload: { revision: number; agency_text?: string; reason?: string; public_summary?: string }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/start`,
    "POST",
    payload
  );
}

export async function postIncidentUpdate(
  incidentId: string,
  payload: { revision: number; visibility: "internal" | "public"; summary: string }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/updates`,
    "POST",
    payload
  );
}

export async function resolveIncident(
  incidentId: string,
  payload: { revision: number; proof_media_ids: string[]; public_summary: string }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/resolve`,
    "POST",
    payload
  );
}

export async function setPriorityOverride(
  incidentId: string,
  payload: {
    revision: number;
    score: number | null;
    risk?: "low" | "moderate" | "high" | "critical" | null;
    critical_flag: boolean;
    reason: string;
  }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/priority-override`,
    "POST",
    payload
  );
}

export async function revokePriorityOverride(
  incidentId: string,
  revision: number,
  reason: string
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/incidents/${encodeURIComponent(incidentId)}/priority-override/revoke`,
    "POST",
    { revision, reason }
  );
}

export async function decideReopenRequest(
  reopenRequestId: string,
  payload: { revision: number; decision: "approved" | "rejected"; reason: string }
): Promise<unknown> {
  return authJson(
    `/api/v1/ops/reopen-requests/${encodeURIComponent(reopenRequestId)}/decision`,
    "POST",
    payload
  );
}

export async function getMyNotifications(params?: {
  limit?: number;
  cursor?: string;
  unread_only?: boolean;
}): Promise<NotificationCollection> {
  const token = await requireBearerToken();
  const search = new URLSearchParams();
  if (params?.limit) search.set("limit", String(params.limit));
  if (params?.cursor) search.set("cursor", params.cursor);
  if (params?.unread_only) search.set("unread_only", "true");
  const qs = search.toString();
  return fetchJson<NotificationCollection>(
    qs ? `/api/v1/me/notifications?${qs}` : "/api/v1/me/notifications",
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
}

export async function markNotificationRead(
  notificationId: string
): Promise<{ id: string; read_at: string }> {
  return authJson<{ id: string; read_at: string }>(
    `/api/v1/me/notifications/${encodeURIComponent(notificationId)}/read`,
    "POST"
  );
}

function buildAnalyticsQuery(params?: AnalyticsFilterParams): string {
  const search = new URLSearchParams();
  if (params?.from) search.set("from", params.from);
  if (params?.to) search.set("to", params.to);
  if (params?.category) search.set("category", params.category);
  if (params?.status) search.set("status", params.status);
  if (params?.bbox) search.set("bbox", params.bbox);
  const qs = search.toString();
  return qs ? `?${qs}` : "";
}

export async function getAnalyticsOverview(
  params?: AnalyticsFilterParams
): Promise<AnalyticsOverview> {
  return authJson<AnalyticsOverview>(
    `/api/v1/analytics/overview${buildAnalyticsQuery(params)}`,
    "GET"
  );
}

export async function getAnalyticsTimeseries(
  params?: AnalyticsFilterParams
): Promise<AnalyticsTimeseries> {
  return authJson<AnalyticsTimeseries>(
    `/api/v1/analytics/timeseries${buildAnalyticsQuery(params)}`,
    "GET"
  );
}

export async function getAnalyticsCategories(
  params?: AnalyticsFilterParams
): Promise<AnalyticsCategoryItem[]> {
  return authJson<AnalyticsCategoryItem[]>(
    `/api/v1/analytics/categories${buildAnalyticsQuery(params)}`,
    "GET"
  );
}

export async function getAnalyticsGeospatial(
  params?: AnalyticsFilterParams
): Promise<AnalyticsGeospatial> {
  return authJson<AnalyticsGeospatial>(
    `/api/v1/analytics/geospatial${buildAnalyticsQuery(params)}`,
    "GET"
  );
}

export async function getAnalyticsOperators(
  params?: AnalyticsFilterParams
): Promise<AnalyticsOperatorsResponse> {
  return authJson<AnalyticsOperatorsResponse>(
    `/api/v1/analytics/operators${buildAnalyticsQuery(params)}`,
    "GET"
  );
}

export async function getAnalyticsIncidentDetail(
  incidentId: string
): Promise<AnalyticsIncidentDetail> {
  return authJson<AnalyticsIncidentDetail>(
    `/api/v1/analytics/incidents/${encodeURIComponent(incidentId)}`,
    "GET"
  );
}

export async function downloadAnalyticsCsvExport(params?: AnalyticsFilterParams): Promise<Blob> {
  const token = await requireBearerToken();
  const res = await fetch(`/api/v1/analytics/export${buildAnalyticsQuery(params)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    const raw = await res.text();
    try {
      const err = JSON.parse(raw) as ApiErrorEnvelope;
      throw new ApiRequestError(
        res.status,
        err.error?.code ?? "HTTP_ERROR",
        err.error?.message ?? `Ekspor CSV gagal (${res.status})`
      );
    } catch (inner) {
      if (inner instanceof ApiRequestError) throw inner;
      throw new ApiRequestError(res.status, "HTTP_ERROR", raw || `Ekspor CSV gagal (${res.status})`);
    }
  }
  return res.blob();
}
