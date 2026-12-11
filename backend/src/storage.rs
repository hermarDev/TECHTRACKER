use crate::error::AppError;
use axum::extract::multipart::Field;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::fs;
use tokio::sync::OnceCell;

pub const MAX_UPLOAD_BYTES: usize = 5 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AllowedMedia {
    ImageOnly,
    ImageOrPdf,
}

pub struct PreparedUpload {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub ext: &'static str,
}

pub struct StoredEvidence {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

pub struct OpenedEvidence {
    pub file: fs::File,
    pub mime: &'static str,
    pub len: u64,
    pub etag: String,
}

/// Tracks written upload keys and deletes orphan files unless committed.
pub struct UploadGuard {
    storage: EvidenceStorage,
    keys: Vec<String>,
    committed: bool,
}

impl UploadGuard {
    pub fn commit(&mut self) {
        self.committed = true;
    }

    pub async fn rollback(mut self) {
        self.committed = true;
        for key in &self.keys {
            if is_safe_key(key) {
                let _ = fs::remove_file(self.storage.root.join(key)).await;
            }
        }
    }

    pub async fn finish_tx<T>(
        mut self,
        tx: sqlx::Transaction<'_, sqlx::Postgres>,
        result: crate::error::Result<T>,
    ) -> crate::error::Result<T> {
        let value = match result {
            Ok(value) => value,
            Err(err) => {
                let _ = tx.rollback().await;
                self.rollback().await;
                return Err(err);
            }
        };
        if let Err(err) = tx.commit().await {
            self.rollback().await;
            return Err(err.into());
        }
        self.commit();
        Ok(value)
    }
}

impl Drop for UploadGuard {
    fn drop(&mut self) {
        if self.committed {
            return;
        }
        for key in &self.keys {
            if is_safe_key(key) {
                let _ = std::fs::remove_file(self.storage.root.join(key));
            }
        }
    }
}

/// Deep evidence storage module owning validation, EXIF stripping, persistence, and safe reads.
#[derive(Clone, Debug)]
pub struct EvidenceStorage {
    root: PathBuf,
    canonical_root: Arc<OnceCell<PathBuf>>,
}

impl EvidenceStorage {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            canonical_root: Arc::new(OnceCell::new()),
        }
    }

    pub fn prepare_bytes(
        bytes: Vec<u8>,
        allowed: AllowedMedia,
        invalid_type_msg: &str,
    ) -> Result<PreparedUpload, AppError> {
        if bytes.is_empty() {
            return Err(AppError::BadRequest("The uploaded file is empty.".into()));
        }
        if bytes.len() > MAX_UPLOAD_BYTES {
            return Err(AppError::BadRequest(
                "File exceeds maximum allowed size of 5 MB.".into(),
            ));
        }
        let (mime, ext) =
            sniff_mime(&bytes).ok_or_else(|| AppError::BadRequest(invalid_type_msg.into()))?;
        if allowed == AllowedMedia::ImageOnly && !mime.starts_with("image/") {
            return Err(AppError::BadRequest(invalid_type_msg.into()));
        }
        let bytes = if mime.starts_with("image/") {
            strip_image_metadata(&bytes).map_err(|e| AppError::BadRequest(e.into()))?
        } else {
            bytes
        };
        Ok(PreparedUpload { bytes, mime, ext })
    }

    pub async fn prepare_multipart_upload(
        field: &mut Field<'_>,
        allowed: AllowedMedia,
        invalid_type_msg: &str,
    ) -> Result<PreparedUpload, AppError> {
        let bytes = read_field_capped(field, MAX_UPLOAD_BYTES)
            .await
            .map_err(|e| AppError::BadRequest(e.into()))?;
        Self::prepare_bytes(bytes, allowed, invalid_type_msg)
    }

    pub async fn save_one(&self, key: &str, bytes: &[u8]) -> Result<UploadGuard, AppError> {
        if !is_safe_key(key) {
            return Err(AppError::BadRequest("Invalid file key.".into()));
        }
        let path = self.root.join(key);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .await
                .map_err(|e| AppError::Internal(e.to_string()))?;
        }
        fs::write(&path, bytes)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        Ok(UploadGuard {
            storage: self.clone(),
            keys: vec![key.to_string()],
            committed: false,
        })
    }

    pub async fn save_batch(&self, items: &[(String, Vec<u8>)]) -> Result<UploadGuard, AppError> {
        for (key, _) in items {
            if !is_safe_key(key) {
                return Err(AppError::BadRequest("Invalid file key.".into()));
            }
        }
        let mut guard = UploadGuard {
            storage: self.clone(),
            keys: Vec::with_capacity(items.len()),
            committed: false,
        };
        for (key, bytes) in items {
            let path = self.root.join(key);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)
                    .await
                    .map_err(|e| AppError::Internal(e.to_string()))?;
            }
            fs::write(&path, bytes)
                .await
                .map_err(|e| AppError::Internal(e.to_string()))?;
            guard.keys.push(key.clone());
        }
        Ok(guard)
    }

    async fn canonical_root(&self) -> Result<&PathBuf, AppError> {
        self.canonical_root
            .get_or_try_init(|| async {
                fs::canonicalize(&self.root)
                    .await
                    .map_err(|_| AppError::NotFound)
            })
            .await
    }

    async fn resolve_safe_path(&self, key: &str) -> Result<PathBuf, AppError> {
        if !is_safe_key(key) {
            return Err(AppError::BadRequest("Invalid file key.".into()));
        }
        let canonical_root = self.canonical_root().await?;
        let path = self.root.join(key);
        let real = fs::canonicalize(&path)
            .await
            .map_err(|_| AppError::NotFound)?;
        if !real.starts_with(canonical_root) {
            return Err(AppError::Forbidden);
        }
        Ok(real)
    }

    pub async fn read(&self, key: &str) -> Result<StoredEvidence, AppError> {
        let real = self.resolve_safe_path(key).await?;
        let bytes = fs::read(&real).await.map_err(|_| AppError::NotFound)?;
        Ok(StoredEvidence {
            bytes,
            mime: mime_from_extension(key),
        })
    }

    pub async fn open(&self, key: &str) -> Result<OpenedEvidence, AppError> {
        let real = self.resolve_safe_path(key).await?;
        let file = fs::File::open(&real)
            .await
            .map_err(|_| AppError::NotFound)?;
        let meta = file.metadata().await.map_err(|_| AppError::NotFound)?;
        let modified_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let etag = format!("\"{:x}-{:x}\"", meta.len(), modified_nanos);
        Ok(OpenedEvidence {
            file,
            mime: mime_from_extension(key),
            len: meta.len(),
            etag,
        })
    }

    pub fn owns_user_upload(user_id: &str, key: &str) -> bool {
        is_safe_key(key) && key.starts_with(&format!("uploads/{user_id}/"))
    }

    /// Verifies that a user-owned upload key exists on disk, is non-empty within `MAX_UPLOAD_BYTES`,
    /// and matches any client-declared byte size.
    pub async fn verify_user_upload(
        &self,
        user_id: &str,
        key: &str,
        declared_size: Option<i64>,
    ) -> Result<i32, AppError> {
        if !Self::owns_user_upload(user_id, key) {
            return Err(AppError::BadRequest("Attachment key is not yours.".into()));
        }
        let path = self.root.join(key);
        let canonical_root = fs::canonicalize(&self.root)
            .await
            .map_err(|_| AppError::BadRequest("Attachment file does not exist.".into()))?;
        let real = fs::canonicalize(&path)
            .await
            .map_err(|_| AppError::BadRequest("Attachment file does not exist.".into()))?;
        if !real.starts_with(&canonical_root) {
            return Err(AppError::BadRequest("Attachment key is not yours.".into()));
        }
        let meta = fs::metadata(&real)
            .await
            .map_err(|_| AppError::BadRequest("Attachment file does not exist.".into()))?;
        if !meta.is_file() {
            return Err(AppError::BadRequest("Attachment file does not exist.".into()));
        }
        let actual_size = meta.len();
        if actual_size == 0 || actual_size > MAX_UPLOAD_BYTES as u64 {
            return Err(AppError::BadRequest(
                "Attachment file size is invalid.".into(),
            ));
        }
        if let Some(expected) = declared_size {
            if expected <= 0 || expected as u64 != actual_size {
                return Err(AppError::BadRequest(
                    "Attachment file size does not match stored file.".into(),
                ));
            }
        }
        i32::try_from(actual_size)
            .map_err(|_| AppError::BadRequest("Attachment file size is invalid.".into()))
    }
}

