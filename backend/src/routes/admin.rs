use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::scope::fetch_batch_staff_for_share;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::{NaiveDate, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Row};
use validator::ValidateEmail;

#[derive(Deserialize, Default)]
struct PageQ {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    status: Option<String>,
    #[serde(rename = "batchId")]
    batch_id: Option<String>,
    program: Option<String>,
    section: Option<String>,
    #[serde(rename = "isActive")]
    is_active: Option<String>,
    unassigned: Option<bool>,
}

#[derive(Deserialize, Default)]
struct ReportsQuery {
    #[serde(rename = "type")]
    report_type: Option<String>,
    #[serde(rename = "batchId")]
    batch_id: Option<String>,
    section: Option<String>,
    program: Option<String>,
    status: Option<String>,
    #[serde(rename = "dateFrom")]
    date_from: Option<String>,
    #[serde(rename = "dateTo")]
    date_to: Option<String>,
    format: Option<String>,
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/audit", get(audit))
        .route("/api/admin/audit/export", get(audit_export))
        .route("/api/admin/overview", get(overview))
        .route("/api/admin/reports", get(reports))
        .route(
            "/api/admin/students",
            get(students_list).patch(students_patch),
        )
        .route(
            "/api/admin/students/import",
            post(crate::import::students_import),
        )
        .route("/api/admin/batches", get(batches_list).post(batches_create))
        .route("/api/admin/batches/:id", patch(batches_patch))
}

async fn audit(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<super::AuditQuery>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let technical_staff_scope = scope.technical_staff_id();
    Ok(Json(
        super::query_audit_logs(&state.db, &q, technical_staff_scope).await?,
    ))
}

async fn audit_export(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<super::AuditQuery>,
) -> Result<Response> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    super::export_audit_logs_csv(&state.db, &q, scope.technical_staff_id()).await
}

async fn overview(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let staff_scope = scope.technical_staff_id();
    let summary = sqlx::query_scalar(
        r#"WITH batches AS (
            SELECT batch_id FROM "Batch" WHERE $1::text IS NULL OR technical_staff_id=$1
        ), students AS (
            SELECT COUNT(*) AS total,
                COUNT(*) FILTER (WHERE u.status='PENDING_VERIFICATION') AS pending
            FROM "User" u WHERE u.role='STUDENT'
                AND ($1 IS NULL OR u."batchId" IN (SELECT batch_id FROM batches))
        ), attendance AS (
            SELECT COUNT(*) FILTER (WHERE a.status='PENDING') AS pending,
                COUNT(*) FILTER (WHERE a.status='ESCALATED') AS escalated,
                COALESCE(SUM(a."recordedMinutes"),0)::bigint AS recorded_minutes,
                COALESCE(SUM(a."creditedMinutes") FILTER (WHERE a.status='APPROVED'),0)::bigint AS credited_minutes,
                COALESCE(SUM(a."recordedMinutes") FILTER (WHERE a.status IN ('PENDING','ESCALATED')),0)::bigint AS pending_minutes
            FROM "AttendanceLog" a JOIN batches b ON b.batch_id=a."batchId"
        ), tasks AS (
            SELECT t.task_id FROM "Task" t WHERE $1 IS NULL OR t."createdById"=$1
                OR (t.origin='UNASSIGNED' AND t."batchId" IN (SELECT batch_id FROM batches))
        ), assignments AS (
            SELECT COUNT(*) AS total,
                COUNT(DISTINCT a."taskId") FILTER (WHERE a.status='SUBMITTED') AS pending
            FROM "TaskAssignment" a JOIN tasks t ON t.task_id=a."taskId"
        ), rooms AS (
            SELECT lab_room_id, "isActive" FROM "LabRoom" WHERE $1 IS NULL OR "assignedAdminId"=$1
        ), inspections AS (
            SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE i.status='SUBMITTED') AS pending
            FROM "Inspection" i JOIN rooms r ON r.lab_room_id=i."roomId"
        ), defects AS (
            SELECT COUNT(DISTINCT r.lab_room_id) AS rooms, COUNT(*) AS units
            FROM "ComputerUnit" u JOIN rooms r ON r.lab_room_id=u."roomId"
            WHERE r."isActive" AND u.condition IN ('NEEDS_MAINTENANCE','NEEDS_REPAIR')
        )
        SELECT jsonb_build_object(
            'studentsTotal',students.total, 'studentsPending',students.pending,
            'batchesTotal',(SELECT COUNT(*) FROM batches),
            'attendancePending',attendance.pending, 'attendanceEscalated',attendance.escalated,
            'tasksTotal',(SELECT COUNT(*) FROM tasks), 'tasksPendingReview',assignments.pending,
            'assignmentsTotal',assignments.total, 'inspectionsTotal',inspections.total,
            'inspectionsPendingReview',inspections.pending, 'defectRooms',defects.rooms,
            'flaggedUnits',defects.units,
            'dutyMinutes',attendance.recorded_minutes,
            'creditedMinutes',attendance.credited_minutes,
            'pendingMinutes',attendance.pending_minutes,
            'dutyHours',ROUND((attendance.recorded_minutes::numeric / 60.0), 2)::float8,
            'creditedHours',ROUND((attendance.credited_minutes::numeric / 60.0), 2)::float8,
            'pendingHours',ROUND((attendance.pending_minutes::numeric / 60.0), 2)::float8
        ) FROM students, attendance, assignments, inspections, defects"#,
    )
    .bind(staff_scope);
    let unfiltered = ReportsQuery::default();
    let (mut summary, daily_activity, batch_progress): (serde_json::Value, _, _) = tokio::try_join!(
        summary.fetch_one(&state.db),
        super::daily_activity(&state.db, staff_scope),
        batch_duty_progress(&state.db, staff_scope, &unfiltered, None, None),
    )?;
    summary["dailyActivity"] = json!(daily_activity);
    summary["batchDutyProgress"] = json!(batch_progress);
    Ok(Json(summary))
}

async fn batch_duty_progress(
    db: &sqlx::PgPool,
    staff_scope: Option<&str>,
    filters: &ReportsQuery,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
) -> std::result::Result<Vec<serde_json::Value>, sqlx::Error> {
    sqlx::query_scalar(
        r#"WITH batches AS (
            SELECT batch_id, name FROM "Batch"
            WHERE ($1::text IS NULL OR technical_staff_id=$1) AND ($2::text IS NULL OR batch_id=$2)
        ), approved AS (
            SELECT a."studentId", SUM(a."creditedMinutes")::bigint AS minutes
            FROM "AttendanceLog" a JOIN batches b ON b.batch_id=a."batchId"
            WHERE a.status='APPROVED'
                AND ($5::date IS NULL OR a."shiftDate"::date >= $5)
                AND ($6::date IS NULL OR a."shiftDate"::date <= $6)
            GROUP BY a."studentId"
        )
        SELECT jsonb_build_object(
            'batchId', b.batch_id, 'batchName', b.name,
            'totalStudents', COUNT(u.user_id),
            'completedCount', COUNT(u.user_id) FILTER (
                WHERE u."requiredHours" > 0
                  AND COALESCE(approved.minutes,0) >= ROUND(u."requiredHours" * 60)
                  AND NOT EXISTS (
                      SELECT 1 FROM "TaskAssignment" ta
                      WHERE ta."studentId" = u.user_id AND ta.status <> 'ACCEPTED'
                  )
            ),
            'avgHours', COALESCE(AVG(COALESCE(approved.minutes,0)::float8 / 60.0),0),
            'avgCreditedMinutes', COALESCE(ROUND(AVG(COALESCE(approved.minutes,0))), 0)::bigint,
            'targetHours', COALESCE((SELECT "requiredPreOjtHours" FROM "SystemConfig" WHERE system_config_id='singleton'),100.0),
            'targetMinutes', ROUND(COALESCE((SELECT "requiredPreOjtHours" FROM "SystemConfig" WHERE system_config_id='singleton'),100.0) * 60)::bigint
        )
        FROM batches b
        LEFT JOIN "User" u ON u."batchId"=b.batch_id AND u.role='STUDENT'
            AND ($3::text IS NULL OR u.section=$3) AND ($4::text IS NULL OR u.program=$4)
        LEFT JOIN approved ON approved."studentId"=u.user_id
        GROUP BY b.batch_id, b.name
        HAVING ($3 IS NULL AND $4 IS NULL) OR COUNT(u.user_id)>0
        ORDER BY b.name"#,
    )
    .bind(staff_scope)
    .bind(filters.batch_id.as_deref())
    .bind(filters.section.as_deref().filter(|s| !s.is_empty()))
    .bind(filters.program.as_deref().filter(|s| !s.is_empty()))
    .bind(date_from)
    .bind(date_to)
    .fetch_all(db)
    .await
}

fn admin_can_assign_student(
    current_batch_coordinator: Option<&str>,
    target_batch_coordinator: Option<&str>,
    admin_id: &str,
) -> bool {
    current_batch_coordinator.is_none_or(|coordinator| coordinator == admin_id)
        && target_batch_coordinator.is_none_or(|coordinator| coordinator == admin_id)
        && (current_batch_coordinator.is_some() || target_batch_coordinator == Some(admin_id))
}

fn apply_report_limit(
    query: &mut QueryBuilder<'_, sqlx::Postgres>,
    is_export: bool,
    page_size: i64,
    skip: i64,
) {
    if is_export {
        query.push(" LIMIT 10000");
    } else {
        query
            .push(" LIMIT ")
            .push_bind(page_size)
            .push(" OFFSET ")
            .push_bind(skip);
    }
}

