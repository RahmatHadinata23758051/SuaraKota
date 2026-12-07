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

export interface CitizenReopenSummary {
  reopen_request_id: string;
  incident_id: string;
  public_ref: string;
  incident_status: string;
  cycle: number;
  reason: string;
  status: string;
  decision_reason: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface OpsQueueItem {
  id: string;
  public_ref: string;
  category: string;
  category_label: string;
  status: string;
  visibility: string;
  cycle: number;
  revision: number;
  public_title: string | null;
  system_priority: number | null;
  effective_priority: number | null;
  unknown_score: boolean;
  critical_flag: boolean;
  report_count: number;
  pending_reopen_count: number;
  created_at: string;
}

export interface OpsAssignmentSummary {
  assignment_id: string;
  purpose: string;
  claimed_at: string;
  released_at: string | null;
  release_reason: string | null;
  incident_id: string;
  public_ref: string;
  category: string;
  category_label: string;
  status: string;
  visibility: string;
  cycle: number;
  revision: number;
  public_title: string | null;
  effective_priority: number | null;
  critical_flag: boolean;
}

export interface OpsAssessment {
  id: string;
  report_id: string;
  model_version: string;
  status: "succeeded" | "unable_to_assess" | "failed" | "not_applicable" | string;
  visual_score: number | null;
  features: {
    roi_pixels?: number;
    roi_method?: string;
    road_roi_ratio?: number;
    ground_roi_ratio?: number;
    damage_union_pixels?: number;
    largest_damage_pixels?: number;
    object_count?: number;
    occupied_grid_cells?: number;
    active_roi_grid_cells?: number;
    sharpness?: number;
    scoring_version?: string;
    vsi_components?: {
      scoring_version?: string;
      A?: number;
      T?: number;
      N?: number;
      M?: number;
      D?: number;
      occupied_cells?: number;
      active_roi_cells?: number;
      level?: string;
    };
  } | null;
  objects: Array<{
    class: string;
    confidence: number;
    bbox_xyxy?: number[];
    area_pixels?: number;
    mask_ref?: string;
  }> | null;
  quality_flags: string[] | null;
  explanation: string;
  created_at: string;
}

export interface PriorityBreakdown {
  scoring_version: string;
  s_visual: number | null;
  c_confirmation: number;
  r_risk: number | null;
  w_aging: number;
  priority: number | null;
  level: string | null;
  distinct_accepted_citizens: number;
  elapsed_open_days: number;
  risk_level: string | null;
  incomplete: boolean;
  missing_components: string[];
}

export interface OpsIncidentDetail {
  id: string;
  public_ref: string;
  category: string;
  category_label: string;
  location: { lat: number; lng: number };
  status: string;
  visibility: string;
  cycle: number;
  revision: number;
  public_title: string | null;
  agency_text: string | null;
  system_priority: number | null;
  effective_priority: number | null;
  manual_override_active: boolean;
  critical_flag: boolean;
  priority_breakdown?: PriorityBreakdown | null;
  published_at: string | null;
  verified_at: string | null;
  resolved_at: string | null;
  created_at: string;
  active_assignment: {
    assignment_id: string;
    operator_id: string;
    is_mine: boolean;
    purpose: string;
    claimed_at: string;
  } | null;
  reports: Array<{
    id: string;
    reference: string;
    cycle: number;
    review_state: string;
    review_reason: string | null;
    description: string | null;
    lat: number;
    lng: number;
    gps_accuracy_m: number | null;
    location_source: string;
    created_at: string;
  }>;
  media: Array<{
    id: string;
    report_id: string | null;
    incident_id: string | null;
    reopen_request_id: string | null;
    kind: string;
    moderation_state: string;
    width: number;
    height: number;
  }>;
  assessments?: OpsAssessment[];
  reopen_requests: Array<{
    id: string;
    cycle: number;
    reason: string;
    status: string;
    decision_reason: string | null;
    decided_at: string | null;
    created_at: string;
  }>;
  status_events: Array<{
    id: string;
    cycle: number;
    from_status: string | null;
    to_status: string;
    actor_subject: string | null;
    reason: string | null;
    occurred_at: string;
  }>;
  audit_events: Array<{
    id: string;
    actor_subject: string | null;
    actor_role: string;
    action: string;
    entity_type: string;
    entity_id: string | null;
    safe_diff: unknown;
    occurred_at: string;
  }>;
}
