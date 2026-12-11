use crate::error::AppError;
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use tokio_util::io::ReaderStream;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/files/*key", get(serve))
}

fn etag_matches(headers: &HeaderMap, etag: &str) -> bool {
    let Some(raw) = headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    raw.split(',').any(|candidate| {
        let trimmed = candidate.trim();
        trimmed == "*" || trimmed == etag || trimmed.strip_prefix("W/") == Some(etag)
    })
}

pub(super) async fn serve(
    auth: AuthUser,
    State(state): State<AppState>,
    Path(key): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    if !auth.scope()?.can_read_evidence(&state.db, &key).await? {
        return Err(AppError::NotFound);
    }

    let opened = state.storage.open(&key).await?;
    if etag_matches(&headers, &opened.etag) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, &opened.etag)
            .header(header::CACHE_CONTROL, "private, max-age=300")
            .header("x-content-type-options", "nosniff")
            .body(Body::empty())
            .map_err(|e| AppError::Internal(e.to_string()));
    }

    let stream = ReaderStream::new(opened.file);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, opened.mime)
        .header(header::CONTENT_LENGTH, opened.len)
        .header(header::ETAG, &opened.etag)
        .header(header::CACHE_CONTROL, "private, max-age=300")
        .header("x-content-type-options", "nosniff")
        .body(Body::from_stream(stream))
        .map_err(|e| AppError::Internal(e.to_string()))
}