async fn reports(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<ReportsQuery>,
) -> Result<Response> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let (page, page_size, skip) = super::normalize_pagination(q.page, q.page_size)?;
    let kind = q.report_type.clone();
    let fmt = q
        .format
        .clone()
        .unwrap_or_else(|| "json".into())
        .to_ascii_lowercase();
    let is_export = fmt == "csv" || fmt == "pdf";

    // role scoping: ADMIN sees only their coordinated batches / created tasks
    let admin_scope = auth.0.role == "ADMIN";
    let parse_date = |value: Option<&String>| -> Result<Option<NaiveDate>> {
        match value.map(|s| s.trim()).filter(|s| !s.is_empty()) {
            Some(raw) => NaiveDate::parse_from_str(raw, "%Y-%m-%d")
                .map(Some)
                .map_err(|_| AppError::BadRequest("Invalid report date.".into())),
            None => Ok(None),
        }
    };
    let date_from = parse_date(q.date_from.as_ref())?;
    let date_to = parse_date(q.date_to.as_ref())?;

    let (rows, total): (Vec<ReportRow>, i64) = match kind.as_deref() {
        Some("task-progress") => {
            let mut data_query = QueryBuilder::new(
                "SELECT COALESCE(b.name,'Unassigned batch') AS batch, COALESCE(NULLIF(u.section,''), b.section, '') AS section, 'Task Progress' AS metric, a.status::text AS value, u.\"fullName\" || ' - ' || t.title AS label FROM \"TaskAssignment\" a JOIN \"Task\" t ON t.task_id=a.\"taskId\" JOIN \"User\" u ON u.user_id=a.\"studentId\" LEFT JOIN \"Batch\" b ON b.batch_id=COALESCE(t.\"batchId\", u.\"batchId\") WHERE TRUE",
            );
            let mut count_query = QueryBuilder::new(
                "SELECT COUNT(*) AS c FROM \"TaskAssignment\" a JOIN \"Task\" t ON t.task_id=a.\"taskId\" JOIN \"User\" u ON u.user_id=a.\"studentId\" LEFT JOIN \"Batch\" b ON b.batch_id=COALESCE(t.\"batchId\", u.\"batchId\") WHERE TRUE",
            );
            if admin_scope {
                scope.push_task_scope(&mut data_query, "t");
                scope.push_task_scope(&mut count_query, "t");
            }
            if let Some(s) = &q.status {
                if [
                    "ASSIGNED",
                    "IN_PROGRESS",
                    "SUBMITTED",
                    "RETURNED",
                    "ACCEPTED",
                ]
                .contains(&s.as_str())
                {
                    data_query.push(" AND a.status::text=").push_bind(s);
                    count_query.push(" AND a.status::text=").push_bind(s);
                }
            }
            if let Some(bid) = &q.batch_id {
                data_query
                    .push(" AND COALESCE(t.\"batchId\", u.\"batchId\")=")
                    .push_bind(bid);
                count_query
                    .push(" AND COALESCE(t.\"batchId\", u.\"batchId\")=")
                    .push_bind(bid);
            }
            if let Some(section) = q
                .section
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                data_query.push(" AND u.section=").push_bind(section);
                count_query.push(" AND u.section=").push_bind(section);
            }
            for query in [&mut data_query, &mut count_query] {
                if let Some(d) = date_from {
                    query
                        .push(" AND (a.\"createdAt\" AT TIME ZONE 'UTC') >= (")
                        .push_bind(d)
                        .push("::date::timestamp AT TIME ZONE 'Asia/Manila')");
                }
                if let Some(d) = date_to {
                    query
                        .push(" AND (a.\"createdAt\" AT TIME ZONE 'UTC') < ((")
                        .push_bind(d)
                        .push("::date + 1)::timestamp AT TIME ZONE 'Asia/Manila')");
                }
            }
            let total = count_query
                .build()
                .fetch_one(&state.db)
                .await?
                .try_get("c")?;
            data_query.push(" ORDER BY a.\"createdAt\" DESC, a.task_assignment_id ASC");
            apply_report_limit(&mut data_query, is_export, page_size, skip);
            (
                report_rows(data_query.build().fetch_all(&state.db).await?, false)?,
                total,
            )
        }
        Some("lab-equipment") => {
            let mut data_query = QueryBuilder::new(
                "SELECT '' AS batch, '' AS section, 'Lab Equipment' AS metric, u.condition::text AS value, r.name || ' - ' || u.\"unitCode\" AS label FROM \"ComputerUnit\" u JOIN \"LabRoom\" r ON r.lab_room_id=u.\"roomId\" WHERE TRUE",
            );
            let mut count_query = QueryBuilder::new(
                "SELECT COUNT(*) AS c FROM \"ComputerUnit\" u JOIN \"LabRoom\" r ON r.lab_room_id=u.\"roomId\" WHERE TRUE",
            );
            if admin_scope {
                scope.push_room_scope(&mut data_query, "r");
                scope.push_room_scope(&mut count_query, "r");
            }
            let total = count_query
                .build()
                .fetch_one(&state.db)
                .await?
                .try_get("c")?;
            data_query.push(" ORDER BY r.name ASC, u.\"unitCode\" ASC");
            apply_report_limit(&mut data_query, is_export, page_size, skip);
            (
                report_rows(data_query.build().fetch_all(&state.db).await?, false)?,
                total,
            )
        }
        Some("attendance" | "duty-hours") => {
            let mut data_query = QueryBuilder::new(
                "SELECT b.name AS batch, b.section AS section, 'Attendance' AS metric, (a.\"recordedMinutes\" / 60)::text || 'h ' || LPAD((a.\"recordedMinutes\" % 60)::text, 2, '0') || 'm' AS value, a.status::text || ' - ' || u.\"fullName\" || ' (' || COALESCE(u.\"studentIdNo\",'') || ')' AS label, a.\"recordedMinutes\", CASE WHEN a.status = 'APPROVED' THEN a.\"creditedMinutes\" ELSE 0 END AS \"creditedMinutes\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" JOIN \"User\" u ON u.user_id=a.\"studentId\" WHERE TRUE",
            );
            let mut count_query = QueryBuilder::new(
                "SELECT COUNT(*) AS c FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" JOIN \"User\" u ON u.user_id=a.\"studentId\" WHERE TRUE",
            );
            if admin_scope {
                scope.push_batch_scope(&mut data_query, "b");
                scope.push_batch_scope(&mut count_query, "b");
            }
            if let Some(bid) = &q.batch_id {
                data_query.push(" AND a.\"batchId\"=").push_bind(bid);
                count_query.push(" AND a.\"batchId\"=").push_bind(bid);
            }
            if let Some(s) = &q.section {
                if !s.is_empty() {
                    data_query.push(" AND u.section=").push_bind(s);
                    count_query.push(" AND u.section=").push_bind(s);
                }
            }
            if let Some(p) = &q.program {
                if !p.is_empty() {
                    data_query.push(" AND u.program=").push_bind(p);
                    count_query.push(" AND u.program=").push_bind(p);
                }
            }
            if let Some(s) = &q.status {
                if ["PENDING", "APPROVED", "REJECTED", "ESCALATED"].contains(&s.as_str()) {
                    data_query.push(" AND a.status::text=").push_bind(s);
                    count_query.push(" AND a.status::text=").push_bind(s);
                }
            }
            if let Some(d) = date_from {
                data_query
                    .push(" AND a.\"shiftDate\"::date >= ")
                    .push_bind(d);
                count_query
                    .push(" AND a.\"shiftDate\"::date >= ")
                    .push_bind(d);
            }
            if let Some(d) = date_to {
                data_query
                    .push(" AND a.\"shiftDate\"::date <= ")
                    .push_bind(d);
                count_query
                    .push(" AND a.\"shiftDate\"::date <= ")
                    .push_bind(d);
            }
            let total = count_query
                .build()
                .fetch_one(&state.db)
                .await?
                .try_get("c")?;
            data_query.push(" ORDER BY a.\"shiftDate\" DESC");
            apply_report_limit(&mut data_query, is_export, page_size, skip);
            (
                report_rows(data_query.build().fetch_all(&state.db).await?, true)?,
                total,
            )
        }
        _ => {
            let mut data_query = QueryBuilder::new(
                "SELECT '' AS batch, '' AS section, 'Attendance' AS metric, (a.\"recordedMinutes\" / 60)::text || 'h ' || LPAD((a.\"recordedMinutes\" % 60)::text, 2, '0') || 'm' AS value, a.status::text AS label, a.\"recordedMinutes\", CASE WHEN a.status = 'APPROVED' THEN a.\"creditedMinutes\" ELSE 0 END AS \"creditedMinutes\" FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" WHERE TRUE",
            );
            let mut count_query = QueryBuilder::new(
                "SELECT COUNT(*) AS c FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" WHERE TRUE",
            );
            if let Some(bid) = &q.batch_id {
                data_query.push(" AND a.\"batchId\"=").push_bind(bid);
                count_query.push(" AND a.\"batchId\"=").push_bind(bid);
            }
            if let Some(s) = &q.status {
                if ["PENDING", "APPROVED", "REJECTED", "ESCALATED"].contains(&s.as_str()) {
                    data_query.push(" AND a.status::text=").push_bind(s);
                    count_query.push(" AND a.status::text=").push_bind(s);
                }
            }
            if admin_scope {
                scope.push_batch_scope(&mut data_query, "b");
                scope.push_batch_scope(&mut count_query, "b");
            }
            for query in [&mut data_query, &mut count_query] {
                if let Some(date) = date_from {
                    query.push(" AND a.\"shiftDate\"::date >= ").push_bind(date);
                }
                if let Some(date) = date_to {
                    query.push(" AND a.\"shiftDate\"::date <= ").push_bind(date);
                }
            }
            let total = count_query
                .build()
                .fetch_one(&state.db)
                .await?
                .try_get("c")?;
            data_query.push(" ORDER BY a.\"shiftDate\" DESC");
            apply_report_limit(&mut data_query, is_export, page_size, skip);
            (
                report_rows(data_query.build().fetch_all(&state.db).await?, true)?,
                total,
            )
        }
    };

    crate::audit::log_audit_failure(
        crate::audit::write_audit_log(&state, Some(&auth.0.sub), "REPORTS_VIEWED", "Report", kind.as_deref().unwrap_or("all"), json!({"type": kind, "filters": {"batchId": q.batch_id, "section": q.section, "program": q.program, "status": q.status, "dateFrom": q.date_from, "dateTo": q.date_to}})).await,
        "view reports",
    );
    let safe_kind: String = kind
        .as_deref()
        .unwrap_or("all")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let safe_kind = if safe_kind.is_empty() {
        "all"
    } else {
        &safe_kind
    };
    let filename = format!("operational-report-{safe_kind}");

    if fmt == "csv" {
        let mut csv = String::new();
        if !rows.is_empty() {
            csv.push_str("batch,section,metric,value,label\n");
            for row in &rows {
                let cells: Vec<String> = row.cols.iter().map(|c| super::csv_cell(c)).collect();
                csv.push_str(&cells.join(","));
                csv.push('\n');
            }
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}.csv\"", filename),
            )
            .body(Body::from(csv))
            .map_err(|e| AppError::Internal(e.to_string()));
    }
    if fmt == "pdf" {
        let pdf_rows: Vec<Vec<String>> = rows.iter().map(|r| r.cols.clone()).collect();
        let pdf_bytes = generate_operational_report_pdf_async(
            format!("Operational Report — {}", kind.as_deref().unwrap_or("all")),
            vec!["Batch", "Section", "Metric", "Value", "Label"],
            pdf_rows,
        )
        .await?;
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/pdf")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}.pdf\"", filename),
            )
            .body(Body::from(pdf_bytes))
            .map_err(|e| AppError::Internal(e.to_string()));
    }

    let data: Vec<serde_json::Value> = rows
        .iter()
        .map(|r| {
            let mut item = json!({
                "batch": r.cols[0],
                "section": r.cols[1],
                "metric": r.cols[2],
                "value": r.cols[3],
                "label": r.cols[4],
            });
            if let (Some(recorded), Some(credited)) = (r.recorded_minutes, r.credited_minutes) {
                item["recordedMinutes"] = json!(recorded);
                item["creditedMinutes"] = json!(credited);
            }
            item
        })
        .collect();
    let mut response = json!({
        "data": data,
        "page": page,
        "pageSize": page_size,
        "total": total,
        "totalPages": (total as f64 / page_size as f64).ceil() as i64,
    });
    if kind.as_deref() == Some("duty-hours") && !is_export {
        let staff_scope = admin_scope.then_some(auth.0.sub.as_str());
        let (daily_activity, batch_duty_progress) = tokio::try_join!(
            super::daily_activity(&state.db, staff_scope),
            batch_duty_progress(&state.db, staff_scope, &q, date_from, date_to),
        )?;
        response["dailyActivity"] = json!(daily_activity);
        response["batchDutyProgress"] = json!(batch_duty_progress);
    }
    Ok(Json(response).into_response())
}

