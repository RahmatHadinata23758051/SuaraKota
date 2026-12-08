-- Least-privilege helper allowing suarakota_worker to register only AI-annotated derivatives
-- without granting table-wide INSERT/UPDATE on app.media.
CREATE OR REPLACE FUNCTION app.register_ai_annotated_media(
    p_report_id uuid,
    p_incident_id uuid,
    p_input_media_id uuid,
    p_storage_key text,
    p_sha256 text,
    p_mime text,
    p_bytes bigint,
    p_width integer,
    p_height integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = app, pg_temp
AS $$
DECLARE
    v_owner text;
    v_mod_state text := 'pending';
    v_approved_by text := NULL;
    v_approved_at timestamptz := NULL;
    v_media_id uuid;
BEGIN
    IF p_input_media_id IS NOT NULL THEN
        SELECT owner_subject, moderation_state, approved_by, approved_at
        INTO v_owner, v_mod_state, v_approved_by, v_approved_at
        FROM app.media
        WHERE id = p_input_media_id;
    END IF;

    IF v_owner IS NULL OR v_owner = '' THEN
        SELECT citizen_id INTO v_owner FROM app.reports WHERE id = p_report_id;
    END IF;
    IF v_owner IS NULL OR v_owner = '' THEN
        v_owner := 'system:ai';
    END IF;
    IF v_mod_state IS NULL THEN
        v_mod_state := 'pending';
    END IF;

    INSERT INTO app.media (
        id, owner_subject, report_id, incident_id, kind,
        raw_storage_key, derivative_storage_key,
        raw_sha256, derivative_sha256,
        mime, bytes, width, height,
        state, derivative_of, moderation_state, approved_by, approved_at
    )
    VALUES (
        gen_random_uuid(), v_owner, p_report_id, p_incident_id, 'ai_annotated',
        p_storage_key, p_storage_key,
        p_sha256, p_sha256,
        p_mime, p_bytes, p_width, p_height,
        'committed', p_input_media_id, v_mod_state, v_approved_by, v_approved_at
    )
    ON CONFLICT (raw_storage_key) DO NOTHING
    RETURNING id INTO v_media_id;

    IF v_media_id IS NULL THEN
        SELECT id INTO v_media_id FROM app.media WHERE raw_storage_key = p_storage_key;
    END IF;

    RETURN v_media_id;
END;
$$;

REVOKE ALL ON FUNCTION app.register_ai_annotated_media(uuid, uuid, uuid, text, text, text, bigint, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.register_ai_annotated_media(uuid, uuid, uuid, text, text, text, bigint, integer, integer) TO suarakota_worker;
