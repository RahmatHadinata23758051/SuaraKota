import { getAccessToken, refreshAccessToken } from "./auth";
import type {
  ActorContext,
  ApiCollection,
  ApiErrorEnvelope,
  ApiSuccess,
  PublicCategory,
  PublicIncidentSummary,
  PublicSummary,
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
  limit?: number;
}): Promise<ApiCollection<PublicIncidentSummary>> {
  const search = new URLSearchParams();
  if (params?.category) search.set("category", params.category);
  if (params?.status) search.set("status", params.status);
  if (params?.limit) search.set("limit", String(params.limit));
  const qs = search.toString();
  return fetchJson<ApiCollection<PublicIncidentSummary>>(
    qs ? `/api/v1/public/incidents?${qs}` : "/api/v1/public/incidents"
  );
}

export async function getActorContext(): Promise<ActorContext> {
  let token = getAccessToken();
  if (!token) {
    token = await refreshAccessToken();
  }
  if (!token) {
    throw new ApiRequestError(401, "UNAUTHENTICATED", "Anda belum masuk ke akun SuaraKota.");
  }
  const res = await fetchJson<ApiSuccess<ActorContext>>("/api/v1/me/context", {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  return res.data;
}