/// Streams a multipart field and aborts as soon as it exceeds the byte cap.
pub(crate) async fn read_field_capped(
    field: &mut Field<'_>,
    max_bytes: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut data = Vec::new();
    while let Some(chunk) = field
        .chunk()
        .await
        .map_err(|_| "Could not read the uploaded file.")?
    {
        if data.len() + chunk.len() > max_bytes {
            return Err("File exceeds maximum allowed size of 5 MB.");
        }
        data.extend_from_slice(&chunk);
    }
    if data.is_empty() {
        return Err("The uploaded file is empty.");
    }
    Ok(data)
}

const MALFORMED_IMAGE: &str = "Image metadata could not be removed safely.";

/// Removes metadata containers while preserving the remaining image bytes.
fn strip_image_metadata(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        strip_jpeg_metadata(bytes)
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        strip_png_metadata(bytes)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        strip_webp_metadata(bytes)
    } else {
        Ok(bytes.to_vec())
    }
}

fn strip_jpeg_metadata(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let mut output = Vec::with_capacity(bytes.len());
    output.extend_from_slice(&bytes[..2]);
    let mut cursor = 2;
    let mut removed_metadata = false;
    let mut in_scan = false;
    let mut marker_from_scan = false;

    while cursor < bytes.len() {
        if in_scan {
            let scan_start = cursor;
            while cursor < bytes.len() {
                if bytes[cursor] != 0xFF {
                    cursor += 1;
                    continue;
                }
                let marker_start = cursor;
                cursor += 1;
                while bytes.get(cursor) == Some(&0xFF) {
                    cursor += 1;
                }
                let marker = *bytes.get(cursor).ok_or(MALFORMED_IMAGE)?;
                if marker == 0x00 || matches!(marker, 0xD0..=0xD7) {
                    cursor += 1;
                    continue;
                }
                output.extend_from_slice(&bytes[scan_start..marker_start]);
                cursor = marker_start;
                in_scan = false;
                marker_from_scan = true;
                break;
            }
            if in_scan {
                output.extend_from_slice(&bytes[scan_start..]);
                return Ok(if removed_metadata { output } else { bytes.to_vec() });
            }
            continue;
        }

        let marker_start = cursor;
        if bytes[cursor] != 0xFF {
            return Err(MALFORMED_IMAGE);
        }
        while bytes.get(cursor) == Some(&0xFF) {
            cursor += 1;
        }
        let marker = *bytes.get(cursor).ok_or(MALFORMED_IMAGE)?;
        cursor += 1;

        if marker == 0xD9 {
            output.extend_from_slice(&bytes[marker_start..cursor]);
            return Ok(output);
        }
        if matches!(marker, 0x01 | 0xD8 | 0xD0..=0xD7) {
            output.extend_from_slice(&bytes[marker_start..cursor]);
            in_scan = marker_from_scan;
            marker_from_scan = false;
            continue;
        }

        let length_end = cursor.checked_add(2).ok_or(MALFORMED_IMAGE)?;
        let length = bytes.get(cursor..length_end).ok_or(MALFORMED_IMAGE)?;
        let segment_len = u16::from_be_bytes([length[0], length[1]]) as usize;
        if segment_len < 2 {
            return Err(MALFORMED_IMAGE);
        }
        let segment_end = cursor.checked_add(segment_len).ok_or(MALFORMED_IMAGE)?;
        let segment = bytes
            .get(marker_start..segment_end)
            .ok_or(MALFORMED_IMAGE)?;
        // Strip APP1 (EXIF/XMP), APP13 (IPTC/Photoshop IRB), and COM (comment) segments.
        if matches!(marker, 0xE1 | 0xED | 0xFE) {
            removed_metadata = true;
        } else {
            output.extend_from_slice(segment);
        }
        cursor = segment_end;
        in_scan = marker == 0xDA || marker_from_scan;
        marker_from_scan = false;
    }

    Ok(if removed_metadata { output } else { bytes.to_vec() })
}

