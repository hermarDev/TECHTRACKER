mod admin;
mod attendance;
mod auth;
mod files;
mod inspections;
mod messages;
mod notifications;
mod pre_ojt_records;
mod profile;
mod superadmin;
mod tasks;
mod uploads;

#[cfg(test)]
mod attendance_duty_tests;
#[cfg(test)]
mod attendance_integrity_tests;

use crate::error::AppError;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{
    postgres::{PgPoolCopyExt, PgRow},
    PgPool, Postgres, QueryBuilder, Row,
};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .merge(auth::router())
        .merge(profile::router())
        .merge(pre_ojt_records::router())
        .merge(attendance::router())
        .merge(tasks::router())
        .merge(inspections::router())
        .merge(messages::router())
        .merge(notifications::router())
        .merge(admin::router())
        .merge(superadmin::router())
        .merge(uploads::router())
        .merge(files::router())
}

pub(crate) fn like_pattern(value: &str) -> String {
    format!(
        "%{}%",
        value
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_")
    )
}

pub(crate) fn normalize_pagination(page: Option<i64>, page_size: Option<i64>) -> (i64, i64, i64) {
    let page = page.unwrap_or(1).max(1);
    let mut ps = page_size.unwrap_or(15);
    if ![15, 25, 50].contains(&ps) {
        ps = 15;
    }
    let skip = (page - 1) * ps;
    (page, ps, skip)
}

#[derive(Deserialize, Default)]
pub(crate) struct AuditQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    #[serde(rename = "entityType")]
    entity_type: Option<String>,
    action: Option<String>,
}

struct AuditFilters<'a> {
    search_pattern: Option<String>,
    entity_type: Option<&'a str>,
    action: Option<&'a str>,
}

impl<'a> AuditFilters<'a> {
    fn new(params: &'a AuditQuery) -> crate::error::Result<Self> {
        Ok(Self {
            search_pattern: audit_filter(&params.search, "Invalid audit search")?.map(like_pattern),
            entity_type: audit_filter(&params.entity_type, "Invalid audit entity type")?,
            action: audit_filter(&params.action, "Invalid audit action")?,
        })
    }
}

fn audit_filter<'a>(
    value: &'a Option<String>,
    error: &str,
) -> crate::error::Result<Option<&'a str>> {
    match value.as_deref().map(str::trim) {
        Some(value) if value.contains('\0') => Err(AppError::BadRequest(error.into())),
        Some("") | None => Ok(None),
        value => Ok(value),
    }
}

type PushAuditValue<'a> = fn(&mut QueryBuilder<'a, Postgres>, &'a str);

fn push_bound_audit_value<'a>(query: &mut QueryBuilder<'a, Postgres>, value: &'a str) {
    query.push_bind(value);
}

fn push_copy_audit_value<'a>(query: &mut QueryBuilder<'a, Postgres>, value: &'a str) {
    query.push(pg_text_expr(value));
}

fn push_audit_scope<'a>(
    query: &mut QueryBuilder<'a, Postgres>,
    technical_staff_scope: Option<&'a str>,
    push_value: PushAuditValue<'a>,
) {
    if let Some(technical_staff_id) = technical_staff_scope {
        query.push(" AND (a.\"actorId\"=");
        push_value(query, technical_staff_id);
        query.push(" OR EXISTS (SELECT 1 FROM \"User\" s JOIN \"Batch\" b ON b.batch_id=s.\"batchId\" WHERE s.user_id=a.\"actorId\" AND s.role::text='STUDENT' AND b.technical_staff_id=");
        push_value(query, technical_staff_id);
        query.push("))");
    }
}

