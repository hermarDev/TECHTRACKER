use axum::extract::multipart::Field;
use std::path::PathBuf;
use tokio::fs;

pub const MAX_UPLOAD_BYTES: usize = 5 * 1024 * 1024;

/// Streams a multipart field and aborts as soon as it exceeds the byte cap.
pub async fn read_field_capped(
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

/// Removes EXIF-bearing containers while preserving the remaining image bytes.
pub fn strip_image_metadata(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        strip_jpeg_app1(bytes)
    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        strip_png_exif(bytes)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        strip_webp_exif(bytes)
    } else {
        Ok(bytes.to_vec())
    }
}

fn strip_jpeg_app1(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let mut output = Vec::with_capacity(bytes.len());
    output.extend_from_slice(&bytes[..2]);
    let mut cursor = 2;
    let mut removed_app1 = false;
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
                return Ok(if removed_app1 { output } else { bytes.to_vec() });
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
        if marker == 0xE1 {
            removed_app1 = true;
        } else {
            output.extend_from_slice(segment);
        }
        cursor = segment_end;
        in_scan = marker == 0xDA || marker_from_scan;
        marker_from_scan = false;
    }

    Ok(if removed_app1 { output } else { bytes.to_vec() })
}

fn strip_png_exif(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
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

        if chunk_type != b"eXIf" {
            output.extend_from_slice(chunk);
        }
        cursor = chunk_end;

        if chunk_type == b"IEND" {
            return Ok(output);
        }
    }
}

fn strip_webp_exif(bytes: &[u8]) -> Result<Vec<u8>, &'static str> {
    let declared_size = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize;
    let riff_end = 8usize
        .checked_add(declared_size)
        .filter(|end| *end >= 12 && *end <= bytes.len())
        .ok_or(MALFORMED_IMAGE)?;

    let mut cursor = 12;
    let mut removed_exif = false;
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
        if &header[..4] == b"EXIF" {
            removed_exif = true;
        }
        cursor = chunk_end;
    }
    if cursor != riff_end {
        return Err(MALFORMED_IMAGE);
    }
    if !removed_exif {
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
        if &header[..4] != b"EXIF" {
            let output_start = output.len();
            output.extend_from_slice(&bytes[cursor..chunk_end]);
            if &header[..4] == b"VP8X" && chunk_len > 0 {
                // VP8X's E flag marks the presence of an EXIF chunk.
                output[output_start + 8] &= !0x08;
            }
        }
        cursor = chunk_end;
    }

    let riff_size = u32::try_from(output.len() - 8).map_err(|_| MALFORMED_IMAGE)?;
    output[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Ok(output)
}

/// Identifies supported uploads by magic bytes instead of trusting the client MIME type.
pub fn sniff_mime(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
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

pub fn storage_root() -> PathBuf {
    std::env::var("STORAGE_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from(".storage"))
}

pub async fn save_bytes(key: &str, data: &[u8]) -> Result<(), std::io::Error> {
    let path = storage_root().join(key);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).await?;
    }
    fs::write(path, data).await
}

pub fn is_safe_key(key: &str) -> bool {
    !key.is_empty()
        && !key.starts_with('/')
        && !key.contains('\\')
        && !key.contains('\0')
        && key
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
}

