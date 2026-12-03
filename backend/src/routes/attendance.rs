use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{read_field_capped, sniff_mime, MAX_UPLOAD_BYTES};
use axum::body::Body;
use axum::extract::multipart::Field;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{FixedOffset, NaiveDate, Timelike, Utc};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{QueryBuilder, Row};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

const DUPLICATE_PHOTO_MESSAGE: &str =
    "This photo was already used for an earlier punch. Take a fresh photo.";
const MAX_ACTION_FIELD_BYTES: usize = 16;
const MAX_ID_FIELD_BYTES: usize = 64;
const MAX_SHIFT_DATE_FIELD_BYTES: usize = 40;
const MAX_IGNORED_FIELD_BYTES: usize = 1024;

#[derive(Deserialize, Default)]
struct AttendanceQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    status: Option<String>,
    irregular: Option<String>,
}

#[derive(Deserialize, Default)]
struct AccredPdfQuery {
    #[serde(rename = "studentId")]
    student_id: Option<String>,
}

#[derive(Deserialize, Default)]
struct LiveDutyQuery {
    #[serde(rename = "scheduleLabel")]
    schedule_label: Option<String>,
    #[serde(rename = "idleOnly")]
    idle_only: Option<bool>,
    scope: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/attendance/current-duty", get(current_duty))
        .route("/api/attendance", get(list).post(create))
        .route("/api/attendance/:id/review", post(review))
        .route("/api/attendance/:id/correct", post(correct))
        .route("/api/attendance/:id/escalate", post(escalate))
        .route("/api/attendance/accreditation-pdf", get(accreditation_pdf))
        .route("/api/admin/attendance/approve-clean", post(approve_clean))
        .route("/api/admin/live-duty", get(live_duty))
}

async fn live_duty(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(query): Query<LiveDutyQuery>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }

    let now = Utc::now();
    let now_local = now.with_timezone(&manila_tz());
    let shift_day = now_local.date_naive();
    let now_minute = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let scope = query.scope.as_deref().unwrap_or("all");
    if !["today", "prior", "all"].contains(&scope) {
        return Err(AppError::BadRequest("Invalid live-duty scope".into()));
    }

    let mut expected_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT COUNT(*)::bigint FROM \"User\" u JOIN \"Batch\" b ON b.id=u.\"batchId\" WHERE u.role::text='STUDENT' AND u.status::text='ACTIVE'",
    );
    let mut open_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT a.id AS attendance_id,a.\"studentId\" AS student_id,a.\"shiftDate\"::date AS shift_date,a.\"timeIn\"::timestamptz AS time_in,a.\"isIrregular\" AS is_irregular,u.\"fullName\" AS student_name,u.\"studentIdNo\" AS student_id_no,b.id AS batch_id,b.name AS batch_name,b.section AS batch_section,s.id AS schedule_id,s.label AS schedule_name,s.\"startTime\" AS start_time,s.\"endTime\" AS end_time,s.\"graceMinutes\" AS grace_minutes,COALESCE(s.label,'Unscheduled') AS schedule_label FROM \"AttendanceLog\" a JOIN \"User\" u ON u.id=a.\"studentId\" JOIN \"Batch\" b ON b.id=a.\"batchId\" LEFT JOIN \"Schedule\" s ON s.id=a.\"scheduleId\" WHERE a.\"timeOut\" IS NULL AND a.status = 'PENDING'",
    );

    if auth.0.role == "ADMIN" {
        expected_query
            .push(" AND b.\"coordinatorId\"=")
            .push_bind(&auth.0.sub);
        open_query
            .push(" AND b.\"coordinatorId\"=")
            .push_bind(&auth.0.sub);
    } else {
        expected_query.push(" AND b.\"isActive\"=true");
        open_query.push(" AND b.\"isActive\"=true");
    }

    let expected_active_students: i64 = expected_query
        .build_query_scalar()
        .fetch_one(&state.db)
        .await?;
    let open_rows = open_query
        .push(" ORDER BY a.\"timeIn\" DESC")
        .build()
        .fetch_all(&state.db)
        .await?;
    let student_ids = open_rows
        .iter()
        .map(|row| row.try_get::<String, _>("student_id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let mut active_tasks = HashMap::<String, serde_json::Value>::new();
    if !student_ids.is_empty() {
        let task_rows = sqlx::query(
            "WITH task_candidates AS (\
               SELECT ta.\"studentId\" AS student_id,t.id,t.title,ta.status::text AS status,t.origin,t.\"targetLab\" AS target_lab,GREATEST(ta.\"updatedAt\",ta.\"createdAt\",t.\"createdAt\") AS activity_at \
               FROM \"TaskAssignment\" ta JOIN \"Task\" t ON t.id=ta.\"taskId\" \
               WHERE ta.\"studentId\"=ANY($1) AND ta.status::text='IN_PROGRESS' \
               UNION ALL \
               SELECT t.\"createdById\" AS student_id,t.id,t.title,ta.status::text AS status,t.origin,t.\"targetLab\" AS target_lab,GREATEST(ta.\"updatedAt\",t.\"createdAt\") AS activity_at \
               FROM \"Task\" t JOIN \"TaskAssignment\" ta ON ta.\"taskId\"=t.id AND ta.\"studentId\"=t.\"createdById\" \
               WHERE t.\"createdById\"=ANY($1) AND t.origin='UNASSIGNED' \
                 AND t.\"createdAt\"::timestamptz >= ($2::date::timestamp AT TIME ZONE 'Asia/Manila') \
                 AND t.\"createdAt\"::timestamptz < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Manila') \
             ), latest_tasks AS (\
               SELECT DISTINCT ON (student_id) student_id,id,title,status,origin,target_lab \
               FROM task_candidates ORDER BY student_id,activity_at DESC,id DESC \
             ) \
             SELECT student_id,id,title,status,origin,target_lab FROM latest_tasks",
        )
        .bind(&student_ids)
        .bind(shift_day.format("%Y-%m-%d").to_string())
        .fetch_all(&state.db)
        .await?;
        for row in task_rows {
            let student_id: String = row.try_get("student_id")?;
            active_tasks.insert(
                student_id,
                json!({
                    "id": row.try_get::<String, _>("id")?,
                    "title": row.try_get::<String, _>("title")?,
                    "status": row.try_get::<String, _>("status")?,
                    "origin": row.try_get::<String, _>("origin")?,
                    "targetLab": row.try_get::<Option<String>, _>("target_lab")?,
                }),
            );
        }
    }

    let mut by_schedule = BTreeMap::<String, i64>::new();
    let mut prior_day_open_count = 0_i64;
    let mut active_today_count = 0_i64;
    let mut idle_count = 0_i64;
    for row in &open_rows {
        let schedule_label: String = row.try_get("schedule_label")?;
        *by_schedule.entry(schedule_label).or_default() += 1;
        let shift_date: NaiveDate = row.try_get("shift_date")?;
        if shift_date < shift_day {
            prior_day_open_count += 1;
        } else if shift_date == shift_day {
            active_today_count += 1;
        }
        let student_id: &str = row.try_get("student_id")?;
        if !active_tasks.contains_key(student_id) {
            idle_count += 1;
        }
    }

    let mut items = Vec::new();
    for row in &open_rows {
        let student_id: String = row.try_get("student_id")?;
        let schedule_label: String = row.try_get("schedule_label")?;
        if query
            .schedule_label
            .as_deref()
            .is_some_and(|label| label != schedule_label)
        {
            continue;
        }
        if query.idle_only == Some(true) && active_tasks.contains_key(&student_id) {
            continue;
        }

        let shift_date: NaiveDate = row.try_get("shift_date")?;
        let is_prior_day = shift_date < shift_day;
        if !live_duty_scope_matches(scope, shift_date, shift_day) {
            continue;
        }
        let end_time: Option<String> = row.try_get("end_time")?;
        let grace_minutes: i32 = row.try_get::<Option<i32>, _>("grace_minutes")?.unwrap_or(0);
        let schedule = match row.try_get::<Option<String>, _>("schedule_id")? {
            Some(id) => json!({
                "id": id,
                "label": row.try_get::<Option<String>, _>("schedule_name")?,
                "startTime": row.try_get::<Option<String>, _>("start_time")?,
                "endTime": end_time,
                "graceMinutes": grace_minutes,
            }),
            None => serde_json::Value::Null,
        };
        let time_in: chrono::DateTime<Utc> = row.try_get("time_in")?;
        items.push(json!({
            "attendanceId": row.try_get::<String, _>("attendance_id")?,
            "student": {
                "id": student_id,
                "fullName": row.try_get::<String, _>("student_name")?,
                "studentIdNo": row.try_get::<Option<String>, _>("student_id_no")?,
            },
            "batch": {
                "id": row.try_get::<String, _>("batch_id")?,
                "name": row.try_get::<String, _>("batch_name")?,
                "section": row.try_get::<String, _>("batch_section")?,
            },
            "schedule": schedule,
            "shiftDate": shift_date.format("%Y-%m-%d").to_string(),
            "timeIn": time_in.to_rfc3339(),
            "isIrregular": row.try_get::<bool, _>("is_irregular")?,
            "isPriorDay": is_prior_day,
            "isOverdueTimeOut": is_overdue_time_out(is_prior_day, now_minute, end_time.as_deref(), grace_minutes),
            "activeTask": active_tasks.get(&student_id),
        }));
    }

    Ok(Json(json!({
        "serverTime": now.to_rfc3339(),
        "shiftDate": shift_day.format("%Y-%m-%d").to_string(),
        "summary": {
            "onDutyTotal": open_rows.len(),
            "expectedActiveStudents": expected_active_students,
            "priorDayOpenCount": prior_day_open_count,
            "activeTodayCount": active_today_count,
            "idleCount": idle_count,
            "bySchedule": by_schedule.into_iter().map(|(label, count)| json!({"label": label, "count": count})).collect::<Vec<_>>(),
        },
        "items": items,
    })))
}

fn live_duty_scope_matches(scope: &str, shift_date: NaiveDate, shift_day: NaiveDate) -> bool {
    match scope {
        "today" => shift_date == shift_day,
        "prior" => shift_date < shift_day,
        "all" => true,
        _ => false,
    }
}

async fn current_duty(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }

    Ok(Json(
        current_duty_payload(&state, &auth.0.sub, auth.0.batch_id.as_deref()).await?,
    ))
}

