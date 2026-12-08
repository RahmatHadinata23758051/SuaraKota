-- SuaraKota M6 Observer Analytics & Notifications Indexes Migration (Up)

CREATE INDEX IF NOT EXISTS idx_notifications_citizen_created
    ON app.notifications (citizen_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_citizen_unread
    ON app.notifications (citizen_id)
    WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_status_events_incident_cycle_time
    ON app.status_events (incident_id, cycle, to_status, occurred_at);

CREATE INDEX IF NOT EXISTS idx_incidents_created_status
    ON app.incidents (created_at, status, category_id);

CREATE INDEX IF NOT EXISTS idx_reports_created_review
    ON app.reports (created_at, review_state, category_id);