async fn generate_operational_report_pdf_async(
    title: String,
    headers: Vec<&'static str>,
    rows: Vec<Vec<String>>,
) -> Result<Vec<u8>> {
    tokio::task::spawn_blocking(move || {
        crate::pdf::generate_operational_report_pdf(&title, &headers, &rows)
    })
    .await
    .map_err(|error| AppError::Internal(error.to_string()))
}

struct ReportRow {
    cols: Vec<String>,
    recorded_minutes: Option<i32>,
    credited_minutes: Option<i32>,
}

fn report_rows(
    rows: Vec<sqlx::postgres::PgRow>,
    with_minutes: bool,
) -> std::result::Result<Vec<ReportRow>, sqlx::Error> {
    rows.into_iter()
        .map(|row| {
            let cols = ["batch", "section", "metric", "value", "label"]
                .iter()
                .map(|key| {
                    row.try_get::<Option<String>, _>(*key)
                        .map(Option::unwrap_or_default)
                })
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let (recorded_minutes, credited_minutes) = if with_minutes {
                (
                    Some(row.try_get::<i32, _>("recordedMinutes")?),
                    Some(row.try_get::<i32, _>("creditedMinutes")?),
                )
            } else {
                (None, None)
            };
            Ok(ReportRow {
                cols,
                recorded_minutes,
                credited_minutes,
            })
        })
        .collect()
}

