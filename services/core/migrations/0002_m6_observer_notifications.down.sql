-- SuaraKota M6 Observer Analytics & Notifications Indexes Migration (Down)

DROP INDEX IF EXISTS app.idx_reports_created_review;
DROP INDEX IF EXISTS app.idx_incidents_created_status;
DROP INDEX IF EXISTS app.idx_status_events_incident_cycle_time;
DROP INDEX IF EXISTS app.idx_notifications_citizen_unread;
DROP INDEX IF EXISTS app.idx_notifications_citizen_created;