async fn current_duty_payload(
    state: &AppState,
    student_id: &str,
    batch_id: Option<&str>,
) -> Result<serde_json::Value> {
    let now = Utc::now();
    let now_local = now.with_timezone(&manila_tz());
    let shift_day = now_local.date_naive();
    let batch_id = batch_id.map(str::to_owned);
    let schedules_query = async {
        match batch_id.as_deref() {
        Some(batch_id) => {
            sqlx::query("SELECT id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\" FROM \"Schedule\" WHERE \"batchId\"=$1 AND \"isActive\"=true ORDER BY label ASC")
                .bind(batch_id)
                .fetch_all(&state.db)
                .await
        }
        None => Ok(Vec::<sqlx::postgres::PgRow>::new()),
        }
    };
    let open_session_query = sqlx::query(
        "SELECT a.id,a.\"scheduleId\",a.\"shiftDate\"::timestamptz,a.\"timeIn\"::timestamptz,s.\"startTime\",s.\"endTime\",s.\"graceMinutes\" FROM \"AttendanceLog\" a LEFT JOIN \"Schedule\" s ON s.id=a.\"scheduleId\" WHERE a.\"studentId\"=$1 AND a.\"timeOut\" IS NULL AND a.status = 'PENDING' ORDER BY a.\"timeIn\" DESC LIMIT 1",
    )
    .bind(student_id)
    .fetch_optional(&state.db);
    let completed_schedules_query = sqlx::query_scalar(
        "SELECT DISTINCT \"scheduleId\" FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"shiftDate\"=$2 AND (\"timeOut\" IS NOT NULL OR status = 'APPROVED') AND status != 'REJECTED' AND \"scheduleId\" IS NOT NULL",
    )
    .bind(student_id)
    .bind(shift_day.and_hms_opt(0, 0, 0).unwrap())
    .fetch_all(&state.db);
    let progress_query = sqlx::query(
        "SELECT COALESCE(SUM(\"creditedHours\") FILTER (WHERE status::text='APPROVED'),0) AS \"creditedHours\", \
         COALESCE(SUM(\"recordedHours\") FILTER (WHERE status::text IN ('PENDING','ESCALATED')),0) AS \"pendingHours\", \
         NOT EXISTS (SELECT 1 FROM \"TaskAssignment\" WHERE \"studentId\"=$1 AND status::text<>'ACCEPTED') AS \"allTasksAccepted\" \
         FROM \"AttendanceLog\" WHERE \"studentId\"=$1",
    )
    .bind(student_id)
    .fetch_one(&state.db);
    let (schedules, open_row, completed_schedule_ids, progress) = tokio::try_join!(
        schedules_query,
        open_session_query,
        completed_schedules_query,
        progress_query,
    )?;

    let open_session = open_row.as_ref().map(|row| {
        json!({
            "id": row.try_get::<String,_>("id").unwrap_or_default(),
            "scheduleId": row.try_get::<Option<String>,_>("scheduleId").unwrap_or(None),
            "timeIn": row.try_get::<chrono::DateTime<Utc>,_>("timeIn").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "shiftDate": row.try_get::<chrono::DateTime<Utc>,_>("shiftDate").map(|d| d.with_timezone(&manila_tz()).date_naive().format("%Y-%m-%d").to_string()).unwrap_or_default(),
        })
    });
    let has_incomplete_schedule = schedules.iter().any(|row| {
        let sid = row.try_get::<String, _>("id").unwrap_or_default();
        !completed_schedule_ids.contains(&sid)
    });
    let can_time_in = open_row.is_none() && batch_id.is_some() && has_incomplete_schedule;
    let can_time_out = open_row.is_some();
    let current_minute = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let warning = if let Some(row) = open_row.as_ref() {
        let prior_shift = row
            .try_get::<chrono::DateTime<Utc>, _>("shiftDate")
            .ok()
            .is_some_and(|date| date.with_timezone(&manila_tz()).date_naive() < shift_day);
        let start_time = row.try_get::<Option<String>, _>("startTime").ok().flatten();
        let end_time = row.try_get::<Option<String>, _>("endTime").ok().flatten();
        let grace = row
            .try_get::<Option<i32>, _>("graceMinutes")
            .ok()
            .flatten()
            .unwrap_or(0);
        if prior_shift {
            Some("An open shift is from an earlier Mandaue date. Complete Time-Out and ask your coordinator to review its hours.".to_string())
        } else if let (Some(start), Some(end)) = (start_time, end_time) {
            (!schedule_window_contains(current_minute, &start, &end, grace)).then(|| {
                "Time-Out is outside the schedule window; hours may be capped.".to_string()
            })
        } else {
            Some("The open shift has no matching schedule; ask your coordinator to review its hours.".to_string())
        }
    } else if batch_id.is_none() {
        Some("A batch assignment is required before Time-In.".to_string())
    } else if schedules.is_empty() {
        Some("No active schedule is available for your batch.".to_string())
    } else if !has_incomplete_schedule {
        Some("Today's scheduled shift is already completed.".to_string())
    } else if !schedules.iter().any(|row| {
        let start = row.try_get::<String, _>("startTime").unwrap_or_default();
        let end = row.try_get::<String, _>("endTime").unwrap_or_default();
        let grace = row.try_get::<i32, _>("graceMinutes").unwrap_or(0);
        schedule_window_contains(current_minute, &start, &end, grace)
    }) {
        Some("Time-In is outside the schedule window and will be marked irregular.".to_string())
    } else {
        None
    };
    let schedules_json: Vec<serde_json::Value> = schedules
        .into_iter()
        .map(|row| {
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "label": row.try_get::<String,_>("label").unwrap_or_default(),
                "startTime": row.try_get::<String,_>("startTime").unwrap_or_default(),
                "endTime": row.try_get::<String,_>("endTime").unwrap_or_default(),
                "graceMinutes": row.try_get::<i32,_>("graceMinutes").unwrap_or(0),
                "batchId": row.try_get::<String,_>("batchId").unwrap_or_default(),
            })
        })
        .collect();

    Ok(json!({
        "serverTime": now.to_rfc3339(),
        "shiftDate": shift_day.format("%Y-%m-%d").to_string(),
        "openSession": open_session,
        "schedules": schedules_json,
        "completedScheduleIds": completed_schedule_ids,
        "creditedHours": progress.try_get::<f64,_>("creditedHours").unwrap_or(0.0),
        "pendingHours": progress.try_get::<f64,_>("pendingHours").unwrap_or(0.0),
        "allTasksAccepted": progress.try_get::<bool,_>("allTasksAccepted").unwrap_or(false),
        "canTimeIn": can_time_in,
        "canTimeOut": can_time_out,
        "warning": warning,
    }))
}

/// Philippines has no DST; a fixed UTC+8 offset is sufficient for local punch times.
fn manila_tz() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).expect("UTC+8 is a valid fixed offset")
}

