use serde::Serialize;

pub const PRIORITY_SCORING_VERSION: &str = "priority_v1";

#[derive(Debug, Clone, Serialize)]
pub struct PriorityBreakdown {
    pub scoring_version: &'static str,
    pub s_visual: Option<f64>,
    pub c_confirmation: f64,
    pub r_risk: Option<f64>,
    pub w_aging: f64,
    pub priority: Option<f64>,
    pub level: Option<&'static str>,
    pub distinct_accepted_citizens: i64,
    pub elapsed_open_days: f64,
    pub risk_level: Option<String>,
    pub incomplete: bool,
    pub missing_components: Vec<&'static str>,
}

fn round2(val: f64) -> f64 {
    (val * 100.0).round() / 100.0
}

fn clip100(val: f64) -> f64 {
    val.clamp(0.0, 100.0)
}

pub fn validate_risk_level(raw: &str) -> Result<String, String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "low" | "moderate" | "high" | "critical" => Ok(norm),
        _ => Err(format!(
            "Invalid risk level '{raw}'. Expected one of: low, moderate, high, critical"
        )),
    }
}

pub fn risk_rubric_score(risk: Option<&str>) -> Option<f64> {
    match risk.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        Some("low") => Some(25.0),
        Some("moderate") => Some(60.0),
        Some("high") => Some(85.0),
        Some("critical") => Some(100.0),
        _ => None,
    }
}

/// C = min(100, 100 * ln(1 + n) / ln(51)) over distinct accepted citizen accounts in active cycle.
pub fn compute_confirmation_score(distinct_accepted_citizens: u64) -> f64 {
    let n = distinct_accepted_citizens as f64;
    let c = 100.0 * (1.0 + n).ln() / 51.0_f64.ln();
    round2(clip100(c))
}

/// W = min(100, 100 * elapsed_open_days / 14) for the current active handling cycle.
pub fn compute_aging_score(elapsed_open_days: f64) -> f64 {
    let days = elapsed_open_days.max(0.0);
    round2(clip100(100.0 * days / 14.0))
}

/// Priority P = 0.50*S + 0.25*C + 0.15*R + 0.10*W when both S and R are available.
/// Returns priority = None and incomplete = true if S or R is missing (never silent zero).
pub fn compute_priority(
    s_visual: Option<f64>,
    distinct_accepted_citizens: u64,
    risk_level: Option<&str>,
    elapsed_open_days: f64,
) -> PriorityBreakdown {
    let clean_s = s_visual
        .filter(|v| v.is_finite())
        .map(|v| round2(clip100(v)));
    let clean_risk_label = risk_level.and_then(|r| validate_risk_level(r).ok());
    let r_score = clean_risk_label
        .as_deref()
        .and_then(|r| risk_rubric_score(Some(r)));
    let c_score = compute_confirmation_score(distinct_accepted_citizens);
    let w_score = compute_aging_score(elapsed_open_days);

    let mut missing = Vec::new();
    if clean_s.is_none() {
        missing.push("S");
    }
    if r_score.is_none() {
        missing.push("R");
    }

    let (priority, level) = match (clean_s, r_score) {
        (Some(s), Some(r)) => {
            let p = round2(clip100(
                0.50 * s + 0.25 * c_score + 0.15 * r + 0.10 * w_score,
            ));
            let lvl = if p < 50.0 {
                "low"
            } else if p < 75.0 {
                "moderate"
            } else {
                "high"
            };
            (Some(p), Some(lvl))
        }
        _ => (None, None),
    };

    PriorityBreakdown {
        scoring_version: PRIORITY_SCORING_VERSION,
        s_visual: clean_s,
        c_confirmation: c_score,
        r_risk: r_score,
        w_aging: w_score,
        priority,
        level,
        distinct_accepted_citizens: distinct_accepted_citizens as i64,
        elapsed_open_days: round2(elapsed_open_days.max(0.0)),
        risk_level: clean_risk_label,
        incomplete: priority.is_none(),
        missing_components: missing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docs04_worked_example_matches_expected_components_and_priority() {
        // docs/04 sec 7: S=75, n=12 (C≈65.24), R=60 ('moderate'), days=3 (W≈21.43) -> P≈64.95
        let bd = compute_priority(Some(75.0), 12, Some("moderate"), 3.0);
        assert!(!bd.incomplete);
        assert!(bd.missing_components.is_empty());
        assert_eq!(bd.s_visual, Some(75.0));
        assert!((bd.c_confirmation - 65.24).abs() < 0.05);
        assert_eq!(bd.r_risk, Some(60.0));
        assert!((bd.w_aging - 21.43).abs() < 0.05);
        let p = bd.priority.expect("complete components yield priority");
        assert!((p - 64.95).abs() < 0.05, "got p={p}");
        assert_eq!(bd.level, Some("moderate"));
    }

    #[test]
    fn incomplete_inputs_never_silently_substitute_zero() {
        let missing_s = compute_priority(None, 5, Some("high"), 4.0);
        assert!(missing_s.incomplete);
        assert_eq!(missing_s.priority, None);
        assert_eq!(missing_s.missing_components, vec!["S"]);

        let missing_r = compute_priority(Some(80.0), 5, None, 4.0);
        assert!(missing_r.incomplete);
        assert_eq!(missing_r.priority, None);
        assert_eq!(missing_r.missing_components, vec!["R"]);
    }

    #[test]
    fn priority_is_bounded_and_monotonic_across_signals() {
        let low = compute_priority(Some(20.0), 1, Some("low"), 0.0)
            .priority
            .unwrap();
        let more_confirm = compute_priority(Some(20.0), 15, Some("low"), 0.0)
            .priority
            .unwrap();
        let higher_risk = compute_priority(Some(20.0), 15, Some("high"), 0.0)
            .priority
            .unwrap();
        let older = compute_priority(Some(20.0), 15, Some("high"), 14.0)
            .priority
            .unwrap();
        let max_all = compute_priority(Some(120.0), 500, Some("critical"), 60.0)
            .priority
            .unwrap();

        assert!(low >= 0.0 && low < more_confirm);
        assert!(more_confirm < higher_risk);
        assert!(higher_risk < older);
        assert!(older <= max_all && max_all <= 100.0);
    }

    #[test]
    fn validates_risk_rubric_labels() {
        assert_eq!(validate_risk_level(" Moderate ").unwrap(), "moderate");
        assert!(validate_risk_level("extreme").is_err());
    }
}
