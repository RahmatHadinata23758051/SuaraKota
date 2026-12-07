-- SuaraKota M1 Foundations Migration (Down / Rollback Reference)
-- WARNING: Destructive rollback for clean test environments ONLY. Never run against production data.

DROP TRIGGER IF EXISTS trg_audit_events_append_only ON app.audit_events;
DROP FUNCTION IF EXISTS app.prevent_audit_mutation();

DROP TABLE IF EXISTS app.audit_events;
DROP TABLE IF EXISTS app.idempotency_keys;
DROP TABLE IF EXISTS app.outbox_jobs;
DROP TABLE IF EXISTS app.notifications;
DROP TABLE IF EXISTS app.public_updates;
DROP TABLE IF EXISTS app.status_events;
DROP TABLE IF EXISTS app.priority_overrides;
DROP TABLE IF EXISTS app.score_history;
DROP TABLE IF EXISTS app.assessments;
DROP TABLE IF EXISTS app.scoring_versions;
DROP TABLE IF EXISTS app.model_versions;
DROP TABLE IF EXISTS app.media;
DROP TABLE IF EXISTS app.reopen_requests;
DROP TABLE IF EXISTS app.assignments;
DROP TABLE IF EXISTS app.reports;
DROP TABLE IF EXISTS app.incidents;
DROP TABLE IF EXISTS app.categories;
DROP TABLE IF EXISTS app.schema_migrations;