fn schedule_minutes(value: &str) -> i32 {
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

fn is_overdue_time_out(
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

/// Pre-OJT completion is derived live: approved credited hours and no unaccepted tasks.
pub(crate) async fn is_pre_ojt_completed(
    db: &sqlx::PgPool,
    student_id: &str,
    required_hours: f64,
) -> Result<bool> {
    let row = sqlx::query(
        "SELECT COALESCE(SUM(\"creditedHours\") FILTER (WHERE status::text='APPROVED'),0) AS hours, \
         EXISTS (SELECT 1 FROM \"TaskAssignment\" WHERE \"studentId\"=$1 AND status::text<>'ACCEPTED') AS pending \
         FROM \"AttendanceLog\" WHERE \"studentId\"=$1",
    )
    .bind(student_id)
    .fetch_one(db)
    .await?;
    let hours: f64 = row.try_get("hours")?;
    let pending: bool = row.try_get("pending")?;
    Ok(hours >= required_hours && !pending)
}

/// One query for a whole page of students, instead of one query per row.
pub(crate) async fn pre_ojt_completed_map(
    db: &sqlx::PgPool,
    student_ids: &[String],
) -> Result<std::collections::HashMap<String, bool>> {
    let mut result = std::collections::HashMap::new();
    if student_ids.is_empty() {
        return Ok(result);
    }
    let rows = sqlx::query(
        "SELECT u.id, u.\"requiredHours\" AS required, \
         COALESCE(SUM(a.\"creditedHours\") FILTER (WHERE a.status::text='APPROVED'),0) AS hours, \
         EXISTS (SELECT 1 FROM \"TaskAssignment\" ta WHERE ta.\"studentId\"=u.id AND ta.status::text<>'ACCEPTED') AS pending \
         FROM \"User\" u LEFT JOIN \"AttendanceLog\" a ON a.\"studentId\"=u.id \
         WHERE u.id = ANY($1) GROUP BY u.id",
    )
    .bind(student_ids)
    .fetch_all(db)
    .await?;
    for row in rows {
        let id: String = row.try_get("id")?;
        let required: f64 = row.try_get("required").unwrap_or(100.0);
        let hours: f64 = row.try_get("hours").unwrap_or(0.0);
        let pending: bool = row.try_get("pending").unwrap_or(false);
        result.insert(id, hours >= required && !pending);
    }
    Ok(result)
}

async fn attendance_row(state: &AppState, id: &str) -> Result<sqlx::postgres::PgRow> {
    Ok(sqlx::query("SELECT id,\"studentId\",\"batchId\",\"scheduleId\",\"shiftDate\"::timestamptz,\"timeIn\"::timestamptz,\"timeOut\"::timestamptz,\"photoInKey\",\"photoOutKey\",\"isIrregular\",\"irregularReason\",status::text,\"recordedHours\",\"creditedHours\",\"reviewerId\",\"reviewerRemarks\",\"reviewedAt\"::timestamptz,\"correctedById\",\"correctionReason\",\"correctedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"AttendanceLog\" WHERE id=$1")
        .bind(id).fetch_one(&state.db).await?)
}

pub(super) fn photo_sha256(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub(super) fn auto_approval_eligible(
    enabled: bool,
    is_irregular: bool,
    photo_in_key: &str,
    recorded_hours: f64,
) -> bool {
    enabled && !is_irregular && !photo_in_key.trim().is_empty() && recorded_hours > 0.0
}

pub(super) fn duplicate_photo_error() -> AppError {
    AppError::BadRequest(DUPLICATE_PHOTO_MESSAGE.into())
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

async fn read_text_field_capped(field: &mut Field<'_>, max_bytes: usize) -> Result<String> {
    let bytes = read_field_capped(field, max_bytes)
        .await
        .map_err(|message| {
            if message == "File exceeds maximum allowed size of 5 MB." {
                AppError::BadRequest("Multipart text field is too long.".into())
            } else {
                AppError::BadRequest(message.into())
            }
        })?;
    String::from_utf8(bytes)
        .map_err(|_| AppError::BadRequest("Multipart text fields must be valid UTF-8.".into()))
}

async fn discard_field_capped(field: &mut Field<'_>, max_bytes: usize) -> Result<()> {
    read_field_capped(field, max_bytes)
        .await
        .map(|_| ())
        .map_err(|_| AppError::BadRequest("Multipart field is empty or too large.".into()))
}

fn attendance_json(row: &sqlx::postgres::PgRow) -> serde_json::Value {
    json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "studentId": row.try_get::<String,_>("studentId").unwrap_or_default(),
        "batchId": row.try_get::<String,_>("batchId").unwrap_or_default(),
        "scheduleId": row.try_get::<Option<String>,_>("scheduleId").unwrap_or(None),
        "shiftDate": row.try_get::<chrono::DateTime<Utc>,_>("shiftDate").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "timeIn": row.try_get::<chrono::DateTime<Utc>,_>("timeIn").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "timeOut": row.try_get::<Option<chrono::DateTime<Utc>>,_>("timeOut").ok().flatten().map(|d| d.to_rfc3339()),
        "photoInKey": row.try_get::<String,_>("photoInKey").unwrap_or_default(),
        "photoOutKey": row.try_get::<Option<String>,_>("photoOutKey").unwrap_or(None),
        "isIrregular": row.try_get::<bool,_>("isIrregular").unwrap_or(false),
        "irregularReason": row.try_get::<Option<String>,_>("irregularReason").unwrap_or(None),
        "status": row.try_get::<String,_>("status").unwrap_or_default(),
        "recordedHours": row.try_get::<f64,_>("recordedHours").unwrap_or(0.0),
        "creditedHours": row.try_get::<f64,_>("creditedHours").unwrap_or(0.0),
        "reviewerId": row.try_get::<Option<String>,_>("reviewerId").unwrap_or(None),
        "reviewerRemarks": row.try_get::<Option<String>,_>("reviewerRemarks").unwrap_or(None),
        "reviewedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("reviewedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "correctedById": row.try_get::<Option<String>,_>("correctedById").unwrap_or(None),
        "correctionReason": row.try_get::<Option<String>,_>("correctionReason").unwrap_or(None),
        "correctedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("correctedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    })
}

pub(super) fn schedule_window_contains(
    punch_minute: i32,
    start_time: &str,
    end_time: &str,
    grace: i32,
) -> bool {
    let start_minute = schedule_minutes(start_time);
    let end_minute = schedule_minutes(end_time);
    (start_minute - grace..=end_minute + grace).contains(&punch_minute)
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AttendanceQuery>,
) -> Result<Json<serde_json::Value>> {
    // role check
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let (page, page_size, skip) = super::normalize_pagination(q.page, q.page_size);
    let search = q.search.clone().unwrap_or_default().trim().to_string();
    let status = q.status.clone();
    let irregular = q.irregular.clone();

    // schedules
    let schedules = if auth.0.role == "STUDENT" {
        if let Some(bid) = &auth.0.batch_id {
            sqlx::query("SELECT id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\" FROM \"Schedule\" WHERE \"isActive\"=true AND \"batchId\"=$1 ORDER BY label ASC")
                .bind(bid).fetch_all(&state.db).await?
        } else {
            Vec::new()
        }
    } else {
        sqlx::query("SELECT id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\" FROM \"Schedule\" WHERE \"isActive\"=true ORDER BY label ASC")
            .fetch_all(&state.db).await?
    };

    let schedules_json: Vec<serde_json::Value> = schedules
        .into_iter()
        .map(|r| {
            json!({
                "id": r.try_get::<String,_>("id").unwrap_or_default(),
                "label": r.try_get::<String,_>("label").unwrap_or_default(),
                "startTime": r.try_get::<String,_>("startTime").unwrap_or_default(),
                "endTime": r.try_get::<String,_>("endTime").unwrap_or_default(),
                "graceMinutes": r.try_get::<i32,_>("graceMinutes").unwrap_or(0),
                "batchId": r.try_get::<Option<String>,_>("batchId").unwrap_or(None),
            })
        })
        .collect();

    let mut count_query = QueryBuilder::new(
        "SELECT COUNT(*) as c FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.id JOIN \"User\" u ON a.\"studentId\"=u.id WHERE TRUE",
    );
    let mut data_query = QueryBuilder::new(
        "SELECT a.id, a.\"studentId\", a.\"batchId\", a.\"scheduleId\", a.\"shiftDate\"::timestamptz, a.\"timeIn\"::timestamptz, a.\"timeOut\"::timestamptz, a.\"photoInKey\", a.\"photoOutKey\", a.\"isIrregular\", a.\"irregularReason\", a.status::text, a.\"recordedHours\", a.\"creditedHours\", a.\"reviewerId\", a.\"reviewerRemarks\", a.\"reviewedAt\"::timestamptz, a.\"createdAt\"::timestamptz, u.\"fullName\" as student_name, u.\"studentIdNo\" as student_no FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.id JOIN \"User\" u ON a.\"studentId\"=u.id WHERE TRUE",
    );
    if auth.0.role == "STUDENT" {
        count_query
            .push(" AND a.\"studentId\" = ")
            .push_bind(&auth.0.sub);
        data_query
            .push(" AND a.\"studentId\" = ")
            .push_bind(&auth.0.sub);
    } else if auth.0.role == "ADMIN" {
        count_query
            .push(" AND b.\"coordinatorId\" = ")
            .push_bind(&auth.0.sub);
        data_query
            .push(" AND b.\"coordinatorId\" = ")
            .push_bind(&auth.0.sub);
    }
    if !search.is_empty() {
        let pattern = super::like_pattern(&search);
        count_query
            .push(" AND (u.\"fullName\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' OR u.\"studentIdNo\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!') ");
        data_query
            .push(" AND (u.\"fullName\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' OR u.\"studentIdNo\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!') ");
    }
    if let Some(s) = &status {
        count_query.push(" AND a.status::text = ").push_bind(s);
        data_query.push(" AND a.status::text = ").push_bind(s);
    }
    if irregular.as_deref() == Some("true") {
        count_query.push(" AND a.\"isIrregular\" = TRUE");
        data_query.push(" AND a.\"isIrregular\" = TRUE");
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let clean_pending_count: i64 = match auth.0.role.as_str() {
        "ADMIN" => sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.id=a.\"batchId\" WHERE b.\"coordinatorId\"=$1 AND a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false",
        )
        .bind(&auth.0.sub)
        .fetch_one(&state.db)
        .await?,
        "SUPERADMIN" => sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM \"AttendanceLog\" WHERE status='PENDING' AND \"timeOut\" IS NOT NULL AND \"isIrregular\"=false",
        )
        .fetch_one(&state.db)
        .await?,
        _ => 0,
    };
    let rows = data_query
        .push(" ORDER BY a.\"shiftDate\" DESC, a.\"createdAt\" DESC LIMIT ")
        .push_bind(page_size)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;

    // Historical records can reference schedules absent from the active list.
    let mut page_schedule_ids = Vec::new();
    for row in &rows {
        if let Some(id) = row.try_get::<Option<String>, _>("scheduleId")? {
            page_schedule_ids.push(id);
        }
    }
    let scheds = sqlx::query("SELECT id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\",\"isActive\",\"createdAt\"::timestamptz FROM \"Schedule\" WHERE id = ANY($1)")
        .bind(&page_schedule_ids)
        .fetch_all(&state.db)
        .await?;
    let mut sched_map = HashMap::new();
    for s in scheds {
        let id: String = s.try_get("id").unwrap_or_default();
        sched_map.insert(
            id.clone(),
            json!({
                "id": id,
                "label": s.try_get::<String,_>("label").unwrap_or_default(),
                "startTime": s.try_get::<String,_>("startTime").unwrap_or_default(),
                "endTime": s.try_get::<String,_>("endTime").unwrap_or_default(),
                "graceMinutes": s.try_get::<i32,_>("graceMinutes").unwrap_or(0),
                "batchId": s.try_get::<String,_>("batchId").unwrap_or_default(),
                "isActive": s.try_get::<bool,_>("isActive").unwrap_or(true),
                "createdAt": s.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            }),
        );
    }

    let items: Vec<serde_json::Value> = rows.into_iter().map(|r| {
        let sid: Option<String> = r.try_get("scheduleId").ok();
        let sched = sid.as_ref().and_then(|s| sched_map.get(s)).cloned();
        json!({
            "id": r.try_get::<String,_>("id").unwrap_or_default(),
            "studentId": r.try_get::<String,_>("studentId").unwrap_or_default(),
            "batchId": r.try_get::<String,_>("batchId").unwrap_or_default(),
            "scheduleId": sid,
            "schedule": sched,
            "shiftDate": r.try_get::<chrono::DateTime<Utc>,_>("shiftDate").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "timeIn": r.try_get::<chrono::DateTime<Utc>,_>("timeIn").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "timeOut": r.try_get::<Option<chrono::DateTime<Utc>>,_>("timeOut").ok().flatten().map(|d| d.to_rfc3339()),
            "photoInKey": r.try_get::<String,_>("photoInKey").unwrap_or_default(),
            "photoOutKey": r.try_get::<Option<String>,_>("photoOutKey").unwrap_or(None),
            "isIrregular": r.try_get::<bool,_>("isIrregular").unwrap_or(false),
            "irregularReason": r.try_get::<Option<String>,_>("irregularReason").unwrap_or(None),
            "status": r.try_get::<String,_>("status").unwrap_or_default(),
            "recordedHours": r.try_get::<f64,_>("recordedHours").unwrap_or(0.0),
            "creditedHours": r.try_get::<f64,_>("creditedHours").unwrap_or(0.0),
            "reviewerId": r.try_get::<Option<String>,_>("reviewerId").unwrap_or(None),
            "reviewerRemarks": r.try_get::<Option<String>,_>("reviewerRemarks").unwrap_or(None),
            "reviewedAt": r.try_get::<Option<chrono::DateTime<Utc>>,_>("reviewedAt").ok().flatten().map(|d| d.to_rfc3339()),
            "createdAt": r.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "student": {
                "id": r.try_get::<String,_>("studentId").unwrap_or_default(),
                "fullName": r.try_get::<String,_>("student_name").unwrap_or_default(),
                "studentIdNo": r.try_get::<Option<String>,_>("student_no").unwrap_or(None),
            }
        })
    }).collect();

    Ok(Json(json!({
        "items": items,
        "schedules": schedules_json,
        "total": total,
        "cleanPendingCount": clean_pending_count,
        "page": page,
        "pageSize": page_size,
    })))
}

pub(super) fn evaluate_time_in_regularity(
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

pub(super) fn validate_time_in_shift_day(shift_day: NaiveDate, today: NaiveDate) -> Result<()> {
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

async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<Response> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }

    // parse multipart
    let mut action: Option<String> = None;
    let mut schedule_id: Option<String> = None;
    let mut attendance_id: Option<String> = None;
    let mut shift_date: Option<String> = None;
    let mut photo: Option<(Vec<u8>, &'static str)> = None;
    let mut forbidden = false;

    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if ["latitude", "longitude", "geolocation", "gps", "location"].contains(&name.as_str()) {
            discard_field_capped(&mut field, MAX_IGNORED_FIELD_BYTES).await?;
            forbidden = true;
            continue;
        }
        match name.as_str() {
            "action" => {
                action = Some(read_text_field_capped(&mut field, MAX_ACTION_FIELD_BYTES).await?)
            }
            "scheduleId" => {
                schedule_id = Some(read_text_field_capped(&mut field, MAX_ID_FIELD_BYTES).await?)
            }
            "attendanceId" => {
                attendance_id = Some(read_text_field_capped(&mut field, MAX_ID_FIELD_BYTES).await?)
            }
            "shiftDate" => {
                shift_date =
                    Some(read_text_field_capped(&mut field, MAX_SHIFT_DATE_FIELD_BYTES).await?)
            }
            "photo" => {
                let bytes = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                    .await
                    .map_err(|e| AppError::BadRequest(e.into()))?;
                let (mime, ext) = sniff_mime(&bytes).ok_or_else(|| {
                    AppError::BadRequest(
                        "Time-In and Time-Out photos must be valid images up to 5 MB.".into(),
                    )
                })?;
                if !mime.starts_with("image/") {
                    return Err(AppError::BadRequest(
                        "Time-In and Time-Out photos must be valid images up to 5 MB.".into(),
                    ));
                }
                let bytes = crate::storage::strip_image_metadata(&bytes)
                    .map_err(|message| AppError::BadRequest(message.into()))?;
                photo = Some((bytes, ext));
            }
            _ => discard_field_capped(&mut field, MAX_IGNORED_FIELD_BYTES).await?,
        }
    }
    if forbidden {
        return Err(AppError::BadRequest(
            "GPS and geolocation fields are not accepted.".into(),
        ));
    }

    let action = action.ok_or_else(|| {
        AppError::BadRequest("Invalid attendance request. GPS fields are not supported.".into())
    })?;
    let (photo_bytes, photo_ext) =
        photo.ok_or_else(|| AppError::BadRequest("A photo is required.".into()))?;
    let photo_hash = photo_sha256(&photo_bytes);

    let batch_id = auth
        .0
        .batch_id
        .clone()
        .ok_or_else(|| AppError::BadRequest("Student is not assigned to a batch.".into()))?;

    match action.as_str() {
        "TIME_IN" => {
            handle_time_in(
                state,
                auth,
                batch_id,
                schedule_id,
                shift_date,
                (photo_bytes, photo_ext),
                photo_hash,
            )
            .await
        }
        "TIME_OUT" => {
            handle_time_out(
                state,
                auth,
                attendance_id,
                (photo_bytes, photo_ext),
                photo_hash,
            )
            .await
        }
        _ => Err(AppError::BadRequest(
            "Invalid attendance request. GPS fields are not supported.".into(),
        )),
    }
}

async fn handle_time_in(
    state: AppState,
    auth: AuthUser,
    batch_id: String,
    schedule_id: Option<String>,
    shift_date: Option<String>,
    photo: (Vec<u8>, &'static str),
    photo_hash: String,
) -> Result<Response> {
    let (photo_bytes, photo_ext) = photo;
    let sid = schedule_id
        .ok_or_else(|| AppError::BadRequest("Schedule and shift date are required.".into()))?;
    let sd = shift_date
        .ok_or_else(|| AppError::BadRequest("Schedule and shift date are required.".into()))?;
    // schedule
    let sched = sqlx::query("SELECT id,\"startTime\",\"endTime\",\"graceMinutes\" FROM \"Schedule\" WHERE id=$1 AND \"batchId\"=$2 AND \"isActive\"=true")
        .bind(&sid).bind(&batch_id).fetch_optional(&state.db).await?
        .ok_or_else(|| AppError::NotFound)?;
    let start_time: String = sched.try_get("startTime")?;
    let end_time: String = sched.try_get("endTime")?;
    let grace: i32 = sched.try_get("graceMinutes")?;
    let shift_date_parsed = chrono::DateTime::parse_from_rfc3339(&sd)
        .ok()
        .or_else(|| {
            NaiveDate::parse_from_str(&sd, "%Y-%m-%d")
                .ok()
                .map(|d| d.and_hms_opt(0, 0, 0).unwrap().and_utc().fixed_offset())
        })
        .ok_or_else(|| AppError::BadRequest("Invalid shift date.".into()))?;

    let shift_day = shift_date_parsed.with_timezone(&manila_tz()).date_naive();
    let today = Utc::now().with_timezone(&manila_tz()).date_naive();
    validate_time_in_shift_day(shift_day, today)?;

    // Serialize Time-In requests for this student, including simultaneous submissions.
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM \"User\" WHERE id=$1 FOR UPDATE")
        .bind(&auth.0.sub)
        .fetch_one(&mut *tx)
        .await?;
    let open_exists = sqlx::query(
        "SELECT id FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"timeOut\" IS NULL AND status = 'PENDING' LIMIT 1",
    )
    .bind(&auth.0.sub)
    .fetch_optional(&mut *tx)
    .await?;
    if open_exists.is_some() {
        return Err(AppError::Conflict(
            "An open attendance record already exists.".into(),
        ));
    }
    ensure_fresh_photo(&mut tx, &photo_hash).await?;
    let completed_exists = sqlx::query(
        "SELECT id FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"scheduleId\"=$2 AND \"shiftDate\"=$3 AND (\"timeOut\" IS NOT NULL OR status = 'APPROVED') AND status != 'REJECTED' LIMIT 1",
    )
    .bind(&auth.0.sub)
    .bind(&sid)
    .bind(shift_day.and_hms_opt(0, 0, 0).unwrap())
    .fetch_optional(&mut *tx)
    .await?;
    if completed_exists.is_some() {
        return Err(AppError::Conflict(
            "Attendance for this shift today is already recorded.".into(),
        ));
    }

    let now = Utc::now();
    // evaluate schedule window in local (Asia/Manila) time
    let now_local = now.with_timezone(&manila_tz());
    let punch_minutes = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let (is_irregular, irregular_reason) =
        evaluate_time_in_regularity(punch_minutes, &start_time, &end_time, grace);

    // save photo
    let key = format!("attendance/{}{}", Uuid::new_v4(), photo_ext);
    crate::storage::save_bytes(&key, &photo_bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let record_id = Uuid::new_v4().to_string();
    let insert = sqlx::query("INSERT INTO \"AttendanceLog\" (id,\"studentId\",\"batchId\",\"scheduleId\",\"shiftDate\",\"timeIn\",\"photoInKey\",\"photoInHash\",\"isIrregular\",\"irregularReason\",\"status\",\"recordedHours\",\"creditedHours\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',0,0,NOW(),NOW())")
        .bind(&record_id)
        .bind(&auth.0.sub)
        .bind(&batch_id)
        .bind(&sid)
        .bind(shift_day.and_hms_opt(0, 0, 0).unwrap())
        .bind(now)
        .bind(&key)
        .bind(&photo_hash)
        .bind(is_irregular)
        .bind(irregular_reason.as_deref())
        .execute(&mut *tx).await;
    if let Err(e) = insert {
        let _ = tx.rollback().await;
        let _ = tokio::fs::remove_file(crate::storage::storage_root().join(&key)).await;
        if let sqlx::Error::Database(db) = &e {
            if db.code().as_deref() == Some("23505") {
                return Err(AppError::Conflict(
                    "An open attendance record already exists.".into(),
                ));
            }
        }
        return Err(e.into());
    }
    // Keep the evidence file if commit reports an error: the database may
    // have committed before the connection failed to confirm it.
    tx.commit().await?;

    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "ATTENDANCE_TIME_IN",
        "AttendanceLog",
        &record_id,
        json!({"action": "TIME_IN"}),
    )
    .await
    .ok();
    let attendance = attendance_row(&state, &record_id).await?;
    let created_at: chrono::DateTime<Utc> = attendance.try_get("createdAt")?;
    let current_duty =
        current_duty_payload(&state, &auth.0.sub, auth.0.batch_id.as_deref()).await?;
    Ok((StatusCode::CREATED, Json(json!({
        "receipt": {"id": record_id, "action": "TIME_IN", "confirmedAt": created_at.to_rfc3339()},
        "attendance": attendance_json(&attendance),
        "currentDuty": current_duty
    }))).into_response())
}

async fn handle_time_out(
    state: AppState,
    auth: AuthUser,
    attendance_id: Option<String>,
    photo: (Vec<u8>, &'static str),
    photo_hash: String,
) -> Result<Response> {
    let (photo_bytes, photo_ext) = photo;
    let aid = attendance_id
        .ok_or_else(|| AppError::BadRequest("Attendance record is required.".into()))?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT id FROM \"User\" WHERE id=$1 FOR UPDATE")
        .bind(&auth.0.sub)
        .fetch_one(&mut *tx)
        .await?;
    let existing = sqlx::query("SELECT id,\"timeIn\"::timestamptz,\"timeOut\"::timestamptz,\"scheduleId\",\"photoInKey\",\"isIrregular\",status::text FROM \"AttendanceLog\" WHERE id=$1 AND \"studentId\"=$2 FOR UPDATE")
        .bind(&aid).bind(&auth.0.sub).fetch_optional(&mut *tx).await?
        .ok_or(AppError::NotFound)?;
    let status: String = existing.try_get("status").unwrap_or_default();
    require_pending_attendance(&status)?;
    let time_out_existing: Option<chrono::DateTime<Utc>> = existing.try_get("timeOut").ok();
    if time_out_existing.is_some() {
        return Err(AppError::Conflict(
            "This attendance record is already timed out.".into(),
        ));
    }
    ensure_fresh_photo(&mut tx, &photo_hash).await?;
    let time_in: chrono::DateTime<Utc> = existing.try_get("timeIn")?;
    let photo_in_key: String = existing.try_get("photoInKey")?;
    let was_irregular: bool = existing.try_get("isIrregular").unwrap_or(false);
    let key = format!("attendance/{}{}", Uuid::new_v4(), photo_ext);
    crate::storage::save_bytes(&key, &photo_bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let now = Utc::now();
    let schedule_id: Option<String> = existing.try_get("scheduleId").unwrap_or(None);
    let schedule_window = if let Some(sid) = schedule_id {
        let sched = sqlx::query(
            "SELECT \"startTime\",\"endTime\",\"graceMinutes\" FROM \"Schedule\" WHERE id=$1",
        )
        .bind(&sid)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(sched) = sched {
            Some((
                sched.try_get::<String, _>("startTime")?,
                sched.try_get::<String, _>("endTime")?,
                sched.try_get::<i32, _>("graceMinutes").unwrap_or(0),
            ))
        } else {
            None
        }
    } else {
        None
    };
    let (recorded, outside_window) = schedule_capped_recorded_hours(
        time_in,
        Some(now),
        schedule_window
            .as_ref()
            .map(|(start, end, grace)| (start.as_str(), end.as_str(), *grace)),
    );
    let overlong_reason =
        outside_window.then(|| "Time-Out outside schedule window; hours capped.".to_string());

    let config = sqlx::query(
        "SELECT \"autoApproveCleanAttendance\",\"creditRoundingRule\" FROM \"SystemConfig\" WHERE id='singleton'",
    )
    .fetch_optional(&mut *tx)
    .await?;
    let auto_approve = auto_approval_eligible(
        config
            .as_ref()
            .and_then(|row| row.try_get("autoApproveCleanAttendance").ok())
            .unwrap_or(false),
        was_irregular || overlong_reason.is_some(),
        &photo_in_key,
        recorded,
    );
    let credited = if auto_approve {
        let rule = config
            .as_ref()
            .and_then(|row| row.try_get::<String, _>("creditRoundingRule").ok())
            .unwrap_or_else(|| "EXACT_MINUTES".to_string());
        resolve_credited_hours(&rule, time_in, Some(now), recorded, true)
    } else {
        0.0
    };

    let updated = sqlx::query("UPDATE \"AttendanceLog\" SET \"timeOut\"=$1, \"photoOutKey\"=$2, \"photoOutHash\"=$3, \"recordedHours\"=$4, \"isIrregular\"=CASE WHEN $5::text IS NULL THEN \"isIrregular\" ELSE TRUE END, \"irregularReason\"=CASE WHEN $5::text IS NULL THEN \"irregularReason\" ELSE $5 END, status=CASE WHEN $6 THEN 'APPROVED'::\"AttendanceStatus\" ELSE status END, \"creditedHours\"=CASE WHEN $6 THEN $7 ELSE \"creditedHours\" END, \"reviewedAt\"=CASE WHEN $6 THEN NOW() ELSE \"reviewedAt\" END, \"reviewerRemarks\"=CASE WHEN $6 THEN 'Auto-approved: clean scheduled shift' ELSE \"reviewerRemarks\" END, \"updatedAt\"=NOW() WHERE id=$8 AND status='PENDING'")
        .bind(now).bind(&key).bind(&photo_hash).bind(recorded)
        .bind(overlong_reason.as_deref()).bind(auto_approve).bind(credited).bind(&aid)
        .execute(&mut *tx).await;
    let updated = match updated {
        Ok(updated) => updated,
        Err(e) => {
            let _ = tx.rollback().await;
            let _ = tokio::fs::remove_file(crate::storage::storage_root().join(&key)).await;
            return Err(e.into());
        }
    };
    if updated.rows_affected() == 0 {
        let _ = tx.rollback().await;
        let _ = tokio::fs::remove_file(crate::storage::storage_root().join(&key)).await;
        return Err(AppError::Conflict(
            "This attendance record is no longer pending.".into(),
        ));
    }
    if auto_approve {
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "AUTO_APPROVED_CLEAN",
            "AttendanceLog",
            &aid,
            json!({"creditedHours": credited, "recordedHours": recorded}),
        )
        .await?;
    }
    tx.commit().await?;

    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "ATTENDANCE_TIME_OUT",
        "AttendanceLog",
        &aid,
        json!({"action": "TIME_OUT"}),
    )
    .await
    .ok();
    let attendance = attendance_row(&state, &aid).await?;
    let updated_at: chrono::DateTime<Utc> = attendance.try_get("updatedAt")?;
    let current_duty =
        current_duty_payload(&state, &auth.0.sub, auth.0.batch_id.as_deref()).await?;
    Ok(Json(json!({
        "receipt": {"id": aid, "action": "TIME_OUT", "confirmedAt": updated_at.to_rfc3339()},
        "attendance": attendance_json(&attendance),
        "currentDuty": current_duty
    }))
    .into_response())
}
async fn can_access(
    state: &AppState,
    user_id: &str,
    role: &str,
    att_id: &str,
) -> Result<(String, String)> {
    let row = sqlx::query("SELECT a.\"studentId\", b.\"coordinatorId\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.id WHERE a.id=$1")
        .bind(att_id).fetch_optional(&state.db).await?.ok_or(AppError::NotFound)?;
    let student_id: String = row.try_get("studentId")?;
    let coord: String = row.try_get("coordinatorId")?;
    let ok = match role {
        "SUPERADMIN" => true,
        "ADMIN" => coord == user_id,
        "STUDENT" => student_id == user_id,
        _ => false,
    };
    if !ok {
        return Err(AppError::NotFound);
    }
    Ok((student_id, coord))
}

