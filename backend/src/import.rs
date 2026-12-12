use crate::audit;
use crate::auth::{create_opaque_token, hash_password, hash_password_async};
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::scope::{fetch_batch_staff_for_share, Role};
use crate::state::AppState;
use crate::validation::is_valid_password_length;
use axum::extract::{Multipart, State};
use axum::Json;
use calamine::{open_workbook_auto_from_rs, Reader};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgArguments, query::Query, Postgres, Row, Transaction};
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};
use validator::ValidateEmail;
use zip::ZipArchive;

pub(crate) async fn queue_student_setup(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    app_url: &str,
    student_id: &str,
    email: &str,
    full_name: &str,
    raw_verification_token: &str,
) -> Result<()> {
    let (raw_reset, reset_hash) = create_opaque_token();
    sqlx::query(
        "INSERT INTO \"PasswordResetToken\" (prt_id, \"userId\", \"tokenHash\", \"expiresAt\", \"createdAt\") VALUES ($1,$2,$3,NOW() + interval '24 hours',NOW())",
    )
    .bind(uuid::Uuid::new_v4().to_string())
    .bind(student_id)
    .bind(reset_hash)
    .execute(&mut **tx)
    .await?;
    let app_url = app_url.trim_end_matches('/');
    audit::queue_email_outbox_tx(
        tx,
        email,
        "TechTracker — Verify Your Student Account",
        "VERIFICATION",
        &format!(
            "Hello {full_name},\n\nVerify: {app_url}/verify?token={raw_verification_token}\n\nSet your password within 24 hours: {app_url}/reset-password?token={raw_reset}\n"
        ),
    )
    .await
}

pub const MAX_IMPORT_BYTES: usize = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS: usize = 1_000;
const MAX_IMPORT_HASH_WORKERS: usize = 4;
const MAX_XLSX_DECOMPRESSED_BYTES: u64 = 16 * 1024 * 1024;
const MAX_XLSX_ENTRIES: usize = 512;

fn check_import_row_limit(row_count: usize) -> Result<()> {
    if row_count >= MAX_IMPORT_ROWS {
        Err(AppError::BadRequest(format!(
            "Import exceeds maximum of {MAX_IMPORT_ROWS} rows"
        )))
    } else {
        Ok(())
    }
}

fn hash_import_passwords(passwords: Vec<Option<String>>) -> Result<Vec<Option<String>>> {
    if passwords.is_empty() {
        return Ok(Vec::new());
    }
    let chunk_size = passwords.len().div_ceil(MAX_IMPORT_HASH_WORKERS);
    let mut hashes = vec![None; passwords.len()];
    std::thread::scope(|scope| -> Result<()> {
        let mut workers = Vec::new();
        for (password_chunk, hash_chunk) in passwords
            .chunks(chunk_size)
            .zip(hashes.chunks_mut(chunk_size))
        {
            workers.push(scope.spawn(move || -> Result<()> {
                for (password, hash_slot) in password_chunk.iter().zip(hash_chunk) {
                    if let Some(password) = password {
                        *hash_slot = Some(hash_password(password)?);
                    }
                }
                Ok(())
            }));
        }
        for worker in workers {
            worker
                .join()
                .map_err(|_| AppError::Internal("Password hashing worker panicked".into()))??;
        }
        Ok(())
    })?;
    Ok(hashes)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    pub email: Option<String>,
    #[serde(rename = "studentIdNo")]
    pub student_id_no: Option<String>,
    #[serde(rename = "fullName")]
    pub full_name: Option<String>,
    pub program: Option<String>,
    pub section: Option<String>,
    #[serde(skip_serializing)]
    pub password: Option<String>,
}

