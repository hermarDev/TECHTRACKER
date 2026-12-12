use crate::duty;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{read_field_capped, AllowedMedia, EvidenceStorage};
use axum::body::Body;
use axum::extract::multipart::Field;
use axum::extract::{Multipart, Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{NaiveDate, Timelike, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Row};
use std::collections::{BTreeMap, HashMap};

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
        .route("/api/attendance/:id", get(get_one))
        .route("/api/attendance/:id/review", post(review))
        .route("/api/attendance/:id/correct", post(correct))
        .route("/api/attendance/:id/escalate", post(escalate))
        .route("/api/attendance/accreditation-pdf", get(accreditation_pdf))
        .route("/api/admin/attendance/approve-clean", post(approve_clean))
        .route("/api/admin/attendance/approve-selected", post(approve_selected))
        .route("/api/admin/live-duty", get(live_duty))
}

async fn get_one(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Response {
    let result = async {
        let scope = auth.scope()?;
        let row = sqlx::query(
            r#"SELECT a."studentId", b.technical_staff_id, a.status::text, a."timeOut"::timestamptz
               FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id = a."batchId"
               WHERE a.attendance_log_id = $1"#,
        )
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
        let student_id: String = row.try_get("studentId")?;
        let staff_id: Option<String> = row.try_get("technical_staff_id")?;
        if !scope.can_access_attendance_record(&student_id, staff_id.as_deref()) {
            return Err(AppError::NotFound);
        }
        Ok(Json(json!({
            "attendance": {
                "id": id,
                "status": row.try_get::<String, _>("status")?,
                "timeOut": row.try_get::<Option<chrono::DateTime<Utc>>, _>("timeOut")?,
            }
        })))
    }
    .await;
    ([(header::CACHE_CONTROL, "private, no-store")], result).into_response()
}

async fn live_duty(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(query): Query<LiveDutyQuery>,
) -> Result<Json<serde_json::Value>> {
    let actor_scope = auth.scope()?;
    actor_scope.require_staff()?;

    let now = Utc::now();
    let now_local = now.with_timezone(&duty::manila_tz());
    let shift_day = now_local.date_naive();
    let now_minute = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let scope = query.scope.as_deref().unwrap_or("all");
    if !["today", "prior", "all"].contains(&scope) {
        return Err(AppError::BadRequest("Invalid live-duty scope".into()));
    }

    let mut expected_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT COUNT(*)::bigint FROM \"User\" u JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.role::text='STUDENT' AND u.status::text='ACTIVE'",
    );
    let mut open_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT a.attendance_log_id AS attendance_id,a.\"studentId\" AS student_id,a.\"shiftDate\"::date AS shift_date,a.\"timeIn\"::timestamptz AS time_in,a.\"isIrregular\" AS is_irregular,u.\"fullName\" AS student_name,u.\"studentIdNo\" AS student_id_no,b.batch_id AS batch_id,b.name AS batch_name,b.section AS batch_section,s.schedule_id AS schedule_id,s.label AS schedule_name,COALESCE(a.\"scheduleStartTime\",s.\"startTime\") AS start_time,COALESCE(a.\"scheduleEndTime\",s.\"endTime\") AS end_time,COALESCE(a.\"scheduleGraceMinutes\",s.\"graceMinutes\") AS grace_minutes,COALESCE(s.label,'Unscheduled') AS schedule_label FROM \"AttendanceLog\" a JOIN \"User\" u ON u.user_id=a.\"studentId\" JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" LEFT JOIN \"Schedule\" s ON s.schedule_id=a.\"scheduleId\" WHERE a.\"timeOut\" IS NULL AND a.status = 'PENDING'",
    );

    if actor_scope.role == crate::scope::Role::Admin {
        actor_scope.push_batch_scope(&mut expected_query, "b");
        actor_scope.push_batch_scope(&mut open_query, "b");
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
               SELECT ta.\"studentId\" AS student_id,t.task_id AS id,t.title,ta.status::text AS status,t.origin,t.\"targetLab\" AS target_lab,GREATEST(ta.\"updatedAt\",ta.\"createdAt\",t.\"createdAt\") AS activity_at \
               FROM \"TaskAssignment\" ta JOIN \"Task\" t ON t.task_id=ta.\"taskId\" \
               WHERE ta.\"studentId\"=ANY($1) AND ta.status::text='IN_PROGRESS' \
               UNION ALL \
               SELECT t.\"createdById\" AS student_id,t.task_id AS id,t.title,ta.status::text AS status,t.origin,t.\"targetLab\" AS target_lab,GREATEST(ta.\"updatedAt\",t.\"createdAt\") AS activity_at \
               FROM \"Task\" t JOIN \"TaskAssignment\" ta ON ta.\"taskId\"=t.task_id AND ta.\"studentId\"=t.\"createdById\" \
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

        *by_schedule.entry(schedule_label).or_default() += 1;
        if is_prior_day {
            prior_day_open_count += 1;
        } else if shift_date == shift_day {
            active_today_count += 1;
        }
        if !active_tasks.contains_key(&student_id) {
            idle_count += 1;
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
            "isOverdueTimeOut": duty::is_overdue_time_out(is_prior_day, now_minute, end_time.as_deref(), grace_minutes),
            "activeTask": active_tasks.get(&student_id),
        }));
    }

    Ok(Json(json!({
        "serverTime": now.to_rfc3339(),
        "shiftDate": shift_day.format("%Y-%m-%d").to_string(),
        "summary": {
            "onDutyTotal": items.len(),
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
    auth.scope()?.require_student()?;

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
    let now_local = now.with_timezone(&duty::manila_tz());
    let shift_day = now_local.date_naive();
    let batch_id = batch_id.map(str::to_owned);
    let schedules_query = async {
        match batch_id.as_deref() {
        Some(batch_id) => {
            sqlx::query("SELECT s.schedule_id AS id,s.label,s.\"startTime\",s.\"endTime\",s.\"graceMinutes\",s.\"batchId\" FROM \"Schedule\" s JOIN \"Batch\" b ON b.batch_id=s.\"batchId\" WHERE s.\"batchId\"=$1 AND s.\"isActive\" AND b.\"isActive\" ORDER BY s.label ASC")
                .bind(batch_id)
                .fetch_all(&state.db)
                .await
        }
        None => Ok(Vec::<sqlx::postgres::PgRow>::new()),
        }
    };
    let open_session_query = sqlx::query(
        "SELECT a.attendance_log_id AS id,a.\"scheduleId\",a.\"shiftDate\"::timestamptz,a.\"timeIn\"::timestamptz,COALESCE(a.\"scheduleStartTime\",s.\"startTime\") AS \"startTime\",COALESCE(a.\"scheduleEndTime\",s.\"endTime\") AS \"endTime\",COALESCE(a.\"scheduleGraceMinutes\",s.\"graceMinutes\") AS \"graceMinutes\" FROM \"AttendanceLog\" a LEFT JOIN \"Schedule\" s ON s.schedule_id=a.\"scheduleId\" WHERE a.\"studentId\"=$1 AND a.\"timeOut\" IS NULL AND a.status = 'PENDING' ORDER BY a.\"timeIn\" DESC LIMIT 1",
    )
    .bind(student_id)
    .fetch_optional(&state.db);
    let completed_schedules_query = sqlx::query_scalar(
        "SELECT DISTINCT \"scheduleId\" FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"shiftDate\"::date=$2 AND (\"timeOut\" IS NOT NULL OR status = 'APPROVED') AND status != 'REJECTED' AND \"scheduleId\" IS NOT NULL",
    )
    .bind(student_id)
    .bind(shift_day)
    .fetch_all(&state.db);
    let progress_query = sqlx::query(
        "SELECT COALESCE(SUM(\"creditedMinutes\") FILTER (WHERE status::text='APPROVED'),0)::bigint AS \"creditedMinutes\", \
         COALESCE(SUM(\"recordedMinutes\") FILTER (WHERE status::text IN ('PENDING','ESCALATED')),0)::bigint AS \"pendingMinutes\", \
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

    let open_session = open_row
        .as_ref()
        .map(|row| {
            Ok::<_, sqlx::Error>(json!({
                "id": row.try_get::<String, _>("id")?,
                "scheduleId": row.try_get::<Option<String>, _>("scheduleId")?,
                "timeIn": row.try_get::<chrono::DateTime<Utc>, _>("timeIn")?.to_rfc3339(),
                "shiftDate": row.try_get::<chrono::DateTime<Utc>, _>("shiftDate")?.with_timezone(&duty::manila_tz()).date_naive().format("%Y-%m-%d").to_string(),
            }))
        })
        .transpose()?;
    let mut has_incomplete_schedule = false;
    for row in &schedules {
        let sid = row.try_get::<String, _>("id")?;
        if !completed_schedule_ids.contains(&sid) {
            has_incomplete_schedule = true;
            break;
        }
    }
    let can_time_in = open_row.is_none() && batch_id.is_some() && has_incomplete_schedule;
    let can_time_out = open_row.is_some();
    let current_minute = now_local.hour() as i32 * 60 + now_local.minute() as i32;
    let warning = if let Some(row) = open_row.as_ref() {
        let prior_shift = row
            .try_get::<chrono::DateTime<Utc>, _>("shiftDate")?
            .with_timezone(&duty::manila_tz())
            .date_naive()
            < shift_day;
        let start_time = row.try_get::<Option<String>, _>("startTime")?;
        let end_time = row.try_get::<Option<String>, _>("endTime")?;
        let grace = row.try_get::<Option<i32>, _>("graceMinutes")?.unwrap_or(0);
        if prior_shift {
            Some("An open shift is from an earlier Mandaue date. Complete Time-Out and ask your Technical Staff contact to review its hours.".to_string())
        } else if let (Some(start), Some(end)) = (start_time, end_time) {
            (!duty::schedule_window_contains(current_minute, &start, &end, grace)).then(|| {
                "Time-Out is outside the schedule window; hours may be capped.".to_string()
            })
        } else {
            Some("The open shift has no matching schedule; ask your Technical Staff contact to review its hours.".to_string())
        }
    } else if batch_id.is_none() {
        Some("A batch assignment is required before Time-In.".to_string())
    } else if schedules.is_empty() {
        Some("No active schedule is available for your batch.".to_string())
    } else if !has_incomplete_schedule {
        Some("Today's scheduled shift is already completed.".to_string())
    } else {
        let mut inside_any = false;
        for row in &schedules {
            let start = row.try_get::<String, _>("startTime")?;
            let end = row.try_get::<String, _>("endTime")?;
            let grace = row.try_get::<i32, _>("graceMinutes")?;
            if duty::schedule_window_contains(current_minute, &start, &end, grace) {
                inside_any = true;
                break;
            }
        }
        if !inside_any {
            Some("Time-In is outside the schedule window and will be marked irregular.".to_string())
        } else {
            None
        }
    };
    let schedules_json = schedules
        .into_iter()
        .map(|row| {
            Ok::<_, sqlx::Error>(json!({
                "id": row.try_get::<String, _>("id")?,
                "label": row.try_get::<String, _>("label")?,
                "startTime": row.try_get::<String, _>("startTime")?,
                "endTime": row.try_get::<String, _>("endTime")?,
                "graceMinutes": row.try_get::<i32, _>("graceMinutes")?,
                "batchId": row.try_get::<String, _>("batchId")?,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let credited_minutes = progress.try_get::<i64, _>("creditedMinutes").unwrap_or(0);
    let pending_minutes = progress.try_get::<i64, _>("pendingMinutes").unwrap_or(0);

    Ok(json!({
        "serverTime": now.to_rfc3339(),
        "shiftDate": shift_day.format("%Y-%m-%d").to_string(),
        "openSession": open_session,
        "schedules": schedules_json,
        "completedScheduleIds": completed_schedule_ids,
        "creditedMinutes": credited_minutes,
        "pendingMinutes": pending_minutes,
        "creditedHours": duty::minutes_to_hours(credited_minutes),
        "pendingHours": duty::minutes_to_hours(pending_minutes),
        "allTasksAccepted": progress.try_get::<bool, _>("allTasksAccepted")?,
        "canTimeIn": can_time_in,
        "canTimeOut": can_time_out,
        "warning": warning,
    }))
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

fn attendance_json(row: &impl super::RowGet) -> std::result::Result<serde_json::Value, sqlx::Error> {
    let recorded_minutes = row.get_opt_i32("recordedMinutes")?.unwrap_or(0);
    let credited_minutes = row.get_opt_i32("creditedMinutes")?.unwrap_or(0);
    Ok(json!({
        "id": row.get_str("id")?,
        "studentId": row.get_str("studentId")?,
        "batchId": row.get_str("batchId")?,
        "scheduleId": row.get_opt_str("scheduleId")?,
        "shiftDate": row.get_dt("shiftDate")?.to_rfc3339(),
        "timeIn": row.get_dt("timeIn")?.to_rfc3339(),
        "timeOut": row.get_opt_dt("timeOut")?.map(|d| d.to_rfc3339()),
        "photoInKey": row.get_str("photoInKey")?,
        "photoOutKey": row.get_opt_str("photoOutKey")?,
        "isIrregular": row.get_bool("isIrregular")?,
        "irregularReason": row.get_opt_str("irregularReason")?,
        "status": row.get_str("status")?,
        "recordedMinutes": recorded_minutes,
        "creditedMinutes": credited_minutes,
        "recordedHours": duty::minutes_to_hours(recorded_minutes as i64),
        "creditedHours": duty::minutes_to_hours(credited_minutes as i64),
        "reviewerId": row.get_opt_str("reviewerId")?,
        "reviewerRemarks": row.get_opt_str("reviewerRemarks")?,
        "reviewedAt": row.get_opt_dt("reviewedAt")?.map(|d| d.to_rfc3339()),
        "correctedById": row.get_opt_str("correctedById")?,
        "correctionReason": row.get_opt_str("correctionReason")?,
        "correctedAt": row.get_opt_dt("correctedAt")?.map(|d| d.to_rfc3339()),
        "createdAt": row.get_dt("createdAt")?.to_rfc3339(),
        "updatedAt": row.get_dt("updatedAt")?.to_rfc3339(),
    }))
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AttendanceQuery>,
) -> Result<Json<serde_json::Value>> {
    // role check
    let scope = auth.scope()?;
    let (page, page_size, skip) = super::normalize_pagination(q.page, q.page_size)?;
    let search = q.search.clone().unwrap_or_default().trim().to_string();
    let status = q.status.clone();
    let irregular = q.irregular.clone();

    // schedules
    let schedules = if scope.role == crate::scope::Role::Student {
        if let Some(bid) = &auth.0.batch_id {
            sqlx::query("SELECT schedule_id AS id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\" FROM \"Schedule\" WHERE \"isActive\"=true AND \"batchId\"=$1 ORDER BY label ASC")
                .bind(bid).fetch_all(&state.db).await?
        } else {
            Vec::new()
        }
    } else {
        let mut schedules_query = QueryBuilder::new(
            "SELECT s.schedule_id AS id,s.label,s.\"startTime\",s.\"endTime\",s.\"graceMinutes\",s.\"batchId\" FROM \"Schedule\" s JOIN \"Batch\" b ON b.batch_id=s.\"batchId\" WHERE s.\"isActive\"=true",
        );
        scope.push_batch_scope(&mut schedules_query, "b");
        schedules_query
            .push(" ORDER BY s.label ASC")
            .build()
            .fetch_all(&state.db)
            .await?
    };

    let schedules_json = schedules
        .into_iter()
        .map(|r| {
            Ok::<_, sqlx::Error>(json!({
                "id": r.try_get::<String, _>("id")?,
                "label": r.try_get::<String, _>("label")?,
                "startTime": r.try_get::<String, _>("startTime")?,
                "endTime": r.try_get::<String, _>("endTime")?,
                "graceMinutes": r.try_get::<i32, _>("graceMinutes")?,
                "batchId": r.try_get::<Option<String>, _>("batchId")?,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let mut count_query = QueryBuilder::new(
        "SELECT COUNT(*) as c FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.batch_id JOIN \"User\" u ON a.\"studentId\"=u.user_id WHERE TRUE",
    );
    let mut data_query = QueryBuilder::new(
        r#"SELECT a.attendance_log_id AS id, a."studentId", a."batchId", a."scheduleId",
                  a."scheduleStartTime", a."scheduleEndTime", a."scheduleGraceMinutes",
                  a."shiftDate"::timestamptz, a."timeIn"::timestamptz, a."timeOut"::timestamptz,
                  a."photoInKey", a."photoOutKey", a."isIrregular", a."irregularReason", a.status::text,
                  a."recordedMinutes", a."creditedMinutes", a."reviewerId", a."reviewerRemarks",
                  a."reviewedAt"::timestamptz, a."createdAt"::timestamptz, u."fullName" AS student_name,
                  u."studentIdNo" AS student_no, u."requiredHours" AS student_required_hours,
                  u.role::text AS student_role, u.status = 'ACTIVE' AS student_active,
                  current_batch.technical_staff_id AS student_technical_staff_id
           FROM "AttendanceLog" a JOIN "Batch" b ON a."batchId" = b.batch_id
           JOIN "User" u ON a."studentId" = u.user_id
           LEFT JOIN "Batch" current_batch ON current_batch.batch_id = u."batchId"
           WHERE TRUE"#,
    );
    if scope.role == crate::scope::Role::Student {
        count_query
            .push(" AND a.\"studentId\" = ")
            .push_bind(&auth.0.sub);
        data_query
            .push(" AND a.\"studentId\" = ")
            .push_bind(&auth.0.sub);
    } else {
        scope.push_batch_scope(&mut count_query, "b");
        scope.push_batch_scope(&mut data_query, "b");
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
        .try_get("c")?;
    let clean_pending_count: i64 = if scope.role == crate::scope::Role::Student {
        0
    } else {
        let mut clean_query = QueryBuilder::new(
            "SELECT COUNT(*)::bigint FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" WHERE a.status='PENDING' AND a.\"timeOut\" IS NOT NULL AND a.\"isIrregular\"=false",
        );
        scope.push_batch_scope(&mut clean_query, "b");
        clean_query
            .build_query_scalar()
            .fetch_one(&state.db)
            .await?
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
    let mut page_student_ids = Vec::new();
    for row in &rows {
        if let Some(id) = row.try_get::<Option<String>, _>("scheduleId")? {
            page_schedule_ids.push(id);
        }
        let student_id: String = row.try_get("studentId")?;
        if !page_student_ids.contains(&student_id) {
            page_student_ids.push(student_id);
        }
    }
    let scheds = sqlx::query("SELECT schedule_id AS id,label,\"startTime\",\"endTime\",\"graceMinutes\",\"batchId\",\"isActive\",\"createdAt\"::timestamptz FROM \"Schedule\" WHERE schedule_id = ANY($1)")
        .bind(&page_schedule_ids)
        .fetch_all(&state.db)
        .await?;
    let student_credit_rows = duty::scoped_completion_query(&scope, &page_student_ids)
        .build()
        .fetch_all(&state.db)
        .await?;
    let mut student_completion = HashMap::new();
    for credit_row in student_credit_rows {
        let sid: String = credit_row.try_get("studentId")?;
        let minutes: i64 = credit_row.try_get("minutes")?;
        let pending: bool = credit_row.try_get("pending")?;
        student_completion.insert(sid, (minutes, pending));
    }
    let mut sched_map = HashMap::new();
    for s in scheds {
        let id: String = s.try_get("id")?;
        sched_map.insert(
            id.clone(),
            json!({
                "id": id,
                "label": s.try_get::<String, _>("label")?,
                "startTime": s.try_get::<String, _>("startTime")?,
                "endTime": s.try_get::<String, _>("endTime")?,
                "graceMinutes": s.try_get::<i32, _>("graceMinutes")?,
                "batchId": s.try_get::<String, _>("batchId")?,
                "isActive": s.try_get::<bool, _>("isActive")?,
                "createdAt": s.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            }),
        );
    }

    let items = rows
        .into_iter()
        .map(|r| {
            let sid: Option<String> = r.try_get("scheduleId")?;
            let mut sched = sid.as_ref().and_then(|s| sched_map.get(s)).cloned();
            if let (Some(schedule), Some(start), Some(end), Some(grace)) = (
                sched.as_mut(),
                r.try_get::<Option<String>, _>("scheduleStartTime")?,
                r.try_get::<Option<String>, _>("scheduleEndTime")?,
                r.try_get::<Option<i32>, _>("scheduleGraceMinutes")?,
            ) {
                schedule["startTime"] = json!(start);
                schedule["endTime"] = json!(end);
                schedule["graceMinutes"] = json!(grace);
            }
            let student_id: String = r.try_get("studentId")?;
            let recorded_minutes = r.try_get::<i32, _>("recordedMinutes")?;
            let credited_minutes = r.try_get::<i32, _>("creditedMinutes")?;
            let (student_credited_minutes, pending_tasks) =
                student_completion.get(&student_id).copied().unwrap_or_default();
            let student_required_hours: f64 = r.try_get("student_required_hours")?;
            let student_required_minutes = duty::required_hours_to_minutes(student_required_hours);
            let student_role: String = r.try_get("student_role")?;
            let technical_staff_id: Option<String> = r.try_get("student_technical_staff_id")?;
            let accreditation_eligible = crate::scope::Role::parse(&student_role)
                == Some(crate::scope::Role::Student)
                && scope.can_access_attendance_record(&student_id, technical_staff_id.as_deref())
                && duty::completion_eligible(
                    r.try_get("student_active")?,
                    student_credited_minutes,
                    student_required_minutes,
                    pending_tasks,
                );
            Ok::<_, sqlx::Error>(json!({
                "id": r.try_get::<String, _>("id")?,
                "studentId": student_id,
                "batchId": r.try_get::<String, _>("batchId")?,
                "scheduleId": sid,
                "schedule": sched,
                "shiftDate": r.try_get::<chrono::DateTime<Utc>, _>("shiftDate")?.to_rfc3339(),
                "timeIn": r.try_get::<chrono::DateTime<Utc>, _>("timeIn")?.to_rfc3339(),
                "timeOut": r.try_get::<Option<chrono::DateTime<Utc>>, _>("timeOut")?.map(|d| d.to_rfc3339()),
                "photoInKey": r.try_get::<String, _>("photoInKey")?,
                "photoOutKey": r.try_get::<Option<String>, _>("photoOutKey")?,
                "isIrregular": r.try_get::<bool, _>("isIrregular")?,
                "irregularReason": r.try_get::<Option<String>, _>("irregularReason")?,
                "status": r.try_get::<String, _>("status")?,
                "recordedMinutes": recorded_minutes,
                "creditedMinutes": credited_minutes,
                "recordedHours": duty::minutes_to_hours(recorded_minutes as i64),
                "creditedHours": duty::minutes_to_hours(credited_minutes as i64),
                "reviewerId": r.try_get::<Option<String>, _>("reviewerId")?,
                "reviewerRemarks": r.try_get::<Option<String>, _>("reviewerRemarks")?,
                "reviewedAt": r.try_get::<Option<chrono::DateTime<Utc>>, _>("reviewedAt")?.map(|d| d.to_rfc3339()),
                "createdAt": r.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
                "student": {
                    "id": student_id,
                    "fullName": r.try_get::<String, _>("student_name")?,
                    "studentIdNo": r.try_get::<Option<String>, _>("student_no")?,
                    "creditedMinutes": student_credited_minutes,
                    "requiredMinutes": student_required_minutes,
                    "accreditationEligible": accreditation_eligible,
                }
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;

    Ok(Json(json!({
        "items": items,
        "schedules": schedules_json,
        "total": total,
        "cleanPendingCount": clean_pending_count,
        "page": page,
        "pageSize": page_size,
    })))
}

async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<Response> {
    auth.scope()?.require_student()?;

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
                let prepared = EvidenceStorage::prepare_multipart_upload(
                    &mut field,
                    AllowedMedia::ImageOnly,
                    "Time-In and Time-Out photos must be valid images up to 5 MB.",
                )
                .await?;
                photo = Some((prepared.bytes, prepared.ext));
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
    let photo_hash = duty::photo_sha256(&photo_bytes);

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
    let outcome = duty::time_in(
        &state.db,
        &state.storage,
        duty::TimeInInput {
            student_id: &auth.0.sub,
            batch_id: &batch_id,
            schedule_id: &sid,
            shift_date: &sd,
            photo_bytes: &photo_bytes,
            photo_ext,
            photo_hash: &photo_hash,
        },
    )
    .await?;
    let current_duty =
        current_duty_payload(&state, &auth.0.sub, auth.0.batch_id.as_deref()).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "receipt": {"id": outcome.id, "action": "TIME_IN", "confirmedAt": outcome.confirmed_at.to_rfc3339()},
            "attendance": attendance_json(&outcome.row)?,
            "currentDuty": current_duty
        })),
    )
        .into_response())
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
    let outcome = duty::time_out(
        &state.db,
        &state.storage,
        duty::TimeOutInput {
            student_id: &auth.0.sub,
            attendance_id: &aid,
            photo_bytes: &photo_bytes,
            photo_ext,
            photo_hash: &photo_hash,
        },
    )
    .await?;
    let current_duty =
        current_duty_payload(&state, &auth.0.sub, auth.0.batch_id.as_deref()).await?;
    Ok(Json(json!({
        "receipt": {"id": outcome.id, "action": "TIME_OUT", "confirmedAt": outcome.confirmed_at.to_rfc3339()},
        "attendance": attendance_json(&outcome.row)?,
        "currentDuty": current_duty
    }))
    .into_response())
}

async fn review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    #[derive(Deserialize)]
    struct B {
        status: String,
        remarks: Option<String>,
    }
    let b: B = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Rejection remarks are mandatory.".into()))?;
    let updated = duty::review(
        &state.db,
        &scope,
        &id,
        &b.status,
        b.remarks.as_deref().unwrap_or(""),
    )
    .await?;
    Ok(Json(json!({"attendance": attendance_json(&updated)?})))
}

async fn approve_clean(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    let approved_count = duty::approve_clean(&state.db, &scope).await?;
    Ok(Json(json!({"approvedCount": approved_count})))
}

async fn approve_selected(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let scope = auth.scope()?;
    #[derive(Deserialize)]
    struct BodyPayload {
        ids: Vec<String>,
        remarks: Option<HashMap<String, String>>,
    }
    let payload: BodyPayload = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Select at least one attendance record.".into()))?;
    match duty::approve_selected(&state.db, &scope, &payload.ids, payload.remarks.as_ref()).await? {
        duty::ApproveSelectedOutcome::Approved { approved_count, ids } => {
            Ok((StatusCode::OK, Json(json!({ "approvedCount": approved_count, "ids": ids }))).into_response())
        }
        duty::ApproveSelectedOutcome::Conflict { non_qualifying } => {
            let details: Vec<String> = non_qualifying
                .iter()
                .map(|item| format!("{} ({})", item.student_name, item.reason))
                .collect();
            Ok((
                StatusCode::CONFLICT,
                Json(json!({
                    "error": format!(
                        "Cannot bulk-approve: {} non-qualifying shift{}: {}",
                        non_qualifying.len(),
                        if non_qualifying.len() == 1 { "" } else { "s" },
                        details.join("; ")
                    ),
                    "nonQualifying": non_qualifying,
                })),
            )
                .into_response())
        }
    }
}

async fn correct(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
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
    let updated = duty::correct(&state.db, &scope, &id, time_in, time_out, &b.reason).await?;
    Ok(Json(json!({"attendance": attendance_json(&updated)?})))
}

async fn escalate(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    #[derive(Deserialize)]
    struct B {
        summary: String,
        #[serde(rename = "policyDetails")]
        policy_details: String,
    }
    let b: B = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Summary and policy details are required.".into()))?;
    let esc = duty::escalate(&state.db, &scope, &id, &b.summary, &b.policy_details).await?;
    Ok((StatusCode::CREATED, Json(json!({"escalation": {
        "id": esc.try_get::<String, _>("id")?,
        "sourceType": esc.try_get::<String, _>("sourceType")?,
        "sourceId": esc.try_get::<String, _>("sourceId")?,
        "raisedById": esc.try_get::<String, _>("raisedById")?,
        "studentId": esc.try_get::<String, _>("studentId")?,
        "summary": esc.try_get::<String, _>("summary")?,
        "policyDetails": esc.try_get::<String, _>("policyDetails")?,
        "status": esc.try_get::<String, _>("status")?,
        "rulingNote": esc.try_get::<Option<String>, _>("rulingNote")?,
        "ruledById": esc.try_get::<Option<String>, _>("ruledById")?,
        "ruledAt": esc.try_get::<Option<chrono::DateTime<Utc>>, _>("ruledAt")?.map(|d| d.to_rfc3339()),
        "createdAt": esc.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
    }}))).into_response())
}

async fn accreditation_pdf(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AccredPdfQuery>,
) -> Result<Response> {
    let scope = auth.scope()?;
    let student_id = q.student_id.unwrap_or_else(|| auth.0.sub.clone());
    let mut tx = state.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;
    // access check
    let student = sqlx::query(
        r#"SELECT u."fullName", u."studentIdNo", u.program, u.section, u."requiredHours",
                  u.role::text, u.status = 'ACTIVE' AS active, b.technical_staff_id
           FROM "User" u LEFT JOIN "Batch" b ON b.batch_id = u."batchId" WHERE u.user_id = $1"#,
    )
    .bind(&student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let role: String = student.try_get("role")?;
    if crate::scope::Role::parse(&role) != Some(crate::scope::Role::Student) {
        return Err(AppError::NotFound);
    }
    let coord: Option<String> = student.try_get("technical_staff_id")?;
    if !scope.can_access_attendance_record(&student_id, coord.as_deref()) {
        return Err(AppError::NotFound);
    }
    let full_name: String = student.try_get("fullName")?;
    let student_id_no: Option<String> = student.try_get("studentIdNo")?;
    let program: Option<String> = student.try_get("program")?;
    let section: Option<String> = student.try_get("section")?;
    let required_hours: f64 = student.try_get("requiredHours")?;
    if duty::scoped_completion(
        &mut tx,
        &scope,
        &student_id,
        student.try_get("active")?,
        required_hours,
    )
    .await?
    .is_none()
    {
        return Err(AppError::Conflict(
            "Accreditation is available only for completed students.".into(),
        ));
    }

    let mut logs = QueryBuilder::new(
        r#"SELECT a."shiftDate"::date::text AS "shiftDate", a."timeIn"::timestamptz, a."timeOut"::timestamptz,
                  a."creditedMinutes", a."isIrregular"
           FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id = a."batchId" WHERE a."studentId" = "#,
    );
    logs.push_bind(&student_id)
        .push(r#" AND a.status = 'APPROVED' AND a."timeOut" IS NOT NULL"#);
    scope.push_batch_scope(&mut logs, "b");
    let logs = logs
        .push(r#" ORDER BY a."shiftDate" ASC"#)
        .build()
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;

    let mut log_list = Vec::new();
    for r in logs {
        let shift: String = r.try_get("shiftDate")?;
        let ti: chrono::DateTime<Utc> = r.try_get("timeIn")?;
        let to: Option<chrono::DateTime<Utc>> = r.try_get("timeOut")?;
        let credited_minutes: i32 = r.try_get("creditedMinutes")?;
        let irregular: bool = r.try_get("isIrregular")?;
        log_list.push(crate::pdf::AccreditationLog {
            shift_date: shift,
            time_in: ti
                .with_timezone(&duty::manila_tz())
                .format("%H:%M")
                .to_string(),
            time_out: to.map(|d| {
                d.with_timezone(&duty::manila_tz())
                    .format("%H:%M")
                    .to_string()
            }),
            credited_minutes,
            is_irregular: irregular,
        });
    }

    let filename = format!(
        "accreditation-{}.pdf",
        sanitize_pdf_filename_component(student_id_no.as_deref().unwrap_or(&student_id))
    );
    let pdf_bytes = generate_accreditation_pdf_async(
        crate::pdf::AccreditationStudent {
            full_name,
            student_id_no,
            program,
            section,
            required_hours,
        },
        log_list,
    )
    .await?;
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

async fn generate_accreditation_pdf_async(
    student: crate::pdf::AccreditationStudent,
    logs: Vec<crate::pdf::AccreditationLog>,
) -> Result<Vec<u8>> {
    tokio::task::spawn_blocking(move || crate::pdf::generate_accreditation_pdf(&student, &logs))
        .await
        .map_err(|error| AppError::Internal(error.to_string()))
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
    use super::{accreditation_pdf, live_duty_scope_matches, AccredPdfQuery};
    use crate::duty::{
        apply_credit_rounding, ensure_approval_has_time_out, is_overdue_time_out, manila_tz,
        require_pending_attendance, resolve_credited_minutes, schedule_capped_recorded_minutes,
    };
    use crate::error::AppError;
    use axum::extract::Query;

    #[tokio::test]
    async fn accreditation_requires_active_student_and_credit_within_staff_scope() {
        let db = crate::duty::tests::test_pool(2).await;
        let staff = uuid::Uuid::new_v4().to_string();
        let student = uuid::Uuid::new_v4().to_string();
        let batch = uuid::Uuid::new_v4().to_string();
        let former_batch = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "updatedAt")
               VALUES ($1, $1 || '@test.local', 'hash', 'Staff', 'ADMIN', 'ACTIVE', NOW())"#,
        ).bind(&staff).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "Batch" (batch_id, name, section, "academicYear", technical_staff_id, "updatedAt")
               VALUES ($1, $1, 'A', '2026-2027', $3, NOW()), ($2, $2, 'A', '2026-2027', NULL, NOW())"#,
        ).bind(&batch).bind(&former_batch).bind(&staff).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "passwordHash", "fullName", status, "batchId", "requiredHours", "updatedAt")
               VALUES ($1, $1 || '@test.local', 'hash', 'Student', 'SUSPENDED', $2, 1, NOW())"#,
        ).bind(&student).bind(&batch).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "AttendanceLog" (attendance_log_id, "studentId", "batchId", "shiftDate", "timeIn", "timeOut", "photoInKey", status, "creditedMinutes", "updatedAt")
               VALUES ($1 || '-old', $1, $2, '2026-01-01', '2026-01-01 08:00', '2026-01-01 09:00', 'test', 'APPROVED', 60, NOW()),
                      ($1 || '-current', $1, $3, '2026-01-02', '2026-01-02 08:00', '2026-01-02 09:00', 'test', 'APPROVED', 60, NOW())"#,
        ).bind(&student).bind(&former_batch).bind(&batch).execute(&db).await.unwrap();

        let (state, auth) = crate::duty::tests::test_actor(db.clone(), &staff, "ADMIN").await;
        let request = || {
            accreditation_pdf(
                state.clone(),
                auth.clone(),
                Query(AccredPdfQuery {
                    student_id: Some(student.clone()),
                }),
            )
        };
        let suspended = request().await;
        sqlx::query(r#"UPDATE "User" SET status = 'ACTIVE' WHERE user_id = $1"#)
            .bind(&student)
            .execute(&db)
            .await
            .unwrap();
        let eligible = request().await;
        sqlx::query(r#"DELETE FROM "AttendanceLog" WHERE attendance_log_id = $1 || '-current'"#)
            .bind(&student)
            .execute(&db)
            .await
            .unwrap();
        let only_former_batch_credit = request().await;

        sqlx::query(r#"DELETE FROM "User" WHERE user_id = $1"#)
            .bind(&student)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "Batch" WHERE batch_id IN ($1, $2)"#)
            .bind(&batch)
            .bind(&former_batch)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "User" WHERE user_id = $1"#)
            .bind(&staff)
            .execute(&db)
            .await
            .unwrap();

        assert!(matches!(suspended, Err(AppError::Conflict(_))));
        assert!(eligible.unwrap().status().is_success());
        assert!(matches!(
            only_former_batch_credit,
            Err(AppError::Conflict(_))
        ));
    }

    #[tokio::test]
    async fn accreditation_pdf_is_built_on_blocking_pool() {
        let bytes = super::generate_accreditation_pdf_async(
            crate::pdf::AccreditationStudent {
                full_name: "Test Student".into(),
                student_id_no: Some("ID-1".into()),
                program: Some("BSIT".into()),
                section: Some("4A".into()),
                required_hours: 100.0,
            },
            vec![crate::pdf::AccreditationLog {
                shift_date: "2026-12-01".into(),
                time_in: "08:00".into(),
                time_out: Some("17:00".into()),
                credited_minutes: 480,
                is_irregular: false,
            }],
        )
        .await
        .unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
    }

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
    fn exact_minutes_preserves_whole_minutes() {
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 74), 74);
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 20), 20);
        assert_eq!(apply_credit_rounding("EXACT_MINUTES", 0), 0);
    }

    #[test]
    fn round_down_15_floors_to_quarter() {
        assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 66), 60);
        assert_eq!(apply_credit_rounding("ROUND_DOWN_15", 75), 75);
    }

    #[test]
    fn round_up_15_ceils_to_quarter() {
        assert_eq!(apply_credit_rounding("ROUND_UP_15", 66), 75);
        assert_eq!(apply_credit_rounding("ROUND_UP_15", 0), 0);
    }

    #[test]
    fn nearest_quarter_rounds() {
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 67), 60);
        assert_eq!(apply_credit_rounding("NEAREST_QUARTER", 68), 75);
    }

    #[test]
    fn unknown_rule_defaults_exact() {
        assert_eq!(apply_credit_rounding("NOPE", 141), 141);
    }

    #[test]
    fn manila_shift_day_is_stored_as_local_midnight() {
        let parsed = chrono::DateTime::parse_from_rfc3339("2026-11-26T16:30:00Z").unwrap();
        let day = parsed.with_timezone(&manila_tz()).date_naive();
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
    fn approval_uses_capped_recorded_minutes_with_rounding() {
        let time_in = chrono::DateTime::parse_from_rfc3339("2026-11-26T00:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        // Late Time-Out 10h later, but recordedMinutes was capped at 246m (4h 06m).
        let time_out = Some(time_in + chrono::Duration::hours(10));
        assert_eq!(
            resolve_credited_minutes("ROUND_DOWN_15", time_in, time_out, 246, false),
            240
        );
        assert_eq!(
            resolve_credited_minutes("EXACT_MINUTES", time_in, time_out, 246, false),
            246
        );
        // A reviewed zero remains zero; a just-set Time-Out can recover elapsed time.
        assert_eq!(
            resolve_credited_minutes("NEAREST_QUARTER", time_in, time_out, 0, false),
            0
        );
        assert_eq!(
            resolve_credited_minutes("NEAREST_QUARTER", time_in, time_out, 0, true),
            600
        );
        assert_eq!(
            resolve_credited_minutes("NEAREST_QUARTER", time_in, time_out, -1, false),
            600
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
    fn schedule_window_caps_recorded_and_credited_minutes() {
        let time_in = chrono::DateTime::parse_from_rfc3339("2026-11-26T08:00:00+08:00")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let time_out = chrono::DateTime::parse_from_rfc3339("2026-11-26T14:00:00+08:00")
            .unwrap()
            .with_timezone(&chrono::Utc);
        let (recorded, outside_window) =
            schedule_capped_recorded_minutes(time_in, Some(time_out), Some(("08:00", "12:00", 0)));

        assert!(outside_window);
        assert_eq!(recorded, 240);
        assert_eq!(
            resolve_credited_minutes("EXACT_MINUTES", time_in, Some(time_out), recorded, false),
            240
        );
        // Sub-minute seconds floor to whole completed minutes (20m 59s -> 20m, 45s -> 0m).
        assert_eq!(
            schedule_capped_recorded_minutes(
                time_in,
                Some(time_in + chrono::Duration::seconds(20 * 60 + 59)),
                None
            ),
            (20, false)
        );
        assert_eq!(
            schedule_capped_recorded_minutes(
                time_in,
                Some(time_in + chrono::Duration::seconds(45)),
                None
            ),
            (0, false)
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
            schedule_capped_recorded_minutes(time_in, Some(manila_time("12:15")), schedule),
            (255, false)
        );
        assert_eq!(
            schedule_capped_recorded_minutes(time_in, Some(manila_time("18:00")), schedule),
            (240, true)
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

    #[test]
    fn attendance_json_preserves_nulls_and_errors_on_bad_columns() {
        use super::super::row_test_support::{MockCol, MockRow};
        use super::attendance_json;
        use chrono::Utc;

        let now = Utc::now();
        let mut row = MockRow::from_pairs([
            ("id", MockCol::Str("att1".into())),
            ("studentId", MockCol::Str("s1".into())),
            ("batchId", MockCol::Str("b1".into())),
            ("scheduleId", MockCol::OptStr(None)),
            ("shiftDate", MockCol::Dt(now)),
            ("timeIn", MockCol::Dt(now)),
            ("timeOut", MockCol::OptDt(None)),
            ("photoInKey", MockCol::Str("k1".into())),
            ("photoOutKey", MockCol::OptStr(None)),
            ("isIrregular", MockCol::Bool(false)),
            ("irregularReason", MockCol::OptStr(None)),
            ("status", MockCol::Str("PENDING".into())),
            ("recordedMinutes", MockCol::OptI32(Some(240))),
            ("creditedMinutes", MockCol::OptI32(Some(0))),
            ("reviewerId", MockCol::OptStr(None)),
            ("reviewerRemarks", MockCol::OptStr(None)),
            ("reviewedAt", MockCol::OptDt(None)),
            ("correctedById", MockCol::OptStr(None)),
            ("correctionReason", MockCol::OptStr(None)),
            ("correctedAt", MockCol::OptDt(None)),
            ("createdAt", MockCol::Dt(now)),
            ("updatedAt", MockCol::Dt(now)),
        ]);
        let mapped = attendance_json(&row).expect("valid attendance row should map");
        assert!(mapped["timeOut"].is_null());
        assert_eq!(mapped["recordedMinutes"], 240);
        assert_eq!(mapped["recordedHours"], 4.0);

        row.insert("recordedMinutes", MockCol::Str("bad".into()));
        assert!(matches!(
            attendance_json(&row),
            Err(sqlx::Error::ColumnDecode { .. })
        ));
        row.remove("recordedMinutes");
        assert!(matches!(
            attendance_json(&row),
            Err(sqlx::Error::ColumnNotFound(col)) if col == "recordedMinutes"
        ));
    }
}