pub(crate) fn apply_credit_rounding(rule: &str, hours: f64) -> f64 {
    if hours <= 0.0 || !hours.is_finite() {
        return 0.0;
    }
    let rounded = match rule {
        "ROUND_DOWN_15" => (hours * 4.0).floor() / 4.0,
        "ROUND_UP_15" => (hours * 4.0).ceil() / 4.0,
        "NEAREST_QUARTER" => (hours * 4.0).round() / 4.0,
        _ => (hours * 100.0).round() / 100.0,
    };
    (rounded * 100.0).round() / 100.0
}

pub(crate) async fn credit_rounding_rule(state: &AppState) -> String {
    let row =
        sqlx::query("SELECT \"creditRoundingRule\" FROM \"SystemConfig\" WHERE id='singleton'")
            .fetch_optional(&state.db)
            .await
            .ok()
            .flatten();
    row.and_then(|r| r.try_get::<String, _>("creditRoundingRule").ok())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "EXACT_MINUTES".to_string())
}

fn resolve_credited_hours(
    rule: &str,
    time_in: chrono::DateTime<Utc>,
    time_out: Option<chrono::DateTime<Utc>>,
    recorded_hours: f64,
    time_out_just_set: bool,
) -> f64 {
    let Some(to) = time_out else {
        return 0.0;
    };
    let hours = if recorded_hours > 0.0 {
        recorded_hours
    } else if recorded_hours < 0.0 || time_out_just_set {
        let diff_ms = to.timestamp_millis() - time_in.timestamp_millis();
        if diff_ms <= 0 {
            0.0
        } else {
            diff_ms as f64 / 3600000.0
        }
    } else {
        0.0
    };
    apply_credit_rounding(rule, hours)
}