fn push_audit_filters<'a>(
    query: &mut QueryBuilder<'a, Postgres>,
    filters: &'a AuditFilters<'a>,
    push_value: PushAuditValue<'a>,
) {
    if let Some(pattern) = filters.search_pattern.as_deref() {
        query.push(" AND (");
        for (index, column) in [
            "a.action",
            "a.\"entityType\"",
            "a.\"entityId\"",
            "u.\"fullName\"",
            "u.email",
            "u.section",
        ]
        .into_iter()
        .enumerate()
        {
            if index > 0 {
                query.push(" OR ");
            }
            query.push(column).push(" ILIKE ");
            push_value(query, pattern);
            query.push(" ESCAPE '!'");
        }
        query.push(")");
    }
    if let Some(entity_type) = filters.entity_type {
        query.push(" AND a.\"entityType\"=");
        push_value(query, entity_type);
    }
    if let Some(action) = filters.action {
        query.push(" AND a.action=");
        push_value(query, action);
    }
}

pub(crate) struct TwinQuery<'a> {
    count: QueryBuilder<'a, Postgres>,
    data: QueryBuilder<'a, Postgres>,
}

impl<'a> TwinQuery<'a> {
    pub(crate) fn new(count_sql: &'a str, data_sql: &'a str) -> Self {
        Self {
            count: QueryBuilder::new(count_sql),
            data: QueryBuilder::new(data_sql),
        }
    }

    pub(crate) async fn fetch_page(
        mut self,
        db: &PgPool,
        order_by: &str,
        page_size: i64,
        skip: i64,
    ) -> crate::error::Result<(i64, Vec<PgRow>)> {
        let total: i64 = self
            .count
            .build()
            .fetch_one(db)
            .await?
            .try_get("c")
            .unwrap_or(0);
        self.data
            .push(" ")
            .push(order_by)
            .push(" LIMIT ")
            .push_bind(page_size)
            .push(" OFFSET ")
            .push_bind(skip);
        let rows = self.data.build().fetch_all(db).await?;
        Ok((total, rows))
    }
}

pub(crate) async fn query_audit_logs(
    db: &PgPool,
    params: &AuditQuery,
    technical_staff_scope: Option<&str>,
) -> crate::error::Result<Value> {
    let filters = AuditFilters::new(params)?;
    let (page, page_size, skip) = normalize_pagination(params.page, params.page_size);
    let mut twin = TwinQuery::new(
        "SELECT COUNT(*) AS c FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.user_id=a.\"actorId\" WHERE TRUE",
        "SELECT a.audit_log_id AS id,a.\"actorId\",a.action,a.\"entityType\",a.\"entityId\",a.details,a.\"createdAt\"::timestamptz,u.\"fullName\" AS \"actorFullName\",u.email AS \"actorEmail\",u.role::text AS \"actorRole\" FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.user_id=a.\"actorId\" WHERE TRUE",
    );
    let mut types_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT DISTINCT a.\"entityType\" FROM \"AuditLog\" a WHERE TRUE",
    );
    for query in [&mut twin.count, &mut twin.data] {
        push_audit_scope(query, technical_staff_scope, push_bound_audit_value);
        push_audit_filters(query, &filters, push_bound_audit_value);
    }
    push_audit_scope(&mut types_query, technical_staff_scope, push_bound_audit_value);
    let (total, rows) = twin
        .fetch_page(db, "ORDER BY a.\"createdAt\" DESC", page_size, skip)
        .await?;
    let data: Vec<Value> = rows
        .into_iter()
        .map(|row| {
            let actor_id: Option<String> = row.try_get("actorId").unwrap_or(None);
            let actor = actor_id.as_ref().map(|id| {
                json!({
                    "id": id,
                    "fullName": row.try_get::<Option<String>,_>("actorFullName").unwrap_or(None),
                    "email": row.try_get::<Option<String>,_>("actorEmail").unwrap_or(None),
                    "role": row.try_get::<Option<String>,_>("actorRole").unwrap_or(None),
                })
            });
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "actorId": actor_id,
                "actor": actor,
                "action": row.try_get::<String,_>("action").unwrap_or_default(),
                "entityType": row.try_get::<String,_>("entityType").unwrap_or_default(),
                "entityId": row.try_get::<String,_>("entityId").unwrap_or_default(),
                "details": row.try_get::<Value,_>("details").unwrap_or(json!({})),
                "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|date| date.to_rfc3339()).unwrap_or_default(),
            })
        })
        .collect();
    let entity_types = types_query
        .push(" ORDER BY a.\"entityType\" ASC")
        .build()
        .fetch_all(db)
        .await?
        .into_iter()
        .filter_map(|row| row.try_get::<String, _>("entityType").ok())
        .collect::<Vec<_>>();
    Ok(json!({
        "data": data,
        "page": page,
        "pageSize": page_size,
        "total": total,
        "totalPages": (total as f64 / page_size as f64).ceil() as i64,
        "entityTypes": entity_types,
    }))
}

