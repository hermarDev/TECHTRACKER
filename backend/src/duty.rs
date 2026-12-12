use crate::error::{AppError, Result};
use crate::scope::ActorScope;
use crate::storage::EvidenceStorage;
use chrono::{DateTime, FixedOffset, NaiveDate, Timelike, Utc};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder, Row};
use std::collections::HashMap;
use uuid::Uuid;

const DUPLICATE_PHOTO_MESSAGE: &str =
    "This photo was already used for an earlier Duty Shift. Take a fresh photo.";
const TIME_OUT_OUTSIDE_SCHEDULE: &str = "Time-Out outside schedule window; hours capped.";

/// Active Duty Shift predicate for an `AttendanceLog` aliased as `a`.
pub const ACTIVE_DUTY_TODAY_SQL: &str =
    "a.\"timeOut\" IS NULL AND a.status='PENDING' AND a.\"shiftDate\"::date=(NOW() AT TIME ZONE 'Asia/Manila')::date";

pub async fn is_student_on_duty_today(db: &PgPool, student_id: &str) -> Result<bool> {
    let sql = format!(
        "SELECT EXISTS (SELECT 1 FROM \"AttendanceLog\" a WHERE a.\"studentId\"=$1 AND {ACTIVE_DUTY_TODAY_SQL})"
    );
    Ok(sqlx::query_scalar(&sql)
        .bind(student_id)
        .fetch_one(db)
        .await?)
}

pub struct TimeInInput<'a> {
    pub student_id: &'a str,
    pub batch_id: &'a str,
    pub schedule_id: &'a str,
    pub shift_date: &'a str,
    pub photo_bytes: &'a [u8],
    pub photo_ext: &'static str,
    pub photo_hash: &'a str,
}

pub struct TimeOutInput<'a> {
    pub student_id: &'a str,
    pub attendance_id: &'a str,
    pub photo_bytes: &'a [u8],
    pub photo_ext: &'static str,
    pub photo_hash: &'a str,
}

pub struct DutyPunchOutcome {
    pub id: String,
    pub confirmed_at: DateTime<Utc>,
    pub row: sqlx::postgres::PgRow,
}

/// Philippines has no DST; a fixed UTC+8 offset is sufficient for local punch times.
pub fn manila_tz() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("UTC+8 is a valid fixed offset")
}

pub fn schedule_minutes(value: &str) -> i32 {
    let mut parts = value.split(':');
    let hours = parts
        .next()
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(0);
    let minutes = parts
        .next()
        .and_then(|v| v.parse::<i32>().ok())
        .unwrap_or(0);
    hours * 60 + minutes
}

pub fn schedule_window_contains(
    punch_minute: i32,
    start_time: &str,
    end_time: &str,
    grace: i32,
) -> bool {
    let start_minute = schedule_minutes(start_time);
    let end_minute = schedule_minutes(end_time);
    (start_minute - grace..=end_minute + grace).contains(&punch_minute)
}

pub fn is_overdue_time_out(
    is_prior_day: bool,
    now_minute: i32,
    end_time: Option<&str>,
    grace_minutes: i32,
) -> bool {
    if is_prior_day {
        return true;
    }
    let Some(end_time) = end_time else {
        return false;
    };
    let Some((hours, minutes)) = end_time.split_once(':') else {
        return false;
    };
    let (Ok(hours), Ok(minutes)) = (hours.parse::<i32>(), minutes.parse::<i32>()) else {
        return false;
    };
    if !(0..24).contains(&hours) || !(0..60).contains(&minutes) {
        return false;
    }
    now_minute > (hours * 60 + minutes).saturating_add(grace_minutes)
}

pub fn evaluate_time_in_regularity(
    punch_minutes: i32,
    start_time: &str,
    end_time: &str,
    grace: i32,
) -> (bool, Option<String>) {
    let start_min = schedule_minutes(start_time);
    let end_min = schedule_minutes(end_time);
    let late_cutoff = if grace > 0 {
        start_min + grace
    } else {
        start_min + 1
    };
    if punch_minutes < start_min - grace {
        (
            true,
            Some(format!(
                "Early Time-In outside {}–{} ({}m grace)",
                start_time, end_time, grace
            )),
        )
    } else if punch_minutes > end_min + grace {
        (
            true,
            Some(format!(
                "Late Time-In outside {}–{} ({}m grace)",
                start_time, end_time, grace
            )),
        )
    } else if punch_minutes >= late_cutoff {
        (
            true,
            Some(format!(
                "Late Time-In after {} (+{}m grace)",
                start_time, grace
            )),
        )
    } else {
        (false, None)
    }
}

pub fn validate_time_in_shift_day(shift_day: NaiveDate, today: NaiveDate) -> Result<()> {
    if shift_day > today {
        return Err(AppError::BadRequest(
            "Shift date cannot be in the future.".into(),
        ));
    }
    if shift_day < today {
        return Err(AppError::BadRequest("Shift date must be today.".into()));
    }
    Ok(())
}

pub fn photo_sha256(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn minutes_to_hours(minutes: i64) -> f64 {
    (minutes as f64 / 60.0 * 100.0).round() / 100.0
}

pub fn required_hours_to_minutes(required_hours: f64) -> i64 {
    if !required_hours.is_finite() || required_hours <= 0.0 {
        return 0;
    }
    (required_hours * 60.0).round() as i64
}

pub fn format_minutes_hm(minutes: i64) -> String {
    let clamped = minutes.max(0);
    format!("{}h {:02}m", clamped / 60, clamped % 60)
}

pub fn auto_approval_eligible(
    enabled: bool,
    is_irregular: bool,
    photo_in_key: &str,
    recorded_minutes: i32,
) -> bool {
    enabled && !is_irregular && !photo_in_key.trim().is_empty() && recorded_minutes > 0
}

pub fn duplicate_photo_error() -> AppError {
    AppError::BadRequest(DUPLICATE_PHOTO_MESSAGE.into())
}

pub fn apply_credit_rounding(rule: &str, minutes: i32) -> i32 {
    if minutes <= 0 {
        return 0;
    }
    match rule {
        "ROUND_DOWN_15" => (minutes / 15) * 15,
        "ROUND_UP_15" => ((minutes + 14) / 15) * 15,
        "NEAREST_QUARTER" => ((minutes + 7) / 15) * 15,
        _ => minutes,
    }
}

async fn credit_rounding_rule(conn: &mut PgConnection) -> Result<String> {
    crate::policy::SystemPolicy::load_conn(conn)
        .await
        .map(|policy| policy.credit_rounding_rule)
        .map_err(credit_rounding_unavailable)
}

fn credit_rounding_unavailable(error: AppError) -> AppError {
    tracing::warn!(%error, "could not read the System Policy for credit rounding");
    AppError::ServiceUnavailable(
        "The System Policy for credit rounding is unavailable. Please retry.".into(),
    )
}

pub fn resolve_credited_minutes(
    rule: &str,
    time_in: DateTime<Utc>,
    time_out: Option<DateTime<Utc>>,
    recorded_minutes: i32,
    time_out_just_set: bool,
) -> i32 {
    let Some(to) = time_out else {
        return 0;
    };
    let minutes = if recorded_minutes > 0 {
        recorded_minutes
    } else if recorded_minutes < 0 || time_out_just_set {
        let diff_ms = to.timestamp_millis() - time_in.timestamp_millis();
        if diff_ms <= 0 {
            0
        } else {
            (diff_ms / 60_000) as i32
        }
    } else {
        0
    };
    apply_credit_rounding(rule, minutes)
}

pub fn schedule_capped_recorded_minutes(
    time_in: DateTime<Utc>,
    time_out: Option<DateTime<Utc>>,
    schedule: Option<(&str, &str, i32)>,
) -> (i32, bool) {
    let Some(time_out) = time_out else {
        return (0, false);
    };
    let raw_ms = time_out.timestamp_millis() - time_in.timestamp_millis();
    let mut capped_ms = raw_ms;
    let mut outside_window = false;

    if let Some((start_time, end_time, grace)) = schedule {
        let start_min = schedule_minutes(start_time);
        let end_min = schedule_minutes(end_time);
        let time_out_local = time_out.with_timezone(&manila_tz());
        let punch_minutes = time_out_local.hour() as i32 * 60 + time_out_local.minute() as i32;
        let time_in_day = time_in.with_timezone(&manila_tz()).date_naive();
        if time_out_local.date_naive() != time_in_day || punch_minutes > end_min + grace {
            capped_ms = (end_min - start_min).max(0) as i64 * 60_000;
            outside_window = true;
        }
    }

    let effective_ms = capped_ms.min(raw_ms);
    let recorded_minutes = if effective_ms <= 0 {
        0
    } else {
        (effective_ms / 60_000) as i32
    };
    (recorded_minutes, outside_window)
}

pub fn require_pending_attendance(status: &str) -> Result<()> {
    if status == "PENDING" {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "This attendance record is no longer pending.".into(),
        ))
    }
}

pub fn ensure_approval_has_time_out(status: &str, time_out: &Option<DateTime<Utc>>) -> Result<()> {
    if status == "APPROVED" && time_out.is_none() {
        return Err(AppError::BadRequest(
            "Cannot approve an open shift without Time-Out.".into(),
        ));
    }
    Ok(())
}