async fn students_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<PageQ>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size)?;
    let mut count_query = QueryBuilder::new(
        "SELECT COUNT(*) AS c FROM \"User\" u LEFT JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.role::text='STUDENT'",
    );
    let mut data_query = QueryBuilder::new(
        "SELECT u.user_id AS id,u.email,u.\"fullName\",u.\"studentIdNo\",u.program,u.section,u.status::text,u.\"batchId\",u.\"requiredHours\",u.\"createdAt\"::timestamptz,b.name AS \"batchName\",b.section AS \"batchSection\" FROM \"User\" u LEFT JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.role::text='STUDENT'",
    );
    if let Some(search) = q.search.as_deref().filter(|s| !s.is_empty()) {
        let pattern = super::like_pattern(search);
        for query in [&mut count_query, &mut data_query] {
            query
                .push(" AND (u.\"fullName\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.\"studentIdNo\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.email ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.section ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!')");
        }
    }
    if let Some(status) = q
        .status
        .as_deref()
        .filter(|s| ["PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "DEACTIVATED"].contains(s))
    {
        count_query.push(" AND u.status::text=").push_bind(status);
        data_query.push(" AND u.status::text=").push_bind(status);
    }
    if let Some(program) = q.program.as_deref().filter(|s| !s.is_empty()) {
        count_query.push(" AND u.program=").push_bind(program);
        data_query.push(" AND u.program=").push_bind(program);
    }
    if let Some(section) = q.section.as_deref().filter(|s| !s.is_empty()) {
        count_query.push(" AND u.section=").push_bind(section);
        data_query.push(" AND u.section=").push_bind(section);
    }
    if let Some(batch_id) = q.batch_id.as_deref().filter(|s| !s.is_empty()) {
        count_query.push(" AND u.\"batchId\"=").push_bind(batch_id);
        data_query.push(" AND u.\"batchId\"=").push_bind(batch_id);
    }
    if q.unassigned == Some(true) {
        for query in [&mut count_query, &mut data_query] {
            query.push(" AND u.\"batchId\" IS NULL");
        }
    } else {
        scope.push_batch_scope(&mut count_query, "b");
        scope.push_batch_scope(&mut data_query, "b");
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")?;
    let rows = data_query
        .push(" ORDER BY u.\"fullName\" ASC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let student_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let completed_map = crate::duty::pre_ojt_completed_map(&state.db, &student_ids).await?;
    let mut items: Vec<serde_json::Value> = Vec::with_capacity(rows.len());
    for r in rows {
        let student_id: String = r.try_get("id")?;
        let completed = completed_map.get(&student_id).copied().unwrap_or(false);
        items.push(student_list_row_json(&r, completed)?);
    }
    Ok(Json(
        json!({"data": items, "page": page, "pageSize": ps, "total": total, "totalPages": (total as f64 / ps as f64).ceil() as i64}),
    ))
}

async fn sync_student_batch_conversation(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    student_id: &str,
    previous_batch: Option<&str>,
    new_batch: Option<&str>,
) -> Result<()> {
    if previous_batch == new_batch {
        return Ok(());
    }
    if let Some(target_batch) = new_batch {
        sqlx::query("DELETE FROM \"ConversationMember\" cm USING \"Conversation\" c WHERE cm.\"conversationId\"=c.conversation_id AND cm.\"userId\"=$1 AND c.type::text='BATCH' AND c.\"batchId\" IS DISTINCT FROM $2")
            .bind(student_id)
            .bind(target_batch)
            .execute(&mut **tx)
            .await?;
        sqlx::query("INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\",\"joinedAt\") SELECT gen_random_uuid()::text,c.conversation_id,$1,NOW() FROM \"Conversation\" c WHERE c.type::text='BATCH' AND c.\"batchId\"=$2 ON CONFLICT DO NOTHING")
            .bind(student_id)
            .bind(target_batch)
            .execute(&mut **tx)
            .await?;
    } else if previous_batch.is_some() {
        sqlx::query("DELETE FROM \"ConversationMember\" cm USING \"Conversation\" c WHERE cm.\"conversationId\"=c.conversation_id AND cm.\"userId\"=$1 AND c.type::text='BATCH'")
            .bind(student_id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

async fn students_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    if let Some(batch_id) = body.get("batchId") {
        if !batch_id.is_null() && !matches!(batch_id.as_str(), Some(value) if !value.is_empty()) {
            return Err(AppError::BadRequest("Invalid batchId.".into()));
        }
    }
    if let Some(student_ids_val) = body.get("studentIds") {
        let student_ids: Vec<String> = serde_json::from_value(student_ids_val.clone())
            .map_err(|_| AppError::BadRequest("Invalid studentIds.".into()))?;
        if student_ids.is_empty() || student_ids.len() > 200 {
            return Err(AppError::BadRequest(
                "Select between 1 and 200 students.".into(),
            ));
        }
        let target_batch_id = body
            .get("batchId")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                AppError::BadRequest("Choose a batch before verifying students.".into())
            })?;
        let mut tx = state.db.begin().await?;
        let target_staff_id = fetch_batch_staff_for_share(&mut tx, target_batch_id).await?;
        scope.can_manage_batch(target_staff_id.as_deref())?;
        let rows = sqlx::query(
            "SELECT user_id AS id, email, status::text AS status, \"batchId\" FROM \"User\" WHERE user_id = ANY($1) AND role::text='STUDENT' FOR UPDATE",
        )
        .bind(&student_ids)
        .fetch_all(&mut *tx)
        .await?;
        if rows.len() != student_ids.len() {
            return Err(AppError::NotFound);
        }
        let mut audit_entries = Vec::with_capacity(rows.len());
        for row in &rows {
            let sid: String = row.try_get("id")?;
            let email: String = row.try_get("email")?;
            let prev_status: String = row.try_get("status")?;
            let prev_batch: Option<String> = row.try_get("batchId")?;
            if prev_status != "PENDING_VERIFICATION" {
                return Err(AppError::BadRequest(
                    "Only students pending verification can be verified.".into(),
                ));
            }
            if let (Some(_), Some(curr_bid)) = (scope.technical_staff_id(), prev_batch.as_deref()) {
                let curr_staff_id = fetch_batch_staff_for_share(&mut tx, curr_bid).await?;
                scope.can_manage_batch(curr_staff_id.as_deref())?;
            }
            sync_student_batch_conversation(
                &mut tx,
                &sid,
                prev_batch.as_deref(),
                Some(target_batch_id),
            )
            .await?;
            audit_entries.push((sid, email, prev_status, prev_batch));
        }
        sqlx::query(
            "UPDATE \"User\" SET status='ACTIVE',\"batchId\"=$1,\"verificationToken\"=NULL,\"verificationSentAt\"=NULL,\"updatedAt\"=NOW() WHERE user_id = ANY($2) AND role::text='STUDENT'",
        )
        .bind(target_batch_id)
        .bind(&student_ids)
        .execute(&mut *tx)
        .await?;
        for (sid, email, prev_status, prev_batch) in &audit_entries {
            crate::audit::write_audit_log_tx(
                &mut tx,
                Some(&auth.0.sub),
                "STUDENT_VERIFIED",
                "User",
                sid,
                json!({
                    "email": email,
                    "previousStatus": prev_status,
                    "batchId": target_batch_id,
                    "previousBatchId": prev_batch,
                }),
            )
            .await?;
        }
        tx.commit().await?;
        return Ok(Json(json!({
            "verifiedCount": audit_entries.len(),
            "batchId": target_batch_id,
        })));
    }
    if let Some(student_id) = body.get("studentId").and_then(serde_json::Value::as_str) {
        let mut tx = state.db.begin().await?;
        let row = sqlx::query("SELECT user_id AS id,email,status::text,\"batchId\" FROM \"User\" WHERE user_id=$1 AND role::text='STUDENT' FOR UPDATE")
            .bind(student_id).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
        let email: String = row.try_get("email")?;
        let previous_status: String = row.try_get("status")?;
        if previous_status != "PENDING_VERIFICATION" {
            return Err(AppError::BadRequest(
                "Only students pending verification can be verified.".into(),
            ));
        }
        let current_batch_id: Option<String> = row.try_get("batchId")?;
        let requested_batch_id = body
            .get("batchId")
            .and_then(serde_json::Value::as_str)
            .filter(|s| !s.is_empty());
        let effective_batch_id = requested_batch_id
            .or(current_batch_id.as_deref())
            .ok_or_else(|| {
                AppError::BadRequest("Assign the student to a batch before activating.".into())
            })?
            .to_string();
        if let (Some(_), Some(curr_bid)) =
            (scope.technical_staff_id(), current_batch_id.as_deref())
        {
            if curr_bid != effective_batch_id {
                let curr_staff_id = fetch_batch_staff_for_share(&mut tx, curr_bid).await?;
                scope.can_manage_batch(curr_staff_id.as_deref())?;
            }
        }
        let target_staff_id = fetch_batch_staff_for_share(&mut tx, &effective_batch_id).await?;
        if scope.technical_staff_id().is_some() {
            scope.can_manage_batch(target_staff_id.as_deref())?;
        }
        sqlx::query("UPDATE \"User\" SET status='ACTIVE',\"batchId\"=$2,\"verificationToken\"=NULL,\"verificationSentAt\"=NULL,\"updatedAt\"=NOW() WHERE user_id=$1")
            .bind(student_id)
            .bind(&effective_batch_id)
            .execute(&mut *tx)
            .await?;
        sync_student_batch_conversation(
            &mut tx,
            student_id,
            current_batch_id.as_deref(),
            Some(&effective_batch_id),
        )
        .await?;
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "STUDENT_VERIFIED",
            "User",
            student_id,
            json!({
                "email": email,
                "previousStatus": previous_status,
                "batchId": effective_batch_id,
                "previousBatchId": current_batch_id,
            }),
        )
        .await?;
        if current_batch_id.as_deref() != Some(effective_batch_id.as_str()) {
            crate::audit::write_audit_log_tx(
                &mut tx,
                Some(&auth.0.sub),
                "STUDENT_BATCH_TRANSFERRED",
                "User",
                student_id,
                json!({
                    "previousBatchId": current_batch_id,
                    "batchId": effective_batch_id,
                }),
            )
            .await?;
        }
        tx.commit().await?;
        let student = sqlx::query("SELECT user_id AS id,email,\"fullName\",role::text,status::text,\"studentIdNo\",program,section,phone,\"batchId\",\"requiredHours\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"User\" WHERE user_id=$1")
            .bind(student_id).fetch_one(&state.db).await?;
        return Ok(Json(
            json!({"student": student_json(&state.db, &student).await?}),
        ));
    }
    let id = body
        .get("id")
        .and_then(serde_json::Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::BadRequest("Invalid input".into()))?;
    let mut tx = state.db.begin().await?;
    let current = sqlx::query(
        "SELECT \"batchId\", status::text AS status, email FROM \"User\" WHERE user_id=$1 AND role='STUDENT' FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let current_batch: Option<String> = current.try_get("batchId")?;
    let current_status: String = current.try_get("status")?;
    let student_email: String = current.try_get("email")?;
    let current_batch_coordinator =
        if let (Some(_), Some(batch_id)) = (scope.technical_staff_id(), current_batch.as_deref()) {
            sqlx::query_scalar::<_, Option<String>>(
                "SELECT technical_staff_id FROM \"Batch\" WHERE batch_id=$1 FOR SHARE",
            )
            .bind(batch_id)
            .fetch_optional(&mut *tx)
            .await?
            .flatten()
        } else {
            None
        };
    let status = body.get("status").and_then(serde_json::Value::as_str);
    if let Some(status) = status {
        if !["PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "DEACTIVATED"].contains(&status) {
            return Err(AppError::BadRequest("Invalid status".into()));
        }
        if current_status == "ACTIVE" && status == "PENDING_VERIFICATION" {
            return Err(AppError::BadRequest(
                "Active students cannot be reverted to pending verification.".into(),
            ));
        }
    }
    let program = body.get("program").and_then(serde_json::Value::as_str);
    let section = body.get("section").and_then(serde_json::Value::as_str);
    let batch_id = body.get("batchId");
    if batch_id.is_some_and(|value| !value.is_null() && !value.is_string()) {
        return Err(AppError::BadRequest("Invalid batchId".into()));
    }
    let resulting_batch = if let Some(batch_val) = batch_id {
        batch_val.as_str()
    } else {
        current_batch.as_deref()
    };
    let resulting_status = status.unwrap_or(&current_status);
    if resulting_status == "ACTIVE" && resulting_batch.is_none() {
        return Err(AppError::BadRequest(
            "Active students must be assigned to a batch.".into(),
        ));
    }
    let target_batch_coordinator =
        if let Some(new_batch_id) = batch_id.and_then(serde_json::Value::as_str) {
            fetch_batch_staff_for_share(&mut tx, new_batch_id).await?
        } else if batch_id.is_none() {
            current_batch_coordinator.clone()
        } else {
            None
        };
    if let Some(coordinator_id) = scope.technical_staff_id() {
        if !admin_can_assign_student(
            current_batch_coordinator.as_deref(),
            target_batch_coordinator.as_deref(),
            coordinator_id,
        ) {
            return Err(AppError::Forbidden);
        }
    }
    if status.is_none() && program.is_none() && section.is_none() && batch_id.is_none() {
        return Err(AppError::BadRequest(
            "No fields to update were provided".into(),
        ));
    }
    let mut update = QueryBuilder::new("UPDATE \"User\" SET ");
    {
        let mut separated = update.separated(", ");
        if let Some(status) = status {
            separated
                .push("status=")
                .push_bind_unseparated(status)
                .push_unseparated("::\"UserStatus\"");
            if matches!(status, "DEACTIVATED" | "SUSPENDED") {
                separated
                    .push("\"tokenVersion\" = \"tokenVersion\" + CASE WHEN status::text <> ")
                    .push_bind_unseparated(status)
                    .push_unseparated(" THEN 1 ELSE 0 END");
            }
        }
        if let Some(program) = program {
            separated.push("program=").push_bind_unseparated(program);
        }
        if let Some(section) = section {
            separated.push("section=").push_bind_unseparated(section);
        }
        if let Some(batch_id) = batch_id {
            separated
                .push("\"batchId\"=")
                .push_bind_unseparated(batch_id.as_str());
        }
        separated.push_unseparated(", \"updatedAt\"=NOW() WHERE user_id=");
    }
    update
        .push_bind(id)
        .push(" AND role::text='STUDENT'")
        .build()
        .execute(&mut *tx)
        .await?;
    if batch_id.is_some() {
        sync_student_batch_conversation(&mut tx, id, current_batch.as_deref(), resulting_batch)
            .await?;
    }
    if let Some(new_status) = status.filter(|s| *s != current_status) {
        let action = match new_status {
            "ACTIVE" if current_status == "PENDING_VERIFICATION" => "STUDENT_VERIFIED",
            "ACTIVE" => "STUDENT_ACTIVATED",
            "SUSPENDED" => "STUDENT_SUSPENDED",
            "DEACTIVATED" => "STUDENT_DEACTIVATED",
            _ => "STUDENT_STATUS_UPDATED",
        };
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            action,
            "User",
            id,
            json!({
                "email": student_email,
                "previousStatus": current_status,
                "status": new_status,
                "batchId": resulting_batch,
            }),
        )
        .await?;
    }
    if batch_id.is_some() && resulting_batch != current_batch.as_deref() {
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "STUDENT_BATCH_TRANSFERRED",
            "User",
            id,
            json!({
                "email": student_email,
                "previousBatchId": current_batch,
                "batchId": resulting_batch,
            }),
        )
        .await?;
    }
    tx.commit().await?;
    let student = sqlx::query("SELECT user_id AS id,email,\"fullName\",role::text,status::text,\"studentIdNo\",program,section,phone,\"batchId\",\"requiredHours\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"User\" WHERE user_id=$1")
        .bind(id).fetch_one(&state.db).await?;
    Ok(Json(
        json!({"student": student_json(&state.db, &student).await?}),
    ))
}

fn student_list_row_json(
    r: &impl super::RowGet,
    pre_ojt_completed: bool,
) -> std::result::Result<serde_json::Value, sqlx::Error> {
    let batch_id = r.get_opt_str("batchId")?;
    let batch = batch_id
        .as_ref()
        .map(|id| {
            Ok::<_, sqlx::Error>(json!({
                "id": id,
                "name": r.get_opt_str("batchName")?,
                "section": r.get_opt_str("batchSection")?,
            }))
        })
        .transpose()?;
    Ok(json!({
        "id": r.get_str("id")?,
        "email": r.get_str("email")?,
        "fullName": r.get_str("fullName")?,
        "studentIdNo": r.get_opt_str("studentIdNo")?,
        "program": r.get_opt_str("program")?,
        "section": r.get_opt_str("section")?,
        "status": r.get_str("status")?,
        "batchId": batch_id,
        "requiredHours": r.get_f64("requiredHours")?,
        "preOjtCompleted": pre_ojt_completed,
        "createdAt": r.get_dt("createdAt")?.to_rfc3339(),
        "batch": batch,
    }))
}

async fn student_json(db: &sqlx::PgPool, row: &sqlx::postgres::PgRow) -> Result<serde_json::Value> {
    let id: String = row.try_get("id")?;
    let required_hours: f64 = row.try_get("requiredHours")?;
    let mut value = json!({
        "id": id,
        "email": row.try_get::<String, _>("email")?,
        "fullName": row.try_get::<String, _>("fullName")?,
        "role": row.try_get::<String, _>("role")?,
        "status": row.try_get::<String, _>("status")?,
        "studentIdNo": row.try_get::<Option<String>, _>("studentIdNo")?,
        "program": row.try_get::<Option<String>, _>("program")?,
        "section": row.try_get::<Option<String>, _>("section")?,
        "phone": row.try_get::<Option<String>, _>("phone")?,
        "batchId": row.try_get::<Option<String>, _>("batchId")?,
        "requiredHours": required_hours,
        "createdAt": row.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
    });
    value["preOjtCompleted"] =
        json!(crate::duty::is_pre_ojt_completed(db, &id, required_hours).await?);
    Ok(value)
}

#[cfg(test)]
mod pdf_tests {
    #[tokio::test]
    async fn operational_report_pdf_is_built_on_blocking_pool() {
        let bytes = super::generate_operational_report_pdf_async(
            "Operational Report".into(),
            vec!["Batch", "Section", "Metric", "Value", "Label"],
            vec![vec![
                "A".into(),
                "1".into(),
                "Attendance".into(),
                "8".into(),
                "Approved".into(),
            ]],
        )
        .await
        .unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
    }
}

async fn batches_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<PageQ>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size)?;
    let mut count_query = QueryBuilder::new("SELECT COUNT(*) AS c FROM \"Batch\" WHERE TRUE");
    let mut data_query = QueryBuilder::new("SELECT batch_id AS id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Batch\" WHERE TRUE");
    if let Some(search) = q.search.as_deref().filter(|s| !s.is_empty()) {
        let pattern = super::like_pattern(search);
        for query in [&mut count_query, &mut data_query] {
            query
                .push(" AND (name ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR section ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!')");
        }
    }
    if let Some(active) = &q.is_active {
        let active = active == "true";
        count_query.push(" AND \"isActive\"=").push_bind(active);
        data_query.push(" AND \"isActive\"=").push_bind(active);
    }
    if auth.0.role == "ADMIN" {
        count_query
            .push(" AND technical_staff_id=")
            .push_bind(&auth.0.sub);
        data_query
            .push(" AND technical_staff_id=")
            .push_bind(&auth.0.sub);
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")?;
    let rows = data_query
        .push(" ORDER BY \"createdAt\" DESC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let batch_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let staff_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<Option<String>, _>("technical_staff_id"))
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .flatten()
        .collect();
    let mut staff_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    if !staff_ids.is_empty() {
        for c in sqlx::query(
            "SELECT user_id AS id,\"fullName\",email FROM \"User\" WHERE user_id = ANY($1)",
        )
        .bind(&staff_ids)
        .fetch_all(&state.db)
        .await?
        {
            let id: String = c.try_get("id")?;
            staff_by_id.insert(
                id.clone(),
                json!({
                    "id": id,
                    "fullName": c.try_get::<String, _>("fullName")?,
                    "email": c.try_get::<String, _>("email")?,
                }),
            );
        }
    }
    let mut students_by_batch: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !batch_ids.is_empty() {
        for s in sqlx::query("SELECT user_id AS id,\"batchId\",\"studentIdNo\",\"fullName\" FROM \"User\" WHERE \"batchId\" = ANY($1) ORDER BY \"fullName\" ASC")
            .bind(&batch_ids)
            .fetch_all(&state.db)
            .await?
        {
            let bid: String = s.try_get("batchId")?;
            students_by_batch.entry(bid).or_default().push(json!({
                "id": s.try_get::<String, _>("id")?,
                "studentIdNo": s.try_get::<Option<String>, _>("studentIdNo")?,
                "fullName": s.try_get::<String, _>("fullName")?,
            }));
        }
    }
    let mut schedules_by_batch: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !batch_ids.is_empty() {
        for schedule in sqlx::query("SELECT schedule_id AS id,\"batchId\",label,\"startTime\",\"endTime\",\"graceMinutes\" FROM \"Schedule\" WHERE \"batchId\" = ANY($1) ORDER BY \"startTime\" ASC")
            .bind(&batch_ids)
            .fetch_all(&state.db)
            .await?
        {
            let batch_id: String = schedule.try_get("batchId")?;
            schedules_by_batch.entry(batch_id).or_default().push(json!({
                "id": schedule.try_get::<String, _>("id")?,
                "label": schedule.try_get::<String, _>("label")?,
                "startTime": schedule.try_get::<String, _>("startTime")?,
                "endTime": schedule.try_get::<String, _>("endTime")?,
                "graceMinutes": schedule.try_get::<i32, _>("graceMinutes")?,
            }));
        }
    }
    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let batch_id: String = r.try_get("id")?;
        let technical_staff_id: Option<String> = r.try_get("technical_staff_id")?;
        let technical_staff = technical_staff_id
            .as_ref()
            .and_then(|id| staff_by_id.get(id));
        let students = students_by_batch.remove(&batch_id).unwrap_or_default();
        items.push(json!({
            "id": batch_id,
            "name": r.try_get::<String, _>("name")?,
            "section": r.try_get::<String, _>("section")?,
            "academicYear": r.try_get::<String, _>("academicYear")?,
            "isActive": r.try_get::<bool, _>("isActive")?,
            "technicalStaffId": technical_staff_id,
            "createdAt": r.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            "updatedAt": r.try_get::<chrono::DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
            "technicalStaff": technical_staff,
            "students": students,
            "schedules": schedules_by_batch.remove(&batch_id).unwrap_or_default(),
        }));
    }
    Ok(Json(
        json!({"data": items, "total": total, "page": page, "pageSize": ps, "totalPages": (total as f64 / ps as f64).ceil() as i64}),
    ))
}