fn strip_png_metadata(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
    let mut output = Vec::with_capacity(bytes.len());
    output.extend_from_slice(SIGNATURE);
    let mut cursor = SIGNATURE.len();

    loop {
        let header_end = cursor.checked_add(8).ok_or(MALFORMED_IMAGE)?;
        let header = bytes.get(cursor..header_end).ok_or(MALFORMED_IMAGE)?;
        let chunk_len = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as usize;
        let chunk_end = cursor
            .checked_add(12)
            .and_then(|start| start.checked_add(chunk_len))
            .ok_or(MALFORMED_IMAGE)?;
        let chunk = bytes.get(cursor..chunk_end).ok_or(MALFORMED_IMAGE)?;
        let chunk_type = &header[4..8];

        if !matches!(chunk_type, b"eXIf" | b"tEXt" | b"iTXt" | b"zTXt") {
            output.extend_from_slice(chunk);
        }
        cursor = chunk_end;

        if chunk_type == b"IEND" {
            return Ok(output);
        }
    }
}

fn strip_webp_metadata(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let declared_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    let riff_end = 8usize
        .checked_add(declared_size)
        .filter(|end| *end >= 12 && *end <= bytes.len())
        .ok_or(MALFORMED_IMAGE)?;

    let mut cursor = 12;
    let mut removed_metadata = false;
    while cursor < riff_end {
        let header_end = cursor.checked_add(8).ok_or(MALFORMED_IMAGE)?;
        let header = bytes.get(cursor..header_end).ok_or(MALFORMED_IMAGE)?;
        let chunk_len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        let padded_len = chunk_len
            .checked_add(chunk_len & 1)
            .ok_or(MALFORMED_IMAGE)?;
        let chunk_end = header_end
            .checked_add(padded_len)
            .filter(|end| *end <= riff_end)
            .ok_or(MALFORMED_IMAGE)?;
        if matches!(&header[..4], b"EXIF" | b"XMP ") {
            removed_metadata = true;
        }
        cursor = chunk_end;
    }
    if cursor != riff_end {
        return Err(MALFORMED_IMAGE);
    }
    if !removed_metadata {
        return Ok(bytes[..riff_end].to_vec());
    }

    let mut output = Vec::with_capacity(riff_end);
    output.extend_from_slice(&bytes[..12]);
    cursor = 12;
    while cursor < riff_end {
        let header_end = cursor + 8;
        let header = &bytes[cursor..header_end];
        let chunk_len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        let chunk_end = header_end + chunk_len + (chunk_len & 1);
        if !matches!(&header[..4], b"EXIF" | b"XMP ") {
            let output_start = output.len();
            output.extend_from_slice(&bytes[cursor..chunk_end]);
            if &header[..4] == b"VP8X" && chunk_len > 0 {
                // VP8X's E (0x08) and X (0x04) flags mark EXIF and XMP metadata chunks.
                output[output_start + 8] &= !0x0C;
            }
        }
        cursor = chunk_end;
    }

    let riff_size = u32::try_from(output.len() - 8).map_err(|_| MALFORMED_IMAGE)?;
    output[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Ok(output)
}

/// Identifies supported uploads by magic bytes instead of trusting the client MIME type.
fn sniff_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(("image/jpeg", ".jpg"));
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(("image/png", ".png"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("image/webp", ".webp"));
    }
    if bytes.starts_with(b"%PDF-") {
        return Some(("application/pdf", ".pdf"));
    }
    None
}

