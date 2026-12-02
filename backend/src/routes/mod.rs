pub mod admin;
pub mod attendance;
pub mod auth;
pub mod files;
pub mod inspections;
pub mod messages;
pub mod notifications;
pub mod profile;
pub mod superadmin;
pub mod tasks;
pub mod uploads;

#[cfg(test)]
mod attendance_duty_tests;
#[cfg(test)]
mod attendance_integrity_tests;

use crate::state::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, QueryBuilder, Row};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/health", get(health))
        .merge(auth::router())
        .merge(profile::router())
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

pub(crate) fn strip_image_metadata_for_upload(
    bytes: Vec<u8>,
    mime: &str,
) -> crate::error::Result<Vec<u8>> {
    if mime.starts_with("image/") {
        crate::storage::strip_image_metadata(&bytes)
            .map_err(|e| crate::error::AppError::BadRequest(e.into()))
    } else {
        Ok(bytes)
    }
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

pub(crate) async fn query_audit_logs(
    db: &PgPool,
    params: &AuditQuery,
    coordinator_scope: Option<&str>,
) -> crate::error::Result<Value> {
    let (page, page_size, skip) = normalize_pagination(params.page, params.page_size);
    let mut count_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT COUNT(*) AS c FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.id=a.\"actorId\" WHERE TRUE",
    );
    let mut data_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT a.id,a.\"actorId\",a.action,a.\"entityType\",a.\"entityId\",a.details,a.\"createdAt\"::timestamptz,u.\"fullName\" AS \"actorFullName\",u.email AS \"actorEmail\",u.role::text AS \"actorRole\" FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.id=a.\"actorId\" WHERE TRUE",
    );
    let mut types_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT DISTINCT a.\"entityType\" FROM \"AuditLog\" a WHERE TRUE",
    );
    if let Some(coordinator_id) = coordinator_scope {
        for query in [&mut count_query, &mut data_query, &mut types_query] {
            query
                .push(" AND (a.\"actorId\"=")
                .push_bind(coordinator_id)
                .push(" OR EXISTS (SELECT 1 FROM \"User\" s JOIN \"Batch\" b ON b.id=s.\"batchId\" WHERE s.id=a.\"actorId\" AND s.role::text='STUDENT' AND b.\"coordinatorId\"=")
                .push_bind(coordinator_id)
                .push("))");
        }
    }
    if let Some(search) = params.search.as_deref().filter(|value| !value.is_empty()) {
        let pattern = like_pattern(search);
        for query in [&mut count_query, &mut data_query] {
            query
                .push(" AND (a.action ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR a.\"entityType\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR a.\"entityId\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.\"fullName\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.email ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR u.section ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!')");
        }
    }
    if let Some(entity_type) = params
        .entity_type
        .as_deref()
        .filter(|value| !value.is_empty())
    {
        count_query
            .push(" AND a.\"entityType\"=")
            .push_bind(entity_type);
        data_query
            .push(" AND a.\"entityType\"=")
            .push_bind(entity_type);
    }
    if let Some(action) = params.action.as_deref().filter(|value| !value.is_empty()) {
        count_query.push(" AND a.action=").push_bind(action);
        data_query.push(" AND a.action=").push_bind(action);
    }
    let total: i64 = count_query
        .build()
        .fetch_one(db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let rows = data_query
        .push(" ORDER BY a.\"createdAt\" DESC LIMIT ")
        .push_bind(page_size)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(db)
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

pub(crate) fn csv_cell(value: &str) -> String {
    let sanitized = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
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
    use super::{like_pattern, strip_image_metadata_for_upload};
    use crate::storage::sniff_mime;

    #[test]
    fn search_patterns_treat_wildcards_as_literal_text() {
        assert_eq!(like_pattern("lab_%!"), "%lab!_!%!!%");
    }

    #[test]
    fn upload_strips_jpeg_app1_metadata_and_preserves_pdf_bytes() {
        let exif = b"Exif\0\0GPS coordinates";
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE1];
        jpeg.extend_from_slice(&((exif.len() + 2) as u16).to_be_bytes());
        jpeg.extend_from_slice(exif);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        let (mime, _) = sniff_mime(&jpeg).unwrap();

        let cleaned = strip_image_metadata_for_upload(jpeg, mime).unwrap();
        assert_eq!(cleaned, [0xFF, 0xD8, 0xFF, 0xD9]);

        let pdf = b"%PDF-1.7\nmetadata stays intact".to_vec();
        let (mime, _) = sniff_mime(&pdf).unwrap();
        assert_eq!(
            strip_image_metadata_for_upload(pdf.clone(), mime).unwrap(),
            pdf
        );
    }
}
