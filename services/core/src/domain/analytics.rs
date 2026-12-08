use axum::http::StatusCode;
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, TimeZone, Utc};
use serde::Serialize;

use crate::domain::policy::PolicyError;

pub const ANALYTICS_CSV_HEADERS: &[&str] = &[
    "public_ref",
    "category",
    "status",
    "visibility",
    "cycle",
    "created_at_utc",
    "verified_at_utc",
    "resolved_at_utc",
    "system_priority",
    "effective_priority",
    "manual_override_active",
    "critical_flag",
    "community_count",
    "report_count",
    "public_title",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AnalyticsDateRange {
    pub from_utc: DateTime<Utc>,
    pub to_utc: DateTime<Utc>,
    pub from_label: String,
    pub to_label: String,
}

fn jakarta_tz() -> FixedOffset {
    FixedOffset::east_opt(7 * 3600).expect("UTC+7 fixed offset must be valid")
}

fn parse_bound_start(raw: &str) -> Result<(DateTime<Utc>, String), PolicyError> {
    let trimmed = raw.trim();
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        let dt_naive = date.and_hms_opt(0, 0, 0).ok_or(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_DATE_RANGE",
            message: "Invalid from date",
        })?;
        let local = jakarta_tz()
            .from_local_datetime(&dt_naive)
            .single()
            .ok_or(PolicyError {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                code: "INVALID_DATE_RANGE",
                message: "Ambiguous local date",
            })?;
        return Ok((
            local.with_timezone(&Utc),
            date.format("%Y-%m-%d").to_string(),
        ));
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let utc = dt.with_timezone(&Utc);
        return Ok((utc, utc.format("%Y-%m-%dT%H:%M:%SZ").to_string()));
    }
    Err(PolicyError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code: "INVALID_DATE_RANGE",
        message: "Date filter must be YYYY-MM-DD or RFC3339 timestamp",
    })
}

fn parse_bound_end_exclusive(raw: &str) -> Result<(DateTime<Utc>, String), PolicyError> {
    let trimmed = raw.trim();
    if let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        let next_day = date.succ_opt().ok_or(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_DATE_RANGE",
            message: "Date out of range",
        })?;
        let dt_naive = next_day.and_hms_opt(0, 0, 0).ok_or(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_DATE_RANGE",
            message: "Invalid to date",
        })?;
        let local = jakarta_tz()
            .from_local_datetime(&dt_naive)
            .single()
            .ok_or(PolicyError {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                code: "INVALID_DATE_RANGE",
                message: "Ambiguous local date",
            })?;
        return Ok((
            local.with_timezone(&Utc),
            date.format("%Y-%m-%d").to_string(),
        ));
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let utc = dt.with_timezone(&Utc);
        return Ok((utc, utc.format("%Y-%m-%dT%H:%M:%SZ").to_string()));
    }
    Err(PolicyError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        code: "INVALID_DATE_RANGE",
        message: "Date filter must be YYYY-MM-DD or RFC3339 timestamp",
    })
}

pub fn parse_analytics_date_range(
    from: Option<&str>,
    to: Option<&str>,
    now_utc: DateTime<Utc>,
) -> Result<AnalyticsDateRange, PolicyError> {
    let jkt = jakarta_tz();
    let now_jkt_date = now_utc.with_timezone(&jkt).date_naive();

    let (to_utc, to_label) = match to.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => parse_bound_end_exclusive(raw)?,
        None => {
            let tomorrow = now_jkt_date.succ_opt().unwrap_or(now_jkt_date);
            let local = jkt
                .from_local_datetime(&tomorrow.and_hms_opt(0, 0, 0).expect("valid midnight"))
                .single()
                .expect("fixed offset is never ambiguous");
            (
                local.with_timezone(&Utc),
                now_jkt_date.format("%Y-%m-%d").to_string(),
            )
        }
    };

    let (from_utc, from_label) = match from.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => parse_bound_start(raw)?,
        None => {
            let derived = to_utc - Duration::days(30);
            let label = derived.with_timezone(&jkt).format("%Y-%m-%d").to_string();
            (derived, label)
        }
    };

    if from_utc >= to_utc {
        return Err(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_DATE_RANGE",
            message: "Start date must be earlier than end date",
        });
    }

    if (to_utc - from_utc) > Duration::days(366) {
        return Err(PolicyError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            code: "INVALID_DATE_RANGE",
            message: "Analytics date range must not exceed 366 days",
        });
    }

    Ok(AnalyticsDateRange {
        from_utc,
        to_utc,
        from_label,
        to_label,
    })
}

