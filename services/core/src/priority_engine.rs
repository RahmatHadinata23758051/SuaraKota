use sqlx::{PgExecutor, Postgres, Row, Transaction};
use uuid::Uuid;

use crate::domain::priority::{self, PriorityBreakdown};

pub struct PrioritySnapshot {
    pub cycle: i32,
    pub breakdown: PriorityBreakdown,
    pub override_score: Option<f64>,
    pub prev_system_priority: Option<f64>,
    pub prev_effective_priority: Option<f64>,
    pub prev_manual_override_active: bool,
}

pub async fn fetch_priority_snapshot<'e, E>(
    exec: E,
    incident_id: Uuid,
) -> Result<Option<PrioritySnapshot>, sqlx::Error>
where
    E: PgExecutor<'e>,
{
    let row = sqlx::query(
        r#"
        SELECT
            i.cycle,
            i.system_priority,
            i.effective_priority,
            i.manual_override_active,
            GREATEST(
                0.0,
                EXTRACT(EPOCH FROM (
                    now() - COALESCE(
                        (
                            SELECT max(se.occurred_at)
                            FROM app.status_events se
                            WHERE se.incident_id = i.id
                              AND se.cycle = i.cycle
                              AND (se.from_status = 'resolved' OR se.to_status = 'submitted')
                        ),
                        i.created_at
                    )
                )) / 86400.0
            )::double precision AS elapsed_open_days,
            (
                SELECT count(DISTINCT r.citizen_id)::bigint
                FROM app.reports r
                WHERE r.incident_id = i.id
                  AND r.cycle = i.cycle
                  AND r.review_state = 'accepted'
            ) AS distinct_accepted_citizens,
            (
                SELECT max(a.visual_score)
                FROM app.assessments a
                INNER JOIN app.reports r ON r.id = a.report_id
                WHERE r.incident_id = i.id
                  AND r.cycle = i.cycle
                  AND r.review_state = 'accepted'
                  AND a.status = 'succeeded'
            ) AS max_accepted_vsi,
            po.risk AS active_risk,
            po.score AS active_override_score
        FROM app.incidents i
        LEFT JOIN app.priority_overrides po
               ON po.incident_id = i.id AND po.revoked_at IS NULL
        WHERE i.id = $1
        "#,
    )
    .bind(incident_id)
    .fetch_optional(exec)
    .await?;

    let Some(r) = row else {
        return Ok(None);
    };

    let cycle: i32 = r.get("cycle");
    let elapsed_days: f64 = r.get("elapsed_open_days");
    let distinct_citizens: i64 = r.get("distinct_accepted_citizens");
    let max_vsi: Option<f64> = r.get("max_accepted_vsi");
    let active_risk: Option<String> = r.get("active_risk");
    let override_score: Option<f64> = r.get("active_override_score");
    let prev_sys: Option<f64> = r.get("system_priority");
    let prev_eff: Option<f64> = r.get("effective_priority");
    let prev_manual: bool = r.get("manual_override_active");

    let breakdown = priority::compute_priority(
        max_vsi,
        distinct_citizens.max(0) as u64,
        active_risk.as_deref(),
        elapsed_days,
    );

    Ok(Some(PrioritySnapshot {
        cycle,
        breakdown,
        override_score,
        prev_system_priority: prev_sys,
        prev_effective_priority: prev_eff,
        prev_manual_override_active: prev_manual,
    }))
}

pub struct RecomputeOutcome {
    pub breakdown: PriorityBreakdown,
    pub system_priority: Option<f64>,
    pub effective_priority: Option<f64>,
    pub manual_override_active: bool,
}

pub async fn recompute_incident_priority_tx(
    tx: &mut Transaction<'_, Postgres>,
    incident_id: Uuid,
    actor_subject: &str,
    history_source: &str,
    override_reason: Option<&str>,
    force_clear_incomplete: bool,
) -> Result<RecomputeOutcome, sqlx::Error> {
    let snap = fetch_priority_snapshot(&mut **tx, incident_id)
        .await?
        .expect("incident must exist inside locked transaction");

    let new_system = if let Some(p) = snap.breakdown.priority {
        Some(p)
    } else if force_clear_incomplete {
        None
    } else {
        snap.prev_system_priority
    };

    let (new_effective, new_manual) = if let Some(manual_sc) = snap.override_score {
        (Some(manual_sc), true)
    } else {
        (new_system, false)
    };

    sqlx::query(
        r#"
        UPDATE app.incidents
        SET system_priority = $1,
            effective_priority = $2,
            manual_override_active = $3,
            updated_at = now()
        WHERE id = $4
        "#,
    )
    .bind(new_system)
    .bind(new_effective)
    .bind(new_manual)
    .bind(incident_id)
    .execute(&mut **tx)
    .await?;

    let comp_json = serde_json::to_value(&snap.breakdown).unwrap_or_else(|_| serde_json::json!({}));
    sqlx::query(
        r#"
        INSERT INTO app.score_history
            (incident_id, cycle, components, system_score, effective_score, override_reason, actor_subject, source)
        VALUES
            ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(incident_id)
    .bind(snap.cycle)
    .bind(comp_json)
    .bind(new_system)
    .bind(new_effective)
    .bind(override_reason)
    .bind(actor_subject)
    .bind(history_source)
    .execute(&mut **tx)
    .await?;

    Ok(RecomputeOutcome {
        breakdown: snap.breakdown,
        system_priority: new_system,
        effective_priority: new_effective,
        manual_override_active: new_manual,
    })
}
