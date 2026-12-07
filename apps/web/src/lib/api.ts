import { getAccessToken, refreshAccessToken } from "./auth";
import type {
  ActorContext,
  ApiCollection,
  ApiErrorEnvelope,
  ApiSuccess,
  CitizenReportDetail,
  CitizenReportSummary,
  CreateReportPayload,
  CreateReportResponse,
  NearbyCandidate,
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