fn schedule_capped_recorded_hours(
    time_in: chrono::DateTime<Utc>,
    time_out: Option<chrono::DateTime<Utc>>,
    schedule: Option<(&str, &str, i32)>,
) -> (f64, bool) {
    let Some(time_out) = time_out else {
        return (0.0, false);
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
    let recorded_hours = if effective_ms <= 0 {
        0.0
    } else {
        (effective_ms as f64 / 3_600_000.0 * 100.0).round() / 100.0
    };
    (recorded_hours, outside_window)
}

fn require_pending_attendance(status: &str) -> Result<()> {
    if status == "PENDING" {
        Ok(())
    } else {
        Err(AppError::Conflict(
            "This attendance record is no longer pending.".into(),
        ))
    }
}

fn ensure_approval_has_time_out(
    status: &str,
    time_out: &Option<chrono::DateTime<Utc>>,
) -> Result<()> {
    if status == "APPROVED" && time_out.is_none() {
        return Err(AppError::BadRequest(
            "Cannot approve an open shift without Time-Out.".into(),
        ));
    }
    Ok(())
}

async fn review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    #[derive(Deserialize)]
    struct B {
        status: String,
        remarks: Option<String>,
    }
    let b: B = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Rejection remarks are mandatory.".into()))?;
    if b.status != "APPROVED" && b.status != "REJECTED" {
        return Err(AppError::BadRequest(
            "Rejection remarks are mandatory.".into(),
        ));
    }
    let remarks = b.remarks.unwrap_or_default();
    if b.status == "REJECTED" && remarks.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Rejection remarks are mandatory.".into(),
        ));
    }
    let rule = credit_rounding_rule(&state).await;
    let mut tx = state.db.begin().await?;
    let att = sqlx::query(
        "SELECT a.\"timeIn\"::timestamptz, a.\"timeOut\"::timestamptz, a.\"recordedHours\", a.status::text AS att_status, b.\"coordinatorId\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.id WHERE a.id=$1 FOR UPDATE",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let coord: String = att.try_get("coordinatorId")?;
    let current_status: String = att.try_get("att_status")?;
    if current_status != "PENDING" {
        return Err(AppError::Conflict(
            "This attendance record has already been reviewed.".into(),
        ));
    }
    let ok = match auth.0.role.as_str() {
        "SUPERADMIN" => true,
        "ADMIN" => coord == auth.0.sub,
        _ => false,
    };
    if !ok {
        return Err(AppError::NotFound);
    }
    let time_in: chrono::DateTime<Utc> = att.try_get("timeIn")?;
    let time_out: Option<chrono::DateTime<Utc>> = att.try_get("timeOut").ok();
    ensure_approval_has_time_out(&b.status, &time_out)?;
    let recorded_hours: f64 = att.try_get("recordedHours").unwrap_or(0.0);
    let credited = if b.status == "APPROVED" {
        resolve_credited_hours(&rule, time_in, time_out, recorded_hours, false)
    } else {
        0.0
    };

    let updated_rows = sqlx::query("UPDATE \"AttendanceLog\" SET status=$1::\"AttendanceStatus\",\"creditedHours\"=$2,\"reviewerId\"=$3,\"reviewerRemarks\"=$4,\"reviewedAt\"=NOW() WHERE id=$5 AND status='PENDING'")
        .bind(&b.status).bind(credited).bind(&auth.0.sub).bind(if remarks.trim().is_empty() { None } else { Some(remarks.trim()) }).bind(&id)
        .execute(&mut *tx).await?;
    if updated_rows.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This attendance record has already been reviewed.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        &format!("ATTENDANCE_{}", b.status),
        "AttendanceLog",
        &id,
        json!({"remarks": remarks}),
    )
    .await
    .ok();
    tx.commit().await?;
    let updated = attendance_row(&state, &id).await?;
    Ok(Json(json!({"attendance": attendance_json(&updated)})))
}