fn is_safe_key(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with('/')
        && !key.contains('\\')
        && !key.contains('\0')
        && key
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

fn mime_from_extension(key: &str) -> &'static str {
    let lower = key.to_ascii_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".pdf") {
        "application/pdf"
    } else {
        "application/octet-stream"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::duty::tests::test_pool;
    use uuid::Uuid;

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("techtracker-storage-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn orphan_evidence_is_cleaned_up_on_tx_failure() {
        let pool = test_pool(1).await;
        let dir = TestDir::new();
        let storage = EvidenceStorage::new(dir.0.clone());
        let key = format!("attendance/{}.png", Uuid::new_v4());
        sqlx::query("CREATE TEMP TABLE _tt_rollback_check (id int)")
            .execute(&pool)
            .await
            .unwrap();
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("INSERT INTO _tt_rollback_check VALUES (1)")
            .execute(&mut *tx)
            .await
            .unwrap();
        let upload = storage.save_one(&key, b"orphan-bytes").await.unwrap();
        assert!(dir.0.join(&key).exists());

        let result = upload
            .finish_tx::<()>(tx, Err(AppError::Internal("simulated tx failure".into())))
            .await;
        assert!(
            matches!(result, Err(AppError::Internal(message)) if message == "simulated tx failure")
        );
        assert!(!dir.0.join(&key).exists());
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM _tt_rollback_check")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn orphan_evidence_is_cleaned_up_on_commit_failure() {
        let pool = test_pool(1).await;
        let dir = TestDir::new();
        let storage = EvidenceStorage::new(dir.0.clone());
        let key = format!("attendance/{}.png", Uuid::new_v4());
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(
            "CREATE TEMP TABLE _tt_defer_check (id int PRIMARY KEY, parent_id int REFERENCES _tt_defer_check(id) DEFERRABLE INITIALLY DEFERRED) ON COMMIT DROP",
        )
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("INSERT INTO _tt_defer_check VALUES (1, 999)")
            .execute(&mut *tx)
            .await
            .unwrap();
        let upload = storage.save_one(&key, b"orphan-commit-fail").await.unwrap();
        assert!(dir.0.join(&key).exists());

        // Verify upload is also rolled back if result is Ok(()) but tx.commit() fails.
        let result = upload.finish_tx(tx, Ok(())).await;
        assert!(matches!(result, Err(AppError::Db(sqlx::Error::Database(err)))
            if err.code().as_deref() == Some("23503")));
        assert!(!dir.0.join(&key).exists());
    }

    fn minimal_png_with_exif() -> (Vec<u8>, Vec<u8>) {
        fn crc32(bytes: &[u8]) -> u32 {
            let mut crc = !0_u32;
            for byte in bytes {
                crc ^= u32::from(*byte);
                for _ in 0..8 {
                    crc = (crc >> 1) ^ (0xEDB8_8320 & (0_u32.wrapping_sub(crc & 1)));
                }
            }
            !crc
        }

        fn chunk(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
            let mut bytes = Vec::new();
            bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(payload);
            let mut crc_input = Vec::with_capacity(kind.len() + payload.len());
            crc_input.extend_from_slice(kind);
            crc_input.extend_from_slice(payload);
            bytes.extend_from_slice(&crc32(&crc_input).to_be_bytes());
            bytes
        }

        let signature = b"\x89PNG\r\n\x1a\n";
        let ihdr = [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0];
        let idat = [120, 156, 99, 96, 96, 96, 0, 0, 0, 4, 0, 1];
        let exif = b"Exif\0\0GPS coordinates";
        let ihdr_chunk = chunk(b"IHDR", &ihdr);
        let exif_chunk = chunk(b"eXIf", exif);
        let idat_chunk = chunk(b"IDAT", &idat);
        let iend_chunk = chunk(b"IEND", &[]);
        let mut png = signature.to_vec();
        png.extend_from_slice(&ihdr_chunk);
        png.extend_from_slice(&exif_chunk);
        png.extend_from_slice(&chunk(b"tEXt", b"Comment\0secret-text"));
        png.extend_from_slice(&chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0<xmp/>"));
        png.extend_from_slice(&chunk(b"zTXt", b"Software\0\0\x78\x9c\x03\x00\x00\x00\x00\x01"));
        png.extend_from_slice(&idat_chunk);
        png.extend_from_slice(&iend_chunk);
        png.extend_from_slice(&exif_chunk);

        let mut expected = signature.to_vec();
        expected.extend_from_slice(&ihdr_chunk);
        expected.extend_from_slice(&idat_chunk);
        expected.extend_from_slice(&iend_chunk);
        (png, expected)
    }

    #[tokio::test]
    async fn prepare_save_and_read_round_trip_strips_exif_and_infers_mime() {
        let dir = TestDir::new();
        let storage = EvidenceStorage::new(dir.0.clone());
        let (png, expected) = minimal_png_with_exif();

        let prepared = EvidenceStorage::prepare_bytes(
            png,
            AllowedMedia::ImageOnly,
            "Invalid image.",
        )
        .unwrap();
        assert_eq!(prepared.mime, "image/png");
        assert_eq!(prepared.ext, ".png");
        assert_eq!(prepared.bytes, expected);

        let mut guard = storage
            .save_one("attendance/test.png", &prepared.bytes)
            .await
            .unwrap();
        guard.commit();

        let stored = storage.read("attendance/test.png").await.unwrap();
        assert_eq!(stored.mime, "image/png");
        assert_eq!(stored.bytes, expected);
    }

    #[test]
    fn allowed_media_policy_gates_pdf_and_unknown_types() {
        let pdf = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n".to_vec();
        assert!(matches!(
            EvidenceStorage::prepare_bytes(pdf.clone(), AllowedMedia::ImageOnly, "Images only"),
            Err(AppError::BadRequest(msg)) if msg == "Images only"
        ));
        let ok = EvidenceStorage::prepare_bytes(pdf.clone(), AllowedMedia::ImageOrPdf, "Invalid")
            .unwrap();
        assert_eq!(ok.mime, "application/pdf");
        assert_eq!(ok.ext, ".pdf");
        assert_eq!(ok.bytes, pdf);

        assert!(matches!(
            EvidenceStorage::prepare_bytes(b"<html>nope</html>".to_vec(), AllowedMedia::ImageOrPdf, "Bad"),
            Err(AppError::BadRequest(msg)) if msg == "Bad"
        ));
        assert!(EvidenceStorage::prepare_bytes(Vec::new(), AllowedMedia::ImageOrPdf, "Bad").is_err());
    }

    #[tokio::test]
    async fn upload_guard_rolls_back_on_drop_and_explicit_rollback() {
        let dir = TestDir::new();
        let storage = EvidenceStorage::new(dir.0.clone());

        {
            let _guard = storage.save_one("uploads/u1/drop.pdf", b"%PDF-1.7").await.unwrap();
            assert!(dir.0.join("uploads/u1/drop.pdf").exists());
        }
        assert!(!dir.0.join("uploads/u1/drop.pdf").exists());

        let batch = storage
            .save_batch(&[
                ("tasks/a.pdf".to_string(), b"%PDF-1.7".to_vec()),
                ("tasks/b.pdf".to_string(), b"%PDF-1.7".to_vec()),
            ])
            .await
            .unwrap();
        assert!(dir.0.join("tasks/a.pdf").exists());
        assert!(dir.0.join("tasks/b.pdf").exists());
        batch.rollback().await;
        assert!(!dir.0.join("tasks/a.pdf").exists());
        assert!(!dir.0.join("tasks/b.pdf").exists());
    }

    #[tokio::test]
    async fn failed_batch_removes_previously_written_files() {
        let dir = TestDir::new();
        let storage = EvidenceStorage::new(dir.0.clone());
        fs::create_dir(dir.0.join("directory.pdf")).await.unwrap();
        fs::write(dir.0.join("file.pdf"), b"existing")
            .await
            .unwrap();

        for blocked_key in ["directory.pdf", "file.pdf/blocked.pdf"] {
            let result = storage
                .save_batch(&[
                    ("tasks/first.pdf".into(), b"%PDF-1.7".to_vec()),
                    (blocked_key.into(), b"%PDF-1.7".to_vec()),
                ])
                .await;
            assert!(matches!(result, Err(AppError::Internal(_))));
            assert!(!dir.0.join("tasks/first.pdf").exists());
        }
        assert!(dir.0.join("directory.pdf").is_dir());
        assert_eq!(fs::read(dir.0.join("file.pdf")).await.unwrap(), b"existing");
    }

    #[tokio::test]
    async fn read_rejects_traversal_missing_and_symlink_escapes() {
        let dir = TestDir::new();
        let outside = TestDir::new();
        std::fs::write(outside.0.join("secret.txt"), b"secret").unwrap();
        std::fs::create_dir_all(dir.0.join("uploads")).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.0.join("secret.txt"), dir.0.join("uploads/link.txt"))
            .unwrap();

        let storage = EvidenceStorage::new(dir.0.clone());
        assert!(matches!(
            storage.read("../secret").await,
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            storage.read("/etc/passwd").await,
            Err(AppError::BadRequest(_))
        ));
        assert!(matches!(
            storage.read("uploads/missing.png").await,
            Err(AppError::NotFound)
        ));
        #[cfg(unix)]
        assert!(matches!(
            storage.read("uploads/link.txt").await,
            Err(AppError::Forbidden)
        ));
    }

    #[test]
    fn owns_user_upload_enforces_safe_user_prefix() {
        assert!(EvidenceStorage::owns_user_upload("user-1", "uploads/user-1/ok.jpg"));
        assert!(!EvidenceStorage::owns_user_upload("user-1", "uploads/user-2/ok.jpg"));
        assert!(!EvidenceStorage::owns_user_upload("user-1", "uploads/user-1/../user-2/x.jpg"));
        assert!(!EvidenceStorage::owns_user_upload("user-1", "tasks/user-1/ok.jpg"));
    }

    #[test]
    fn strips_jpeg_app1_iptc_com_and_preserves_image_segments() {
        fn segment(marker: u8, payload: &[u8]) -> Vec<u8> {
            let mut seg = vec![0xFF, marker];
            seg.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
            seg.extend_from_slice(payload);
            seg
        }

        let exif = b"Exif\0\0GPS coordinates";
        let iptc = b"Photoshop 3.0\0IPTC";
        let comment = b"Camera serial 12345";
        let app0 = [0xFF, 0xE0, 0, 4, 0x12, 0x34];
        let scan_header = [0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0];
        let scan_data = [0x11, 0xFF, 0, 0x22];
        let final_scan = [0x33, 0xFF, 0xD9];
        let mut jpeg = vec![0xFF, 0xD8];
        let mut expected = jpeg.clone();

        jpeg.extend_from_slice(&segment(0xE1, exif));
        jpeg.extend_from_slice(&segment(0xED, iptc));
        jpeg.extend_from_slice(&segment(0xFE, comment));
        jpeg.extend_from_slice(&app0);
        expected.extend_from_slice(&app0);
        jpeg.extend_from_slice(&scan_header);
        expected.extend_from_slice(&scan_header);
        jpeg.extend_from_slice(&scan_data);
        expected.extend_from_slice(&scan_data);
        jpeg.extend_from_slice(&segment(0xE1, b"XMP metadata"));
        jpeg.extend_from_slice(&scan_header);
        expected.extend_from_slice(&scan_header);
        jpeg.extend_from_slice(&final_scan);
        expected.extend_from_slice(&final_scan);
        jpeg.extend_from_slice(&segment(0xE1, exif));

        let cleaned = EvidenceStorage::prepare_bytes(jpeg, AllowedMedia::ImageOnly, "bad")
            .unwrap()
            .bytes;
        assert_eq!(cleaned, expected);
        assert!(!cleaned.windows(exif.len()).any(|window| window == exif));
        assert!(!cleaned.windows(iptc.len()).any(|window| window == iptc));
        assert!(!cleaned.windows(comment.len()).any(|window| window == comment));
        assert!(!cleaned.windows(12).any(|window| window == b"XMP metadata"));
    }

    #[test]
    fn strips_webp_exif_and_xmp_chunks_and_updates_container_flags_and_size() {
        fn append_chunk(bytes: &mut Vec<u8>, kind: &[u8; 4], payload: &[u8]) {
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            bytes.extend_from_slice(payload);
            if payload.len() % 2 == 1 {
                bytes.push(0);
            }
        }

        let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
        append_chunk(&mut webp, b"VP8X", &[0x0C, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        append_chunk(&mut webp, b"VP8 ", &[0x10, 0x20, 0x30, 0x40]);
        append_chunk(&mut webp, b"EXIF", b"GPS");
        append_chunk(&mut webp, b"XMP ", b"<x:xmpmeta/>");
        let riff_size = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&riff_size.to_le_bytes());

        let cleaned = EvidenceStorage::prepare_bytes(webp, AllowedMedia::ImageOnly, "bad")
            .unwrap()
            .bytes;
        assert_eq!(
            u32::from_le_bytes(cleaned[4..8].try_into().unwrap()) as usize,
            cleaned.len() - 8
        );
        assert_eq!(cleaned[20] & 0x0C, 0);
        assert!(cleaned.windows(4).any(|window| window == b"VP8 "));
        assert!(!cleaned.windows(4).any(|window| window == b"EXIF"));
        assert!(!cleaned.windows(4).any(|window| window == b"XMP "));
    }

    #[test]
    fn rejects_truncated_metadata_containers() {
        assert!(
            EvidenceStorage::prepare_bytes(b"\x89PNG\r\n\x1a\n".to_vec(), AllowedMedia::ImageOnly, "bad")
                .is_err()
        );
    }
}