pub fn normalize_row_map(row: &HashMap<String, String>) -> ImportRow {
    let get = |key: &str| -> Option<String> {
        let kl = key.to_lowercase();
        let val = row
            .iter()
            .find(|(k, _)| k.to_lowercase() == kl)
            .map(|(_, v)| v);
        match val {
            Some(v) => {
                let t = v.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(t.to_string())
                }
            }
            None => None,
        }
    };
    ImportRow {
        email: get("email"),
        student_id_no: get("studentIdNo").or_else(|| get("student_id")),
        full_name: get("fullName").or_else(|| get("name")),
        program: get("program"),
        section: get("section"),
        password: get("password"),
    }
}

pub fn parse_csv_bytes(bytes: &[u8]) -> Result<Vec<ImportRow>> {
    let bytes = if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        &bytes[3..]
    } else {
        bytes
    };
    let text = String::from_utf8_lossy(bytes);
    let mut rdr = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(text.as_bytes());
    let headers = rdr
        .headers()
        .map_err(|e| AppError::BadRequest(e.to_string()))?
        .clone();
    let mut out = Vec::new();
    for rec in rdr.records() {
        let record = rec.map_err(|e| AppError::BadRequest(e.to_string()))?;
        check_import_row_limit(out.len())?;
        let mut map = HashMap::new();
        for (i, h) in headers.iter().enumerate() {
            let v = record.get(i).unwrap_or("").to_string();
            map.insert(h.to_string(), v);
        }
        out.push(normalize_row_map(&map));
    }
    Ok(out)
}

fn validate_xlsx_decompression_bounds(bytes: &[u8]) -> Result<()> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .map_err(|_| AppError::BadRequest("Invalid or corrupted XLSX file.".into()))?;
    if archive.len() > MAX_XLSX_ENTRIES {
        return Err(AppError::BadRequest(
            "XLSX archive contains too many entries.".into(),
        ));
    }
    let mut total_decompressed: u64 = 0;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|_| AppError::BadRequest("Invalid or corrupted XLSX file.".into()))?;
        if total_decompressed.saturating_add(entry.size()) > MAX_XLSX_DECOMPRESSED_BYTES {
            return Err(AppError::BadRequest(
                "XLSX spreadsheet exceeds maximum decompressed size limit.".into(),
            ));
        }
        let remaining = MAX_XLSX_DECOMPRESSED_BYTES.saturating_sub(total_decompressed);
        let mut limited = entry.take(remaining.saturating_add(1));
        let copied = std::io::copy(&mut limited, &mut std::io::sink())
            .map_err(|_| AppError::BadRequest("Invalid or corrupted XLSX file.".into()))?;
        total_decompressed = total_decompressed.saturating_add(copied);
        if total_decompressed > MAX_XLSX_DECOMPRESSED_BYTES {
            return Err(AppError::BadRequest(
                "XLSX spreadsheet exceeds maximum decompressed size limit.".into(),
            ));
        }
    }
    Ok(())
}

pub fn parse_xlsx_bytes(bytes: &[u8]) -> Result<Vec<ImportRow>> {
    validate_xlsx_decompression_bounds(bytes)?;
    let cursor = Cursor::new(bytes);
    let mut workbook =
        open_workbook_auto_from_rs(cursor).map_err(|e| AppError::BadRequest(e.to_string()))?;
    let sheet_names = workbook.sheet_names();
    let sheet_name = sheet_names
        .first()
        .ok_or_else(|| AppError::BadRequest("No sheet found".into()))?
        .clone();
    let range = workbook
        .worksheet_range(&sheet_name)
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let mut rows = range.rows();
    let headers: Vec<String> = match rows.next() {
        Some(r) => r.iter().map(|c| c.to_string()).collect(),
        None => return Ok(Vec::new()),
    };
    let mut out = Vec::new();
    for row in rows {
        check_import_row_limit(out.len())?;
        let mut map = HashMap::new();
        for (i, h) in headers.iter().enumerate() {
            let v = row.get(i).map(|c| c.to_string()).unwrap_or_default();
            map.insert(h.clone(), v);
        }
        out.push(normalize_row_map(&map));
    }
    Ok(out)
}

