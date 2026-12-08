use sqlx::{Postgres, Row, Transaction};
use uuid::Uuid;

pub async fn notify_single_citizen_tx(
    tx: &mut Transaction<'_, Postgres>,
    citizen_id: &str,
    incident_id: Option<Uuid>,
    kind: &str,
    event_key: &str,
    safe_payload: serde_json::Value,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO app.notifications (citizen_id, incident_id, kind, safe_payload, event_key)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (citizen_id, event_key) DO NOTHING
        "#,
    )
    .bind(citizen_id)
    .bind(incident_id)
    .bind(kind)
    .bind(safe_payload)
    .bind(event_key)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn notify_incident_citizens_tx(
    tx: &mut Transaction<'_, Postgres>,
    incident_id: Uuid,
    include_rejected_reporters: bool,
    kind: &str,
    event_key: &str,
    safe_payload: serde_json::Value,
) -> Result<(), sqlx::Error> {
    let rows = sqlx::query(
        r#"
        SELECT DISTINCT citizen_id
        FROM app.reports
        WHERE incident_id = $1
          AND ($2 OR review_state <> 'rejected')
        "#,
    )
    .bind(incident_id)
    .bind(include_rejected_reporters)
    .fetch_all(&mut **tx)
    .await?;

    for row in rows {
        let citizen_id: String = row.get("citizen_id");
        notify_single_citizen_tx(
            tx,
            &citizen_id,
            Some(incident_id),
            kind,
            event_key,
            safe_payload.clone(),
        )
        .await?;
    }
    Ok(())
}