async fn approve_clean(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }

    let rule = credit_rounding_rule(&state).await;
    let mut tx = state.db.begin().await?;
    let mut query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT a.id,a.\"timeIn\"::timestamptz,a.\"timeOut\"::timestamptz,a.\"recordedHours\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.id=a.\"batchId\" WHERE a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false",
    );
    if auth.0.role == "ADMIN" {
        query
            .push(" AND b.\"coordinatorId\"=")
            .push_bind(&auth.0.sub);
    }
    let rows = query
        .push(" ORDER BY a.id FOR UPDATE OF a")
        .build()
        .fetch_all(&mut *tx)
        .await?;

    let mut approved_ids = Vec::with_capacity(rows.len());
    let mut approved_credits = Vec::with_capacity(rows.len());
    for row in rows {
        let id: String = row.try_get("id")?;
        let time_in: chrono::DateTime<Utc> = row.try_get("timeIn")?;
        let time_out: chrono::DateTime<Utc> = row.try_get("timeOut")?;
        let recorded_hours: f64 = row.try_get("recordedHours").unwrap_or(0.0);
        let credited =
            resolve_credited_hours(&rule, time_in, Some(time_out), recorded_hours, false);
        approved_ids.push(id);
        approved_credits.push(credited);
    }

    let mut update_query = QueryBuilder::<sqlx::Postgres>::new(
        "UPDATE \"AttendanceLog\" AS a SET status='APPROVED',\"creditedHours\"=approved.credited_hours,\"reviewerId\"=",
    );
    update_query
        .push_bind(&auth.0.sub)
        .push(",\"reviewerRemarks\"='Batch-approved: clean scheduled shift',\"reviewedAt\"=NOW(),\"updatedAt\"=NOW() FROM UNNEST(")
        .push_bind(&approved_ids)
        .push("::text[],")
        .push_bind(&approved_credits)
        .push("::double precision[]) AS approved(id, credited_hours) WHERE a.id=ANY(")
        .push_bind(&approved_ids)
        .push(") AND a.id=approved.id AND a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false");
    if auth.0.role == "ADMIN" {
        update_query
            .push(" AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id=a.\"batchId\" AND b.\"coordinatorId\"=")
            .push_bind(&auth.0.sub)
            .push(")");
    }
    let updated_rows = update_query
        .push(" RETURNING a.id")
        .build()
        .fetch_all(&mut *tx)
        .await?;

    let approved_count = updated_rows.len();
    let operation_id = Uuid::new_v4().to_string();
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "APPROVE_CLEAN_BATCH",
        "AttendanceLogBatch",
        &operation_id,
        json!({"approvedCount": approved_count}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"approvedCount": approved_count})))
}