/// Pre-OJT completion is derived live: approved credited minutes and no unaccepted tasks.
pub async fn is_pre_ojt_completed(
    db: &PgPool,
    student_id: &str,
    required_hours: f64,
) -> Result<bool> {
    let row = sqlx::query(
        "SELECT COALESCE(SUM(\"creditedMinutes\") FILTER (WHERE status::text='APPROVED'),0)::bigint AS minutes, \
         EXISTS (SELECT 1 FROM \"TaskAssignment\" WHERE \"studentId\"=$1 AND status::text<>'ACCEPTED') AS pending \
         FROM \"AttendanceLog\" WHERE \"studentId\"=$1",
    )
    .bind(student_id)
    .fetch_one(db)
    .await?;
    let minutes: i64 = row.try_get("minutes")?;
    let pending: bool = row.try_get("pending")?;
    let required_minutes = required_hours_to_minutes(required_hours);
    Ok(required_minutes > 0 && minutes >= required_minutes && !pending)
}

pub(crate) struct ScopedCompletion {
    pub credited_minutes: i64,
    pub required_minutes: i64,
    pub first_shift: NaiveDate,
    pub last_shift: NaiveDate,
}

pub(crate) fn completion_eligible(
    active: bool,
    credited_minutes: i64,
    required_minutes: i64,
    pending_tasks: bool,
) -> bool {
    active && required_minutes > 0 && credited_minutes >= required_minutes && !pending_tasks
}

pub(crate) fn scoped_completion_query<'a>(
    scope: &ActorScope<'_>,
    student_ids: &'a [String],
) -> QueryBuilder<'a, Postgres> {
    let mut approved = QueryBuilder::<Postgres>::new(
        r#"SELECT a."studentId", MIN(a."shiftDate")::date AS first_shift,
                  MAX(a."shiftDate")::date AS last_shift, SUM(a."creditedMinutes") AS minutes,
                  EXISTS (SELECT 1 FROM "TaskAssignment" ta
                          WHERE ta.status <> 'ACCEPTED' AND ta."studentId" = a."studentId") AS pending
           FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id = a."batchId"
           WHERE a."studentId" = ANY("#,
    );
    approved.push_bind(student_ids).push(
        r#") AND a.status = 'APPROVED' AND a."timeOut" IS NOT NULL AND a."creditedMinutes" > 0"#,
    );
    scope.push_batch_scope(&mut approved, "b");
    approved.push(r#" GROUP BY a."studentId""#);
    approved
}

pub(crate) async fn scoped_completion(
    conn: &mut PgConnection,
    scope: &ActorScope<'_>,
    student_id: &str,
    active: bool,
    required_hours: f64,
) -> Result<Option<ScopedCompletion>> {
    let student_ids = [student_id.to_owned()];
    let Some(approved) = scoped_completion_query(scope, &student_ids)
        .build()
        .fetch_optional(conn)
        .await?
    else {
        return Ok(None);
    };
    let credited_minutes: i64 = approved.try_get("minutes")?;
    let required_minutes = required_hours_to_minutes(required_hours);
    if !completion_eligible(
        active,
        credited_minutes,
        required_minutes,
        approved.try_get("pending")?,
    ) {
        return Ok(None);
    }
    Ok(Some(ScopedCompletion {
        credited_minutes,
        required_minutes,
        first_shift: approved.try_get("first_shift")?,
        last_shift: approved.try_get("last_shift")?,
    }))
}

/// One query for a whole page of students, instead of one query per row.
pub async fn pre_ojt_completed_map(
    db: &PgPool,
    student_ids: &[String],
) -> Result<HashMap<String, bool>> {
    let mut result = HashMap::new();
    if student_ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        "SELECT u.user_id AS id, u.\"requiredHours\" AS required, \
         COALESCE(SUM(a.\"creditedMinutes\") FILTER (WHERE a.status::text='APPROVED'),0)::bigint AS minutes, \
         EXISTS (SELECT 1 FROM \"TaskAssignment\" ta WHERE ta.\"studentId\"=u.user_id AND ta.status::text<>'ACCEPTED') AS pending \
         FROM \"User\" u LEFT JOIN \"AttendanceLog\" a ON a.\"studentId\"=u.user_id \
         WHERE u.user_id = ANY($1) GROUP BY u.user_id",
    )
    .bind(student_ids)
    .fetch_all(db)
    .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let required: f64 = row.try_get("required").unwrap_or(100.0);
        let minutes: i64 = row.try_get("minutes").unwrap_or(0);
        let pending: bool = row.try_get("pending").unwrap_or(false);
        let required_minutes = required_hours_to_minutes(required);
        result.insert(
            id,
            required_minutes > 0 && minutes >= required_minutes && !pending,
        );
    }
    Ok(result)
}

pub async fn attendance_row(db: &PgPool, id: &str) -> Result<sqlx::postgres::PgRow> {
    Ok(sqlx::query(
        "SELECT attendance_log_id AS id,\"studentId\",\"batchId\",\"scheduleId\",\"shiftDate\"::timestamptz,\"timeIn\"::timestamptz,\"timeOut\"::timestamptz,\"photoInKey\",\"photoOutKey\",\"isIrregular\",\"irregularReason\",status::text,\"recordedMinutes\",\"creditedMinutes\",\"reviewerId\",\"reviewerRemarks\",\"reviewedAt\"::timestamptz,\"correctedById\",\"correctionReason\",\"correctedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"AttendanceLog\" WHERE attendance_log_id=$1",
    )
    .bind(id)
    .fetch_one(db)
    .await?)
}

async fn ensure_fresh_photo(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    photo_hash: &str,
) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(photo_hash)
        .fetch_one(&mut **tx)
        .await?;
    let already_used = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM \"AttendanceLog\" WHERE \"photoInHash\"=$1 OR \"photoOutHash\"=$1)",
    )
    .bind(photo_hash)
    .fetch_one(&mut **tx)
    .await?;
    if already_used {
        return Err(duplicate_photo_error());
    }
    Ok(())
}

async fn attendance_schedule_window(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    attendance: &sqlx::postgres::PgRow,
) -> Result<Option<(String, String, i32)>> {
    match (
        attendance.try_get::<Option<String>, _>("scheduleStartTime")?,
        attendance.try_get::<Option<String>, _>("scheduleEndTime")?,
        attendance.try_get::<Option<i32>, _>("scheduleGraceMinutes")?,
    ) {
        (Some(start), Some(end), Some(grace)) => Ok(Some((start, end, grace))),
        (None, None, None) => {
            // Schedule edits backfill linked rows before changing the window.
            let schedule_id = attendance.try_get::<Option<String>, _>("scheduleId")?;
            if let Some(schedule_id) = schedule_id {
                Ok(sqlx::query_as(
                    r#"SELECT "startTime","endTime","graceMinutes" FROM "Schedule" WHERE schedule_id=$1"#,
                )
                .bind(schedule_id)
                .fetch_optional(&mut **tx)
                .await?)
            } else {
                Ok(None)
            }
        }
        _ => Err(AppError::Internal(
            "Incomplete attendance Schedule snapshot".into(),
        )),
    }
}

