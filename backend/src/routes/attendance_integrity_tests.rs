use crate::duty::{
    apply_credit_rounding, auto_approval_eligible, duplicate_photo_error,
    evaluate_time_in_regularity, photo_sha256, validate_time_in_shift_day,
};
use axum::body::to_bytes;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use chrono::NaiveDate;

#[tokio::test]
async fn backdated_time_in_shift_day_is_rejected_with_bad_request() {
    let today = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap();
    assert!(validate_time_in_shift_day(today, today).is_ok());

    let response = validate_time_in_shift_day(today.pred_opt().unwrap(), today)
        .unwrap_err()
        .into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["error"], "Shift date must be today.");
}

#[test]
fn photo_hash_is_sha256_encoded_as_lowercase_hex() {
    assert_eq!(
        photo_sha256(b"abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
fn auto_approval_requires_enabled_clean_shift_with_evidence_and_minutes() {
    assert!(auto_approval_eligible(
        true,
        false,
        "attendance/in.png",
        60
    ));
    assert!(!auto_approval_eligible(
        false,
        false,
        "attendance/in.png",
        60
    ));
    assert!(!auto_approval_eligible(
        true,
        true,
        "attendance/in.png",
        60
    ));
    assert!(!auto_approval_eligible(true, false, "  ", 60));
    assert!(!auto_approval_eligible(
        true,
        false,
        "attendance/in.png",
        0
    ));
}

#[tokio::test]
async fn duplicate_photo_error_is_a_400_with_the_required_message() {
    let response = duplicate_photo_error().into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        json["error"],
        "This photo was already used for an earlier Duty Shift. Take a fresh photo."
    );
}

#[test]
fn auto_approval_uses_the_admin_credit_rounding_rule() {
    assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 71), 60);
    assert_eq!(apply_credit_rounding("ROUND_UP_15", 71), 75);
    assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 68), 75);
    assert_eq!(apply_credit_rounding("EXACT_MINUTES", 20), 20);
}

#[test]
fn late_time_in_is_flagged_from_grace_cutoff_without_blocking() {
    // 08:00-12:00 with 15m grace -> 08:00 and 08:14 clean; 08:15 onwards flagged late
    assert_eq!(
        evaluate_time_in_regularity(8 * 60, "08:00", "12:00", 15),
        (false, None)
    );
    assert_eq!(
        evaluate_time_in_regularity(8 * 60 + 14, "08:00", "12:00", 15),
        (false, None)
    );
    let (late_at_cutoff, late_reason) =
        evaluate_time_in_regularity(8 * 60 + 15, "08:00", "12:00", 15);
    assert!(late_at_cutoff);
    assert!(late_reason.unwrap().contains("Late Time-In after 08:00"));

    let (early, early_reason) = evaluate_time_in_regularity(7 * 60 + 30, "08:00", "12:00", 15);
    assert!(early);
    assert!(early_reason.unwrap().contains("Early Time-In"));
}