pub(crate) fn pg_text_expr(value: &str) -> String {
    // COPY accepts raw SQL only; hex encoding keeps filter values outside SQL syntax.
    format!(
        "convert_from(decode('{}','hex'),'UTF8')",
        hex::encode(value)
    )
}

pub(crate) fn csv_sql_cell(value: &str) -> String {
    let value = format!("COALESCE(({value})::text, '')");
    format!(
        "CASE WHEN LEFT({value},1) IN ('=', '+', '-', '@', CHR(9), CHR(10), CHR(11), CHR(12), CHR(13)) THEN '''' || {value} ELSE {value} END"
    )
}

pub(crate) async fn export_audit_logs_csv(
    db: &PgPool,
    params: &AuditQuery,
    technical_staff_scope: Option<&str>,
) -> crate::error::Result<Response> {
    let filters = AuditFilters::new(params)?;
    let mut query = QueryBuilder::new(format!(
        "COPY (SELECT {} AS id,{} AS \"actorId\",{} AS \"actorName\",{} AS \"actorEmail\",{} AS action,{} AS \"entityType\",{} AS \"entityId\",{} AS details,{} AS \"createdAt\" FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.user_id=a.\"actorId\" WHERE TRUE",
        csv_sql_cell("a.audit_log_id"),
        csv_sql_cell("a.\"actorId\""),
        csv_sql_cell("u.\"fullName\""),
        csv_sql_cell("u.email"),
        csv_sql_cell("a.action"),
        csv_sql_cell("a.\"entityType\""),
        csv_sql_cell("a.\"entityId\""),
        csv_sql_cell("a.details"),
        csv_sql_cell("to_char(a.\"createdAt\"::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')"),
    ));
    push_audit_scope(&mut query, technical_staff_scope, push_copy_audit_value);
    push_audit_filters(&mut query, &filters, push_copy_audit_value);
    query.push(" ORDER BY a.\"createdAt\" DESC,a.audit_log_id ASC) TO STDOUT WITH (FORMAT CSV, HEADER TRUE)");
    let stream = db.copy_out_raw(query.sql()).await?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"audit.csv\"",
        )
        .body(Body::from_stream(stream))
        .map_err(|error| crate::error::AppError::Internal(error.to_string()))
}

pub(crate) fn csv_cell(value: &str) -> String {
    let needs_formula_guard = value
        .chars()
        .next()
        .is_some_and(|first| first.is_control() || matches!(first, '=' | '+' | '-' | '@'));
    let sanitized = if needs_formula_guard {
        format!("'{value}")
    } else {
        value.to_string()
    };
    if sanitized.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", sanitized.replace('"', "\"\""))
    } else {
        sanitized
    }
}