pub async fn time_in(
    db: &PgPool,
    storage: &EvidenceStorage,
    input: TimeInInput<'_>,
) -> Result<DutyPunchOutcome> {
    let shift_date_parsed = chrono::DateTime::parse_from_rfc3339(input.shift_date)
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(input.shift_date, "%Y-%m-%d")
                .ok()
                .map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc().fixed_offset())
        })
        .ok_or_else(|| AppError::BadRequest("Invalid shift date.".into()))?;

    let shift_day = shift_date_parsed.with_timezone(&manila_tz()).date_naive();
    let today = Utc::now().with_timezone(&manila_tz()).date_naive();
    validate_time_in_shift_day(shift_day, today)?;

    // Serialize Time-In requests for this student, including simultaneous submissions.
    let mut tx = db.begin().await?;
    // Batch edits take an exclusive Batch row lock before replacing the Schedule window.
    let batch_active: bool =
        sqlx::query_scalar(r#"SELECT "isActive" FROM "Batch" WHERE batch_id=$1 FOR SHARE"#)
            .bind(input.batch_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AppError::NotFound)?;
    if !batch_active {
        return Err(AppError::Conflict(
            "This Batch is inactive. Time-In is closed.".into(),
        ));
    }
    let sched = sqlx::query(
        r#"SELECT "startTime","endTime","graceMinutes" FROM "Schedule"
           WHERE schedule_id=$1 AND "batchId"=$2 AND "isActive"=true"#,
    )
    .bind(input.schedule_id)
    .bind(input.batch_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let start_time: String = sched.try_get("startTime")?;
    let end_time: String = sched.try_get("endTime")?;
    let grace: i32 = sched.try_get("graceMinutes")?;

    sqlx::query("SELECT user_id AS id FROM \"User\" WHERE user_id=$1 FOR UPDATE")
        .bind(input.student_id)
        .fetch_one(&mut *tx)
        .await?;
    let open_exists = sqlx::query(
        "SELECT attendance_log_id AS id FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"timeOut\" IS NULL AND status = 'PENDING' LIMIT 1",
    )
    .bind(input.student_id)
    .fetch_optional(&mut *tx)
    .await?;
    if open_exists.is_some() {
        return Err(AppError::Conflict(
            "An open attendance record already exists.".into(),
        ));
    }
    ensure_fresh_photo(&mut tx, input.photo_hash).await?;
    let completed_exists = sqlx::query(
        "SELECT attendance_log_id AS id FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"scheduleId\"=$2 AND \"shiftDate\"::date=$3 AND (\"timeOut\" IS NOT NULL OR status = 'APPROVED') AND status != 'REJECTED' LIMIT 1",
    )
    .bind(input.student_id)
    .bind(input.schedule_id)
    .bind(shift_day)
    .fetch_optional(&mut *tx)
    .await?;
    if completed_exists.is_some() {
        return Err(AppError::Conflict(
            "Attendance for this shift today is already recorded.".into(),
        ));
    }

    let now = Utc::now();
    let now_local = now.with_timezone(&manila_tz());
    let punch_minutes = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let (is_irregular, irregular_reason) =
        evaluate_time_in_regularity(punch_minutes, &start_time, &end_time, grace);

    let key = format!("attendance/{}{}", Uuid::new_v4(), input.photo_ext);
    let record_id = Uuid::new_v4().to_string();
    let upload = storage.save_one(&key, input.photo_bytes).await?;
    let insert = sqlx::query(
        "INSERT INTO \"AttendanceLog\" (attendance_log_id,\"studentId\",\"batchId\",\"scheduleId\",\"shiftDate\",\"timeIn\",\"photoInKey\",\"photoInHash\",\"isIrregular\",\"irregularReason\",\"status\",\"recordedMinutes\",\"creditedMinutes\",\"scheduleStartTime\",\"scheduleEndTime\",\"scheduleGraceMinutes\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',0,0,$11,$12,$13,NOW(),NOW())",
    )
    .bind(&record_id)
    .bind(input.student_id)
    .bind(input.batch_id)
    .bind(input.schedule_id)
    .bind(shift_day.and_hms_opt(0, 0, 0).unwrap())
    .bind(now)
    .bind(&key)
    .bind(input.photo_hash)
    .bind(is_irregular)
    .bind(irregular_reason.as_deref())
    .bind(start_time)
    .bind(end_time)
    .bind(grace)
    .execute(&mut *tx)
    .await
    .map(|_| ())
    .map_err(|e| {
        if let sqlx::Error::Database(db) = &e {
            if db.code().as_deref() == Some("23505") {
                return AppError::Conflict("An open attendance record already exists.".into());
            }
        }
        e.into()
    });
    upload.finish_tx(tx, insert).await?;

    crate::audit::log_audit_failure(
        crate::audit::write_audit_log_db(
        db,
        Some(input.student_id),
        "ATTENDANCE_TIME_IN",
        "AttendanceLog",
        &record_id,
        json!({"action": "TIME_IN"}),
    ).await,
        "record Time-In",
    );

    let row = attendance_row(db, &record_id).await?;
    let confirmed_at: DateTime<Utc> = row.try_get("createdAt")?;
    Ok(DutyPunchOutcome {
        id: record_id,
        confirmed_at,
        row,
    })
}

pub async fn time_out(
    db: &PgPool,
    storage: &EvidenceStorage,
    input: TimeOutInput<'_>,
) -> Result<DutyPunchOutcome> {
    let mut tx = db.begin().await?;
    sqlx::query("SELECT user_id AS id FROM \"User\" WHERE user_id=$1 FOR UPDATE")
        .bind(input.student_id)
        .fetch_one(&mut *tx)
        .await?;
    let existing = sqlx::query(
        "SELECT attendance_log_id AS id,\"timeIn\"::timestamptz,\"timeOut\"::timestamptz,\"scheduleId\",\"scheduleStartTime\",\"scheduleEndTime\",\"scheduleGraceMinutes\",\"photoInKey\",\"isIrregular\",status::text FROM \"AttendanceLog\" WHERE attendance_log_id=$1 AND \"studentId\"=$2 FOR UPDATE",
    )
    .bind(input.attendance_id)
    .bind(input.student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let status: String = existing.try_get("status")?;
    require_pending_attendance(&status)?;
    let time_out_existing = existing.try_get::<Option<DateTime<Utc>>, _>("timeOut")?;
    if time_out_existing.is_some() {
        return Err(AppError::Conflict(
            "This attendance record is already timed out.".into(),
        ));
    }
    ensure_fresh_photo(&mut tx, input.photo_hash).await?;
    let time_in: DateTime<Utc> = existing.try_get("timeIn")?;
    let photo_in_key: String = existing.try_get("photoInKey")?;
    let was_irregular: bool = existing.try_get("isIrregular")?;

    let now = Utc::now();
    let schedule_window = attendance_schedule_window(&mut tx, &existing).await?;
    let (recorded, outside_window) = schedule_capped_recorded_minutes(
        time_in,
        Some(now),
        schedule_window
            .as_ref()
            .map(|(start, end, grace)| (start.as_str(), end.as_str(), *grace)),
    );
    let overlong_reason = outside_window.then_some(TIME_OUT_OUTSIDE_SCHEDULE);

    let policy = crate::policy::SystemPolicy::load_conn(&mut tx).await?;
    let auto_approve = auto_approval_eligible(
        policy.auto_approve_clean_attendance,
        was_irregular || overlong_reason.is_some(),
        &photo_in_key,
        recorded,
    );
    let credited = if auto_approve {
        resolve_credited_minutes(
            &policy.credit_rounding_rule,
            time_in,
            Some(now),
            recorded,
            true,
        )
    } else {
        0
    };

    let key = format!("attendance/{}{}", Uuid::new_v4(), input.photo_ext);
    let upload = storage.save_one(&key, input.photo_bytes).await?;
    let op_res = async {
        let updated = sqlx::query(
            "UPDATE \"AttendanceLog\" SET \"timeOut\"=$1, \"photoOutKey\"=$2, \"photoOutHash\"=$3, \"recordedMinutes\"=$4, \"isIrregular\"=CASE WHEN $5::text IS NULL THEN \"isIrregular\" ELSE TRUE END, \"irregularReason\"=CASE WHEN $5::text IS NULL THEN \"irregularReason\" ELSE $5 END, status=CASE WHEN $6 THEN 'APPROVED'::\"AttendanceStatus\" ELSE status END, \"creditedMinutes\"=CASE WHEN $6 THEN $7 ELSE \"creditedMinutes\" END, \"reviewedAt\"=CASE WHEN $6 THEN NOW() ELSE \"reviewedAt\" END, \"reviewerRemarks\"=CASE WHEN $6 THEN 'Auto-approved: clean scheduled shift' ELSE \"reviewerRemarks\" END, \"updatedAt\"=NOW() WHERE attendance_log_id=$8 AND status='PENDING'",
        )
        .bind(now)
        .bind(&key)
        .bind(input.photo_hash)
        .bind(recorded)
        .bind(overlong_reason)
        .bind(auto_approve)
        .bind(credited)
        .bind(input.attendance_id)
        .execute(&mut *tx)
        .await?;
        if updated.rows_affected() == 0 {
            return Err(AppError::Conflict(
                "This attendance record is no longer pending.".into(),
            ));
        }
        if auto_approve {
            crate::audit::write_audit_log_tx(
                &mut tx,
                Some(input.student_id),
                "AUTO_APPROVED_CLEAN",
                "AttendanceLog",
                input.attendance_id,
                json!({
                    "creditedMinutes": credited,
                    "recordedMinutes": recorded,
                    "creditedHours": minutes_to_hours(credited as i64),
                    "recordedHours": minutes_to_hours(recorded as i64)
                }),
            )
            .await?;
        }
        Ok(())
    }
    .await;
    upload.finish_tx(tx, op_res).await?;

    crate::audit::log_audit_failure(
        crate::audit::write_audit_log_db(
            db,
            Some(input.student_id),
            "ATTENDANCE_TIME_OUT",
            "AttendanceLog",
            input.attendance_id,
            json!({"action": "TIME_OUT"}),
        )
        .await,
        "record Time-Out",
    );

    let row = attendance_row(db, input.attendance_id).await?;
    let confirmed_at: DateTime<Utc> = row.try_get("updatedAt")?;
    Ok(DutyPunchOutcome {
        id: input.attendance_id.to_string(),
        confirmed_at,
        row,
    })
}

async fn notify_duty_shifts(
    conn: &mut PgConnection,
    attendance_ids: &[&str],
    title: &str,
    body: &str,
) -> Result<()> {
    sqlx::query(
        r#"INSERT INTO "Notification" (notification_id, "userId", type, title, body, link)
           SELECT gen_random_uuid()::text, "studentId", 'ATTENDANCE', $2, $3, '/attendance'
           FROM "AttendanceLog" WHERE attendance_log_id = ANY($1)"#,
    )
    .bind(attendance_ids)
    .bind(title)
    .bind(body)
    .execute(conn)
    .await?;
    Ok(())
}

const DUTY_APPROVED_TITLE: &str = "Duty Shift approved";
const DUTY_APPROVED_BODY: &str = "Your Accredited Hours have been updated.";

pub async fn review(
    db: &PgPool,
    scope: &ActorScope<'_>,
    attendance_id: &str,
    status: &str,
    remarks: &str,
) -> Result<sqlx::postgres::PgRow> {
    scope.require_staff()?;
    if status != "APPROVED" && status != "REJECTED" {
        return Err(AppError::BadRequest(
            "Rejection remarks are mandatory.".into(),
        ));
    }
    if status == "REJECTED" && remarks.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Rejection remarks are mandatory.".into(),
        ));
    }
    let mut tx = db.begin().await?;
    let att = sqlx::query(
        "SELECT a.\"timeIn\"::timestamptz, a.\"timeOut\"::timestamptz, a.\"recordedMinutes\", a.status::text AS att_status, b.technical_staff_id FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.batch_id WHERE a.attendance_log_id=$1 FOR UPDATE",
    )
    .bind(attendance_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let technical_staff_id: Option<String> = att.try_get("technical_staff_id")?;
    let current_status: String = att.try_get("att_status")?;
    if current_status != "PENDING" {
        return Err(AppError::Conflict(
            "This attendance record has already been reviewed.".into(),
        ));
    }
    if scope.can_manage_batch(technical_staff_id.as_deref()).is_err() {
        return Err(AppError::NotFound);
    }
    let time_in: DateTime<Utc> = att.try_get("timeIn")?;
    let time_out = att.try_get::<Option<DateTime<Utc>>, _>("timeOut")?;
    ensure_approval_has_time_out(status, &time_out)?;
    let recorded_minutes: i32 = att.try_get("recordedMinutes").unwrap_or(0);
    let credited = if status == "APPROVED" {
        let rule = credit_rounding_rule(&mut tx).await?;
        resolve_credited_minutes(&rule, time_in, time_out, recorded_minutes, false)
    } else {
        0
    };

    let updated_rows = sqlx::query(
        "UPDATE \"AttendanceLog\" SET status=$1::\"AttendanceStatus\",\"creditedMinutes\"=$2,\"reviewerId\"=$3,\"reviewerRemarks\"=$4,\"reviewedAt\"=NOW(),\"updatedAt\"=NOW() WHERE attendance_log_id=$5 AND status='PENDING'",
    )
    .bind(status)
    .bind(credited)
    .bind(scope.user_id)
    .bind(if remarks.trim().is_empty() {
        None
    } else {
        Some(remarks.trim())
    })
    .bind(attendance_id)
    .execute(&mut *tx)
    .await?;
    if updated_rows.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This attendance record has already been reviewed.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        &format!("ATTENDANCE_{}", status),
        "AttendanceLog",
        attendance_id,
        json!({"remarks": remarks}),
    ).await?;
    let (title, body) = if status == "APPROVED" {
        (DUTY_APPROVED_TITLE, DUTY_APPROVED_BODY)
    } else {
        (
            "Duty Shift rejected",
            "Open Attendance to review the decision.",
        )
    };
    notify_duty_shifts(&mut tx, &[attendance_id], title, body).await?;
    tx.commit().await?;
    attendance_row(db, attendance_id).await
}

