use crate::audit::write_audit_log;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Row};

#[derive(Deserialize, Default)]
struct NotifQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    #[serde(rename = "unreadOnly")]
    unread_only: Option<bool>,
}

#[derive(Deserialize, Default)]
struct MarkReadInput {
    ids: Option<Vec<String>>,
    id: Option<String>,
    all: Option<bool>,
}

impl MarkReadInput {
    fn target_ids(self) -> Result<Vec<String>> {
        let target_ids = self
            .ids
            .unwrap_or_else(|| self.id.map(|id| vec![id]).unwrap_or_default());
        if target_ids.len() > 200 {
            return Err(AppError::BadRequest(
                "At most 200 notification ids are allowed".into(),
            ));
        }
        Ok(target_ids)
    }
}

pub fn router() -> Router<AppState> {
    Router::new().route("/api/notifications", get(list).patch(mark_read))
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<NotifQuery>,
) -> Result<Json<serde_json::Value>> {
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size);
    let unread_only = q.unread_only.unwrap_or(false);
    let mut rows_query = QueryBuilder::new(
        "SELECT notification_id AS id,\"userId\",type::text,title,body,link,\"isRead\",\"createdAt\"::timestamptz FROM \"Notification\" WHERE \"userId\"=",
    );
    rows_query.push_bind(&auth.0.sub);
    let mut count_query =
        QueryBuilder::new("SELECT COUNT(*) as c FROM \"Notification\" WHERE \"userId\"=");
    count_query.push_bind(&auth.0.sub);
    if unread_only {
        rows_query.push(" AND \"isRead\"=false");
        count_query.push(" AND \"isRead\"=false");
    }
    let rows = rows_query
        .push(" ORDER BY \"createdAt\" DESC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let unread: i64 = sqlx::query(
        "SELECT COUNT(*) as c FROM \"Notification\" WHERE \"userId\"=$1 AND \"isRead\"=false",
    )
    .bind(&auth.0.sub)
    .fetch_one(&state.db)
    .await?
    .try_get("c")
    .unwrap_or(0);
    let items: Vec<serde_json::Value> = rows.into_iter().map(|r| json!({
        "id": r.try_get::<String,_>("id").unwrap_or_default(),
        "userId": r.try_get::<String,_>("userId").unwrap_or_default(),
        "type": r.try_get::<String,_>("type").unwrap_or_default(),
        "title": r.try_get::<String,_>("title").unwrap_or_default(),
        "body": r.try_get::<String,_>("body").unwrap_or_default(),
        "link": r.try_get::<Option<String>,_>("link").unwrap_or(None),
        "isRead": r.try_get::<bool,_>("isRead").unwrap_or(false),
        "createdAt": r.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    })).collect();
    Ok(Json(
        json!({"data": items, "page": page, "pageSize": ps, "total": total, "totalPages": (total as f64 / ps as f64).ceil(), "unread": unread}),
    ))
}

async fn mark_read(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let input: MarkReadInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid input".into()))?;
    let all = input.all.unwrap_or(false);
    let target_ids = input.target_ids()?;
    if all {
        let res = sqlx::query(
            "UPDATE \"Notification\" SET \"isRead\"=true WHERE \"userId\"=$1 AND \"isRead\"=false",
        )
        .bind(&auth.0.sub)
        .execute(&state.db)
        .await?;
        write_audit_log(
            &state,
            Some(&auth.0.sub),
            "NOTIFICATIONS_MARK_READ",
            "Notification",
            "multiple",
            json!({"count": res.rows_affected()}),
        )
        .await
        .ok();
        return Ok(Json(json!({"markedRead": res.rows_affected()})));
    }
    if target_ids.is_empty() {
        return Err(AppError::BadRequest("No notification ids provided".into()));
    }
    let res = sqlx::query(
        "UPDATE \"Notification\" SET \"isRead\"=true WHERE notification_id = ANY($1) AND \"userId\"=$2",
    )
    .bind(&target_ids)
    .bind(&auth.0.sub)
    .execute(&state.db)
    .await?;
    let marked = res.rows_affected();
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "NOTIFICATIONS_MARK_READ",
        "Notification",
        "multiple",
        json!({"count": marked}),
    )
    .await
    .ok();
    Ok(Json(json!({"markedRead": marked})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::response::IntoResponse;

    #[test]
    fn mark_read_rejects_more_than_200_ids() {
        let input = |count| MarkReadInput {
            ids: Some((0..count).map(|id: usize| id.to_string()).collect()),
            ..Default::default()
        };
        assert_eq!(input(200).target_ids().unwrap().len(), 200);
        assert_eq!(
            input(201)
                .target_ids()
                .unwrap_err()
                .into_response()
                .status(),
            axum::http::StatusCode::BAD_REQUEST
        );
    }
}