pub fn compute_resolution_rate(resolved_count: i64, denominator: i64) -> Option<f64> {
    if denominator <= 0 {
        return None;
    }
    let ratio = (resolved_count.max(0) as f64) / (denominator as f64);
    Some((ratio * 10_000.0).round() / 10_000.0)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct DurationStats {
    pub sample_size: i64,
    pub median_hours: Option<f64>,
    pub p90_hours: Option<f64>,
}

fn percentile_sorted(sorted: &[f64], pct: f64) -> f64 {
    debug_assert!(!sorted.is_empty());
    if sorted.len() == 1 {
        return (sorted[0] * 100.0).round() / 100.0;
    }
    let rank = (pct / 100.0) * ((sorted.len() - 1) as f64);
    let lo = rank.floor() as usize;
    let hi = rank.ceil() as usize;
    let frac = rank - (lo as f64);
    let val = sorted[lo] + frac * (sorted[hi] - sorted[lo]);
    (val * 100.0).round() / 100.0
}

pub fn compute_duration_stats(values: Vec<f64>) -> DurationStats {
    let mut clean: Vec<f64> = values
        .into_iter()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .collect();
    if clean.is_empty() {
        return DurationStats {
            sample_size: 0,
            median_hours: None,
            p90_hours: None,
        };
    }
    clean.sort_by(|a, b| a.total_cmp(b));
    DurationStats {
        sample_size: clean.len() as i64,
        median_hours: Some(percentile_sorted(&clean, 50.0)),
        p90_hours: Some(percentile_sorted(&clean, 90.0)),
    }
}

pub fn sanitize_csv_cell(raw: &str) -> String {
    let single_line = raw.replace(['\r', '\n'], " ");
    let first_char = single_line.chars().next();
    let trimmed_first = single_line.trim_start().chars().next();
    let is_formula_trigger = matches!(first_char, Some('=' | '+' | '-' | '@' | '\t' | '\r'))
        || matches!(trimmed_first, Some('=' | '+' | '-' | '@' | '\t' | '\r'));

    let neutralized = if is_formula_trigger {
        format!("'{single_line}")
    } else {
        single_line
    };

    if neutralized.contains([',', '"']) || neutralized.starts_with('\'') {
        let escaped = neutralized.replace('"', "\"\"");
        format!("\"{escaped}\"")
    } else {
        neutralized
    }
}

pub fn format_csv_row(cells: &[String]) -> String {
    cells
        .iter()
        .map(|c| sanitize_csv_cell(c))
        .collect::<Vec<_>>()
        .join(",")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolution_rate_returns_none_on_zero_denominator() {
        assert_eq!(compute_resolution_rate(0, 0), None);
        assert_eq!(compute_resolution_rate(3, -1), None);
        assert_eq!(compute_resolution_rate(3, 4), Some(0.75));
        assert_eq!(compute_resolution_rate(1, 3), Some(0.3333));
    }

    #[test]
    fn duration_stats_handles_empty_and_percentiles() {
        let empty = compute_duration_stats(vec![]);
        assert_eq!(
            empty,
            DurationStats {
                sample_size: 0,
                median_hours: None,
                p90_hours: None,
            }
        );

        let stats = compute_duration_stats(vec![10.0, 2.0, 4.0, 6.0, 8.0, f64::NAN, -1.0]);
        assert_eq!(stats.sample_size, 5);
        assert_eq!(stats.median_hours, Some(6.0));
        assert_eq!(stats.p90_hours, Some(9.2));
    }

    #[test]
    fn parses_jakarta_half_open_dates_and_rejects_over_366_days() {
        let now = Utc.with_ymd_and_hms(2026, 12, 8, 2, 0, 0).unwrap();
        let range = parse_analytics_date_range(Some("2026-12-01"), Some("2026-12-08"), now)
            .expect("valid Jakarta date range");
        assert_eq!(
            range.from_utc,
            Utc.with_ymd_and_hms(2026, 11, 30, 17, 0, 0).unwrap()
        );
        assert_eq!(
            range.to_utc,
            Utc.with_ymd_and_hms(2026, 12, 8, 17, 0, 0).unwrap()
        );

        let too_long = parse_analytics_date_range(Some("2025-01-01"), Some("2026-12-08"), now);
        assert_eq!(too_long.unwrap_err().code, "INVALID_DATE_RANGE");

        let inverted = parse_analytics_date_range(Some("2026-12-10"), Some("2026-12-01"), now);
        assert_eq!(inverted.unwrap_err().code, "INVALID_DATE_RANGE");
    }

    #[test]
    fn csv_sanitizer_neutralizes_formula_injection_and_quotes() {
        assert_eq!(
            sanitize_csv_cell("=CMD|' /C calc'!A0"),
            "\"'=CMD|' /C calc'!A0\""
        );
        assert_eq!(sanitize_csv_cell("+1+1"), "\"'+1+1\"");
        assert_eq!(sanitize_csv_cell("-2+3"), "\"'-2+3\"");
        assert_eq!(sanitize_csv_cell("@SUM(1,2)"), "\"'@SUM(1,2)\"");
        assert_eq!(sanitize_csv_cell("\t=1"), "\"'\t=1\"");
        assert_eq!(
            sanitize_csv_cell("  =HYPERLINK(\"a\")"),
            "\"'  =HYPERLINK(\"\"a\"\")\""
        );
        assert_eq!(
            sanitize_csv_cell("Lubang, \"Besar\"\nBaru"),
            "\"Lubang, \"\"Besar\"\" Baru\""
        );
        assert_eq!(sanitize_csv_cell("SK-0001"), "SK-0001");
    }
}