pub const APPROVE_CLEAN_CHUNK_SIZE: usize = 500;

fn build_approve_clean_select_query(
    scope: &ActorScope<'_>,
    chunk_size: usize,
) -> QueryBuilder<'static, sqlx::Postgres> {
    let limit = i64::try_from(chunk_size.max(1)).unwrap_or(i64::MAX);
    let mut query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT a.attendance_log_id AS id,a.\"timeIn\"::timestamptz,a.\"timeOut\"::timestamptz,a.\"recordedMinutes\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" WHERE a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false",
    );
    scope.push_batch_scope(&mut query, "b");
    query
        .push(" ORDER BY a.attendance_log_id LIMIT ")
        .push_bind(limit)
        .push(" FOR UPDATE OF a");
    query
}

async fn run_approve_clean_chunks<F, Fut>(chunk_size: usize, mut process_chunk: F) -> Result<usize>
where
    F: FnMut(usize) -> Fut,
    Fut: std::future::Future<Output = Result<(usize, usize)>>,
{
    let limit = chunk_size.max(1);
    let mut total_approved = 0usize;
    loop {
        let (fetched_count, updated_count) = process_chunk(limit).await?;
        total_approved += updated_count;
        if fetched_count < limit || updated_count == 0 {
            break;
        }
    }
    Ok(total_approved)
}

pub async fn approve_clean(db: &PgPool, scope: &ActorScope<'_>) -> Result<usize> {
    approve_clean_with_chunk_size(db, scope, APPROVE_CLEAN_CHUNK_SIZE).await
}

async fn approve_clean_with_chunk_size(
    db: &PgPool,
    scope: &ActorScope<'_>,
    chunk_size: usize,
) -> Result<usize> {
    scope.require_staff()?;
    let rule = {
        let mut conn = db
            .acquire()
            .await
            .map_err(|error| credit_rounding_unavailable(error.into()))?;
        credit_rounding_rule(&mut conn).await?
    };
    let rule = &rule;
    run_approve_clean_chunks(chunk_size, |limit| async move {
        let mut tx = db.begin().await?;
        let mut query = build_approve_clean_select_query(scope, limit);
        let rows = query.build().fetch_all(&mut *tx).await?;
        let fetched_count = rows.len();
        if fetched_count == 0 {
            tx.rollback().await?;
            return Ok((0, 0));
        }

        let mut approved_ids = Vec::with_capacity(fetched_count);
        let mut approved_credits: Vec<i32> = Vec::with_capacity(fetched_count);
        for row in rows {
            let id: String = row.try_get("id")?;
            let time_in: DateTime<Utc> = row.try_get("timeIn")?;
            let time_out: DateTime<Utc> = row.try_get("timeOut")?;
            let recorded_minutes: i32 = row.try_get("recordedMinutes").unwrap_or(0);
            let credited =
                resolve_credited_minutes(rule, time_in, Some(time_out), recorded_minutes, false);
            approved_ids.push(id);
            approved_credits.push(credited);
        }

        let mut update_query = QueryBuilder::<sqlx::Postgres>::new(
            "UPDATE \"AttendanceLog\" AS a SET status='APPROVED',\"creditedMinutes\"=approved.credited_minutes,\"reviewerId\"=",
        );
        update_query
            .push_bind(scope.user_id)
            .push(",\"reviewerRemarks\"='Batch-approved: clean scheduled shift',\"reviewedAt\"=NOW(),\"updatedAt\"=NOW() FROM UNNEST(")
            .push_bind(&approved_ids)
            .push("::text[],")
            .push_bind(&approved_credits)
            .push("::integer[]) AS approved(id, credited_minutes) WHERE a.attendance_log_id=ANY(")
            .push_bind(&approved_ids)
            .push(") AND a.attendance_log_id=approved.id AND a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false");
        if let Some(technical_staff_id) = scope.technical_staff_id() {
            update_query
                .push(" AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id=a.\"batchId\" AND b.technical_staff_id=")
                .push_bind(technical_staff_id)
                .push(")");
        }
        let updated_rows = update_query
            .push(" RETURNING a.attendance_log_id AS id")
            .build_query_scalar::<String>()
            .fetch_all(&mut *tx)
            .await?;

        let approved_count = updated_rows.len();
        let updated_ids: Vec<&str> = updated_rows.iter().map(String::as_str).collect();
        notify_duty_shifts(
            &mut tx,
            &updated_ids,
            DUTY_APPROVED_TITLE,
            DUTY_APPROVED_BODY,
        )
        .await?;
        let operation_id = Uuid::new_v4().to_string();
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(scope.user_id),
            "APPROVE_CLEAN_BATCH",
            "AttendanceLogBatch",
            &operation_id,
            json!({"approvedCount": approved_count}),
        )
        .await?;
        tx.commit().await?;
        Ok((fetched_count, approved_count))
    })
    .await
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct NonQualifyingShift {
    pub id: String,
    #[serde(rename = "studentName")]
    pub student_name: String,
    pub reason: String,
}

pub enum ApproveSelectedOutcome {
    Approved {
        approved_count: usize,
        ids: Vec<String>,
    },
    Conflict {
        non_qualifying: Vec<NonQualifyingShift>,
    },
}