async fn correct(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    #[derive(Deserialize)]
    struct B {
        #[serde(rename = "timeIn")]
        time_in: String,
        #[serde(rename = "timeOut")]
        time_out: Option<String>,
        #[serde(rename = "correctionReason")]
        reason: String,
    }
    let b: B = serde_json::from_value(body).map_err(|_| {
        AppError::BadRequest("Time-In, Time-Out, and correction reason are required.".into())
    })?;
    if b.reason.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Time-In, Time-Out, and correction reason are required.".into(),
        ));
    }
    let time_in = chrono::DateTime::parse_from_rfc3339(&b.time_in)
        .map_err(|_| {
            AppError::BadRequest("Time-In, Time-Out, and correction reason are required.".into())
        })?
        .with_timezone(&Utc);
    let time_out = if let Some(t) = &b.time_out {
        Some(
            chrono::DateTime::parse_from_rfc3339(t)
                .map_err(|_| {
                    AppError::BadRequest(
                        "Time-In, Time-Out, and correction reason are required.".into(),
                    )
                })?
                .with_timezone(&Utc),
        )
    } else {
        None
    };
    if let Some(to) = time_out {
        if to <= time_in {
            return Err(AppError::BadRequest(
                "Time-Out must be after Time-In.".into(),
            ));
        }
    }
    let (_student_id, _) = can_access(&state, &auth.0.sub, &auth.0.role, &id).await?;
    let rule = credit_rounding_rule(&state).await;
    let mut tx = state.db.begin().await?;
    let existing = sqlx::query("SELECT \"timeIn\"::timestamptz,\"timeOut\"::timestamptz,\"scheduleId\",status::text FROM \"AttendanceLog\" WHERE id=$1 FOR UPDATE")
        .bind(&id).fetch_one(&mut *tx).await?;
    let before_in: chrono::DateTime<Utc> = existing.try_get("timeIn")?;
    let before_out: Option<chrono::DateTime<Utc>> = existing.try_get("timeOut").ok();
    let status: String = existing.try_get("status").unwrap_or_default();
    if status == "APPROVED" && time_out.is_none() {
        return Err(AppError::BadRequest(
            "Approved attendance must retain Time-Out.".into(),
        ));
    }
    let schedule_window = if let Some(schedule_id) = existing
        .try_get::<Option<String>, _>("scheduleId")
        .unwrap_or(None)
    {
        let schedule = sqlx::query(
            "SELECT \"startTime\",\"endTime\",\"graceMinutes\" FROM \"Schedule\" WHERE id=$1",
        )
        .bind(schedule_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(schedule) = schedule {
            Some((
                schedule.try_get::<String, _>("startTime")?,
                schedule.try_get::<String, _>("endTime")?,
                schedule.try_get::<i32, _>("graceMinutes").unwrap_or(0),
            ))
        } else {
            None
        }
    } else {
        None
    };
    let (recorded, _) = schedule_capped_recorded_hours(
        time_in,
        time_out,
        schedule_window
            .as_ref()
            .map(|(start, end, grace)| (start.as_str(), end.as_str(), *grace)),
    );
    let credited = if status == "APPROVED" {
        resolve_credited_hours(&rule, time_in, time_out, recorded, false)
    } else {
        0.0
    };
    sqlx::query("UPDATE \"AttendanceLog\" SET \"timeIn\"=$1,\"timeOut\"=$2,\"recordedHours\"=$3,\"creditedHours\"=$4,\"correctedById\"=$5,\"correctionReason\"=$6,\"correctedAt\"=NOW() WHERE id=$7")
        .bind(time_in).bind(time_out).bind(recorded).bind(credited).bind(&auth.0.sub).bind(b.reason.trim()).bind(&id).execute(&mut *tx).await?;
    crate::audit::write_audit_log_tx(&mut tx, Some(&auth.0.sub), "ATTENDANCE_CORRECTED", "AttendanceLog", &id, json!({"before": {"timeIn": before_in.to_rfc3339(), "timeOut": before_out.map(|d| d.to_rfc3339())}, "after": {"timeIn": time_in.to_rfc3339(), "timeOut": time_out.map(|d| d.to_rfc3339())}, "reason": b.reason.trim()})).await.ok();
    tx.commit().await?;
    let updated = attendance_row(&state, &id).await?;
    Ok(Json(json!({"attendance": attendance_json(&updated)})))
}

async fn escalate(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    #[derive(Deserialize)]
    struct B {
        summary: String,
        #[serde(rename = "policyDetails")]
        policy_details: String,
    }
    let b: B = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Summary and policy details are required.".into()))?;
    if b.summary.trim().is_empty() || b.policy_details.trim().is_empty() {
        return Err(AppError::BadRequest(
            "Summary and policy details are required.".into(),
        ));
    }
    let (student_id, _) = can_access(&state, &auth.0.sub, &auth.0.role, &id).await?;
    let eid = Uuid::new_v4().to_string();
    let mut tx = state.db.begin().await?;
    let attendance =
        sqlx::query("SELECT status::text FROM \"AttendanceLog\" WHERE id=$1 FOR UPDATE")
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AppError::NotFound)?;
    let status: String = attendance.try_get("status").unwrap_or_default();
    require_pending_attendance(&status)?;
    let has_open_escalation = sqlx::query_scalar::<_, bool>(
        "SELECT EXISTS (SELECT 1 FROM \"EscalationCase\" WHERE \"sourceType\"='ATTENDANCE' AND \"sourceId\"=$1 AND status='OPEN')",
    )
    .bind(&id)
    .fetch_one(&mut *tx)
    .await?;
    if has_open_escalation {
        return Err(AppError::Conflict(
            "An open escalation already exists for this attendance record.".into(),
        ));
    }
    let updated = sqlx::query(
        "UPDATE \"AttendanceLog\" SET status='ESCALATED' WHERE id=$1 AND status='PENDING'",
    )
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This attendance record is no longer pending.".into(),
        ));
    }
    sqlx::query("INSERT INTO \"EscalationCase\" (id,\"sourceType\",\"sourceId\",\"raisedById\",\"studentId\",summary,\"policyDetails\",status,\"createdAt\") VALUES ($1,'ATTENDANCE',$2,$3,$4,$5,$6,'OPEN',NOW())")
        .bind(&eid).bind(&id).bind(&auth.0.sub).bind(&student_id).bind(b.summary.trim()).bind(b.policy_details.trim()).execute(&mut *tx).await?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "ATTENDANCE_ESCALATED",
        "AttendanceLog",
        &id,
        json!({"escalationId": eid, "studentId": student_id}),
    )
    .await
    .ok();
    tx.commit().await?;
    let esc = sqlx::query("SELECT id,\"sourceType\"::text,\"sourceId\",\"raisedById\",\"studentId\",summary,\"policyDetails\",status::text,\"rulingNote\",\"ruledById\",\"ruledAt\"::timestamptz,\"createdAt\"::timestamptz FROM \"EscalationCase\" WHERE id=$1").bind(&eid).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(json!({"escalation": {
        "id": esc.try_get::<String,_>("id").unwrap_or_default(),
        "sourceType": esc.try_get::<String,_>("sourceType").unwrap_or_default(),
        "sourceId": esc.try_get::<String,_>("sourceId").unwrap_or_default(),
        "raisedById": esc.try_get::<String,_>("raisedById").unwrap_or_default(),
        "studentId": esc.try_get::<String,_>("studentId").unwrap_or_default(),
        "summary": esc.try_get::<String,_>("summary").unwrap_or_default(),
        "policyDetails": esc.try_get::<String,_>("policyDetails").unwrap_or_default(),
        "status": esc.try_get::<String,_>("status").unwrap_or_default(),
        "rulingNote": esc.try_get::<Option<String>,_>("rulingNote").unwrap_or(None),
        "ruledById": esc.try_get::<Option<String>,_>("ruledById").unwrap_or(None),
        "ruledAt": esc.try_get::<Option<chrono::DateTime<Utc>>,_>("ruledAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": esc.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    }}))).into_response())
}

