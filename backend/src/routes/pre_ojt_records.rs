use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::scope::{ActorScope, Role};
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::header;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgConnection, Postgres, QueryBuilder, Row};

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum RecordKind {
    Certificate,
    DailyTimeRecord,
    OjtLog,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordQuery {
    student_id: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new().route("/api/pre-ojt-records/:kind", get(pre_ojt_record))
}

fn target_student<'a>(scope: &'a ActorScope<'_>, student_id: Option<&'a str>) -> Result<&'a str> {
    if scope.role == Role::Student {
        return match student_id {
            None => Ok(scope.user_id),
            Some(id) if id == scope.user_id => Ok(scope.user_id),
            _ => Err(AppError::NotFound),
        };
    }
    student_id
        .filter(|id| !id.trim().is_empty() && id.len() <= 128)
        .ok_or_else(|| AppError::BadRequest("Choose a student.".into()))
}

async fn pre_ojt_record(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(kind): Path<RecordKind>,
    Query(query): Query<RecordQuery>,
) -> Result<Response> {
    let scope = auth.scope()?;
    let student_id = target_student(&scope, query.student_id.as_deref())?;
    let mut tx = state.db.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await?;

    let student = sqlx::query(
        r#"SELECT u."fullName", u."studentIdNo", u.program, u.section, u."requiredHours",
                  u.role::text, u.status = 'ACTIVE' AS active, b.name AS "batchName", b.technical_staff_id
           FROM "User" u LEFT JOIN "Batch" b ON b.batch_id = u."batchId" WHERE u.user_id = $1"#,
    )
    .bind(student_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let role: String = student.try_get("role")?;
    let technical_staff_id: Option<String> = student.try_get("technical_staff_id")?;
    if Role::parse(&role) != Some(Role::Student)
        || !scope.can_access_attendance_record(student_id, technical_staff_id.as_deref())
    {
        return Err(AppError::NotFound);
    }

    let required_hours: f64 = student.try_get("requiredHours")?;
    let student_info = json!({
        "fullName": student.try_get::<String, _>("fullName")?,
        "studentIdNo": student.try_get::<Option<String>, _>("studentIdNo")?,
        "program": student.try_get::<Option<String>, _>("program")?,
        "section": student.try_get::<Option<String>, _>("section")?,
        "batchName": student.try_get::<Option<String>, _>("batchName")?,
    });
    let document = match kind {
        RecordKind::Certificate => {
            certificate(
                &mut tx,
                &scope,
                student_id,
                student.try_get("active")?,
                required_hours,
            )
            .await?
        }
        RecordKind::DailyTimeRecord => daily_time_record(&mut tx, &scope, student_id).await?,
        RecordKind::OjtLog => ojt_log(&mut tx, &scope, student_id).await?,
    };
    tx.commit().await?;
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(json!({
            "student": student_info,
            "generatedOn": Utc::now().with_timezone(&crate::duty::manila_tz()).date_naive(),
            "document": document,
        })),
    )
        .into_response())
}

async fn certificate(
    conn: &mut PgConnection,
    scope: &ActorScope<'_>,
    student_id: &str,
    active: bool,
    required_hours: f64,
) -> Result<Value> {
    let completion =
        crate::duty::scoped_completion(conn, scope, student_id, active, required_hours)
            .await?
            .ok_or_else(ineligible_certificate)?;
    Ok(json!({
        "kind": "certificate",
        "creditedMinutes": completion.credited_minutes,
        "requiredMinutes": completion.required_minutes,
        "creditedHours": crate::duty::minutes_to_hours(completion.credited_minutes),
        "requiredHours": required_hours,
        "firstShiftDate": completion.first_shift,
        "lastShiftDate": completion.last_shift,
    }))
}

fn ineligible_certificate() -> AppError {
    AppError::Conflict("A certificate requires a verified Student, sufficient Accredited Hours within your scope, and acceptance of all assigned Tasks.".into())
}