pub fn parse_file(name: &str, mime: &str, bytes: &[u8]) -> Result<Vec<ImportRow>> {
    let lower = name.to_lowercase();
    let is_csv = mime == "text/csv" || lower.ends_with(".csv");
    let is_xlsx = mime == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        || lower.ends_with(".xlsx");
    if is_csv {
        parse_csv_bytes(bytes)
    } else if is_xlsx {
        parse_xlsx_bytes(bytes)
    } else {
        Err(AppError::BadRequest(
            "Unsupported file type. Upload CSV or XLSX.".into(),
        ))
    }
}

#[derive(Debug, Clone)]
struct RowError {
    row: ImportRow,
    message: String,
}

fn is_privileged_account(role: &str) -> bool {
    matches!(Role::parse(role), Some(Role::Admin | Role::SuperAdmin))
}

fn normalized_email(email: &str) -> Option<String> {
    email.validate_email().then(|| email.to_lowercase())
}

async fn insert_student_row(
    tx: &mut Transaction<'_, Postgres>,
    insert: Query<'_, Postgres, PgArguments>,
) -> Result<bool> {
    sqlx::query("SAVEPOINT import_row")
        .execute(&mut **tx)
        .await?;
    let inserted = match insert.execute(&mut **tx).await {
        Ok(_) => true,
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
            sqlx::query("ROLLBACK TO SAVEPOINT import_row")
                .execute(&mut **tx)
                .await?;
            false
        }
        Err(error) => return Err(error.into()),
    };
    sqlx::query("RELEASE SAVEPOINT import_row")
        .execute(&mut **tx)
        .await?;
    Ok(inserted)
}

fn passwords_for_new_accounts(
    rows: &[ImportRow],
    mut occupied_emails: HashSet<String>,
    mut occupied_student_ids: HashSet<String>,
) -> Vec<Option<String>> {
    rows.iter()
        .map(|row| {
            let email = normalized_email(row.email.as_deref()?)?;
            let student_id = row.student_id_no.as_deref().filter(|id| !id.is_empty())?;
            row.full_name.as_deref().filter(|name| !name.is_empty())?;
            let password = row.password.as_deref();
            if password.is_some_and(|value| !is_valid_password_length(value))
                || occupied_emails.contains(&email)
                || occupied_student_ids.contains(student_id)
            {
                return None;
            }
            occupied_emails.insert(email);
            occupied_student_ids.insert(student_id.to_owned());
            password.map(str::to_owned)
        })
        .collect()
}

enum ImportTarget {
    None,
    Single((String, String, Option<String>)),
    Conflict,
}

async fn find_import_target(
    tx: &mut Transaction<'_, Postgres>,
    email: &str,
    student_id: Option<&str>,
    overwrite: bool,
) -> Result<ImportTarget> {
    let mut lookup = String::from(
        r#"SELECT user_id, role::text, "batchId" FROM "User"
           WHERE email=$1 OR "studentIdNo"=$2 ORDER BY user_id ASC"#,
    );
    if overwrite {
        lookup.push_str(" FOR UPDATE");
    }
    let mut rows = sqlx::query_as::<_, (String, String, Option<String>)>(&lookup)
        .bind(email)
        .bind(student_id)
        .fetch_all(&mut **tx)
        .await?;
    Ok(match rows.len() {
        0 => ImportTarget::None,
        1 => ImportTarget::Single(rows.pop().expect("single row checked")),
        _ => ImportTarget::Conflict,
    })
}