pub async fn approve_selected(
    db: &PgPool,
    scope: &ActorScope<'_>,
    raw_ids: &[String],
    remarks: Option<&std::collections::HashMap<String, String>>,
) -> Result<ApproveSelectedOutcome> {
    scope.require_staff()?;
    let mut ids = Vec::with_capacity(raw_ids.len());
    for raw in raw_ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !ids.iter().any(|existing| existing == trimmed) {
            ids.push(trimmed.to_string());
        }
    }
    if ids.is_empty() {
        return Err(AppError::BadRequest(
            "Select at least one attendance record.".into(),
        ));
    }

    let mut tx = db.begin().await?;
    let rule = credit_rounding_rule(&mut tx).await?;
    let rows = sqlx::query(
        "SELECT a.attendance_log_id AS id, a.status::text AS att_status, a.\"timeIn\"::timestamptz, a.\"timeOut\"::timestamptz, a.\"isIrregular\", a.\"recordedMinutes\", b.technical_staff_id, u.\"fullName\" AS student_name FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" JOIN \"User\" u ON u.user_id=a.\"studentId\" WHERE a.attendance_log_id = ANY($1) ORDER BY a.attendance_log_id FOR UPDATE OF a",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;

    let mut by_id = std::collections::HashMap::with_capacity(rows.len());
    for row in rows {
        let id: String = row.try_get("id")?;
        by_id.insert(id, row);
    }

    let mut non_qualifying = Vec::new();
    let mut approved_ids = Vec::with_capacity(ids.len());
    let mut approved_credits: Vec<i32> = Vec::with_capacity(ids.len());
    let mut approved_remarks: Vec<String> = Vec::with_capacity(ids.len());

    for id in &ids {
        let Some(row) = by_id.get(id) else {
            tx.rollback().await?;
            return Err(AppError::NotFound);
        };
        let technical_staff_id: Option<String> = row.try_get("technical_staff_id")?;
        if scope.can_manage_batch(technical_staff_id.as_deref()).is_err() {
            tx.rollback().await?;
            return Err(AppError::NotFound);
        }

        let att_status: String = row.try_get("att_status")?;
        let time_in: DateTime<Utc> = row.try_get("timeIn")?;
        let time_out: Option<DateTime<Utc>> = row.try_get("timeOut")?;
        let is_irregular: bool = row.try_get("isIrregular")?;
        let recorded_minutes: i32 = row.try_get("recordedMinutes").unwrap_or(0);
        let student_name: String = row.try_get("student_name")?;

        if att_status != "PENDING" {
            non_qualifying.push(NonQualifyingShift {
                id: id.clone(),
                student_name,
                reason: format!("Status is {} (must be PENDING)", att_status),
            });
            continue;
        }
        if time_out.is_none() {
            non_qualifying.push(NonQualifyingShift {
                id: id.clone(),
                student_name,
                reason: "Open shift (missing Time-Out)".into(),
            });
            continue;
        }
        if is_irregular {
            non_qualifying.push(NonQualifyingShift {
                id: id.clone(),
                student_name,
                reason: "Irregular shift requires individual review".into(),
            });
            continue;
        }

        let credited = resolve_credited_minutes(&rule, time_in, time_out, recorded_minutes, false);
        let remark = remarks
            .and_then(|map| map.get(id))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .unwrap_or("Batch-approved: selected shifts")
            .to_string();
        approved_ids.push(id.clone());
        approved_credits.push(credited);
        approved_remarks.push(remark);
    }

    if !non_qualifying.is_empty() {
        tx.rollback().await?;
        return Ok(ApproveSelectedOutcome::Conflict { non_qualifying });
    }

    let mut update_query = QueryBuilder::<sqlx::Postgres>::new(
        "UPDATE \"AttendanceLog\" AS a SET status='APPROVED',\"creditedMinutes\"=approved.credited_minutes,\"reviewerId\"=",
    );
    update_query
        .push_bind(scope.user_id)
        .push(",\"reviewerRemarks\"=approved.remark,\"reviewedAt\"=NOW(),\"updatedAt\"=NOW() FROM UNNEST(")
        .push_bind(&approved_ids)
        .push("::text[],")
        .push_bind(&approved_credits)
        .push("::integer[],")
        .push_bind(&approved_remarks)
        .push("::text[]) AS approved(id, credited_minutes, remark) WHERE a.attendance_log_id=ANY(")
        .push_bind(&approved_ids)
        .push(") AND a.attendance_log_id=approved.id AND a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false");
    if let Some(technical_staff_id) = scope.technical_staff_id() {
        update_query
            .push(" AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id=a.\"batchId\" AND b.technical_staff_id=")
            .push_bind(technical_staff_id)
            .push(")");
    }
    let updated_rows = update_query
        .push(" RETURNING a.attendance_log_id AS id")
        .build()
        .fetch_all(&mut *tx)
        .await?;
    if updated_rows.len() != approved_ids.len() {
        tx.rollback().await?;
        return Err(AppError::Conflict(
            "One or more selected shifts changed state; no shifts were approved.".into(),
        ));
    }

    let updated_ids: Vec<&str> = approved_ids.iter().map(String::as_str).collect();
    notify_duty_shifts(
        &mut tx,
        &updated_ids,
        DUTY_APPROVED_TITLE,
        DUTY_APPROVED_BODY,
    )
    .await?;
    let approved_count = updated_rows.len();
    let operation_id = Uuid::new_v4().to_string();
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "APPROVE_SELECTED_BATCH",
        "AttendanceLogBatch",
        &operation_id,
        json!({"approvedCount": approved_count, "ids": approved_ids}),
    )
    .await?;
    tx.commit().await?;
    Ok(ApproveSelectedOutcome::Approved {
        approved_count,
        ids: approved_ids,
    })
}

pub async fn correct(
    db: &PgPool,
    scope: &ActorScope<'_>,
    attendance_id: &str,
    time_in: DateTime<Utc>,
    time_out: Option<DateTime<Utc>>,
    reason: &str,
) -> Result<sqlx::postgres::PgRow> {
    scope.require_staff()?;
    if reason.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Time-In, Time-Out, and correction reason are required.".into(),
        ));
    }
    if let Some(to) = time_out {
        if to <= time_in {
            return Err(AppError::BadRequest(
                "Time-Out must be after Time-In.".into(),
            ));
        }
    }
    let mut tx = db.begin().await?;
    let (student_id, staff_id): (String, Option<String>) = sqlx::query_as(
        r#"SELECT a."studentId", b.technical_staff_id
           FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id=a."batchId"
           WHERE a.attendance_log_id=$1 FOR SHARE OF b"#,
    )
    .bind(attendance_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    if !scope.can_access_attendance_record(&student_id, staff_id.as_deref()) {
        return Err(AppError::NotFound);
    }
    sqlx::query("SELECT user_id FROM \"User\" WHERE user_id=$1 FOR UPDATE")
        .bind(&student_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
    let existing = sqlx::query(
        r#"SELECT "timeIn"::timestamptz,"timeOut"::timestamptz,"shiftDate"::date,"scheduleId",
                  "scheduleStartTime","scheduleEndTime","scheduleGraceMinutes",
                  "isIrregular","irregularReason",status::text
           FROM "AttendanceLog" WHERE attendance_log_id=$1 AND "studentId"=$2 FOR UPDATE"#,
    )
    .bind(attendance_id)
    .bind(&student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let before_in: DateTime<Utc> = existing.try_get("timeIn")?;
    let before_out = existing.try_get::<Option<DateTime<Utc>>, _>("timeOut")?;
    let status: String = existing.try_get("status")?;
    if status == "APPROVED" && time_out.is_none() {
        return Err(AppError::BadRequest(
            "Approved attendance must retain Time-Out.".into(),
        ));
    }
    let shift_day: NaiveDate = existing.try_get("shiftDate")?;
    if time_in.with_timezone(&manila_tz()).date_naive() != shift_day {
        return Err(AppError::BadRequest(
            "Time-In must stay on the original Manila Duty Shift date.".into(),
        ));
    }
    let schedule_id: Option<String> = existing.try_get("scheduleId")?;
    if status != "REJECTED" {
        let conflict = sqlx::query_scalar::<_, bool>(
            r#"SELECT EXISTS (
                SELECT 1 FROM "AttendanceLog"
                WHERE "studentId"=$1 AND attendance_log_id<>$2 AND status<>'REJECTED'
                AND (
                    ("scheduleId"=$3 AND "shiftDate"::date=$4
                        AND ("timeOut" IS NOT NULL OR status='APPROVED'))
                    OR ($6::timestamptz IS NULL AND $7 AND "timeOut" IS NULL AND status='PENDING')
                    OR (($6::timestamptz IS NOT NULL OR $7) AND ("timeOut" IS NOT NULL OR status='PENDING')
                        AND "timeIn"::timestamptz < COALESCE($6::timestamptz, 'infinity')
                        AND COALESCE("timeOut"::timestamptz, 'infinity') > $5)
                )
            )"#,
        )
        .bind(&student_id)
        .bind(attendance_id)
        .bind(schedule_id)
        .bind(shift_day)
        .bind(time_in)
        .bind(time_out)
        .bind(status == "PENDING")
        .fetch_one(&mut *tx)
        .await?;
        if conflict {
            return Err(AppError::Conflict(
                "Duty Shift overlaps another record or duplicates a recorded Schedule.".into(),
            ));
        }
    }

    let schedule_window = attendance_schedule_window(&mut tx, &existing).await?;
    let schedule = schedule_window
        .as_ref()
        .map(|(start, end, grace)| (start.as_str(), end.as_str(), *grace));
    let (recorded, outside_window) = schedule_capped_recorded_minutes(time_in, time_out, schedule);
    let mut is_irregular: bool = existing.try_get("isIrregular")?;
    let mut irregular_reason: Option<String> = existing.try_get("irregularReason")?;
    if let Some((start, end, grace)) = schedule {
        let time_in_reason = |time: DateTime<Utc>| {
            let minutes = time.with_timezone(&manila_tz()).num_seconds_from_midnight() as i32 / 60;
            evaluate_time_in_regularity(minutes, start, end, grace).1
        };
        let previous_time_in_reason = time_in_reason(before_in);
        let corrected_time_in_reason = time_in_reason(time_in);
        // Replace Schedule reasons while retaining any independent flag or reason.
        let reasons: Vec<&str> = irregular_reason
            .as_deref()
            .into_iter()
            .flat_map(|reason| reason.split('\n'))
            .filter(|reason| {
                Some(*reason) != previous_time_in_reason.as_deref()
                    && *reason != TIME_OUT_OUTSIDE_SCHEDULE
            })
            .chain(
                (is_irregular && irregular_reason.is_none())
                    .then_some("Previously marked irregular."),
            )
            .chain(corrected_time_in_reason.as_deref())
            .chain(outside_window.then_some(TIME_OUT_OUTSIDE_SCHEDULE))
            .collect();
        is_irregular = !reasons.is_empty();
        irregular_reason = is_irregular.then(|| reasons.join("\n"));
    }
    let credited = if status == "APPROVED" {
        let rule = credit_rounding_rule(&mut tx).await?;
        resolve_credited_minutes(&rule, time_in, time_out, recorded, false)
    } else {
        0
    };
    sqlx::query(
        "UPDATE \"AttendanceLog\" SET \"timeIn\"=$1,\"timeOut\"=$2,\"recordedMinutes\"=$3,\"creditedMinutes\"=$4,\"correctedById\"=$5,\"correctionReason\"=$6,\"correctedAt\"=NOW(),\"isIrregular\"=$8,\"irregularReason\"=$9,\"updatedAt\"=NOW() WHERE attendance_log_id=$7",
    )
    .bind(time_in)
    .bind(time_out)
    .bind(recorded)
    .bind(credited)
    .bind(scope.user_id)
    .bind(reason.trim())
    .bind(attendance_id)
    .bind(is_irregular)
    .bind(irregular_reason)
    .execute(&mut *tx)
    .await?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "ATTENDANCE_CORRECTED",
        "AttendanceLog",
        attendance_id,
        json!({
            "before": {"timeIn": before_in.to_rfc3339(), "timeOut": before_out.map(|d| d.to_rfc3339())},
            "after": {"timeIn": time_in.to_rfc3339(), "timeOut": time_out.map(|d| d.to_rfc3339())},
            "reason": reason.trim()
        }),
    ).await?;
    notify_duty_shifts(
        &mut tx,
        &[attendance_id],
        "Duty Shift corrected",
        "Your Time-In or Time-Out was updated.",
    )
    .await?;
    tx.commit().await?;
    attendance_row(db, attendance_id).await
}