#[derive(Deserialize)]
struct BatchCreateInput {
    name: String,
    section: String,
    #[serde(rename = "academicYear")]
    academic_year: String,
    #[serde(rename = "technicalStaffId")]
    technical_staff_id: Option<String>,
}

fn batch_students(body: &serde_json::Value) -> Result<Option<&[serde_json::Value]>> {
    let Some(students) = body.get("students") else {
        return Ok(None);
    };
    let students = students
        .as_array()
        .ok_or_else(|| AppError::BadRequest("Invalid batch.".into()))?;
    if students.len() > 500 {
        return Err(AppError::BadRequest(
            "A batch can include at most 500 students.".into(),
        ));
    }
    Ok(Some(students))
}

async fn validate_batch_staff(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    technical_staff_id: &str,
) -> Result<()> {
    sqlx::query_scalar::<_, String>(
        "SELECT user_id AS id FROM \"User\" WHERE user_id=$1 AND role IN ('ADMIN','SUPERADMIN') AND status='ACTIVE' FOR SHARE",
    )
    .bind(technical_staff_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(())
}

fn parse_schedule_time(value: &str) -> Option<i32> {
    let bytes = value.as_bytes();
    if bytes.len() != 5
        || bytes[2] != b':'
        || !bytes[0].is_ascii_digit()
        || !bytes[1].is_ascii_digit()
        || !bytes[3].is_ascii_digit()
        || !bytes[4].is_ascii_digit()
    {
        return None;
    }
    let hours = i32::from(bytes[0] - b'0') * 10 + i32::from(bytes[1] - b'0');
    let minutes = i32::from(bytes[3] - b'0') * 10 + i32::from(bytes[4] - b'0');
    ((0..24).contains(&hours) && (0..60).contains(&minutes)).then_some(hours * 60 + minutes)
}

fn validate_schedule_times(start_time: &str, end_time: &str) -> Result<()> {
    let start = parse_schedule_time(start_time).ok_or_else(|| {
        AppError::BadRequest("Schedule startTime must be a valid 24-hour HH:MM time.".into())
    })?;
    let end = parse_schedule_time(end_time).ok_or_else(|| {
        AppError::BadRequest("Schedule endTime must be a valid 24-hour HH:MM time.".into())
    })?;
    if end <= start {
        return Err(AppError::BadRequest(
            "Schedule endTime must be after startTime; overnight schedules are not supported."
                .into(),
        ));
    }
    Ok(())
}

async fn batches_create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    if body.get("batch").is_some() {
        let students = batch_students(&body)?;
        let batch = body
            .get("batch")
            .ok_or_else(|| AppError::BadRequest("Invalid batch.".into()))?;
        let staff_field = batch.get("technicalStaffId");
        if staff_field.is_some_and(|value| !value.is_null() && !value.is_string()) {
            return Err(AppError::BadRequest("Invalid technicalStaffId".into()));
        }
        let schedule = body
            .get("schedule")
            .ok_or_else(|| AppError::BadRequest("Invalid schedule.".into()))?;
        let name = batch
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        let section = batch
            .get("section")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        let academic_year = batch
            .get("academicYear")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        let label = schedule
            .get("label")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        let start_time = schedule
            .get("startTime")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        let end_time = schedule
            .get("endTime")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default();
        if name.chars().count() < 2
            || section.is_empty()
            || academic_year.is_empty()
            || label.is_empty()
            || start_time.is_empty()
            || end_time.is_empty()
        {
            return Err(AppError::BadRequest("Invalid batch or schedule.".into()));
        }
        if batch
            .get("isActive")
            .is_some_and(|value| !value.is_boolean())
            || schedule
                .get("graceMinutes")
                .is_some_and(|value| value.as_i64().is_none())
        {
            return Err(AppError::BadRequest("Invalid batch or schedule.".into()));
        }
        validate_schedule_times(start_time, end_time)?;
        if sqlx::query("SELECT batch_id AS id FROM \"Batch\" WHERE name=$1")
            .bind(name)
            .fetch_optional(&state.db)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "A batch with this name already exists".into(),
            ));
        }
        let requested_staff_id = staff_field.and_then(serde_json::Value::as_str);
        let technical_staff_id = scope
            .technical_staff_id()
            .unwrap_or_else(|| requested_staff_id.unwrap_or(&auth.0.sub));
        let is_active = batch
            .get("isActive")
            .and_then(serde_json::Value::as_bool)
            .unwrap_or(true);
        let grace = schedule
            .get("graceMinutes")
            .and_then(serde_json::Value::as_i64);
        if grace.is_some_and(|value| !(0..=i32::MAX as i64).contains(&value)) {
            return Err(AppError::BadRequest("Invalid graceMinutes".into()));
        }
        let grace_minutes = grace.unwrap_or(15) as i32;
        let mut tx = state.db.begin().await?;
        validate_batch_staff(&mut tx, technical_staff_id).await?;
        if let Some(requested_id) = requested_staff_id.filter(|id| *id != technical_staff_id) {
            validate_batch_staff(&mut tx, requested_id).await?;
        }
        let batch_id = uuid::Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,NOW(),NOW())")
            .bind(&batch_id).bind(name).bind(section).bind(academic_year).bind(is_active).bind(technical_staff_id).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO \"Schedule\" (schedule_id,\"batchId\",label,\"startTime\",\"endTime\",\"graceMinutes\",\"isActive\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,true,NOW())")
            .bind(uuid::Uuid::new_v4().to_string()).bind(&batch_id).bind(label).bind(start_time).bind(end_time).bind(grace_minutes).execute(&mut *tx).await?;
        if let Some(students) = students.filter(|s| !s.is_empty()) {
            struct ValidatedBatchStudent<'a> {
                email: String,
                student_id_no: &'a str,
                full_name: &'a str,
                program: Option<&'a str>,
                section: Option<&'a str>,
            }
            let required_hours = crate::policy::SystemPolicy::load_conn(&mut tx)
                .await?
                .required_pre_ojt_hours;
            let mut validated = Vec::with_capacity(students.len());
            let mut seen_emails = std::collections::HashSet::with_capacity(students.len());
            let mut seen_student_ids = std::collections::HashSet::with_capacity(students.len());
            for student in students {
                let email = student
                    .get("email")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .trim()
                    .to_lowercase();
                let student_id_no = student
                    .get("studentIdNo")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .trim();
                let full_name = student
                    .get("fullName")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default();
                if !email.validate_email()
                    || student_id_no.is_empty()
                    || full_name.chars().count() < 2
                {
                    return Err(AppError::BadRequest("Invalid student.".into()));
                }
                for key in ["program", "section"] {
                    if student.get(key).is_some_and(|value| !value.is_string()) {
                        return Err(AppError::BadRequest("Invalid student.".into()));
                    }
                }
                if !seen_emails.insert(email.clone()) {
                    return Err(AppError::Conflict(
                        "Duplicate email in batch students.".into(),
                    ));
                }
                if !seen_student_ids.insert(student_id_no.to_string()) {
                    return Err(AppError::Conflict(
                        "This student ID number is already registered.".into(),
                    ));
                }
                validated.push(ValidatedBatchStudent {
                    email,
                    student_id_no,
                    full_name: full_name.trim(),
                    program: student.get("program").and_then(serde_json::Value::as_str),
                    section: student.get("section").and_then(serde_json::Value::as_str),
                });
            }

            let emails: Vec<String> = validated.iter().map(|s| s.email.clone()).collect();
            let student_id_nos: Vec<&str> = validated.iter().map(|s| s.student_id_no).collect();

            let mut existing_by_email: std::collections::HashMap<
                String,
                (String, String, Option<String>),
            > = std::collections::HashMap::new();
            for row in sqlx::query(
                "SELECT u.email, u.user_id AS id, u.role::text AS role, b.technical_staff_id AS staff_id FROM \"User\" u LEFT JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.email = ANY($1)",
            )
            .bind(&emails)
            .fetch_all(&mut *tx)
            .await?
            {
                let email: String = row.try_get("email")?;
                existing_by_email.insert(
                    email,
                    (
                        row.try_get("id")?,
                        row.try_get("role")?,
                        row.try_get("staff_id")?,
                    ),
                );
            }

            let mut owner_by_student_id: std::collections::HashMap<String, String> =
                std::collections::HashMap::new();
            for row in sqlx::query(
                "SELECT user_id AS id, \"studentIdNo\" FROM \"User\" WHERE \"studentIdNo\" = ANY($1)",
            )
            .bind(&student_id_nos)
            .fetch_all(&mut *tx)
            .await?
            {
                let id: String = row.try_get("id")?;
                let sid: String = row.try_get("studentIdNo")?;
                owner_by_student_id.insert(sid, id);
            }

            let mut existing_ids = Vec::new();
            let mut new_ids = Vec::new();
            let mut new_emails = Vec::new();
            let mut new_names = Vec::new();
            let mut new_student_id_nos = Vec::new();
            let mut new_programs: Vec<Option<&str>> = Vec::new();
            let mut new_sections: Vec<Option<&str>> = Vec::new();
            let mut new_verify_hashes = Vec::new();
            let mut prt_ids = Vec::new();
            let mut prt_hashes = Vec::new();
            let mut outbox_ids = Vec::new();
            let mut outbox_bodies = Vec::new();
            let app_url = state.config.app_url.trim_end_matches('/');

            for s in validated {
                let existing_id = if let Some((id, role, staff_id)) = existing_by_email.get(&s.email)
                {
                    if role != "STUDENT" {
                        return Err(AppError::Forbidden);
                    }
                    if scope.role == crate::scope::Role::Admin
                        && staff_id.is_some()
                        && staff_id.as_deref() != Some(scope.user_id)
                    {
                        return Err(AppError::Forbidden);
                    }
                    Some(id.clone())
                } else {
                    None
                };
                if owner_by_student_id
                    .get(s.student_id_no)
                    .is_some_and(|owner_id| existing_id.as_deref() != Some(owner_id.as_str()))
                {
                    return Err(AppError::Conflict(
                        "This student ID number is already registered.".into(),
                    ));
                }
                if let Some(id) = existing_id {
                    existing_ids.push(id);
                } else {
                    let (raw_token, hash_token) = crate::auth::create_opaque_token();
                    let (raw_reset, reset_hash) = crate::auth::create_opaque_token();
                    let student_id = uuid::Uuid::new_v4().to_string();
                    new_ids.push(student_id);
                    new_emails.push(s.email.clone());
                    new_names.push(s.full_name.to_string());
                    new_student_id_nos.push(s.student_id_no.to_string());
                    new_programs.push(s.program);
                    new_sections.push(s.section);
                    new_verify_hashes.push(hash_token);
                    prt_ids.push(uuid::Uuid::new_v4().to_string());
                    prt_hashes.push(reset_hash);
                    outbox_ids.push(uuid::Uuid::new_v4().to_string());
                    outbox_bodies.push(format!(
                        "Hello {},\n\nVerify: {app_url}/api/auth/verify?token={raw_token}\n\nSet your password within 24 hours: {app_url}/reset-password?token={raw_reset}\n",
                        s.full_name
                    ));
                }
            }

            if !existing_ids.is_empty() {
                sqlx::query(
                    "UPDATE \"User\" SET \"batchId\"=$1,\"updatedAt\"=NOW() WHERE user_id = ANY($2)",
                )
                .bind(&batch_id)
                .bind(&existing_ids)
                .execute(&mut *tx)
                .await?;
            }
            if !new_ids.is_empty() {
                sqlx::query(
                    "INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"studentIdNo\",program,section,\"batchId\",\"requiredHours\",\"verificationToken\",\"verificationSentAt\",\"createdAt\",\"updatedAt\") SELECT id,email,'',full_name,'STUDENT','PENDING_VERIFICATION',student_id_no,program,section,$1,$2,verify_hash,NOW(),NOW(),NOW() FROM UNNEST($3::text[],$4::text[],$5::text[],$6::text[],$7::text[],$8::text[],$9::text[]) AS t(id,email,full_name,student_id_no,program,section,verify_hash)",
                )
                .bind(&batch_id)
                .bind(required_hours)
                .bind(&new_ids)
                .bind(&new_emails)
                .bind(&new_names)
                .bind(&new_student_id_nos)
                .bind(&new_programs)
                .bind(&new_sections)
                .bind(&new_verify_hashes)
                .execute(&mut *tx)
                .await?;
                sqlx::query(
                    "INSERT INTO \"PasswordResetToken\" (prt_id,\"userId\",\"tokenHash\",\"expiresAt\", \"createdAt\") SELECT prt_id,user_id,token_hash,NOW() + interval '24 hours',NOW() FROM UNNEST($1::text[],$2::text[],$3::text[]) AS t(prt_id,user_id,token_hash)",
                )
                .bind(&prt_ids)
                .bind(&new_ids)
                .bind(&prt_hashes)
                .execute(&mut *tx)
                .await?;
                sqlx::query(
                    "INSERT INTO \"EmailOutbox\" (email_outbox_id,\"toEmail\",subject,body,category,\"createdAt\") SELECT outbox_id,to_email,'TechTracker — Verify Your Student Account',body,'VERIFICATION',NOW() FROM UNNEST($1::text[],$2::text[],$3::text[]) AS t(outbox_id,to_email,body)",
                )
                .bind(&outbox_ids)
                .bind(&new_emails)
                .bind(&outbox_bodies)
                .execute(&mut *tx)
                .await?;
            }
        }
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "BATCH_CREATED",
            "Batch",
            &batch_id,
            json!({"name": name, "technicalStaffId": technical_staff_id}),
        )
        .await?;
        tx.commit().await?;
        let created = sqlx::query("SELECT batch_id AS id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Batch\" WHERE batch_id=$1").bind(&batch_id).fetch_one(&state.db).await?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({"batch": batch_json(&created)?})),
        )
            .into_response());
    }
    let input: BatchCreateInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid batch.".into()))?;
    if input.name.trim().is_empty()
        || input.section.trim().is_empty()
        || input.academic_year.trim().is_empty()
    {
        return Err(AppError::BadRequest("Invalid batch.".into()));
    }
    if sqlx::query("SELECT batch_id AS id FROM \"Batch\" WHERE name=$1")
        .bind(input.name.trim())
        .fetch_optional(&state.db)
        .await?
        .is_some()
    {
        return Err(AppError::Conflict(
            "A batch with this name already exists".into(),
        ));
    }
    let staff_id = input
        .technical_staff_id
        .clone()
        .unwrap_or_else(|| auth.0.sub.clone());
    scope.can_manage_batch(Some(staff_id.as_str()))?;
    let mut tx = state.db.begin().await?;
    validate_batch_staff(&mut tx, &staff_id).await?;
    let id = uuid::Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,true,$5,NOW(),NOW())")
        .bind(&id).bind(input.name.trim()).bind(input.section.trim()).bind(input.academic_year.trim()).bind(&staff_id).execute(&mut *tx).await?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "BATCH_CREATED",
        "Batch",
        &id,
        json!({"name": input.name, "technicalStaffId": staff_id}),
    )
    .await?;
    tx.commit().await?;
    let created = sqlx::query("SELECT batch_id AS id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Batch\" WHERE batch_id=$1").bind(&id).fetch_one(&state.db).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"batch": batch_json(&created)?})),
    )
        .into_response())
}

