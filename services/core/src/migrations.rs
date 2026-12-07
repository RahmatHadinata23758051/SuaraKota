use sqlx::PgPool;

pub async fn run_app_migrations(pool: &PgPool) -> Result<(), sqlx::Error> {
    let statements = [
        r#"
        CREATE TABLE IF NOT EXISTS app.categories (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            code text UNIQUE NOT NULL,
            label text NOT NULL,
            enabled boolean NOT NULL DEFAULT true,
            ai_enabled boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
        INSERT INTO app.categories (code, label, enabled, ai_enabled)
        VALUES
            ('road_damage', 'Jalan Rusak', true, true),
            ('waste', 'Tumpukan Sampah', true, true),
            ('drainage', 'Drainase Tersumbat', true, false)
        ON CONFLICT (code) DO NOTHING;
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.incidents (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            public_ref text UNIQUE NOT NULL,
            category_id uuid NOT NULL REFERENCES app.categories(id),
            location geography(Point, 4326) NOT NULL,
            status text NOT NULL CHECK (status IN ('submitted','under_review','verified','rejected','in_progress','resolved')),
            visibility text NOT NULL CHECK (visibility IN ('private','published','withdrawn')),
            cycle integer NOT NULL DEFAULT 1,
            revision bigint NOT NULL DEFAULT 1,
            public_title text,
            system_priority double precision CHECK (system_priority IS NULL OR (system_priority >= 0 AND system_priority <= 100)),
            effective_priority double precision CHECK (effective_priority IS NULL OR (effective_priority >= 0 AND effective_priority <= 100)),
            manual_override_active boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
        CREATE INDEX IF NOT EXISTS idx_incidents_location_gist
            ON app.incidents USING GIST (location);
        "#,
        r#"
        CREATE INDEX IF NOT EXISTS idx_incidents_queue
            ON app.incidents (status, effective_priority DESC NULLS LAST, created_at, id);
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.reports (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            reference text UNIQUE NOT NULL,
            incident_id uuid NOT NULL REFERENCES app.incidents(id),
            citizen_id text NOT NULL,
            category_id uuid NOT NULL REFERENCES app.categories(id),
            location geography(Point, 4326) NOT NULL,
            gps_accuracy_m double precision CHECK (gps_accuracy_m IS NULL OR gps_accuracy_m >= 0),
            description text,
            review_state text NOT NULL DEFAULT 'pending' CHECK (review_state IN ('pending','accepted','rejected')),
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.assignments (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            incident_id uuid NOT NULL REFERENCES app.incidents(id),
            operator_id text NOT NULL,
            purpose text NOT NULL DEFAULT 'handling' CHECK (purpose IN ('handling','reopen_review')),
            claimed_at timestamptz NOT NULL DEFAULT now(),
            released_at timestamptz
        );
        "#,
        r#"
        CREATE UNIQUE INDEX IF NOT EXISTS uq_active_assignment
            ON app.assignments (incident_id) WHERE released_at IS NULL;
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.media (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            owner_subject text NOT NULL,
            report_id uuid REFERENCES app.reports(id),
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
            moderation_state text NOT NULL DEFAULT 'pending' CHECK (moderation_state IN ('pending','approved','rejected','revoked')),
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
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
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
        CREATE INDEX IF NOT EXISTS idx_outbox_due
            ON app.outbox_jobs (state, next_run_at);
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.assessments (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            report_id uuid NOT NULL REFERENCES app.reports(id),
            model_version text NOT NULL,
            status text NOT NULL CHECK (status IN ('succeeded','unable_to_assess','failed','not_applicable')),
            features jsonb,
            objects jsonb,
            quality_flags jsonb,
            visual_score double precision CHECK (visual_score IS NULL OR (visual_score >= 0 AND visual_score <= 100)),
            explanation text NOT NULL,
            job_id uuid UNIQUE,
            fencing_token uuid,
            created_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.idempotency_keys (
            subject text NOT NULL,
            operation text NOT NULL,
            key text NOT NULL,
            payload_hash text NOT NULL,
            response_json jsonb NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (subject, operation, key)
        );
        "#,
        r#"
        CREATE TABLE IF NOT EXISTS app.audit_events (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            actor_subject text,
            actor_role text NOT NULL,
            action text NOT NULL,
            entity_type text NOT NULL,
            entity_id uuid,
            safe_diff jsonb,
            occurred_at timestamptz NOT NULL DEFAULT now()
        );
        "#,
        // Least-privilege grants for suarakota_worker (cannot mutate incidents.status or assignments!)
        r#"
        GRANT USAGE ON SCHEMA app TO suarakota_worker;
        GRANT SELECT, INSERT, UPDATE ON app.outbox_jobs TO suarakota_worker;
        GRANT SELECT, INSERT ON app.assessments TO suarakota_worker;
        GRANT SELECT ON app.reports, app.media, app.categories TO suarakota_worker;
        GRANT SELECT (id, manual_override_active, system_priority, effective_priority) ON app.incidents TO suarakota_worker;
        GRANT UPDATE (system_priority, effective_priority) ON app.incidents TO suarakota_worker;
        GRANT INSERT ON app.audit_events TO suarakota_worker;
        "#,
    ];

    for stmt in statements {
        sqlx::raw_sql(stmt).execute(pool).await?;
    }
    Ok(())
}