pub fn resolve_path(key: &str) -> Option<PathBuf> {
    if !is_safe_key(key) {
        return None;
    }
    Some(storage_root().join(key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_nested_storage_keys() {
        assert!(is_safe_key("uploads/abc.png"));
        assert!(is_safe_key("attendance/2026/abc.jpg"));
    }

    #[test]
    fn rejects_traversal_and_absolute_paths() {
        assert!(!is_safe_key(""));
        assert!(!is_safe_key("/etc/passwd"));
        assert!(!is_safe_key("../secret"));
        assert!(!is_safe_key("uploads/../../secret"));
        assert!(!is_safe_key("uploads/./abc.png"));
        assert!(!is_safe_key("uploads\\abc.png"));
        assert!(!is_safe_key("uploads/abc\0.png"));
    }

    #[test]
    fn resolve_path_rejects_unsafe_keys() {
        assert!(resolve_path("../secret").is_none());
        assert!(resolve_path("uploads/abc.png").is_some());
    }

    #[test]
    fn sniffs_supported_magic_bytes_and_rejects_text() {
        assert_eq!(
            sniff_mime(&[0xFF, 0xD8, 0xFF, 0x00]).unwrap().0,
            "image/jpeg"
        );
        assert_eq!(sniff_mime(b"\x89PNG\r\n\x1a\nrest").unwrap().0, "image/png");
        assert_eq!(sniff_mime(b"RIFF\0\0\0\0WEBPrest").unwrap().0, "image/webp");
        assert_eq!(sniff_mime(b"%PDF-1.7\n").unwrap().0, "application/pdf");
        assert!(sniff_mime(b"<html>not an image</html>").is_none());
        assert!(sniff_mime(b"").is_none());
    }

    #[test]
    fn strips_jpeg_app1_and_preserves_image_segments() {
        fn app1(payload: &[u8]) -> Vec<u8> {
            let mut segment = vec![0xFF, 0xE1];
            segment.extend_from_slice(&((payload.len() + 2) as u16).to_be_bytes());
            segment.extend_from_slice(payload);
            segment
        }

        let exif = b"Exif\0\0GPS coordinates";
        let app0 = [0xFF, 0xE0, 0, 4, 0x12, 0x34];
        let scan_header = [0xFF, 0xDA, 0, 8, 1, 1, 0, 0, 63, 0];
        let scan_data = [0x11, 0xFF, 0, 0x22];
        let final_scan = [0x33, 0xFF, 0xD9];
        let mut jpeg = vec![0xFF, 0xD8];
        let mut expected = jpeg.clone();

        jpeg.extend_from_slice(&app1(exif));
        jpeg.extend_from_slice(&app0);
        expected.extend_from_slice(&app0);
        jpeg.extend_from_slice(&scan_header);
        expected.extend_from_slice(&scan_header);
        jpeg.extend_from_slice(&scan_data);
        expected.extend_from_slice(&scan_data);
        jpeg.extend_from_slice(&app1(b"XMP metadata"));
        jpeg.extend_from_slice(&scan_header);
        expected.extend_from_slice(&scan_header);
        jpeg.extend_from_slice(&final_scan);
        expected.extend_from_slice(&final_scan);
        jpeg.extend_from_slice(&app1(exif));

        let cleaned = strip_image_metadata(&jpeg).unwrap();
        assert_eq!(cleaned, expected);
        assert!(!cleaned.windows(exif.len()).any(|window| window == exif));
        assert!(!cleaned.windows(12).any(|window| window == b"XMP metadata"));
    }

    #[test]
    fn strips_png_exif_chunk_and_preserves_other_chunks() {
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
        png.extend_from_slice(&idat_chunk);
        png.extend_from_slice(&iend_chunk);
        png.extend_from_slice(&exif_chunk);

        let cleaned = strip_image_metadata(&png).unwrap();
        let mut expected = signature.to_vec();
        expected.extend_from_slice(&ihdr_chunk);
        expected.extend_from_slice(&idat_chunk);
        expected.extend_from_slice(&iend_chunk);
        assert_eq!(cleaned, expected);
        assert!(!cleaned.windows(4).any(|window| window == b"eXIf"));
    }

    #[test]
    fn strips_webp_exif_chunk_and_updates_container_flags_and_size() {
        fn append_chunk(bytes: &mut Vec<u8>, kind: &[u8; 4], payload: &[u8]) {
            bytes.extend_from_slice(kind);
            bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            bytes.extend_from_slice(payload);
            if payload.len() % 2 == 1 {
                bytes.push(0);
            }
        }

        let mut webp = b"RIFF\0\0\0\0WEBP".to_vec();
        append_chunk(&mut webp, b"VP8X", &[0x08, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        append_chunk(&mut webp, b"VP8 ", &[0x10, 0x20, 0x30, 0x40]);
        append_chunk(&mut webp, b"EXIF", b"GPS");
        let riff_size = (webp.len() - 8) as u32;
        webp[4..8].copy_from_slice(&riff_size.to_le_bytes());

        let cleaned = strip_image_metadata(&webp).unwrap();
        assert_eq!(
            u32::from_le_bytes(cleaned[4..8].try_into().unwrap()) as usize,
            cleaned.len() - 8
        );
        assert_eq!(cleaned[20] & 0x08, 0);
        assert!(cleaned.windows(4).any(|window| window == b"VP8 "));
        assert!(!cleaned.windows(4).any(|window| window == b"EXIF"));
    }

    #[test]
    fn rejects_truncated_metadata_containers() {
        assert!(strip_image_metadata(b"\x89PNG\r\n\x1a\n").is_err());
    }
}