fn batch_json(row: &impl super::RowGet) -> std::result::Result<serde_json::Value, sqlx::Error> {
    Ok(json!({
        "id": row.get_str("id")?,
        "name": row.get_str("name")?,
        "section": row.get_str("section")?,
        "academicYear": row.get_str("academicYear")?,
        "isActive": row.get_bool("isActive")?,
        "technicalStaffId": row.get_opt_str("technical_staff_id")?,
        "createdAt": row.get_dt("createdAt")?.to_rfc3339(),
        "updatedAt": row.get_dt("updatedAt")?.to_rfc3339(),
    }))
}

fn deserialize_double_option<'de, T, D>(deserializer: D) -> std::result::Result<Option<Option<T>>, D::Error>
where
    T: serde::Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    serde::Deserialize::deserialize(deserializer).map(Some)
}

async fn batches_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;
    let mut tx = state.db.begin().await?;
    let existing =
        sqlx::query(r#"SELECT technical_staff_id FROM "Batch" WHERE batch_id=$1 FOR UPDATE"#)
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AppError::NotFound)?;
    let technical_staff_id: Option<String> = existing.try_get("technical_staff_id")?;
    scope.can_manage_batch(technical_staff_id.as_deref())?;
    #[derive(Deserialize)]
    struct B {
        name: Option<String>,
        section: Option<String>,
        #[serde(rename = "academicYear")]
        academic_year: Option<String>,
        #[serde(rename = "isActive")]
        is_active: Option<bool>,
        #[serde(default, rename = "technicalStaffId", deserialize_with = "deserialize_double_option")]
        technical_staff_id: Option<Option<String>>,
        schedule: Option<ScheduleTimes>,
    }
    #[derive(Deserialize)]
    struct ScheduleTimes {
        id: Option<String>,
        label: Option<String>,
        #[serde(rename = "startTime")]
        start_time: Option<String>,
        #[serde(rename = "endTime")]
        end_time: Option<String>,
        #[serde(rename = "graceMinutes")]
        grace_minutes: Option<i64>,
    }
    let b: B =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid batch.".into()))?;
    let validated_schedule = if let Some(schedule) = &b.schedule {
        let start = schedule
            .start_time
            .as_deref()
            .ok_or_else(|| AppError::BadRequest("Invalid schedule.".into()))?;
        let end = schedule
            .end_time
            .as_deref()
            .ok_or_else(|| AppError::BadRequest("Invalid schedule.".into()))?;
        validate_schedule_times(start, end)?;
        let label = match schedule.label.as_deref() {
            Some(raw) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    return Err(AppError::BadRequest("Schedule label is required.".into()));
                }
                Some(trimmed.to_string())
            }
            None => None,
        };
        let grace = match schedule.grace_minutes {
            Some(value) => {
                if !(0..=i32::MAX as i64).contains(&value) {
                    return Err(AppError::BadRequest("Invalid graceMinutes".into()));
                }
                Some(value as i32)
            }
            None => None,
        };
        Some((schedule.id.clone(), label, start.to_string(), end.to_string(), grace))
    } else {
        None
    };
    if b.is_active == Some(true) && b.technical_staff_id.is_none() {
        if let Some(staff_id) = technical_staff_id.as_deref() {
            validate_batch_staff(&mut tx, staff_id).await?;
        }
    }
    if let Some(n) = &b.name {
        let trimmed = n.trim();
        if trimmed.chars().count() < 2 {
            return Err(AppError::BadRequest("Batch name is required".into()));
        }
        if sqlx::query("SELECT batch_id AS id FROM \"Batch\" WHERE name=$1 AND batch_id<>$2")
            .bind(trimmed)
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "A batch with this name already exists".into(),
            ));
        }
        sqlx::query("UPDATE \"Batch\" SET name=$1,\"updatedAt\"=NOW() WHERE batch_id=$2")
            .bind(trimmed)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(s) = &b.section {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            return Err(AppError::BadRequest("Section is required".into()));
        }
        sqlx::query("UPDATE \"Batch\" SET section=$1,\"updatedAt\"=NOW() WHERE batch_id=$2")
            .bind(trimmed)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(a) = &b.academic_year {
        let trimmed = a.trim();
        if trimmed.is_empty() {
            return Err(AppError::BadRequest("Academic year is required".into()));
        }
        sqlx::query(
            "UPDATE \"Batch\" SET \"academicYear\"=$1,\"updatedAt\"=NOW() WHERE batch_id=$2",
        )
        .bind(trimmed)
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(v) = b.is_active {
        sqlx::query("UPDATE \"Batch\" SET \"isActive\"=$1,\"updatedAt\"=NOW() WHERE batch_id=$2")
            .bind(v)
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(staff_update) = &b.technical_staff_id {
        match staff_update {
            None => {
                if scope.technical_staff_id().is_some() {
                    return Err(AppError::Forbidden);
                }
                sqlx::query(
                    "UPDATE \"Batch\" SET technical_staff_id=NULL,\"updatedAt\"=NOW() WHERE batch_id=$1",
                )
                .bind(&id)
                .execute(&mut *tx)
                .await?;
            }
            Some(c) => {
                if scope.technical_staff_id().is_some() && *c != auth.0.sub {
                    return Err(AppError::Forbidden);
                }
                if sqlx::query("SELECT user_id AS id FROM \"User\" WHERE user_id=$1 AND role::text='ADMIN' AND status::text='ACTIVE' FOR SHARE")
                    .bind(c)
                    .fetch_optional(&mut *tx)
                    .await?
                    .is_none()
                {
                    return Err(AppError::BadRequest(
                        "Choose an active Technical Staff account.".into(),
                    ));
                }
                sqlx::query(
                    "UPDATE \"Batch\" SET technical_staff_id=$1,\"updatedAt\"=NOW() WHERE batch_id=$2",
                )
                .bind(c)
                .bind(&id)
                .execute(&mut *tx)
                .await?;
            }
        }
    }
    if let Some((schedule_id, label, start_time, end_time, grace_minutes)) = &validated_schedule {
        let existing_schedule_id = if let Some(target_schedule_id) = schedule_id {
            Some(sqlx::query_scalar::<_, String>(
                r#"SELECT schedule_id FROM "Schedule" WHERE schedule_id=$1 AND "batchId"=$2 FOR UPDATE"#,
            )
            .bind(target_schedule_id)
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(AppError::NotFound)?)
        } else {
            sqlx::query_scalar(
                r#"SELECT schedule_id FROM "Schedule" WHERE "batchId"=$1
                   ORDER BY "isActive" DESC, "createdAt" ASC LIMIT 1 FOR UPDATE"#,
            )
            .bind(&id)
            .fetch_optional(&mut *tx)
            .await?
        };
        if let Some(existing_id) = existing_schedule_id {
            // Capture legacy Duty Shifts while the Batch and Schedule locked above still have the old window.
            sqlx::query(
                r#"UPDATE "AttendanceLog" a
                   SET "scheduleStartTime"=s."startTime", "scheduleEndTime"=s."endTime",
                       "scheduleGraceMinutes"=s."graceMinutes"
                   FROM "Schedule" s WHERE a."scheduleId"=$1 AND s.schedule_id=$1
                     AND a."scheduleStartTime" IS NULL AND a."scheduleEndTime" IS NULL
                     AND a."scheduleGraceMinutes" IS NULL"#,
            )
            .bind(&existing_id)
            .execute(&mut *tx)
            .await?;
            if sqlx::query_scalar::<_, bool>(
                r#"SELECT EXISTS (
                    SELECT 1 FROM "AttendanceLog" WHERE "scheduleId"=$1
                    AND ("scheduleStartTime" IS NULL OR "scheduleEndTime" IS NULL OR "scheduleGraceMinutes" IS NULL)
                )"#,
            )
            .bind(&existing_id)
            .fetch_one(&mut *tx)
            .await?
            {
                return Err(AppError::Conflict("Incomplete attendance Schedule snapshot.".into()));
            }
            sqlx::query(
                r#"UPDATE "Schedule" SET label=COALESCE($1, label),"startTime"=$2,"endTime"=$3,
                   "graceMinutes"=COALESCE($4, "graceMinutes") WHERE schedule_id=$5"#,
            )
            .bind(label.as_deref())
            .bind(start_time)
            .bind(end_time)
            .bind(*grace_minutes)
            .bind(existing_id)
            .execute(&mut *tx)
            .await?;
        } else {
            sqlx::query(
                r#"INSERT INTO "Schedule" (schedule_id,"batchId",label,"startTime","endTime","graceMinutes","isActive","createdAt")
                   VALUES ($1,$2,$3,$4,$5,$6,true,NOW())"#,
            )
            .bind(uuid::Uuid::new_v4().to_string())
            .bind(&id)
            .bind(label.as_deref().unwrap_or("Regular Shift"))
            .bind(start_time)
            .bind(end_time)
            .bind(grace_minutes.unwrap_or(15))
            .execute(&mut *tx)
            .await?;
        }
        sqlx::query("UPDATE \"Batch\" SET \"updatedAt\"=NOW() WHERE batch_id=$1")
            .bind(&id)
            .execute(&mut *tx)
            .await?;
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "BATCH_UPDATED",
        "Batch",
        &id,
        json!({
            "name": b.name,
            "section": b.section,
            "academicYear": b.academic_year,
            "isActive": b.is_active,
            "technicalStaffId": b.technical_staff_id,
            "schedule": validated_schedule.as_ref().map(|(sid, lbl, st, et, gm)| json!({
                "id": sid,
                "label": lbl,
                "startTime": st,
                "endTime": et,
                "graceMinutes": gm,
            })),
        }),
    )
    .await?;
    tx.commit().await?;
    let updated = sqlx::query("SELECT batch_id AS id,name,section,\"academicYear\",\"isActive\",technical_staff_id,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Batch\" WHERE batch_id=$1").bind(&id).fetch_one(&state.db).await?;
    let schedules: Vec<serde_json::Value> = sqlx::query("SELECT schedule_id AS id,label,\"startTime\",\"endTime\",\"graceMinutes\" FROM \"Schedule\" WHERE \"batchId\"=$1 ORDER BY \"startTime\" ASC")
        .bind(&id)
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .map(|s| {
            Ok::<_, sqlx::Error>(json!({
                "id": s.try_get::<String, _>("id")?,
                "label": s.try_get::<String, _>("label")?,
                "startTime": s.try_get::<String, _>("startTime")?,
                "endTime": s.try_get::<String, _>("endTime")?,
                "graceMinutes": s.try_get::<i32, _>("graceMinutes")?,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut batch_value = batch_json(&updated)?;
    batch_value["schedules"] = json!(schedules);
    Ok(Json(json!({"batch": batch_value})))
}

#[cfg(test)]
mod tests {
    use super::{
        admin_can_assign_student, batch_duty_progress, batch_students, batches_create,
        batches_patch, parse_schedule_time, students_patch, validate_schedule_times, AppError,
        Json, Path, ReportsQuery,
    };
    use serde_json::json;

    #[tokio::test]
    async fn batch_completion_requires_a_positive_target_and_all_tasks_accepted() {
        let db = crate::duty::tests::test_pool(2).await;
        let batch = uuid::Uuid::new_v4().to_string();
        sqlx::query(
            r#"INSERT INTO "Batch" (batch_id, name, section, "academicYear", "updatedAt")
               VALUES ($1, $1, 'A', '2026-2027', NOW())"#,
        )
        .bind(&batch)
        .execute(&db)
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "passwordHash", "fullName", status, "batchId", "requiredHours", "updatedAt")
               SELECT $1 || suffix, $1 || suffix || '@test.local', 'hash', suffix, 'ACTIVE', $1, hours, NOW()
               FROM (VALUES ('-done', 1), ('-pending', 1), ('-zero', 0)) AS students(suffix, hours)"#,
        )
        .bind(&batch).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "AttendanceLog" (attendance_log_id, "studentId", "batchId", "shiftDate", "timeIn", "timeOut", "photoInKey", status, "creditedMinutes", "updatedAt")
               SELECT user_id, user_id, $1, '2026-01-01', '2026-01-01 08:00', '2026-01-01 09:00', 'test', 'APPROVED', 60, NOW()
               FROM "User" WHERE "batchId" = $1 AND "requiredHours" > 0"#,
        )
        .bind(&batch).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "Task" (task_id, title, instructions, deadline, "createdById", "updatedAt")
               VALUES ($1, 'Test task', 'Test task', NOW(), $1 || '-done', NOW())"#,
        )
        .bind(&batch).execute(&db).await.unwrap();
        sqlx::query(
            r#"INSERT INTO "TaskAssignment" (task_assignment_id, "taskId", "studentId", status, "updatedAt")
               VALUES ($1 || '-done', $1, $1 || '-done', 'ACCEPTED', NOW()),
                      ($1 || '-pending', $1, $1 || '-pending', 'SUBMITTED', NOW())"#,
        )
        .bind(&batch).execute(&db).await.unwrap();
        let filters = ReportsQuery {
            batch_id: Some(batch.clone()),
            ..ReportsQuery::default()
        };
        let progress = batch_duty_progress(&db, None, &filters, None, None)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "Task" WHERE task_id = $1"#)
            .bind(&batch)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "User" WHERE "batchId" = $1"#)
            .bind(&batch)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "Batch" WHERE batch_id = $1"#)
            .bind(&batch)
            .execute(&db)
            .await
            .unwrap();

        assert_eq!(progress[0]["totalStudents"], 3);
        assert_eq!(progress[0]["completedCount"], 1);
    }

    #[test]
    fn batch_students_enforces_limit() {
        assert!(batch_students(&json!({})).unwrap().is_none());
        assert!(batch_students(&json!({"students": {}})).is_err());
        assert!(batch_students(&json!({"students": vec![json!({}); 500]})).is_ok());
        assert!(matches!(
            batch_students(&json!({"students": vec![json!({}); 501]})),
            Err(AppError::BadRequest(_))
        ));
    }

    #[test]
    fn admin_can_assign_an_unassigned_student_only_to_owned_batch() {
        assert!(admin_can_assign_student(None, Some("admin-1"), "admin-1"));
        assert!(!admin_can_assign_student(None, Some("admin-2"), "admin-1"));
        assert!(!admin_can_assign_student(None, None, "admin-1"));
        assert!(!admin_can_assign_student(
            Some("admin-2"),
            Some("admin-1"),
            "admin-1"
        ));
        assert!(admin_can_assign_student(
            Some("admin-1"),
            Some("admin-1"),
            "admin-1"
        ));
    }

    #[test]
    fn student_and_batch_mappers_preserve_nulls_and_error_on_bad_columns() {
        use super::super::row_test_support::{MockCol, MockRow};
        use super::{batch_json, student_list_row_json};
        use chrono::Utc;

        let now = Utc::now();
        let mut student = MockRow::from_pairs([
            ("id", MockCol::Str("s1".into())),
            ("email", MockCol::Str("s@example.com".into())),
            ("fullName", MockCol::Str("Student".into())),
            ("studentIdNo", MockCol::OptStr(None)),
            ("program", MockCol::OptStr(None)),
            ("section", MockCol::OptStr(None)),
            ("status", MockCol::Str("ACTIVE".into())),
            ("batchId", MockCol::OptStr(None)),
            ("requiredHours", MockCol::F64(100.0)),
            ("createdAt", MockCol::Dt(now)),
        ]);
        assert!(student_list_row_json(&student, true).unwrap()["batch"].is_null());
        student.remove("requiredHours");
        assert!(matches!(
            student_list_row_json(&student, false),
            Err(sqlx::Error::ColumnNotFound(col)) if col == "requiredHours"
        ));

        let mut batch = MockRow::from_pairs([
            ("id", MockCol::Str("b1".into())),
            ("name", MockCol::Str("Batch 1".into())),
            ("section", MockCol::Str("A".into())),
            ("academicYear", MockCol::Str("2026".into())),
            ("isActive", MockCol::Bool(true)),
            ("technical_staff_id", MockCol::OptStr(Some("c1".into()))),
            ("createdAt", MockCol::Dt(now)),
            ("updatedAt", MockCol::Dt(now)),
        ]);
        assert_eq!(batch_json(&batch).unwrap()["isActive"], true);
        batch.insert("isActive", MockCol::Str("yes".into()));
        assert!(matches!(
            batch_json(&batch),
            Err(sqlx::Error::ColumnDecode { .. })
        ));
    }

    #[test]
    fn schedule_times_require_hh_mm_and_a_same_day_range() {
        assert_eq!(parse_schedule_time("08:00"), Some(8 * 60));
        assert_eq!(parse_schedule_time("23:59"), Some(23 * 60 + 59));
        for malformed in ["8:00", "08:0", "08:00:00", "24:00", "12:60", "ab:cd", ""] {
            assert_eq!(parse_schedule_time(malformed), None, "{malformed}");
        }
        assert!(validate_schedule_times("08:00", "12:00").is_ok());
        assert!(matches!(
            validate_schedule_times("22:00", "06:00"),
            Err(AppError::BadRequest(message)) if message.contains("overnight")
        ));
        assert!(validate_schedule_times("08:00", "08:00").is_err());
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn admin_mutations_roll_back_all_changes_and_side_effects_when_audit_insert_fails() {
        let db = crate::duty::tests::test_pool(1).await;
        sqlx::raw_sql(
            r#"
            CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
            CREATE TEMP TABLE "Batch" (LIKE "Batch" INCLUDING ALL);
            CREATE TEMP TABLE "Schedule" (LIKE "Schedule" INCLUDING ALL);
            CREATE TEMP TABLE "AttendanceLog" (LIKE "AttendanceLog" INCLUDING ALL);
            CREATE TEMP TABLE "TaskAssignment" (LIKE "TaskAssignment" INCLUDING ALL);
            CREATE TEMP TABLE "Conversation" (LIKE "Conversation" INCLUDING ALL);
            CREATE TEMP TABLE "ConversationMember" (LIKE "ConversationMember" INCLUDING ALL);
            CREATE TEMP TABLE "PasswordResetToken" (LIKE "PasswordResetToken" INCLUDING ALL);
            CREATE TEMP TABLE "EmailOutbox" (LIKE "EmailOutbox" INCLUDING ALL);
            CREATE TEMP TABLE "SystemConfig" (LIKE "SystemConfig" INCLUDING ALL);
            CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);

            INSERT INTO "SystemConfig" (system_config_id, "requiredPreOjtHours", "updatedAt")
            VALUES ('singleton', 100.0, NOW());

            INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "studentIdNo", "verificationToken", "batchId", "updatedAt")
            VALUES
              ('sa-1', 'sa1@example.test', 'hash', 'Tech Head', 'SUPERADMIN', 'ACTIVE', NULL, NULL, NULL, NOW()),
              ('pending-1', 'pending1@example.test', '', 'Pending One', 'STUDENT', 'PENDING_VERIFICATION', 'S-P1', 'tok-1', NULL, NOW()),
              ('pending-2', 'pending2@example.test', '', 'Pending Two', 'STUDENT', 'PENDING_VERIFICATION', 'S-P2', 'tok-2', NULL, NOW()),
              ('active-1', 'active1@example.test', 'hash', 'Active One', 'STUDENT', 'ACTIVE', 'S-A1', NULL, 'batch-1', NOW());

            INSERT INTO "Batch" (batch_id, name, section, "academicYear", "isActive", technical_staff_id, "createdAt", "updatedAt")
            VALUES
              ('batch-1', 'Batch One', 'BSIT-4A', '2026-2027', true, 'sa-1', NOW(), NOW()),
              ('batch-2', 'Batch Two', 'BSIT-4B', '2026-2027', true, 'sa-1', NOW(), NOW());

            INSERT INTO "Schedule" (schedule_id, "batchId", label, "startTime", "endTime", "graceMinutes", "isActive", "createdAt")
            VALUES ('sched-1', 'batch-1', 'Morning', '08:00', '17:00', 15, true, NOW());

            INSERT INTO "Conversation" (conversation_id, type, "batchId", "createdAt", "updatedAt")
            VALUES
              ('conv-1', 'BATCH', 'batch-1', NOW(), NOW()),
              ('conv-2', 'BATCH', 'batch-2', NOW(), NOW());

            INSERT INTO "ConversationMember" (conversation_member_id, "conversationId", "userId", "joinedAt")
            VALUES ('cm-1', 'conv-1', 'active-1', NOW());
            "#,
        )
        .execute(&db)
        .await
        .unwrap();

        let (state, auth) = crate::duty::tests::test_actor(db.clone(), "sa-1", "SUPERADMIN").await;

        sqlx::raw_sql(r#"ALTER TABLE "AuditLog" ADD CONSTRAINT block_admin_audit CHECK (false)"#)
            .execute(&db)
            .await
            .unwrap();

        // 1. Single student verification rollback
        assert!(students_patch(
            state.clone(),
            auth.clone(),
            Json(json!({"studentId": "pending-1", "batchId": "batch-1"})),
        )
        .await
        .is_err());
        let p1: (String, Option<String>, Option<String>) = sqlx::query_as(
            r#"SELECT status::text, "verificationToken", "batchId" FROM "User" WHERE user_id = 'pending-1'"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(p1, ("PENDING_VERIFICATION".into(), Some("tok-1".into()), None));

        // 2. Bulk student verification rollback
        assert!(students_patch(
            state.clone(),
            auth.clone(),
            Json(json!({"studentIds": ["pending-1", "pending-2"], "batchId": "batch-1"})),
        )
        .await
        .is_err());
        let pending_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) FROM "User" WHERE user_id IN ('pending-1', 'pending-2') AND status = 'PENDING_VERIFICATION' AND "verificationToken" IS NOT NULL AND "batchId" IS NULL"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(pending_count, 2);

        // 3. Student status & batch transfer rollback (including conversation membership)
        assert!(students_patch(
            state.clone(),
            auth.clone(),
            Json(json!({"id": "active-1", "status": "SUSPENDED", "batchId": "batch-2"})),
        )
        .await
        .is_err());
        let a1: (String, Option<String>, i32) = sqlx::query_as(
            r#"SELECT status::text, "batchId", "tokenVersion" FROM "User" WHERE user_id = 'active-1'"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(a1, ("ACTIVE".into(), Some("batch-1".into()), 0));
        let convs: Vec<String> = sqlx::query_scalar(
            r#"SELECT "conversationId" FROM "ConversationMember" WHERE "userId" = 'active-1'"#,
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(convs, ["conv-1"]);

        // 4. Wizard batch creation rollback (Batch, Schedule, new Student, PasswordResetToken, EmailOutbox, existing student batchId)
        assert!(batches_create(
            state.clone(),
            auth.clone(),
            Json(json!({
                "batch": { "name": "Wizard Fail Batch", "section": "BSIT-4C", "academicYear": "2026-2027", "technicalStaffId": "sa-1" },
                "schedule": { "label": "Morning", "startTime": "08:00", "endTime": "12:00" },
                "students": [
                    { "email": "active1@example.test", "studentIdNo": "S-A1", "fullName": "Active One" },
                    { "email": "newstud@example.test", "studentIdNo": "S-NEW", "fullName": "New Student" }
                ]
            })),
        )
        .await
        .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(r#"SELECT COUNT(*) FROM "Batch" WHERE name = 'Wizard Fail Batch'"#)
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(r#"SELECT COUNT(*) FROM "User" WHERE email = 'newstud@example.test'"#)
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(r#"SELECT COUNT(*) FROM "PasswordResetToken""#)
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, i64>(r#"SELECT COUNT(*) FROM "EmailOutbox""#)
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            sqlx::query_scalar::<_, Option<String>>(r#"SELECT "batchId" FROM "User" WHERE user_id = 'active-1'"#)
                .fetch_one(&db)
                .await
                .unwrap()
                .as_deref(),
            Some("batch-1")
        );

        // 5. Simple batch creation rollback
        assert!(batches_create(
            state.clone(),
            auth.clone(),
            Json(json!({
                "name": "Simple Fail Batch",
                "section": "BSIT-4D",
                "academicYear": "2026-2027",
                "technicalStaffId": "sa-1"
            })),
        )
        .await
        .is_err());
        assert_eq!(
            sqlx::query_scalar::<_, i64>(r#"SELECT COUNT(*) FROM "Batch" WHERE name = 'Simple Fail Batch'"#)
                .fetch_one(&db)
                .await
                .unwrap(),
            0
        );

        // 6. Batch patch rollback
        assert!(batches_patch(
            state.clone(),
            auth.clone(),
            Path("batch-1".into()),
            Json(json!({
                "name": "Renamed Batch",
                "isActive": false,
                "schedule": { "id": "sched-1", "startTime": "09:00", "endTime": "18:00" }
            })),
        )
        .await
        .is_err());
        let b1: (String, bool) = sqlx::query_as(
            r#"SELECT name, "isActive" FROM "Batch" WHERE batch_id = 'batch-1'"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(b1, ("Batch One".into(), true));
        let s1: (String, String) = sqlx::query_as(
            r#"SELECT "startTime", "endTime" FROM "Schedule" WHERE schedule_id = 'sched-1'"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(s1, ("08:00".into(), "17:00".into()));

        // Drop constraint and verify retry succeeds with exactly one audit entry per action
        sqlx::raw_sql(r#"ALTER TABLE "AuditLog" DROP CONSTRAINT block_admin_audit"#)
            .execute(&db)
            .await
            .unwrap();

        assert!(students_patch(
            state.clone(),
            auth.clone(),
            Json(json!({"studentId": "pending-1", "batchId": "batch-1"})),
        )
        .await
        .is_ok());
        assert!(students_patch(
            state.clone(),
            auth.clone(),
            Json(json!({"id": "active-1", "status": "SUSPENDED", "batchId": "batch-2"})),
        )
        .await
        .is_ok());
        assert!(batches_create(
            state.clone(),
            auth.clone(),
            Json(json!({
                "name": "Simple Success Batch",
                "section": "BSIT-4D",
                "academicYear": "2026-2027",
                "technicalStaffId": "sa-1"
            })),
        )
        .await
        .is_ok());
        assert!(batches_patch(
            state.clone(),
            auth.clone(),
            Path("batch-1".into()),
            Json(json!({"name": "Renamed Batch"})),
        )
        .await
        .is_ok());

        let actions: Vec<(String, String)> = sqlx::query_as(
            r#"SELECT action, "entityId" FROM "AuditLog" ORDER BY action ASC, "entityId" ASC"#,
        )
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(actions.len(), 6);
        assert!(actions.contains(&("STUDENT_VERIFIED".into(), "pending-1".into())));
        assert!(actions.contains(&("STUDENT_BATCH_TRANSFERRED".into(), "pending-1".into())));
        assert!(actions.contains(&("STUDENT_SUSPENDED".into(), "active-1".into())));
        assert!(actions.contains(&("STUDENT_BATCH_TRANSFERRED".into(), "active-1".into())));
        assert!(actions.contains(&("BATCH_UPDATED".into(), "batch-1".into())));
        assert_eq!(
            actions.iter().filter(|(a, _)| a == "BATCH_CREATED").count(),
            1
        );
    }
}
