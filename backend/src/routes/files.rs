use crate::error::AppError;
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/files/*key", get(serve))
}

async fn serve(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(key): Path<String>,
) -> Result<Response, AppError> {
    if !auth.scope()?.can_read_evidence(&state.db, &key).await? {
        return Err(AppError::NotFound);
    }

    let stored = state.storage.read(&key).await?;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, stored.mime)
        .header("x-content-type-options", "nosniff")
        .header(header::CACHE_CONTROL, "private, max-age=0")
        .body(Body::from(stored.bytes))
        .map_err(|e| AppError::Internal(e.to_string()))
}