async fn daily_time_record(
    conn: &mut PgConnection,
    scope: &ActorScope<'_>,
    student_id: &str,
) -> Result<Value> {
    let mut query = QueryBuilder::<Postgres>::new(
        r#"SELECT a.attendance_log_id AS id, a."shiftDate"::date, a."timeIn"::timestamptz, a."timeOut"::timestamptz,
                  a.status::text, a."recordedMinutes", CASE WHEN a.status = 'APPROVED' THEN a."creditedMinutes" ELSE 0 END AS "creditedMinutes"
           FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id = a."batchId" WHERE a."studentId" = "#,
    );
    query.push_bind(student_id);
    scope.push_batch_scope(&mut query, "b");
    query.push(r#" ORDER BY a."shiftDate", a."timeIn", a.attendance_log_id"#);
    let records = query.build().fetch_all(conn).await?;
    let mut entries = Vec::with_capacity(records.len());
    for row in records {
        let recorded_minutes: i32 = row.try_get("recordedMinutes")?;
        let credited_minutes: i32 = row.try_get("creditedMinutes")?;
        entries.push(json!({
            "id": row.try_get::<String, _>("id")?,
            "shiftDate": row.try_get::<NaiveDate, _>("shiftDate")?,
            "timeIn": row.try_get::<chrono::DateTime<Utc>, _>("timeIn")?,
            "timeOut": row.try_get::<Option<chrono::DateTime<Utc>>, _>("timeOut")?,
            "status": row.try_get::<String, _>("status")?,
            "recordedMinutes": recorded_minutes,
            "creditedMinutes": credited_minutes,
            "recordedHours": crate::duty::minutes_to_hours(recorded_minutes as i64),
            "creditedHours": crate::duty::minutes_to_hours(credited_minutes as i64),
        }));
    }
    Ok(json!({"kind": "daily-time-record", "entries": entries}))
}

async fn ojt_log(
    conn: &mut PgConnection,
    scope: &ActorScope<'_>,
    student_id: &str,
) -> Result<Value> {
    // Only student work fields are selected. Review remarks and evidence are outside this record.
    let mut query = QueryBuilder::<Postgres>::new(
        r#"SELECT ta.task_assignment_id AS id, t.title, t.category, ta.status::text, latest.summary,
                  COALESCE(latest."submittedAt", ta."startedAt", ta."acceptedAt", ta."createdAt")::timestamptz AS activity_at
           FROM "TaskAssignment" ta JOIN "Task" t ON t.task_id = ta."taskId"
           LEFT JOIN LATERAL (SELECT s.summary, s."submittedAt" FROM "TaskSubmission" s
                WHERE s."assignmentId" = ta.task_assignment_id ORDER BY s.version DESC LIMIT 1) latest ON true
           WHERE ta."studentId" = "#,
    );
    query
        .push_bind(student_id)
        .push(" AND ta.status <> 'ASSIGNED'");
    scope.push_task_scope(&mut query, "t");
    if scope.role == Role::Admin {
        query.push(r#" AND (t."batchId" IS NULL OR EXISTS (SELECT 1 FROM "Batch" b WHERE b.batch_id = t."batchId""#);
        scope.push_batch_scope(&mut query, "b");
        query.push("))");
    }
    query.push(" ORDER BY activity_at, ta.task_assignment_id");
    let records = query.build().fetch_all(conn).await?;
    let mut entries = Vec::with_capacity(records.len());
    for row in records {
        entries.push(json!({
            "id": row.try_get::<String, _>("id")?,
            "activityAt": row.try_get::<chrono::DateTime<Utc>, _>("activity_at")?,
            "title": row.try_get::<String, _>("title")?,
            "category": row.try_get::<String, _>("category")?,
            "summary": row.try_get::<Option<String>, _>("summary")?,
            "status": row.try_get::<String, _>("status")?,
        }));
    }
    Ok(json!({"kind": "ojt-log", "entries": entries}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::duty::completion_eligible;

    #[test]
    fn certificate_requires_active_student_approved_target_and_accepted_tasks() {
        assert!(completion_eligible(true, 6000, 6000, false));
        assert!(!completion_eligible(true, 5999, 6000, false));
        assert!(!completion_eligible(true, 6000, 6000, true));
        assert!(!completion_eligible(false, 6000, 6000, false));
        assert!(!completion_eligible(true, 0, 0, false));
    }

    #[test]
    fn target_defaults_only_to_student_self_and_denies_cross_student_access() {
        let student = ActorScope {
            user_id: "one",
            role: Role::Student,
        };
        assert_eq!(target_student(&student, None).unwrap(), "one");
        assert_eq!(target_student(&student, Some("one")).unwrap(), "one");
        assert!(matches!(
            target_student(&student, Some("two")),
            Err(AppError::NotFound)
        ));
        let technical_staff = ActorScope {
            user_id: "technical-staff",
            role: Role::Admin,
        };
        assert!(matches!(
            target_student(&technical_staff, None),
            Err(AppError::BadRequest(_))
        ));
        assert!(technical_staff.can_access_attendance_record("one", Some("technical-staff")));
        assert!(!technical_staff.can_access_attendance_record("two", Some("other-staff")));
    }
}
