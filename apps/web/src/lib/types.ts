export type AppRole = "citizen" | "operator" | "observer";

export type IncidentStatus =
  | "submitted"
  | "under_review"
  | "verified"
  | "rejected"
  | "in_progress"
  | "resolved";

export type LocationSource = "gps" | "gps_adjusted" | "manual_pin";

export interface PublicCategory {
  code: string;
  label: string;
  ai_enabled: boolean;
}

export interface PublicSummary {
  total_published: number;
  by_status: Record<string, number>;
  generated_at: string;
}

export interface PublicIncidentSummary {
  public_ref: string;
  category: string;
  title: string;
  location: {
    lat: number;
    lng: number;
  };
  status: IncidentStatus | string;
  published_at: string | null;
  created_at: string;
  community_count: number;
}

export interface PublicTimelineItem {
  status: string;
  summary: string;
  published_at: string;
}

export interface PublicMediaRef {
  id: string;
  kind: string;
}

export interface PublicIncidentDetail {
  public_ref: string;
  category: string;
  title: string;
  location: {
    lat: number;
    lng: number;
  };
  status: IncidentStatus | string;
  published_at: string | null;
  last_update_at: string;
  community_count: number;
  timeline: PublicTimelineItem[];
  media: PublicMediaRef[];
}

export interface NearbyCandidate {
  public_ref: string;
  category: string;
  title: string;
  status: string;
  location: {
    lat: number;
    lng: number;
  };
  distance_m: number;
  created_at: string;
}

export interface StagedMediaResult {
  media_id: string;
  sha256: string;
  derivative_sha256: string;
  width: number;
  height: number;
  expires_at: string;
}

export interface CreateReportPayload {
  category: string;
  location: {
    lat: number;
    lng: number;
    accuracy_m: number | null;
    source: LocationSource;
  };
  media_ids: string[];
  description: string | null;
  existing_incident_ref: string | null;
}

export interface CreateReportResponse {
  report_id: string;
  reference: string;
  incident_id: string;
  public_ref: string;
  report_state: string;
  incident_status: string;
  linked_existing: boolean;
  ai_job_status: string;
  job_id: string | null;
}

export interface CitizenReportSummary {
  report_id: string;
  reference: string;
  category: string;
  category_label: string;
  review_state: string;
  review_reason: string | null;
  description: string | null;
  location: {
    lat: number;
    lng: number;
    accuracy_m: number | null;
    source: string;
  };
  created_at: string;
  incident: {
    public_ref: string;
    status: string;
    visibility: string;
    title: string | null;
  };
}

export interface CitizenMediaRef {
  id: string;
  kind: string;
  moderation_state: string;
  width: number;
  height: number;
}

export interface CitizenReportDetail extends CitizenReportSummary {
  media: CitizenMediaRef[];
  public_timeline: PublicTimelineItem[];
}

export interface ApiSuccess<T> {
  data: T;
  meta: {
    request_id: string;
  };
}

export interface ApiCollection<T> {
  data: T[];
  meta: {
    request_id: string;
    next_cursor: string | null;
  };
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    request_id?: string;
  };
}

export interface ActorContext {
  subject: string;
  role: AppRole;
  email_verified: boolean;
  mfa_verified_in_session: boolean;
}
