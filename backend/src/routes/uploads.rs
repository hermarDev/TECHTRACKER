use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{AllowedMedia, EvidenceStorage, PreparedUpload};
use axum::extract::{Multipart, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::json;
use uuid::Uuid;

const MAX_UPLOAD_FILENAME_BYTES: usize = 255;

pub fn router() -> Router<AppState> {
    Router::new().route("/api/uploads", post(upload))
}

fn cap_upload_filename(filename: Option<&str>) -> Result<Option<String>> {
    let Some(filename) = filename else {
        return Ok(None);
    };
    if filename.len() > MAX_UPLOAD_FILENAME_BYTES {
        return Err(AppError::BadRequest(
            "Filename exceeds maximum length of 255 bytes.".into(),
        ));
    }
    Ok(Some(filename.to_string()))
}

async fn upload(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<Response> {
    if !state
        .rate_limiter
        .allow(
            &state.db,
            &format!("upload:{}", auth.0.sub),
            30,
            chrono::Duration::minutes(10),
        )
        .await
        .unwrap_or(false)
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "Too many uploads. Try again shortly."})),
        )
            .into_response());
    }

    // Handle single file upload under field "file" or "photo"
    let mut prepared: Option<PreparedUpload> = None;
    let mut name: Option<String> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let fname = field.name().unwrap_or("").to_string();
        if fname == "file" || fname == "photo" {
            name = cap_upload_filename(field.file_name())?;
            prepared = Some(
                EvidenceStorage::prepare_multipart_upload(
                    &mut field,
                    AllowedMedia::ImageOrPdf,
                    "Unsupported file type. Upload a JPEG, PNG, WebP, or PDF file.",
                )
                .await?,
            );
        }
    }
    let prepared = prepared.ok_or_else(|| AppError::BadRequest("No file provided.".into()))?;

    let key = format!("uploads/{}/{}{}", auth.0.sub, Uuid::new_v4(), prepared.ext);
    let mut upload = state.storage.save_one(&key, &prepared.bytes).await?;
    upload.commit();
    let base_name = name.unwrap_or_else(|| format!("upload{}", prepared.ext));
    Ok(Json(json!({
        "file": {
            "key": key,
            "name": base_name,
            "mime": prepared.mime,
            "size": prepared.bytes.len()
        }
    }))
    .into_response())
}

#[cfg(test)]
mod tests {
    use super::cap_upload_filename;
    use crate::error::AppError;

    #[test]
    fn upload_filename_is_capped_by_utf8_byte_length() {
        let max_length = "a".repeat(255);
        assert_eq!(
            cap_upload_filename(Some(&max_length)).unwrap(),
            Some(max_length)
        );

        let too_long = "a".repeat(256);
        assert!(matches!(
            cap_upload_filename(Some(&too_long)),
            Err(AppError::BadRequest(_))
        ));

        let multibyte_too_long = "é".repeat(128);
        assert!(multibyte_too_long.len() > 255);
        assert!(cap_upload_filename(Some(&multibyte_too_long)).is_err());
    }
}