async fn health(State(state): State<AppState>) -> (StatusCode, Json<serde_json::Value>) {
    match sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.db)
        .await
    {
        Ok(1) => (StatusCode::OK, Json(json!({"status": "ok", "db": "ok"}))),
        Ok(_) | Err(_) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"status": "error", "db": "error"})),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::{
        csv_cell, csv_sql_cell, like_pattern, pg_text_expr, push_audit_filters, push_audit_scope,
        push_bound_audit_value, push_copy_audit_value, AppError, AuditFilters, AuditQuery,
        QueryBuilder,
    };

    #[test]
    fn search_patterns_treat_wildcards_as_literal_text() {
        assert_eq!(like_pattern("lab_%!"), "%lab!_!%!!%");
    }

    #[test]
    fn audit_query_and_export_use_the_same_normalized_filters() {
        let params = AuditQuery {
            search: Some(" lab_%! ".into()),
            entity_type: Some(" \t ".into()),
            action: Some(" UPDATE ".into()),
            ..AuditQuery::default()
        };
        let filters = AuditFilters::new(&params).unwrap();
        assert_eq!(filters.search_pattern.as_deref(), Some("%lab!_!%!!%"));
        assert_eq!(filters.entity_type, None);
        assert_eq!(filters.action, Some("UPDATE"));

        let mut list = QueryBuilder::new("WHERE TRUE");
        push_audit_scope(&mut list, Some("technical-staff"), push_bound_audit_value);
        push_audit_filters(&mut list, &filters, push_bound_audit_value);
        let mut csv = QueryBuilder::new("WHERE TRUE");
        push_audit_scope(&mut csv, Some("technical-staff"), push_copy_audit_value);
        push_audit_filters(&mut csv, &filters, push_copy_audit_value);

        assert!(list.sql().contains("a.\"actorId\"=$1"));
        assert!(list.sql().contains("b.technical_staff_id=$2"));
        assert!(list.sql().contains("a.action ILIKE $3 ESCAPE '!'"));
        assert!(list.sql().ends_with("AND a.action=$9"));
        let mut expected = list.sql().to_owned();
        for (index, value) in [
            "technical-staff",
            "technical-staff",
            "%lab!_!%!!%",
            "%lab!_!%!!%",
            "%lab!_!%!!%",
            "%lab!_!%!!%",
            "%lab!_!%!!%",
            "%lab!_!%!!%",
            "UPDATE",
        ]
        .iter()
        .enumerate()
        {
            expected = expected.replace(&format!("${}", index + 1), &pg_text_expr(value));
        }
        assert_eq!(csv.sql(), expected);
    }

    #[test]
    fn audit_filters_reject_null_bytes_in_every_field() {
        for (search, entity_type, action, expected) in [
            (Some("x\0".into()), None, None, "Invalid audit search"),
            (None, Some("x\0".into()), None, "Invalid audit entity type"),
            (None, None, Some("x\0".into()), "Invalid audit action"),
        ] {
            let params = AuditQuery {
                search,
                entity_type,
                action,
                ..AuditQuery::default()
            };
            assert!(
                matches!(AuditFilters::new(&params), Err(AppError::BadRequest(message)) if message == expected)
            );
        }
    }

    #[test]
    fn audit_export_filter_values_are_hex_encoded() {
        let value = "x' OR 1=1 --";
        assert_eq!(
            pg_text_expr(value),
            format!(
                "convert_from(decode('{}','hex'),'UTF8')",
                hex::encode(value)
            )
        );
    }

    #[test]
    fn audit_csv_cells_neutralize_spreadsheet_formulas() {
        let expression = csv_sql_cell("a.action");
        assert!(expression.contains("LEFT(COALESCE((a.action)::text, ''),1)"));
        assert!(expression.contains("THEN '''' ||"));
        assert!(expression.contains("CHR(9), CHR(10), CHR(11), CHR(12), CHR(13)"));
    }

    #[test]
    fn csv_cells_neutralize_lf_and_other_leading_control_characters() {
        assert_eq!(csv_cell("\n=1+1"), "\"'\n=1+1\"");
        for code in 0..=0x1f {
            let value = format!("{}=1+1", char::from(code));
            let cell = csv_cell(&value);
            assert!(
                cell.starts_with('\'') || cell.starts_with("\"'"),
                "leading control {code:#04x} was not neutralized"
            );
        }
        assert!(csv_cell("\u{7f}=1+1").starts_with('\''));
        assert_eq!(csv_cell("safe"), "safe");
    }
}
