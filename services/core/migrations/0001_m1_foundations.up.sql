-- SuaraKota M1 Foundations Migration (Up)
-- Idempotent across both fresh databases and upgraded M0 databases.

-- 1. Categories
CREATE TABLE IF NOT EXISTS app.categories (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text UNIQUE NOT NULL,
    label text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    ai_enabled boolean NOT NULL DEFAULT false,
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.categories ADD COLUMN IF NOT EXISTS config jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE app.categories ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

INSERT INTO app.categories (code, label, enabled, ai_enabled, config)
VALUES
    ('road_damage', 'Jalan Rusak', true, true, '{"nearby_default_radius_m": 15}'::jsonb),
    ('waste', 'Tumpukan Sampah', true, true, '{"nearby_default_radius_m": 15}'::jsonb),
    ('drainage', 'Drainase Tersumbat', true, false, '{"nearby_default_radius_m": 15}'::jsonb)
ON CONFLICT (code) DO NOTHING;

-- 2. Incidents
CREATE TABLE IF NOT EXISTS app.incidents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    public_ref text UNIQUE NOT NULL,
    category_id uuid NOT NULL REFERENCES app.categories(id),
    location geography(Point, 4326) NOT NULL,
    public_location geography(Point, 4326),
    status text NOT NULL CHECK (status IN ('submitted','under_review','verified','rejected','in_progress','resolved')),
    visibility text NOT NULL CHECK (visibility IN ('private','published','withdrawn')),
    cycle integer NOT NULL DEFAULT 1,
    revision bigint NOT NULL DEFAULT 1,
    public_title text,
    agency_text text,
    system_priority double precision CHECK (system_priority IS NULL OR (system_priority >= 0 AND system_priority <= 100)),
    effective_priority double precision CHECK (effective_priority IS NULL OR (effective_priority >= 0 AND effective_priority <= 100)),
    manual_override_active boolean NOT NULL DEFAULT false,
    critical_flag boolean NOT NULL DEFAULT false,
    published_at timestamptz,
    verified_at timestamptz,
    resolved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS public_location geography(Point, 4326);
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS agency_text text;
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS critical_flag boolean NOT NULL DEFAULT false;
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS published_at timestamptz;
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS resolved_at timestamptz;
ALTER TABLE app.incidents ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_incidents_location_gist
    ON app.incidents USING GIST (location);
CREATE INDEX IF NOT EXISTS idx_incidents_public_location_gist
    ON app.incidents USING GIST (public_location);
CREATE INDEX IF NOT EXISTS idx_incidents_cat_status_created
    ON app.incidents (category_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_incidents_queue
    ON app.incidents (status, effective_priority DESC NULLS LAST, created_at, id);

-- 3. Reports
CREATE TABLE IF NOT EXISTS app.reports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reference text UNIQUE NOT NULL,
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    citizen_id text NOT NULL,
    cycle integer NOT NULL DEFAULT 1,
    category_id uuid NOT NULL REFERENCES app.categories(id),
    location geography(Point, 4326) NOT NULL,
    gps_accuracy_m double precision CHECK (gps_accuracy_m IS NULL OR gps_accuracy_m >= 0),
    location_source text NOT NULL DEFAULT 'gps' CHECK (location_source IN ('gps','gps_adjusted','manual_pin')),
    description text,
    review_state text NOT NULL DEFAULT 'pending' CHECK (review_state IN ('pending','accepted','rejected')),
    review_reason text,
    reviewed_by text,
    reviewed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS cycle integer NOT NULL DEFAULT 1;
ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'gps' CHECK (location_source IN ('gps','gps_adjusted','manual_pin'));
ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS review_reason text;
ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
ALTER TABLE app.reports ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_reports_distinct_counts
    ON app.reports (incident_id, cycle, review_state, citizen_id);
CREATE INDEX IF NOT EXISTS idx_reports_citizen_history
    ON app.reports (citizen_id, created_at DESC);

-- 4. Assignments
CREATE TABLE IF NOT EXISTS app.assignments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    operator_id text NOT NULL,
    purpose text NOT NULL DEFAULT 'handling' CHECK (purpose IN ('handling','reopen_review')),
    claimed_at timestamptz NOT NULL DEFAULT now(),
    released_at timestamptz,
    release_reason text
);

ALTER TABLE app.assignments ADD COLUMN IF NOT EXISTS release_reason text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_assignment
    ON app.assignments (incident_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assignments_operator
    ON app.assignments (operator_id, released_at);

-- 5. Reopen Requests
CREATE TABLE IF NOT EXISTS app.reopen_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    citizen_id text NOT NULL,
    cycle integer NOT NULL,
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    decided_by text,
    decided_at timestamptz,
    decision_reason text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pending_reopen_per_citizen
    ON app.reopen_requests (incident_id, citizen_id, cycle) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_reopen_incident_status
    ON app.reopen_requests (incident_id, status);

-- 6. Media
CREATE TABLE IF NOT EXISTS app.media (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_subject text NOT NULL,
    report_id uuid REFERENCES app.reports(id),
    incident_id uuid REFERENCES app.incidents(id),
    reopen_request_id uuid REFERENCES app.reopen_requests(id),
    kind text NOT NULL DEFAULT 'report_photo',
    raw_storage_key text UNIQUE NOT NULL,
    derivative_storage_key text UNIQUE NOT NULL,
    raw_sha256 text NOT NULL,
    derivative_sha256 text NOT NULL,
    mime text NOT NULL,
    bytes bigint NOT NULL,
    width integer NOT NULL,
    height integer NOT NULL,
    state text NOT NULL DEFAULT 'staged' CHECK (state IN ('staged','committed','expired')),
    derivative_of uuid REFERENCES app.media(id),
    moderation_state text NOT NULL DEFAULT 'pending' CHECK (moderation_state IN ('pending','approved','rejected','revoked')),
    approved_by text,
    approved_at timestamptz,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.media ADD COLUMN IF NOT EXISTS incident_id uuid REFERENCES app.incidents(id);
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS reopen_request_id uuid REFERENCES app.reopen_requests(id);
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS derivative_of uuid REFERENCES app.media(id);
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS approved_by text;
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE app.media ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 7. Model Versions
CREATE TABLE IF NOT EXISTS app.model_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category_id uuid NOT NULL REFERENCES app.categories(id),
    version text NOT NULL,
    artifact_digest text NOT NULL,
    schema_version text NOT NULL,
    labels jsonb NOT NULL DEFAULT '[]'::jsonb,
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    license_status text NOT NULL CHECK (license_status IN ('commercial_approved','non_commercial_only','pending_audit','rejected')),
    active boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (category_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_model_per_category
    ON app.model_versions (category_id) WHERE active = true;

-- 8. Scoring Versions
CREATE TABLE IF NOT EXISTS app.scoring_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('visual','priority')),
    category_id uuid REFERENCES app.categories(id),
    version text NOT NULL,
    config jsonb NOT NULL DEFAULT '{}'::jsonb,
    effective_at timestamptz NOT NULL DEFAULT now(),
    approved_by text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Assessments
CREATE TABLE IF NOT EXISTS app.assessments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    report_id uuid NOT NULL REFERENCES app.reports(id),
    input_media_id uuid REFERENCES app.media(id),
    model_version_id uuid REFERENCES app.model_versions(id),
    model_version text NOT NULL,
    status text NOT NULL CHECK (status IN ('succeeded','unable_to_assess','failed','not_applicable')),
    features jsonb,
    objects jsonb,
    quality_flags jsonb,
    annotated_media_id uuid REFERENCES app.media(id),
    error_code text,
    visual_score double precision CHECK (visual_score IS NULL OR (visual_score >= 0 AND visual_score <= 100)),
    scoring_version_id uuid REFERENCES app.scoring_versions(id),
    explanation text NOT NULL,
    job_id uuid UNIQUE,
    fencing_token uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.assessments ADD COLUMN IF NOT EXISTS input_media_id uuid REFERENCES app.media(id);
ALTER TABLE app.assessments ADD COLUMN IF NOT EXISTS model_version_id uuid REFERENCES app.model_versions(id);
ALTER TABLE app.assessments ADD COLUMN IF NOT EXISTS annotated_media_id uuid REFERENCES app.media(id);
ALTER TABLE app.assessments ADD COLUMN IF NOT EXISTS error_code text;
ALTER TABLE app.assessments ADD COLUMN IF NOT EXISTS scoring_version_id uuid REFERENCES app.scoring_versions(id);

-- 10. Score History
CREATE TABLE IF NOT EXISTS app.score_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    cycle integer NOT NULL DEFAULT 1,
    assessment_id uuid REFERENCES app.assessments(id),
    scoring_version_id uuid REFERENCES app.scoring_versions(id),
    components jsonb NOT NULL DEFAULT '{}'::jsonb,
    system_score double precision CHECK (system_score IS NULL OR (system_score >= 0 AND system_score <= 100)),
    effective_score double precision CHECK (effective_score IS NULL OR (effective_score >= 0 AND effective_score <= 100)),
    override_reason text,
    actor_subject text,
    source text NOT NULL CHECK (source IN ('system','operator_override','override_revoked','recompute')),
    recorded_at timestamptz NOT NULL DEFAULT now()
);

-- 11. Priority Overrides
CREATE TABLE IF NOT EXISTS app.priority_overrides (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    score double precision CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
    risk text,
    critical_flag boolean NOT NULL DEFAULT false,
    reason text NOT NULL,
    actor_subject text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoked_by text,
    revoke_reason text
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_priority_override
    ON app.priority_overrides (incident_id) WHERE revoked_at IS NULL;

-- 12. Status Events
CREATE TABLE IF NOT EXISTS app.status_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    cycle integer NOT NULL DEFAULT 1,
    from_status text,
    to_status text NOT NULL,
    actor_subject text,
    reason text,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    correlation_id uuid NOT NULL DEFAULT gen_random_uuid()
);

-- 13. Public Updates
CREATE TABLE IF NOT EXISTS app.public_updates (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    incident_id uuid NOT NULL REFERENCES app.incidents(id),
    cycle integer NOT NULL DEFAULT 1,
    summary text NOT NULL,
    status_snapshot text NOT NULL,
    approved_media_id uuid REFERENCES app.media(id),
    published_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz,
    revoke_reason text,
    approved_by text NOT NULL
);

-- 14. Notifications
CREATE TABLE IF NOT EXISTS app.notifications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    citizen_id text NOT NULL,
    incident_id uuid REFERENCES app.incidents(id),
    kind text NOT NULL,
    safe_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    read_at timestamptz,
    event_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (citizen_id, event_key)
);

-- 15. Outbox Jobs
CREATE TABLE IF NOT EXISTS app.outbox_jobs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL,
    dedupe_key text UNIQUE NOT NULL,
    payload jsonb NOT NULL,
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','leased','succeeded','failed')),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 3,
    next_run_at timestamptz NOT NULL DEFAULT now(),
    leased_until timestamptz,
    lease_token uuid,
    last_error_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.outbox_jobs ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_outbox_due
    ON app.outbox_jobs (state, next_run_at);

-- 16. Idempotency Keys
CREATE TABLE IF NOT EXISTS app.idempotency_keys (
    subject text NOT NULL,
    operation text NOT NULL,
    key text NOT NULL,
    payload_hash text NOT NULL,
    response_json jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (subject, operation, key)
);

ALTER TABLE app.idempotency_keys ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours');

-- 17. Audit Events (append-only enforced via DB trigger)
CREATE TABLE IF NOT EXISTS app.audit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_subject text,
    actor_role text NOT NULL,
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id uuid,
    safe_diff jsonb,
    reason_code text,
    correlation_id uuid,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.audit_events ADD COLUMN IF NOT EXISTS reason_code text;
ALTER TABLE app.audit_events ADD COLUMN IF NOT EXISTS correlation_id uuid;

CREATE INDEX IF NOT EXISTS idx_audit_entity_time
    ON app.audit_events (entity_id, occurred_at);

CREATE OR REPLACE FUNCTION app.prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'app.audit_events is strictly append-only';
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_audit_events_append_only'
          AND tgrelid = 'app.audit_events'::regclass
    ) THEN
        CREATE TRIGGER trg_audit_events_append_only
            BEFORE UPDATE OR DELETE ON app.audit_events
            FOR EACH ROW
            EXECUTE FUNCTION app.prevent_audit_mutation();
    END IF;
END;
$$;

-- Least-privilege grants for suarakota_worker (cannot mutate incidents.status or assignments)
GRANT USAGE ON SCHEMA app TO suarakota_worker;
GRANT SELECT, INSERT, UPDATE ON app.outbox_jobs TO suarakota_worker;
GRANT SELECT, INSERT ON app.assessments, app.score_history TO suarakota_worker;
GRANT SELECT ON app.reports, app.media, app.categories, app.model_versions, app.scoring_versions, app.priority_overrides TO suarakota_worker;
GRANT SELECT (id, manual_override_active, system_priority, effective_priority) ON app.incidents TO suarakota_worker;
GRANT UPDATE (system_priority, effective_priority) ON app.incidents TO suarakota_worker;
GRANT INSERT ON app.audit_events TO suarakota_worker;