pub async fn students_import(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<Json<Value>> {
    let scope = auth.scope()?;
    scope.require_staff()?;

    let mut file_bytes: Option<Vec<u8>> = None;
    let mut file_name: Option<String> = None;
    let mut mime: Option<String> = None;
    let mut resolution = "skip".to_string();
    let mut batch_id: Option<String> = None;
    let mut preview_only = false;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let fname = field.name().unwrap_or("").to_string();
        if fname == "file" {
            file_name = field.file_name().map(|s| s.to_string());
            mime = field.content_type().map(|s| s.to_string());
            let bytes = field
                .bytes()
                .await
                .map_err(|e| AppError::BadRequest(e.to_string()))?;
            file_bytes = Some(bytes.to_vec());
        } else if fname == "duplicateResolution" {
            if let Ok(t) = field.text().await {
                if !t.trim().is_empty() {
                    resolution = t.trim().to_string();
                }
            }
        } else if fname == "batchId" {
            if let Ok(t) = field.text().await {
                let t = t.trim().to_string();
                if !t.is_empty() {
                    batch_id = Some(t);
                }
            }
        } else if fname == "previewOnly" {
            preview_only = field.text().await.is_ok_and(|value| value == "true");
        }
    }

    let bytes = file_bytes.ok_or_else(|| AppError::BadRequest("No file provided".into()))?;
    let name = file_name.unwrap_or_else(|| "upload.csv".to_string());
    if bytes.is_empty() {
        return Err(AppError::BadRequest("File is empty".into()));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(AppError::BadRequest(
            "File exceeds maximum allowed size of 5 MB".into(),
        ));
    }
    let mime = mime.unwrap_or_default();

    let scope = auth.scope()?;
    if scope.technical_staff_id().is_some() && !preview_only && batch_id.is_none() {
        return Err(AppError::Forbidden);
    }
    if !preview_only {
        if let Some(bid) = batch_id.as_deref() {
            let row = sqlx::query("SELECT technical_staff_id FROM \"Batch\" WHERE batch_id=$1")
                .bind(bid)
                .fetch_optional(&state.db)
                .await?;
            let row = row.ok_or_else(|| AppError::BadRequest("Batch not found".into()))?;
            let coord: Option<String> = row.try_get("technical_staff_id")?;
            scope.can_manage_batch(coord.as_deref())?;
        }
    }

    let mut rows = parse_file(&name, &mime, &bytes)?;
    rows.retain(|r| r.email.is_some() || r.student_id_no.is_some() || r.full_name.is_some());
    if preview_only {
        return Ok(Json(json!({"rows": rows})));
    }

    let required_hours = crate::policy::SystemPolicy::load(&state.db)
        .await?
        .required_pre_ojt_hours;

    // These identifiers avoid hashing unused passwords. The write phase always reads current rows.
    let candidate_emails: Vec<_> = rows
        .iter()
        .filter_map(|row| normalized_email(row.email.as_deref()?))
        .collect();
    let candidate_ids: Vec<_> = rows
        .iter()
        .filter_map(|row| row.student_id_no.as_deref())
        .collect();
    let existing: Vec<(String, Option<String>)> = sqlx::query_as(
        r#"SELECT email,"studentIdNo" FROM "User" WHERE email=ANY($1) OR "studentIdNo"=ANY($2)"#,
    )
    .bind(candidate_emails)
    .bind(candidate_ids)
    .fetch_all(&state.db)
    .await?;
    let (occupied_emails, occupied_student_ids): (HashSet<_>, Vec<_>) =
        existing.into_iter().unzip();
    let passwords = passwords_for_new_accounts(
        &rows,
        occupied_emails,
        occupied_student_ids.into_iter().flatten().collect(),
    );
    let mut hashed_passwords =
        tokio::task::spawn_blocking(move || hash_import_passwords(passwords))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))??;

    let overwrite = resolution == "overwrite";
    let (created, skipped, overwritten, flagged, errors) = 'write: loop {
        let mut created: Vec<ImportRow> = Vec::new();
        let mut skipped: Vec<ImportRow> = Vec::new();
        let mut overwritten: Vec<ImportRow> = Vec::new();
        let mut flagged: Vec<ImportRow> = Vec::new();
        let mut errors: Vec<RowError> = Vec::new();

        let mut tx = state.db.begin().await?;
        if let Some(bid) = batch_id.as_deref() {
            let staff =
                fetch_batch_staff_for_share(&mut tx, bid)
                    .await
                    .map_err(|err| match err {
                        AppError::NotFound => AppError::BadRequest("Batch not found".into()),
                        err => err,
                    })?;
            scope.can_manage_batch(staff.as_deref())?;
        }

        for (index, row) in rows.iter().enumerate() {
            if row.email.is_none() || row.student_id_no.is_none() || row.full_name.is_none() {
                errors.push(RowError {
                    row: row.clone(),
                    message: "email, studentIdNo and fullName are required".into(),
                });
                continue;
            }
            if row
                .password
                .as_deref()
                .is_some_and(|p| !is_valid_password_length(p))
            {
                errors.push(RowError {
                    row: row.clone(),
                    message:
                        "Password must be at least 8 characters and no more than 72 UTF-8 bytes"
                            .into(),
                });
                continue;
            }
            let Some(email) = row.email.as_deref().and_then(normalized_email) else {
                errors.push(RowError {
                    row: row.clone(),
                    message: "Invalid email address".into(),
                });
                continue;
            };
            let mut target =
                find_import_target(&mut tx, &email, row.student_id_no.as_deref(), overwrite)
                    .await?;

            if matches!(target, ImportTarget::None) {
                if let (None, Some(password)) = (&hashed_passwords[index], &row.password) {
                    // A prefetched match vanished. Retry with this hash after releasing all write locks.
                    tx.rollback().await?;
                    hashed_passwords[index] = Some(hash_password_async(password.clone()).await?);
                    continue 'write;
                }
                let pw_hash = hashed_passwords[index].as_deref().unwrap_or_default();
                let (verification_token, raw_verification_token) = if row.password.is_none() {
                    let (raw, hash) = create_opaque_token();
                    (Some(hash), Some(raw))
                } else {
                    (None, None)
                };

                let id = uuid::Uuid::new_v4().to_string();
                let insert = sqlx::query(
                    "INSERT INTO \"User\" (user_id, email, \"passwordHash\", \"fullName\", role, status, \"studentIdNo\", program, section, \"batchId\", \"requiredHours\", \"verificationToken\", \"verificationSentAt\", \"createdAt\", \"updatedAt\") VALUES ($1,$2,$3,$4,'STUDENT',CASE WHEN $10 IS NULL THEN 'ACTIVE'::\"UserStatus\" ELSE 'PENDING_VERIFICATION'::\"UserStatus\" END,$5,$6,$7,$8,$9,$10,CASE WHEN $10 IS NULL THEN NULL ELSE NOW() END,NOW(),NOW())",
                )
                .bind(&id)
                .bind(&email)
                .bind(pw_hash)
                .bind(row.full_name.as_ref().unwrap())
                .bind(&row.student_id_no)
                .bind(&row.program)
                .bind(&row.section)
                .bind(&batch_id)
                .bind(required_hours)
                .bind(&verification_token);
                if insert_student_row(&mut tx, insert).await? {
                    if let Some(raw_token) = raw_verification_token {
                        queue_student_setup(
                            &mut tx,
                            &state.config.app_url,
                            &id,
                            &email,
                            row.full_name.as_deref().unwrap_or_default(),
                            &raw_token,
                        )
                        .await?;
                    }

                    created.push(row.clone());
                    continue;
                }

                target =
                    find_import_target(&mut tx, &email, row.student_id_no.as_deref(), overwrite)
                        .await?;
            }

            let target = match target {
                ImportTarget::Single(target) => target,
                ImportTarget::Conflict => {
                    match resolution.as_str() {
                        "flag" => flagged.push(row.clone()),
                        "overwrite" => errors.push(RowError {
                            row: row.clone(),
                            message: "Email and student ID belong to different existing accounts"
                                .into(),
                        }),
                        _ => skipped.push(row.clone()),
                    }
                    continue;
                }
                ImportTarget::None => {
                    errors.push(RowError {
                        row: row.clone(),
                        message: "Conflicting student could not be found".into(),
                    });
                    continue;
                }
            };
            match resolution.as_str() {
                "flag" => {
                    flagged.push(row.clone());
                }
                "overwrite" => {
                    let (eid, role, current_batch) = target;
                    if is_privileged_account(&role) {
                        errors.push(RowError {
                            row: row.clone(),
                            message:
                                "Student imports cannot overwrite Technical Staff or Technical Head accounts"
                                    .into(),
                        });
                        continue;
                    }
                    if scope.technical_staff_id().is_some() {
                        let staff_id = match current_batch.as_deref() {
                            Some(batch) => fetch_batch_staff_for_share(&mut tx, batch).await?,
                            None => None,
                        };
                        if Role::parse(&role) != Some(Role::Student)
                            || scope.can_manage_batch(staff_id.as_deref()).is_err()
                        {
                            errors.push(RowError {
                                row: row.clone(),
                                message: "Student is outside your Technical Staff Scope".into(),
                            });
                            continue;
                        }
                    }
                    if let Some(bid) = &batch_id {
                        sqlx::query(
                            "UPDATE \"User\" SET \"fullName\"=$1, program=$2, section=$3, \"batchId\"=$4, \"updatedAt\"=NOW() WHERE user_id=$5",
                        )
                        .bind(row.full_name.as_ref().unwrap())
                        .bind(&row.program)
                        .bind(&row.section)
                        .bind(bid)
                        .bind(&eid)
                        .execute(&mut *tx)
                        .await?;
                    } else {
                        sqlx::query(
                            "UPDATE \"User\" SET \"fullName\"=$1, program=$2, section=$3, \"updatedAt\"=NOW() WHERE user_id=$4",
                        )
                        .bind(row.full_name.as_ref().unwrap())
                        .bind(&row.program)
                        .bind(&row.section)
                        .bind(&eid)
                        .execute(&mut *tx)
                        .await?;
                    }
                    overwritten.push(row.clone());
                }
                _ => {
                    skipped.push(row.clone());
                }
            }
        }

        tx.commit().await?;
        break (created, skipped, overwritten, flagged, errors);
    };

    crate::audit::log_audit_failure(
        audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "STUDENTS_IMPORTED",
        "User",
        "bulk",
        json!({
            "fileName": name,
            "resolution": resolution,
            "created": created.len(),
            "skipped": skipped.len(),
            "overwritten": overwritten.len(),
            "flagged": flagged.len(),
            "errors": errors.len()
        }),
    ).await,
        "import students",
    );

    let errors_json: Vec<Value> = errors
        .iter()
        .map(|e| {
            json!({
                "row": e.row,
                "message": e.message,
                "error": e.message
            })
        })
        .collect();

    let imported = created.len() + overwritten.len();
    let skipped_count = skipped.len() + flagged.len();

    Ok(Json(json!({
        "imported": imported,
        "skipped": skipped_count,
        "errors": errors_json,
        "created": created,
        "skippedRows": skipped,
        "overwritten": overwritten,
        "flagged": flagged,
        "summary": {
            "created": created.len(),
            "skipped": skipped.len(),
            "overwritten": overwritten.len(),
            "flagged": flagged.len(),
            "errors": errors.len()
        }
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_student_rows_do_not_queue_password_hashes() {
        let rows: Vec<_> = (0..MAX_IMPORT_ROWS)
            .map(|i| ImportRow {
                email: Some(format!("student{i}@example.test")),
                student_id_no: Some(i.to_string()),
                full_name: Some("Existing Student".into()),
                password: Some("unused-password".into()),
                ..Default::default()
            })
            .collect();
        let occupied_ids = (0..MAX_IMPORT_ROWS).map(|i| i.to_string()).collect();
        let hashes = passwords_for_new_accounts(&rows, HashSet::new(), occupied_ids);
        assert_eq!(hashes.len(), MAX_IMPORT_ROWS);
        assert!(hashes.iter().all(Option::is_none));
        let vacant = passwords_for_new_accounts(&rows[..1], HashSet::new(), HashSet::new());
        assert_eq!(vacant, [Some("unused-password".into())]);
    }

    #[test]
    fn import_rejects_invalid_email_and_normalizes_valid_email() {
        assert_eq!(normalized_email("invalid-address"), None);
        assert_eq!(
            normalized_email("Student@Example.test").as_deref(),
            Some("student@example.test")
        );
    }

    #[tokio::test]
    async fn import_duplicate_insert_keeps_the_transaction_usable() {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into()
        });
        let pool = sqlx::PgPool::connect(&db_url).await.unwrap();
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("CREATE TEMP TABLE import_test (email text UNIQUE) ON COMMIT DROP")
            .execute(&mut *tx)
            .await
            .unwrap();
        let insert = |email| sqlx::query("INSERT INTO import_test VALUES ($1)").bind(email);

        assert!(insert_student_row(&mut tx, insert("existing@example.test"))
            .await
            .unwrap());
        assert!(
            !insert_student_row(&mut tx, insert("existing@example.test"))
                .await
                .unwrap()
        );
        assert!(insert_student_row(&mut tx, insert("next@example.test"))
            .await
            .unwrap());
        tx.commit().await.unwrap();
    }

    #[test]
    fn normalizes_headers() {
        let mut m = HashMap::new();
        m.insert("Email".to_string(), " A@B.COM ".to_string());
        m.insert("student_id".to_string(), "123".to_string());
        m.insert("name".to_string(), "Jane".to_string());
        let r = normalize_row_map(&m);
        assert_eq!(r.email.as_deref(), Some("A@B.COM"));
        assert_eq!(r.student_id_no.as_deref(), Some("123"));
        assert_eq!(r.full_name.as_deref(), Some("Jane"));
    }

    #[test]
    fn parses_csv() {
        let csv = b"email,studentIdNo,fullName\na@b.com,1,Jane\n,,\n";
        let rows = parse_csv_bytes(csv).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].email.as_deref(), Some("a@b.com"));
    }

    #[test]
    fn csv_parser_enforces_row_cap() {
        let csv = |count: usize| {
            let mut contents = String::from("email,studentIdNo,fullName\n");
            for row in 0..count {
                contents.push_str(&format!("student{row}@example.com,{row},Student {row}\n"));
            }
            contents
        };

        assert_eq!(
            parse_csv_bytes(csv(MAX_IMPORT_ROWS).as_bytes())
                .unwrap()
                .len(),
            MAX_IMPORT_ROWS
        );
        let error = parse_csv_bytes(csv(MAX_IMPORT_ROWS + 1).as_bytes()).unwrap_err();
        assert!(error
            .to_string()
            .contains("Import exceeds maximum of 1000 rows"));
    }

    #[test]
    fn xlsx_parser_enforces_row_cap() {
        let xlsx = |count: usize| minimal_xlsx(count);
        assert_eq!(
            parse_xlsx_bytes(&xlsx(MAX_IMPORT_ROWS)).unwrap().len(),
            MAX_IMPORT_ROWS
        );
        let error = parse_xlsx_bytes(&xlsx(MAX_IMPORT_ROWS + 1)).unwrap_err();
        assert!(error
            .to_string()
            .contains("Import exceeds maximum of 1000 rows"));
    }

    fn minimal_xlsx(data_rows: usize) -> Vec<u8> {
        let mut sheet = String::from(
            r#"<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>"#,
        );
        let mut append_row = |row_number: usize, values: [&str; 3]| {
            sheet.push_str(&format!("<row r=\"{row_number}\">"));
            for (column, value) in ["A", "B", "C"].into_iter().zip(values) {
                sheet.push_str(&format!(
                    "<c r=\"{column}{row_number}\" t=\"inlineStr\"><is><t>{value}</t></is></c>"
                ));
            }
            sheet.push_str("</row>");
        };
        append_row(1, ["email", "studentIdNo", "fullName"]);
        for row in 0..data_rows {
            let row_number = row + 2;
            let email = format!("student{row}@example.com");
            let student_id = row.to_string();
            let full_name = format!("Student {row}");
            append_row(row_number, [&email, &student_id, &full_name]);
        }
        sheet.push_str("</sheetData></worksheet>");

        let entries = [
            ("[Content_Types].xml", r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#.to_string()),
            ("_rels/.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#.to_string()),
            ("xl/workbook.xml", r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#.to_string()),
            ("xl/_rels/workbook.xml.rels", r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#.to_string()),
            ("xl/worksheets/sheet1.xml", sheet),
        ];
        let entry_count = entries.len() as u16;
        let mut zip = Vec::new();
        let mut central = Vec::new();
        for (name, contents) in entries {
            let name = name.as_bytes();
            let data = contents.as_bytes();
            let crc = crc32(data);
            let offset = zip.len() as u32;
            zip.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            zip.extend_from_slice(&20u16.to_le_bytes());
            zip.extend_from_slice(&0u16.to_le_bytes());
            zip.extend_from_slice(&0u16.to_le_bytes());
            zip.extend_from_slice(&[0; 4]);
            zip.extend_from_slice(&crc.to_le_bytes());
            zip.extend_from_slice(&(data.len() as u32).to_le_bytes());
            zip.extend_from_slice(&(data.len() as u32).to_le_bytes());
            zip.extend_from_slice(&(name.len() as u16).to_le_bytes());
            zip.extend_from_slice(&0u16.to_le_bytes());
            zip.extend_from_slice(name);
            zip.extend_from_slice(data);

            central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&20u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&[0; 4]);
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes());
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name);
        }
        let central_offset = zip.len() as u32;
        zip.extend_from_slice(&central);
        zip.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        zip.extend_from_slice(&[0; 4]);
        zip.extend_from_slice(&entry_count.to_le_bytes());
        zip.extend_from_slice(&entry_count.to_le_bytes());
        zip.extend_from_slice(&(central.len() as u32).to_le_bytes());
        zip.extend_from_slice(&central_offset.to_le_bytes());
        zip.extend_from_slice(&0u16.to_le_bytes());
        zip
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = !0u32;
        for byte in bytes {
            crc ^= u32::from(*byte);
            for _ in 0..8 {
                crc = (crc >> 1) ^ (0xedb8_8320 & (0u32.wrapping_sub(crc & 1)));
            }
        }
        !crc
    }

    #[test]
    fn student_import_overwrite_protects_privileged_accounts() {
        assert!(is_privileged_account("ADMIN"));
        assert!(is_privileged_account("SUPERADMIN"));
        assert!(!is_privileged_account("STUDENT"));
        assert!(!is_privileged_account("UNKNOWN"));
    }

    #[test]
    fn parse_xlsx_bytes_rejects_oversized_decompressed_zip() {
        use std::io::Write;
        use zip::write::SimpleFileOptions;
        use zip::{CompressionMethod, ZipWriter};

        let mut buf = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut buf);
            let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            writer.start_file("xl/sharedStrings.xml", options).unwrap();
            // 17 MiB of zeros compresses to ~17 KiB, well under MAX_IMPORT_BYTES.
            let chunk = vec![0u8; 1024 * 1024];
            for _ in 0..17 {
                writer.write_all(&chunk).unwrap();
            }
            writer.finish().unwrap();
        }
        let zip_bytes = buf.into_inner();
        assert!(zip_bytes.len() < MAX_IMPORT_BYTES);

        let err = parse_xlsx_bytes(&zip_bytes).unwrap_err();
        assert!(matches!(
            err,
            AppError::BadRequest(ref msg) if msg.contains("decompressed size limit")
        ));
    }
}
