use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{read_field_capped, sniff_mime, MAX_UPLOAD_BYTES};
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

fn strip_image_metadata_for_upload(bytes: Vec<u8>, mime: &str) -> Result<Vec<u8>> {
    if mime.starts_with("image/") {
        crate::storage::strip_image_metadata(&bytes).map_err(|e| AppError::BadRequest(e.into()))
    } else {
        Ok(bytes)
    }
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
    let mut file_bytes: Option<Vec<u8>> = None;
    let mut name: Option<String> = None;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let fname = field.name().unwrap_or("").to_string();
        if fname == "file" || fname == "photo" {
            name = cap_upload_filename(field.file_name())?;
            let bytes = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                .await
                .map_err(|e| AppError::BadRequest(e.into()))?;
            file_bytes = Some(bytes);
        }
    }
    let bytes = file_bytes.ok_or_else(|| AppError::BadRequest("No file provided.".into()))?;
    let (mime, ext) = sniff_mime(&bytes).ok_or_else(|| {
        AppError::BadRequest("Unsupported file type. Upload a JPEG, PNG, WebP, or PDF file.".into())
    })?;
    let bytes = strip_image_metadata_for_upload(bytes, mime)?;

    let key = format!("uploads/{}/{}{}", auth.0.sub, Uuid::new_v4(), ext);
    crate::storage::save_bytes(&key, &bytes)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let base_name = name.unwrap_or_else(|| format!("upload{}", ext));
    Ok(Json(json!({
        "file": { "key": key, "name": base_name, "mime": mime, "size": bytes.len() }
    }))
    .into_response())
}

#[cfg(test)]
mod tests {
    use super::{cap_upload_filename, strip_image_metadata_for_upload};
    use crate::error::AppError;
    use crate::storage::sniff_mime;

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
