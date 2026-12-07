export type AppRole = "citizen" | "operator" | "observer";

export type IncidentStatus =
  | "submitted"
  | "under_review"
  | "verified"
  | "rejected"
  | "in_progress"
  | "resolved";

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
