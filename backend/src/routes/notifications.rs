use crate::audit::write_audit_log;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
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
        .try_get("c")?;
    let unread: i64 = sqlx::query(
        "SELECT COUNT(*) as c FROM \"Notification\" WHERE \"userId\"=$1 AND \"isRead\"=false",
    )
    .bind(&auth.0.sub)
    .fetch_one(&state.db)
    .await?
    .try_get("c")?;
    let items = rows
        .iter()
        .map(notification_row_json)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(Json(
        json!({"data": items, "page": page, "pageSize": ps, "total": total, "totalPages": (total as f64 / ps as f64).ceil(), "unread": unread}),
    ))
}

fn notification_row_json(r: &impl super::RowGet) -> std::result::Result<Value, sqlx::Error> {
    Ok(json!({
        "id": r.get_str("id")?,
        "userId": r.get_str("userId")?,
        "type": r.get_str("type")?,
        "title": r.get_str("title")?,
        "body": r.get_str("body")?,
        "link": r.get_opt_str("link")?,
        "isRead": r.get_bool("isRead")?,
        "createdAt": r.get_dt("createdAt")?.to_rfc3339(),
    }))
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
        crate::audit::log_audit_failure(
        write_audit_log(
            &state,
            Some(&auth.0.sub),
            "NOTIFICATIONS_MARK_READ",
            "Notification",
            "multiple",
            json!({"count": res.rows_affected()}),
        ).await,
        "mark all notifications read",
    );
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
    crate::audit::log_audit_failure(
        write_audit_log(
        &state,
        Some(&auth.0.sub),
        "NOTIFICATIONS_MARK_READ",
        "Notification",
        "multiple",
        json!({"count": marked}),
    ).await,
        "mark selected notifications read",
    );
    Ok(Json(json!({"markedRead": marked})))
}

#[cfg(test)]
mod tests {
    use super::super::row_test_support::{MockCol, MockRow};
    use super::{notification_row_json, MarkReadInput};
    use axum::response::IntoResponse;
    use chrono::Utc;

    #[test]
    fn notification_row_json_preserves_null_link_and_errors_on_bad_columns() {
        let mut row = MockRow::from_pairs([
            ("id", MockCol::Str("n1".into())),
            ("userId", MockCol::Str("u1".into())),
            ("type", MockCol::Str("INFO".into())),
            ("title", MockCol::Str("Hello".into())),
            ("body", MockCol::Str("World".into())),
            ("link", MockCol::OptStr(None)),
            ("isRead", MockCol::Bool(false)),
            ("createdAt", MockCol::Dt(Utc::now())),
        ]);
        assert!(notification_row_json(&row).unwrap()["link"].is_null());
        row.remove("isRead");
        assert!(matches!(
            notification_row_json(&row),
            Err(sqlx::Error::ColumnNotFound(col)) if col == "isRead"
        ));
    }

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