pub async fn escalate(
    db: &PgPool,
    scope: &ActorScope<'_>,
    attendance_id: &str,
    summary: &str,
    policy_details: &str,
) -> Result<sqlx::postgres::PgRow> {
    scope.require_staff()?;
    if summary.trim().is_empty() || policy_details.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Summary and policy details are required.".into(),
        ));
    }
    let (student_id, _) = scope.can_access_attendance(db, attendance_id).await?;
    let eid = Uuid::new_v4().to_string();
    let mut tx = db.begin().await?;
    let attendance = sqlx::query(
        "SELECT status::text FROM \"AttendanceLog\" WHERE attendance_log_id=$1 FOR UPDATE",
    )
    .bind(attendance_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let status: String = attendance.try_get("status")?;
    require_pending_attendance(&status)?;
    let has_open_escalation = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM \"EscalationCase\" WHERE \"sourceType\"='ATTENDANCE' AND \"sourceId\"=$1 AND status='OPEN')",
    )
    .bind(attendance_id)
    .fetch_one(&mut *tx)
    .await?;
    if has_open_escalation {
        return Err(AppError::Conflict(
            "An open escalation already exists for this attendance record.".into(),
        ));
    }
    let updated = sqlx::query(
        "UPDATE \"AttendanceLog\" SET status='ESCALATED',\"updatedAt\"=NOW() WHERE attendance_log_id=$1 AND status='PENDING'",
    )
    .bind(attendance_id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This attendance record is no longer pending.".into(),
        ));
    }
    sqlx::query(
        "INSERT INTO \"EscalationCase\" (escalation_case_id,\"sourceType\",\"sourceId\",\"raisedById\",\"studentId\",summary,\"policyDetails\",status,\"createdAt\") VALUES ($1,'ATTENDANCE',$2,$3,$4,$5,$6,'OPEN',NOW())",
    )
    .bind(&eid)
    .bind(attendance_id)
    .bind(scope.user_id)
    .bind(&student_id)
    .bind(summary.trim())
    .bind(policy_details.trim())
    .execute(&mut *tx)
    .await?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "ATTENDANCE_ESCALATED",
        "AttendanceLog",
        attendance_id,
        json!({"escalationId": eid, "studentId": student_id}),
    ).await?;
    tx.commit().await?;
    Ok(sqlx::query(
        "SELECT escalation_case_id AS id,\"sourceType\"::text,\"sourceId\",\"raisedById\",\"studentId\",summary,\"policyDetails\",status::text,\"rulingNote\",\"ruledById\",\"ruledAt\"::timestamptz,\"createdAt\"::timestamptz FROM \"EscalationCase\" WHERE escalation_case_id=$1",
    )
    .bind(&eid)
    .fetch_one(db)
    .await?)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;
    use std::path::PathBuf;

    pub(crate) async fn test_pool(max_connections: u32) -> PgPool {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker_dev@127.0.0.1:5444/techtracker".into()
        });
        PgPoolOptions::new()
            .max_connections(max_connections)
            .connect(&db_url)
            .await
            .expect("local Postgres must be reachable for duty tests")
    }

    pub(crate) async fn test_actor(
        db: PgPool,
        user_id: &str,
        role: &str,
    ) -> (
        axum::extract::State<crate::state::AppState>,
        crate::middleware::AuthUser,
    ) {
        use crate::auth::{sign_session_jwt, SessionPayload};
        use crate::{config::Config, middleware::AuthUser, state::AppState};
        use axum::{extract::FromRequestParts, http::Request};

        let state = AppState::new(
            Config {
                database_url: String::new(),
                jwt_secret: "test-session-secret".into(),
                app_url: String::new(),
                env: "test".into(),
                mail: None,
                storage_root: std::env::temp_dir(),
            },
            db,
        );
        let token = sign_session_jwt(
            &state.config,
            &SessionPayload {
                sub: user_id.into(),
                email: String::new(),
                full_name: String::new(),
                role: role.into(),
                batch_id: None,
                token_version: 0,
            },
        )
        .unwrap();
        let (mut parts, ()) = Request::builder()
            .header("authorization", format!("Bearer {token}"))
            .body(())
            .unwrap()
            .into_parts();
        let auth = AuthUser::from_request_parts(&mut parts, &state)
            .await
            .unwrap();
        (axum::extract::State(state), auth)
    }

    struct TempDirGuard(PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn temp_storage(label: &str) -> (EvidenceStorage, TempDirGuard) {
        let dir = std::env::temp_dir().join(format!("tt-duty-{label}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (EvidenceStorage::new(dir.clone()), TempDirGuard(dir))
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn time_in_and_time_out_transitions_work_at_duty_seam() {
        let pool = test_pool(2).await;
        let (storage, _dir) = temp_storage("punch");
        let tag = Uuid::new_v4().to_string();
        let coord = format!("duty-coord-{tag}");
        let stu = format!("duty-stu-{tag}");
        let batch = format!("duty-batch-{tag}");
        let sched = format!("duty-sched-{tag}");

        sqlx::query("INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"updatedAt\") VALUES ($1,$2,'hash',$1,'ADMIN','ACTIVE',NOW())")
            .bind(&coord).bind(format!("{coord}@test.local")).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",technical_staff_id,\"updatedAt\") VALUES ($1,$2,'A','2026-2027',$3,NOW())")
            .bind(&batch).bind(format!("Batch-{tag}")).bind(&coord).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"batchId\",\"updatedAt\") VALUES ($1,$2,'hash',$1,'STUDENT','ACTIVE',$3,NOW())")
            .bind(&stu).bind(format!("{stu}@test.local")).bind(&batch).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"Schedule\" (schedule_id,\"batchId\",label,\"startTime\",\"endTime\",\"graceMinutes\",\"isActive\") VALUES ($1,$2,'AM','08:00','12:00',15,true)")
            .bind(&sched).bind(&batch).execute(&pool).await.unwrap();

        let today = Utc::now()
            .with_timezone(&manila_tz())
            .date_naive()
            .format("%Y-%m-%d")
            .to_string();
        let in_bytes = b"png-in-bytes";
        let out_bytes = b"png-out-bytes";
        let in_hash = photo_sha256(in_bytes);
        let out_hash = photo_sha256(out_bytes);

        let in_res = time_in(
            &pool,
            &storage,
            TimeInInput {
                student_id: &stu,
                batch_id: &batch,
                schedule_id: &sched,
                shift_date: &today,
                photo_bytes: in_bytes,
                photo_ext: ".png",
                photo_hash: &in_hash,
            },
        )
        .await
        .expect("time_in should succeed");

        let out_res = time_out(
            &pool,
            &storage,
            TimeOutInput {
                student_id: &stu,
                attendance_id: &in_res.id,
                photo_bytes: out_bytes,
                photo_ext: ".png",
                photo_hash: &out_hash,
            },
        )
        .await
        .expect("time_out should succeed");
        assert_eq!(out_res.id, in_res.id);

        // Cleanup
        let _ = sqlx::query("DELETE FROM \"AuditLog\" WHERE \"entityId\"=$1")
            .bind(&in_res.id)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"AttendanceLog\" WHERE \"studentId\"=$1")
            .bind(&stu)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"Schedule\" WHERE schedule_id=$1")
            .bind(&sched)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"User\" WHERE user_id=$1")
            .bind(&stu)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"Batch\" WHERE batch_id=$1")
            .bind(&batch)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"User\" WHERE user_id=$1")
            .bind(&coord)
            .execute(&pool)
            .await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn review_approve_clean_correct_escalate_and_pre_ojt_work_at_duty_seam() {
        let pool = test_pool(2).await;
        let tag = Uuid::new_v4().to_string();
        let coord1 = format!("duty-c1-{tag}");
        let coord2 = format!("duty-c2-{tag}");
        let stu1 = format!("duty-s1-{tag}");
        let stu2 = format!("duty-s2-{tag}");
        let batch1 = format!("duty-b1-{tag}");
        let batch2 = format!("duty-b2-{tag}");
        let att_review = format!("duty-ar-{tag}");
        let att_clean1 = format!("duty-ac1-{tag}");
        let att_clean2 = format!("duty-ac2-{tag}");
        let att_esc = format!("duty-ae-{tag}");
        let task_id = format!("duty-t-{tag}");
        let assign_id = format!("duty-ta-{tag}");

        for (id, role) in [(&coord1, "ADMIN"), (&coord2, "ADMIN")] {
            sqlx::query("INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"updatedAt\") VALUES ($1,$2,'hash',$1,$3::\"Role\",'ACTIVE',NOW())")
                .bind(id).bind(format!("{id}@test.local")).bind(role).execute(&pool).await.unwrap();
        }
        sqlx::query("INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",technical_staff_id,\"updatedAt\") VALUES ($1,$2,'A','2026-2027',$3,NOW())")
            .bind(&batch1).bind(format!("B1-{tag}")).bind(&coord1).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",technical_staff_id,\"updatedAt\") VALUES ($1,$2,'B','2026-2027',$3,NOW())")
            .bind(&batch2).bind(format!("B2-{tag}")).bind(&coord2).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"batchId\",\"requiredHours\",\"updatedAt\") VALUES ($1,$2,'hash',$1,'STUDENT','ACTIVE',$3,4.0,NOW())")
            .bind(&stu1).bind(format!("{stu1}@test.local")).bind(&batch1).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"batchId\",\"requiredHours\",\"updatedAt\") VALUES ($1,$2,'hash',$1,'STUDENT','ACTIVE',$3,4.0,NOW())")
            .bind(&stu2).bind(format!("{stu2}@test.local")).bind(&batch2).execute(&pool).await.unwrap();

        let t_in = DateTime::parse_from_rfc3339("2026-11-26T00:00:00Z")
            .unwrap()
            .with_timezone(&Utc);
        let t_out = t_in + chrono::Duration::minutes(250); // 4.17h recorded

        for (id, stu, batch, irregular, days_before) in [
            (&att_review, &stu1, &batch1, false, 0),
            (&att_clean1, &stu1, &batch1, false, 1),
            (&att_clean2, &stu2, &batch2, false, 0),
            (&att_esc, &stu1, &batch1, true, 2),
        ] {
            let offset = chrono::Duration::days(days_before);
            let shift_in = t_in - offset;
            let shift_out = t_out - offset;
            sqlx::query("INSERT INTO \"AttendanceLog\" (attendance_log_id,\"studentId\",\"batchId\",\"shiftDate\",\"timeIn\",\"timeOut\",\"photoInKey\",\"isIrregular\",status,\"recordedMinutes\",\"creditedMinutes\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,'attendance/in.png',$7,'PENDING',250,0,NOW(),NOW())")
                .bind(id).bind(stu).bind(batch).bind(shift_in.date_naive().and_hms_opt(0, 0, 0).unwrap()).bind(shift_in).bind(shift_out).bind(irregular).execute(&pool).await.unwrap();
        }

        let scope1 = ActorScope {
            user_id: &coord1,
            role: crate::scope::Role::Admin,
        };

        // review approves att_review with policy rounding
        let reviewed = review(&pool, &scope1, &att_review, "APPROVED", "ok")
            .await
            .expect("review should succeed");
        assert_eq!(reviewed.try_get::<String, _>("status").unwrap(), "APPROVED");
        let credited: i32 = reviewed.try_get("creditedMinutes").unwrap();
        assert!(credited > 0);

        // approve_clean only approves att_clean1 (coord1 scope), leaving att_clean2 pending
        let approved_count = approve_clean(&pool, &scope1)
            .await
            .expect("approve_clean should succeed");
        assert_eq!(approved_count, 1);
        let clean2_status: String = sqlx::query_scalar(
            "SELECT status::text FROM \"AttendanceLog\" WHERE attendance_log_id=$1",
        )
        .bind(&att_clean2)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(clean2_status, "PENDING");

        // correct updates timeIn/timeOut and recalculates creditedMinutes
        let corrected = correct(
            &pool,
            &scope1,
            &att_review,
            t_in,
            Some(t_in + chrono::Duration::hours(5)),
            "Fixed Duty Shift",
        )
        .await
        .expect("correct should succeed");
        assert_eq!(corrected.try_get::<i32, _>("recordedMinutes").unwrap(), 300);

        // escalate moves att_esc to ESCALATED and creates EscalationCase
        let esc = escalate(&pool, &scope1, &att_esc, "Irregular", "Policy check")
            .await
            .expect("escalate should succeed");
        assert_eq!(esc.try_get::<String, _>("status").unwrap(), "OPEN");

        // Pre-OJT completion: stu1 has >= 4.0h and no tasks -> completed; with pending task -> false
        assert!(is_pre_ojt_completed(&pool, &stu1, 4.0).await.unwrap());
        sqlx::query("INSERT INTO \"Task\" (task_id,title,instructions,origin,deadline,\"batchId\",\"createdById\",\"updatedAt\") VALUES ($1,'T','I','ASSIGNED',NOW(),$2,$3,NOW())")
            .bind(&task_id).bind(&batch1).bind(&coord1).execute(&pool).await.unwrap();
        sqlx::query("INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",\"updatedAt\") VALUES ($1,$2,$3,NOW())")
            .bind(&assign_id).bind(&task_id).bind(&stu1).execute(&pool).await.unwrap();
        assert!(!is_pre_ojt_completed(&pool, &stu1, 4.0).await.unwrap());
        let map = pre_ojt_completed_map(&pool, &[stu1.clone(), stu2.clone()])
            .await
            .unwrap();
        assert_eq!(map.get(&stu1), Some(&false));
        assert_eq!(map.get(&stu2), Some(&false));

        // Cleanup
        let _ = sqlx::query("DELETE FROM \"EscalationCase\" WHERE \"sourceId\"=$1")
            .bind(&att_esc)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"TaskAssignment\" WHERE task_assignment_id=$1")
            .bind(&assign_id)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"Task\" WHERE task_id=$1")
            .bind(&task_id)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"AuditLog\" WHERE \"actorId\"=$1")
            .bind(&coord1)
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"AttendanceLog\" WHERE \"studentId\"=ANY($1)")
            .bind([&stu1, &stu2])
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"User\" WHERE user_id=ANY($1)")
            .bind([&stu1, &stu2])
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"Batch\" WHERE batch_id=ANY($1)")
            .bind([&batch1, &batch2])
            .execute(&pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"User\" WHERE user_id=ANY($1)")
            .bind([&coord1, &coord2])
            .execute(&pool)
            .await;
    }

    #[test]
    fn credit_rounding_rules_apply_at_duty_seam() {
        assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 71), 60);
        assert_eq!(apply_credit_rounding("ROUND_UP_15", 71), 75);
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 68), 75);
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 67), 60);
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 20), 20);
        // Sub-minute (0 recorded minutes) always credits 0, even under ROUND_UP_15.
        assert_eq!(apply_credit_rounding("ROUND_UP_15", 0), 0);
        // Three 20-minute shifts equal exactly 60 minutes (no cent-hour 0.99 drift).
        let three_twenty_min: i64 = (0..3)
            .map(|_| apply_credit_rounding("EXACT_MINUTES", 20) as i64)
            .sum();
        assert_eq!(three_twenty_min, 60);
        assert_eq!(three_twenty_min * 100, required_hours_to_minutes(100.0));
    }

    #[test]
    fn approve_clean_select_query_bounds_chunk_with_limit_and_scope() {
        assert_eq!(APPROVE_CLEAN_CHUNK_SIZE, 500);

        let admin_scope = ActorScope {
            user_id: "coord-1",
            role: crate::scope::Role::Admin,
        };
        let admin_qb = build_approve_clean_select_query(&admin_scope, APPROVE_CLEAN_CHUNK_SIZE);
        let admin_sql = admin_qb.sql();
        assert!(admin_sql.contains("b.technical_staff_id = "));
        assert!(admin_sql.contains(" ORDER BY a.attendance_log_id LIMIT "));
        assert!(admin_sql.ends_with(" FOR UPDATE OF a"));

        let super_scope = ActorScope {
            user_id: "super-1",
            role: crate::scope::Role::SuperAdmin,
        };
        let super_qb = build_approve_clean_select_query(&super_scope, 0);
        let super_sql = super_qb.sql();
        assert!(!super_sql.contains("technical_staff_id"));
        assert!(super_sql.contains(" ORDER BY a.attendance_log_id LIMIT "));
        assert!(super_sql.ends_with(" FOR UPDATE OF a"));
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn policy_read_failure_blocks_credit_writes_until_recovery() {
        use axum::http::StatusCode;
        use axum::response::IntoResponse;

        let db = test_pool(1).await;
        let tag = Uuid::new_v4().to_string();
        let staff = format!("rounding-staff-{tag}");
        let student = format!("rounding-student-{tag}");
        let batch = format!("rounding-batch-{tag}");
        let ids = ["review", "selected", "clean", "correct"].map(|name| format!("{tag}-{name}"));
        let scope = ActorScope {
            user_id: &staff,
            role: crate::scope::Role::Admin,
        };
        sqlx::query(
            r#"INSERT INTO "User" (user_id,email,"passwordHash","fullName",role,status,"updatedAt")
               VALUES ($1,$1 || '@test.local','hash','Staff','ADMIN','ACTIVE',NOW()),
                      ($2,$2 || '@test.local','hash','Student','STUDENT','ACTIVE',NOW())"#,
        )
        .bind(&staff)
        .bind(&student)
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO "Batch" (batch_id,name,section,"academicYear",technical_staff_id,"updatedAt")
               VALUES ($1,$1,'A','2026-2027',$2,NOW())"#,
        )
        .bind(&batch)
        .bind(&staff)
        .execute(&db)
        .await
        .unwrap();

        let first_in: DateTime<Utc> = "2026-01-10T00:00:00Z".parse().unwrap();
        for (index, id) in ids.iter().enumerate() {
            let time_in = first_in + chrono::Duration::days(index as i64);
            let time_out = time_in + chrono::Duration::minutes(17);
            let (status, credited) = if index == 3 {
                ("APPROVED", 9)
            } else {
                ("PENDING", 0)
            };
            sqlx::query(
                r#"INSERT INTO "AttendanceLog"
                       (attendance_log_id,"studentId","batchId","shiftDate","timeIn","timeOut","photoInKey",
                        status,"recordedMinutes","creditedMinutes","updatedAt")
                   VALUES ($1,$2,$3,$4,$5,$6,'fixture.png',$7::"AttendanceStatus",17,$8,NOW())"#,
            )
            .bind(id)
            .bind(&student)
            .bind(&batch)
            .bind(time_in.date_naive().and_hms_opt(0, 0, 0).unwrap())
            .bind(time_in)
            .bind(time_out)
            .bind(status)
            .bind(credited)
            .execute(&db)
            .await
            .unwrap();
        }

        // Only this test's connection sees the unreadable policy.
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "SystemConfig" (LIKE public."SystemConfig" INCLUDING ALL);
               ALTER TABLE "SystemConfig" ALTER COLUMN "creditRoundingRule" DROP NOT NULL;
               INSERT INTO "SystemConfig" (system_config_id,"creditRoundingRule","updatedAt")
               VALUES ('singleton',NULL,NOW());"#,
        )
        .execute(&db)
        .await
        .unwrap();

        let snapshot = r#"SELECT to_jsonb(a) FROM "AttendanceLog" a
                          WHERE attendance_log_id = ANY($1) ORDER BY attendance_log_id"#;
        let before: Vec<serde_json::Value> = sqlx::query_scalar(snapshot)
            .bind(&ids[..])
            .fetch_all(&db)
            .await
            .unwrap();
        let corrected_in = first_in + chrono::Duration::days(3);
        let corrected_out = Some(corrected_in + chrono::Duration::minutes(19));
        let results = [
            (
                "review",
                review(&db, &scope, &ids[0], "APPROVED", "").await.map(drop),
            ),
            (
                "approve-selected",
                approve_selected(&db, &scope, &ids[1..2], None)
                    .await
                    .map(drop),
            ),
            ("approve-clean", approve_clean(&db, &scope).await.map(drop)),
            (
                "correct",
                correct(
                    &db,
                    &scope,
                    &ids[3],
                    corrected_in,
                    corrected_out,
                    "Verified times",
                )
                .await
                .map(drop),
            ),
        ];
        let after: Vec<serde_json::Value> = sqlx::query_scalar(snapshot)
            .bind(&ids[..])
            .fetch_all(&db)
            .await
            .unwrap();
        assert!(
            before == after,
            "Duty Shifts changed with an unreadable policy: {results:?}"
        );
        for (operation, result) in results {
            let response = result.expect_err(operation).into_response();
            assert_eq!(
                response.status(),
                StatusCode::SERVICE_UNAVAILABLE,
                "{operation}"
            );
            let body = axum::body::to_bytes(response.into_body(), 1024)
                .await
                .unwrap();
            let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert!(
                body["error"].as_str().unwrap().contains("retry"),
                "{operation}"
            );
        }

        sqlx::query(r#"UPDATE "SystemConfig" SET "creditRoundingRule" = 'ROUND_DOWN_15'"#)
            .execute(&db)
            .await
            .unwrap();
        let reviewed = review(&db, &scope, &ids[0], "APPROVED", "").await.unwrap();
        assert_eq!(reviewed.get::<i32, _>("creditedMinutes"), 15);
        assert!(matches!(
            approve_selected(&db, &scope, &ids[1..2], None)
                .await
                .unwrap(),
            ApproveSelectedOutcome::Approved {
                approved_count: 1,
                ..
            }
        ));
        assert_eq!(approve_clean(&db, &scope).await.unwrap(), 1);
        let corrected = correct(
            &db,
            &scope,
            &ids[3],
            corrected_in,
            corrected_out,
            "Verified times",
        )
        .await
        .unwrap();
        assert_eq!(corrected.get::<i32, _>("creditedMinutes"), 15);
        for id in &ids[1..3] {
            assert_eq!(
                attendance_row(&db, id)
                    .await
                    .unwrap()
                    .get::<i32, _>("creditedMinutes"),
                15
            );
        }

        sqlx::query(r#"UPDATE "SystemConfig" SET "creditRoundingRule" = 'EXACT_MINUTES'"#)
            .execute(&db)
            .await
            .unwrap();
        let exact = correct(
            &db,
            &scope,
            &ids[3],
            corrected_in,
            corrected_out,
            "Verified times",
        )
        .await
        .unwrap();
        assert_eq!(exact.get::<i32, _>("creditedMinutes"), 19);
    }

    #[tokio::test]
    async fn approve_clean_chunk_loop_sums_counts_and_stops_on_short_or_empty_chunk() {
        // 0 rows: single call, returns 0
        let mut calls = Vec::new();
        let total = run_approve_clean_chunks(500, |limit| {
            calls.push(limit);
            async { Ok((0, 0)) }
        })
        .await
        .unwrap();
        assert_eq!(total, 0);
        assert_eq!(calls, vec![500]);

        // Partial trailing chunk: stops without extra empty call
        let mut responses = std::collections::VecDeque::from([(3, 3), (2, 2)]);
        let mut seen_limits = Vec::new();
        let total = run_approve_clean_chunks(3, |limit| {
            seen_limits.push(limit);
            let next = responses.pop_front().unwrap();
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert_eq!(total, 5);
        assert_eq!(seen_limits, vec![3, 3]);
        assert!(responses.is_empty());

        // Exact multiple of chunk_size: runs trailing empty chunk and stops
        let mut exact_responses = std::collections::VecDeque::from([(2, 2), (2, 2), (0, 0)]);
        let mut exact_calls = 0usize;
        let total = run_approve_clean_chunks(2, |_| {
            exact_calls += 1;
            let next = exact_responses.pop_front().unwrap();
            async move { Ok(next) }
        })
        .await
        .unwrap();
        assert_eq!(total, 4);
        assert_eq!(exact_calls, 3);

        // Zero chunk_size is clamped to 1 and errors propagate immediately
        let mut err_calls = 0usize;
        let err = run_approve_clean_chunks(0, |limit| {
            err_calls += 1;
            assert_eq!(limit, 1);
            async move {
                if err_calls == 1 {
                    Ok((1, 1))
                } else {
                    Err(AppError::Internal("chunk failed".into()))
                }
            }
        })
        .await
        .unwrap_err();
        assert_eq!(err_calls, 2);
        assert!(matches!(err, AppError::Internal(_)));
    }
}