async fn accreditation_pdf(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AccredPdfQuery>,
) -> Result<Response> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let student_id = q.student_id.unwrap_or_else(|| auth.0.sub.clone());
    // access check
    let student = sqlx::query(
        "SELECT id,\"fullName\",\"studentIdNo\",program,section,\"requiredHours\",role::text, \
         (SELECT \"coordinatorId\" FROM \"Batch\" WHERE id = \"User\".\"batchId\") AS coord \
         FROM \"User\" WHERE id=$1",
    )
    .bind(&student_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let role: String = student.try_get("role")?;
    if role != "STUDENT" {
        return Err(AppError::NotFound);
    }
    let coord: Option<String> = student.try_get("coord").ok().flatten();
    if auth.0.role == "ADMIN" && coord.as_deref() != Some(auth.0.sub.as_str()) {
        return Err(AppError::NotFound);
    }
    if auth.0.role == "STUDENT" && student_id != auth.0.sub {
        return Err(AppError::NotFound);
    }
    let full_name: String = student.try_get("fullName")?;
    let student_id_no: Option<String> = student.try_get("studentIdNo").ok().flatten();
    let program: Option<String> = student.try_get("program").ok().flatten();
    let section: Option<String> = student.try_get("section").ok().flatten();
    let required_hours: f64 = student.try_get("requiredHours").unwrap_or(100.0);
    if !is_pre_ojt_completed(&state.db, &student_id, required_hours).await? {
        return Err(AppError::Conflict(
            "Accreditation is available only for completed students.".into(),
        ));
    }

    let logs = sqlx::query(
        "SELECT \"shiftDate\"::date::text, \"timeIn\"::timestamptz, \"timeOut\"::timestamptz, \"creditedHours\", \"isIrregular\" \
         FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND status::text='APPROVED' ORDER BY \"shiftDate\" ASC",
    )
    .bind(&student_id)
    .fetch_all(&state.db)
    .await?;

    let mut log_list = Vec::new();
    for r in logs {
        let shift: String = r.try_get("shiftDate").unwrap_or_default();
        let ti: chrono::DateTime<Utc> = r.try_get("timeIn")?;
        let to: Option<chrono::DateTime<Utc>> = r.try_get("timeOut").ok();
        let credited: f64 = r.try_get("creditedHours").unwrap_or(0.0);
        let irregular: bool = r.try_get("isIrregular").unwrap_or(false);
        log_list.push(crate::pdf::AccreditationLog {
            shift_date: shift,
            time_in: ti.with_timezone(&manila_tz()).format("%H:%M").to_string(),
            time_out: to.map(|d| d.with_timezone(&manila_tz()).format("%H:%M").to_string()),
            credited_hours: credited,
            is_irregular: irregular,
        });
    }

    let filename = format!(
        "accreditation-{}.pdf",
        sanitize_pdf_filename_component(student_id_no.as_deref().unwrap_or(&student_id))
    );
    let pdf_bytes = crate::pdf::generate_accreditation_pdf(
        &crate::pdf::AccreditationStudent {
            full_name,
            student_id_no,
            program,
            section,
            required_hours,
        },
        &log_list,
    );
    let resp = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/pdf")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"", filename),
        )
        .body(Body::from(pdf_bytes))
        .map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(resp)
}

fn sanitize_pdf_filename_component(value: &str) -> String {
    let sanitized: String = value
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || matches!(*character, '_' | '-'))
        .collect();
    if sanitized.is_empty() {
        "student".into()
    } else {
        sanitized
    }
}

#[cfg(test)]
#[allow(clippy::items_after_test_module)]
mod tests {
    use super::{
        apply_credit_rounding, ensure_approval_has_time_out, is_overdue_time_out,
        live_duty_scope_matches, require_pending_attendance,
    };
    use crate::error::AppError;

    #[test]
    fn live_duty_scope_matches_today_prior_and_all_dates() {
        let today = chrono::NaiveDate::from_ymd_opt(2026, 11, 30).unwrap();
        let prior = today.pred_opt().unwrap();
        let future = today.succ_opt().unwrap();

        assert!(live_duty_scope_matches("today", today, today));
        assert!(!live_duty_scope_matches("today", prior, today));
        assert!(!live_duty_scope_matches("today", future, today));
        assert!(live_duty_scope_matches("prior", prior, today));
        assert!(!live_duty_scope_matches("prior", today, today));
        assert!(live_duty_scope_matches("all", future, today));
        assert!(!live_duty_scope_matches("invalid", today, today));
    }

    #[test]
    fn exact_minutes_rounds_to_two_decimals() {
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 1.2345), 1.23);
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 0.0), 0.0);
    }

    #[test]
    fn round_down_15_floors_to_quarter() {
        assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 1.1), 1.0);
        assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 1.25), 1.25);
    }

    #[test]
    fn round_up_15_ceils_to_quarter() {
        assert_eq!(apply_credit_rounding("ROUND_UP_15", 1.1), 1.25);
    }

    #[test]
    fn nearest_quarter_rounds() {
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 1.1), 1.0);
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 1.13), 1.25);
    }

    #[test]
    fn unknown_rule_defaults_exact() {
        assert_eq!(apply_credit_rounding("NOPE", 2.3456), 2.35);
    }

    #[test]
    fn manila_shift_day_is_stored_as_local_midnight() {
        let parsed = chrono::DateTime::parse_from_rfc3339("2026-11-26T16:30:00Z").unwrap();
        let day = parsed.with_timezone(&super::manila_tz()).date_naive();
        let stored = day.and_hms_opt(0, 0, 0).unwrap();
        assert_eq!(stored.to_string(), "2026-11-27 00:00:00");
    }

    #[test]
    fn prior_day_open_shifts_are_overdue() {
        assert!(is_overdue_time_out(true, 0, None, 15));
    }

    #[test]
    fn same_day_timeout_requires_grace_period_to_pass() {
        assert!(!is_overdue_time_out(false, 18 * 60 + 15, Some("18:00"), 15));
        assert!(is_overdue_time_out(false, 18 * 60 + 16, Some("18:00"), 15));
        assert!(!is_overdue_time_out(false, 18 * 60 + 16, None, 15));
        assert!(!is_overdue_time_out(false, 18 * 60 + 16, Some("25:00"), 15));
    }

    #[test]
    fn approval_uses_capped_recorded_hours_with_rounding() {
        let time_in = chrono::DateTime::parse_from_rfc3339("2026-11-26T00:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        // Late Time-Out 10h later, but recordedHours was capped at 4.10h.
        let time_out = Some(time_in + chrono::Duration::hours(10));
        assert_eq!(
            super::resolve_credited_hours("ROUND_DOWN_15", time_in, time_out, 4.10, false),
            4.0
        );
        assert_eq!(
            super::resolve_credited_hours("EXACT_MINUTES", time_in, time_out, 4.10, false),
            4.1
        );
        // A reviewed zero remains zero; a just-set Time-Out can recover elapsed time.
        assert_eq!(
            super::resolve_credited_hours("NEAREST_QUARTER", time_in, time_out, 0.0, false),
            0.0
        );
        assert_eq!(
            super::resolve_credited_hours("NEAREST_QUARTER", time_in, time_out, 0.0, true),
            10.0
        );
        assert_eq!(
            super::resolve_credited_hours("NEAREST_QUARTER", time_in, time_out, -1.0, false),
            10.0
        );
    }

    #[test]
    fn cannot_approve_an_open_shift() {
        let error = ensure_approval_has_time_out("APPROVED", &None).unwrap_err();
        assert!(
            matches!(error, AppError::BadRequest(message) if message == "Cannot approve an open shift without Time-Out.")
        );
    }

    #[test]
    fn attendance_transitions_require_pending_status() {
        assert!(require_pending_attendance("PENDING").is_ok());
        for status in ["REJECTED", "ESCALATED", "APPROVED"] {
            assert!(matches!(
                require_pending_attendance(status),
                Err(AppError::Conflict(_))
            ));
        }
    }

    #[test]
    fn schedule_window_caps_recorded_and_credited_hours() {
        let time_in = chrono::DateTime::parse_from_rfc3339("2026-11-26T08:00:00+08:00")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let time_out = chrono::DateTime::parse_from_rfc3339("2026-11-26T14:00:00+08:00")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let (recorded, outside_window) = super::schedule_capped_recorded_hours(
            time_in,
            Some(time_out),
            Some(("08:00", "12:00", 0)),
        );

        assert!(outside_window);
        assert_eq!(recorded, 4.0);
        assert_eq!(
            super::resolve_credited_hours(
                "EXACT_MINUTES",
                time_in,
                Some(time_out),
                recorded,
                false
            ),
            4.0
        );
    }

    #[test]
    fn late_time_out_does_not_earn_grace_minutes() {
        let manila_time = |time| {
            chrono::DateTime::parse_from_rfc3339(&format!("2026-11-26T{time}:00+08:00"))
                .unwrap()
                .with_timezone(&chrono::Utc)
        };
        let time_in = manila_time("08:00");
        let schedule = Some(("08:00", "12:00", 15));

        assert_eq!(
            super::schedule_capped_recorded_hours(time_in, Some(manila_time("12:15")), schedule),
            (4.25, false)
        );
        assert_eq!(
            super::schedule_capped_recorded_hours(time_in, Some(manila_time("18:00")), schedule),
            (4.0, true)
        );
    }

    #[test]
    fn accreditation_filename_component_is_safe() {
        assert_eq!(
            super::sanitize_pdf_filename_component("ID-42_7\r\n/evil.pdf"),
            "ID-42_7evilpdf"
        );
        assert_eq!(super::sanitize_pdf_filename_component("/😈\n"), "student");
    }
}
