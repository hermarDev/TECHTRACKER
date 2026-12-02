use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{read_field_capped, sniff_mime, MAX_UPLOAD_BYTES};
use axum::extract::{Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Row};
use uuid::Uuid;

#[derive(Deserialize, Default)]
struct TasksQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    status: Option<String>,
    origin: Option<String>,
}

#[derive(Deserialize)]
struct TaskTemplateInput {
    title: String,
    category: String,
    instructions: String,
}

#[derive(Clone, Copy)]
struct TaskConfig {
    allow_student_self_tasks: bool,
    auto_accept_self_tasks: bool,
    require_self_task_evidence: bool,
    require_active_shift_for_unassigned: bool,
}

async fn task_config(state: &AppState) -> Result<TaskConfig> {
    sqlx::query("INSERT INTO \"SystemConfig\" (id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (id) DO NOTHING")
        .execute(&state.db)
        .await?;
    let row = sqlx::query("SELECT \"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\" FROM \"SystemConfig\" WHERE id='singleton'")
        .fetch_one(&state.db)
        .await?;
    Ok(TaskConfig {
        allow_student_self_tasks: row.try_get("allowStudentSelfTasks").unwrap_or(true),
        auto_accept_self_tasks: row.try_get("autoAcceptSelfTasks").unwrap_or(true),
        require_self_task_evidence: row.try_get("requireSelfTaskEvidence").unwrap_or(false),
        require_active_shift_for_unassigned: row
            .try_get("requireActiveShiftForUnassigned")
            .unwrap_or(true),
    })
}

async fn on_duty_today(db: &sqlx::PgPool, student_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM \"AttendanceLog\" WHERE \"studentId\"=$1 AND \"timeOut\" IS NULL AND \"shiftDate\"::date=(NOW() AT TIME ZONE 'Asia/Manila')::date)")
        .bind(student_id)
        .fetch_one(db)
        .await?)
}

const TASK_STATUSES: [&str; 5] = [
    "ASSIGNED",
    "IN_PROGRESS",
    "SUBMITTED",
    "RETURNED",
    "ACCEPTED",
];

const MAX_TASK_ATTACHMENTS: usize = 5;

fn strip_image_metadata_for_upload(bytes: Vec<u8>, mime: &str) -> Result<Vec<u8>> {
    if mime.starts_with("image/") {
        crate::storage::strip_image_metadata(&bytes).map_err(|e| AppError::BadRequest(e.into()))
    } else {
        Ok(bytes)
    }
}

fn ensure_task_attachment_capacity(uploads: &[(Vec<u8>, &'static str)]) -> Result<()> {
    if uploads.len() >= MAX_TASK_ATTACHMENTS {
        return Err(AppError::BadRequest(
            "Maximum of 5 attachments allowed per submission.".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct TaskCreateInput {
    title: String,
    instructions: String,
    category: Option<String>,
    #[serde(rename = "targetLab")]
    target_lab: Option<String>,
    #[serde(rename = "targetUnits")]
    target_units: Option<String>,
    deadline: String,
    #[serde(rename = "studentIds")]
    student_ids: Vec<String>,
}

#[derive(Deserialize)]
struct SelfTaskConfirmInput {
    action: String,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/config/options", get(options_get))
        .route("/api/config/task-options", patch(options_patch))
        .route("/api/tasks", get(list).post(create))
        .route("/api/tasks/batchmates", get(batchmates))
        .route("/api/tasks/self", post(create_self))
        .route("/api/tasks/:id", get(get_one))
        .route("/api/tasks/:id/confirm", post(confirm_self_task))
        .route("/api/tasks/:id/start", post(start))
        .route("/api/tasks/:id/submit", post(submit))
        .route("/api/tasks/:id/review", post(review))
}

async fn options_get(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    sqlx::query("INSERT INTO \"SystemConfig\" (id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (id) DO NOTHING")
        .execute(&state.db)
        .await?;
    let row = sqlx::query("SELECT \"taskCategories\",\"taskTemplates\",\"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\",\"allowOpenLabInspections\" FROM \"SystemConfig\" WHERE id='singleton'")
        .fetch_one(&state.db)
        .await?;
    Ok(Json(json!({
        "taskCategories": row.try_get::<serde_json::Value,_>("taskCategories").unwrap_or(json!([])),
        "taskTemplates": row.try_get::<serde_json::Value,_>("taskTemplates").unwrap_or(json!([])),
        "allowStudentSelfTasks": row.try_get::<bool,_>("allowStudentSelfTasks").unwrap_or(true),
        "autoAcceptSelfTasks": row.try_get::<bool,_>("autoAcceptSelfTasks").unwrap_or(true),
        "requireSelfTaskEvidence": row.try_get::<bool,_>("requireSelfTaskEvidence").unwrap_or(false),
        "requireActiveShiftForUnassigned": row.try_get::<bool,_>("requireActiveShiftForUnassigned").unwrap_or(true),
        "allowOpenLabInspections": row.try_get::<bool,_>("allowOpenLabInspections").unwrap_or(true),
    })))
}

async fn options_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let categories = body
        .get("taskCategories")
        .map(|value| {
            let items = value
                .as_array()
                .ok_or_else(|| AppError::BadRequest("Invalid task options.".into()))?;
            if items.is_empty() || items.len() > 50 {
                return Err(AppError::BadRequest("Invalid task options.".into()));
            }
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                let value = item
                    .as_str()
                    .ok_or_else(|| AppError::BadRequest("Invalid task options.".into()))?
                    .trim();
                if value.is_empty() || value.chars().count() > 80 {
                    return Err(AppError::BadRequest("Invalid task options.".into()));
                }
                out.push(value.to_string());
            }
            Ok(json!(out))
        })
        .transpose()?;
    let templates = body
        .get("taskTemplates")
        .map(|value| {
            let items: Vec<TaskTemplateInput> = serde_json::from_value(value.clone())
                .map_err(|_| AppError::BadRequest("Invalid task options.".into()))?;
            if items.len() > 50 {
                return Err(AppError::BadRequest("Invalid task options.".into()));
            }
            for item in &items {
                if item.title.trim().is_empty()
                    || item.title.chars().count() > 160
                    || item.category.trim().is_empty()
                    || item.category.chars().count() > 80
                    || item.instructions.trim().is_empty()
                    || item.instructions.chars().count() > 2000
                {
                    return Err(AppError::BadRequest("Invalid task options.".into()));
                }
            }
            Ok(json!(items
                .into_iter()
                .map(|item| json!({
                    "title": item.title.trim(),
                    "category": item.category.trim(),
                    "instructions": item.instructions.trim(),
                }))
                .collect::<Vec<_>>()))
        })
        .transpose()?;
    if categories.is_none() && templates.is_none() {
        return Err(AppError::BadRequest("Invalid task options.".into()));
    }

    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO \"SystemConfig\" (id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (id) DO NOTHING")
        .execute(&mut *tx)
        .await?;
    if let Some(categories) = &categories {
        sqlx::query("UPDATE \"SystemConfig\" SET \"taskCategories\"=$1, \"updatedAt\"=NOW() WHERE id='singleton'")
            .bind(categories).execute(&mut *tx).await?;
    }
    if let Some(templates) = &templates {
        sqlx::query("UPDATE \"SystemConfig\" SET \"taskTemplates\"=$1, \"updatedAt\"=NOW() WHERE id='singleton'")
            .bind(templates).execute(&mut *tx).await?;
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "TASK_OPTIONS_UPDATED",
        "SystemConfig",
        "singleton",
        json!({"taskCategories": categories, "taskTemplates": templates}),
    )
    .await?;
    tx.commit().await?;

    let row = sqlx::query(
        "SELECT \"taskCategories\",\"taskTemplates\" FROM \"SystemConfig\" WHERE id='singleton'",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "taskCategories": row.try_get::<serde_json::Value,_>("taskCategories").unwrap_or(json!([])),
        "taskTemplates": row.try_get::<serde_json::Value,_>("taskTemplates").unwrap_or(json!([])),
    })))
}

async fn batchmates(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }
    let Some(batch_id) = auth.0.batch_id.as_deref() else {
        return Ok(Json(json!({"batchmates": []})));
    };
    let rows = sqlx::query("SELECT u.id,u.\"fullName\",u.\"studentIdNo\",EXISTS (SELECT 1 FROM \"AttendanceLog\" a WHERE a.\"studentId\"=u.id AND a.\"timeOut\" IS NULL AND a.\"shiftDate\"::date=(NOW() AT TIME ZONE 'Asia/Manila')::date) AS \"onDuty\" FROM \"User\" u WHERE u.role::text='STUDENT' AND u.status::text='ACTIVE' AND u.\"batchId\"=$1 AND u.id<>$2 ORDER BY u.\"fullName\" ASC")
        .bind(batch_id).bind(&auth.0.sub).fetch_all(&state.db).await?;
    let batchmates = rows
        .into_iter()
        .map(|row| {
            json!({
                "id": row.try_get::<String,_>("id").unwrap_or_default(),
                "fullName": row.try_get::<String,_>("fullName").unwrap_or_default(),
                "studentIdNo": row.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None),
                "onDuty": row.try_get::<bool,_>("onDuty").unwrap_or(false),
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(json!({"batchmates": batchmates})))
}

async fn create_self(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<axum::response::Response> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }
    let mut title = None;
    let mut category = None;
    let mut summary = None;
    let mut target_lab = None;
    let mut target_units = None;
    let mut teammate_ids = Vec::new();
    let mut uploads = Vec::new();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        match field.name().unwrap_or("") {
            "title" => {
                title = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?,
                )
            }
            "category" => {
                category = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?,
                )
            }
            "summary" => {
                summary = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?,
                )
            }
            "targetLab" => {
                target_lab = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?,
                )
            }
            "targetUnits" => {
                target_units = Some(
                    field
                        .text()
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?,
                )
            }
            "teammateIds" | "teammateIds[]" => {
                let value = field
                    .text()
                    .await
                    .map_err(|e| AppError::BadRequest(e.to_string()))?;
                if value.trim_start().starts_with('[') {
                    let ids: Vec<String> = serde_json::from_str(&value)
                        .map_err(|_| AppError::BadRequest("Invalid teammate IDs.".into()))?;
                    teammate_ids.extend(ids);
                } else {
                    teammate_ids.push(value);
                }
            }
            "attachments" => {
                if field.file_name().is_none() {
                    return Err(AppError::BadRequest("Attachment file is required.".into()));
                }
                let bytes = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                    .await
                    .map_err(|e| AppError::BadRequest(e.into()))?;
                let (mime, ext) = sniff_mime(&bytes).ok_or_else(|| {
                    AppError::BadRequest(
                        "Unsupported file type. Attach a JPEG, PNG, WebP, or PDF file.".into(),
                    )
                })?;
                let bytes = strip_image_metadata_for_upload(bytes, mime)?;
                if !["image/jpeg", "image/png", "image/webp", "application/pdf"].contains(&mime) {
                    return Err(AppError::BadRequest(format!(
                        "Unsupported file type ({}).",
                        mime
                    )));
                }
                uploads.push((bytes, ext));
            }
            _ => {}
        }
    }

    let title = title.unwrap_or_default().trim().to_string();
    let category = category.unwrap_or_default().trim().to_string();
    let summary = summary.unwrap_or_default().trim().to_string();
    let target_lab = target_lab
        .map(|value: String| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let target_units = target_units
        .map(|value: String| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if title.is_empty()
        || title.chars().count() > 160
        || category.is_empty()
        || category.chars().count() > 80
        || summary.is_empty()
        || summary.chars().count() > 5000
        || target_lab
            .as_ref()
            .is_some_and(|value| value.chars().count() > 120)
        || target_units
            .as_ref()
            .is_some_and(|value| value.chars().count() > 500)
    {
        return Err(AppError::BadRequest("Invalid self-task details.".into()));
    }
    let mut unique_ids = std::collections::HashSet::new();
    let teammate_ids = teammate_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty() && id != &auth.0.sub)
        .filter(|id| unique_ids.insert(id.clone()))
        .collect::<Vec<_>>();
    if teammate_ids.iter().any(|id| id.chars().count() > 160) {
        return Err(AppError::BadRequest("Invalid teammate IDs.".into()));
    }

    let config = task_config(&state).await?;
    if !config.allow_student_self_tasks {
        return Err(AppError::Forbidden);
    }
    let batch_id = auth
        .0
        .batch_id
        .as_deref()
        .ok_or_else(|| AppError::BadRequest("Student is not assigned to a batch.".into()))?;
    if config.require_active_shift_for_unassigned && !on_duty_today(&state.db, &auth.0.sub).await? {
        return Ok((
            StatusCode::FORBIDDEN,
            Json(json!({"error": "You must be timed in on an active shift to log an unassigned task."})),
        ).into_response());
    }
    if config.require_self_task_evidence && uploads.is_empty() {
        return Err(AppError::BadRequest(
            "At least one attachment is required for this task.".into(),
        ));
    }

    let mut teammate_duty = std::collections::HashMap::new();
    if !teammate_ids.is_empty() {
        let rows = sqlx::query("SELECT u.id,EXISTS (SELECT 1 FROM \"AttendanceLog\" a WHERE a.\"studentId\"=u.id AND a.\"timeOut\" IS NULL AND a.\"shiftDate\"::date=(NOW() AT TIME ZONE 'Asia/Manila')::date) AS \"onDuty\" FROM \"User\" u WHERE u.id=ANY($1) AND u.role::text='STUDENT' AND u.status::text='ACTIVE' AND u.\"batchId\"=$2")
            .bind(&teammate_ids).bind(batch_id).fetch_all(&state.db).await?;
        if rows.len() != teammate_ids.len() {
            return Err(AppError::BadRequest(
                "All teammates must be active students in your batch.".into(),
            ));
        }
        for row in rows {
            teammate_duty.insert(
                row.try_get::<String, _>("id")?,
                row.try_get::<bool, _>("onDuty").unwrap_or(false),
            );
        }
        if config.require_active_shift_for_unassigned
            && teammate_duty.values().any(|on_duty| !on_duty)
        {
            return Ok((
                StatusCode::FORBIDDEN,
                Json(json!({"error": "Every tagged teammate must be timed in on an active shift to log this task."})),
            ).into_response());
        }
    }
    let coordinator_id: String =
        sqlx::query_scalar("SELECT \"coordinatorId\" FROM \"Batch\" WHERE id=$1")
            .bind(batch_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or(AppError::BadRequest(
                "Student is not assigned to an active batch.".into(),
            ))?;

    let mut tx = state.db.begin().await?;
    let lock_key = format!("{category}\u{1f}{}", target_lab.as_deref().unwrap_or(""));
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))")
        .bind(batch_id)
        .bind(lock_key)
        .execute(&mut *tx)
        .await?;
    let duplicate: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM \"Task\" WHERE origin='UNASSIGNED' AND \"batchId\"=$1 AND category=$2 AND COALESCE(\"targetLab\",'')=COALESCE($3,'') AND \"createdAt\">=NOW()-INTERVAL '60 minutes')")
        .bind(batch_id).bind(&category).bind(target_lab.as_deref()).fetch_one(&mut *tx).await?;
    if duplicate {
        tx.rollback().await?;
        return Err(AppError::Conflict(
            "A similar unassigned task was logged in this batch within the last 60 minutes.".into(),
        ));
    }

    let task_id = Uuid::new_v4().to_string();
    let attachment_keys = uploads
        .iter()
        .map(|(_, ext)| format!("tasks/{}{}", Uuid::new_v4(), ext))
        .collect::<Vec<_>>();
    for ((bytes, _), key) in uploads.iter().zip(&attachment_keys) {
        if let Err(error) = crate::storage::save_bytes(key, bytes).await {
            for saved in &attachment_keys {
                let _ = tokio::fs::remove_file(crate::storage::storage_root().join(saved)).await;
            }
            let _ = tx.rollback().await;
            return Err(AppError::Internal(error.to_string()));
        }
    }

    let create_result: Result<()> = async {
        sqlx::query("INSERT INTO \"Task\" (id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline,\"batchId\",\"createdById\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,'UNASSIGNED',$5,$6,NOW(),$7,$8,NOW(),NOW())")
            .bind(&task_id).bind(&title).bind(&summary).bind(&category)
            .bind(target_lab.as_deref()).bind(target_units.as_deref()).bind(batch_id).bind(&auth.0.sub)
            .execute(&mut *tx).await?;
        let logger_status = if config.auto_accept_self_tasks { "ACCEPTED" } else { "SUBMITTED" };
        sqlx::query("INSERT INTO \"TaskAssignment\" (id,\"taskId\",\"studentId\",status,\"startedAt\",\"acceptedAt\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4::\"TaskAssignmentStatus\",NOW(),CASE WHEN $4='ACCEPTED' THEN NOW() ELSE NULL END,NOW(),NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(&auth.0.sub).bind(logger_status)
            .execute(&mut *tx).await?;
        sqlx::query("INSERT INTO \"TaskSubmission\" (id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\") SELECT $1,id,1,$2,$3,NOW() FROM \"TaskAssignment\" WHERE \"taskId\"=$4 AND \"studentId\"=$5")
            .bind(Uuid::new_v4().to_string()).bind(&summary).bind(json!(attachment_keys)).bind(&task_id).bind(&auth.0.sub)
            .execute(&mut *tx).await?;
        for teammate_id in &teammate_ids {
            sqlx::query("INSERT INTO \"TaskAssignment\" (id,\"taskId\",\"studentId\",status,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,'ASSIGNED',NOW(),NOW())")
                .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(teammate_id)
                .execute(&mut *tx).await?;
            sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'ASSIGNMENT','Confirm task participation',$3,$4,false,NOW())")
                .bind(Uuid::new_v4().to_string()).bind(teammate_id)
                .bind(format!("{} tagged you in '{}'. Confirm or decline participation.", auth.0.full_name, title))
                .bind(format!("/tasks/{task_id}")).execute(&mut *tx).await?;
        }
        sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'ASSIGNMENT','Student logged an unassigned task',$3,$4,false,NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&coordinator_id)
            .bind(format!("{} logged '{}'.", auth.0.full_name, title))
            .bind(format!("/tasks/{task_id}")).execute(&mut *tx).await?;
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "UNASSIGNED_TASK_LOGGED",
            "Task",
            &task_id,
            json!({"origin": "UNASSIGNED", "teammateCount": teammate_ids.len(), "category": category, "targetLab": target_lab}),
        ).await?;
        Ok(())
    }.await;
    if let Err(error) = create_result {
        let _ = tx.rollback().await;
        for key in &attachment_keys {
            let _ = tokio::fs::remove_file(crate::storage::storage_root().join(key)).await;
        }
        return Err(error);
    }
    if let Err(error) = tx.commit().await {
        for key in &attachment_keys {
            let _ = tokio::fs::remove_file(crate::storage::storage_root().join(key)).await;
        }
        return Err(error.into());
    }

    let task = sqlx::query("SELECT id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE id=$1")
        .bind(&task_id).fetch_one(&state.db).await?;
    let assignment_rows = sqlx::query("SELECT ta.id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz,u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON u.id=ta.\"studentId\" WHERE ta.\"taskId\"=$1 ORDER BY ta.\"createdAt\" ASC")
        .bind(&task_id).fetch_all(&state.db).await?;
    let assignments = assignment_rows.into_iter().map(|row| json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "taskId": row.try_get::<String,_>("taskId").unwrap_or_default(),
        "studentId": row.try_get::<String,_>("studentId").unwrap_or_default(),
        "status": row.try_get::<String,_>("status").unwrap_or_default(),
        "startedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("startedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "acceptedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("acceptedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "student": {"id": row.try_get::<String,_>("studentId").unwrap_or_default(), "fullName": row.try_get::<String,_>("fullName").unwrap_or_default(), "studentIdNo": row.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None)},
    })).collect::<Vec<_>>();
    Ok((
        StatusCode::CREATED,
        Json(json!({"task": {
            "id": task.try_get::<String,_>("id")?,
            "title": task.try_get::<String,_>("title")?,
            "instructions": task.try_get::<String,_>("instructions")?,
            "category": task.try_get::<String,_>("category")?,
            "origin": task.try_get::<String,_>("origin")?,
            "targetLab": task.try_get::<Option<String>,_>("targetLab")?,
            "targetUnits": task.try_get::<Option<String>,_>("targetUnits")?,
            "deadline": task.try_get::<chrono::DateTime<Utc>,_>("deadline")?.to_rfc3339(),
            "batchId": task.try_get::<Option<String>,_>("batchId")?,
            "createdById": task.try_get::<String,_>("createdById")?,
            "createdAt": task.try_get::<chrono::DateTime<Utc>,_>("createdAt")?.to_rfc3339(),
            "updatedAt": task.try_get::<chrono::DateTime<Utc>,_>("updatedAt")?.to_rfc3339(),
            "assignments": assignments,
        }})),
    )
        .into_response())
}

async fn confirm_self_task(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SelfTaskConfirmInput>,
) -> Result<axum::response::Response> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }
    if !["CONFIRM", "DECLINE"].contains(&body.action.as_str()) {
        return Err(AppError::BadRequest("Invalid confirmation action.".into()));
    }
    let origin: Option<String> = sqlx::query_scalar("SELECT origin FROM \"Task\" WHERE id=$1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    if origin.as_deref() != Some("UNASSIGNED") {
        return Err(AppError::NotFound);
    }
    let assignment = sqlx::query(
        "SELECT id,status::text FROM \"TaskAssignment\" WHERE \"taskId\"=$1 AND \"studentId\"=$2",
    )
    .bind(&id)
    .bind(&auth.0.sub)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let assignment_id: String = assignment.try_get("id")?;
    let status: String = assignment.try_get("status")?;
    if status != "ASSIGNED" {
        return Err(AppError::Conflict(
            "Task assignment is no longer awaiting confirmation.".into(),
        ));
    }

    let config = if body.action == "CONFIRM" {
        Some(task_config(&state).await?)
    } else {
        None
    };
    if config.is_some_and(|config| config.require_active_shift_for_unassigned)
        && !on_duty_today(&state.db, &auth.0.sub).await?
    {
        return Ok((
            StatusCode::FORBIDDEN,
            Json(json!({"error": "You must be timed in on an active shift to confirm this task."})),
        )
            .into_response());
    }

    let mut tx = state.db.begin().await?;
    if body.action == "DECLINE" {
        let deleted =
            sqlx::query("DELETE FROM \"TaskAssignment\" WHERE id=$1 AND status='ASSIGNED'")
                .bind(&assignment_id)
                .execute(&mut *tx)
                .await?;
        if deleted.rows_affected() == 0 {
            return Err(AppError::Conflict(
                "Task assignment is no longer awaiting confirmation.".into(),
            ));
        }
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "UNASSIGNED_TASK_DECLINED",
            "TaskAssignment",
            &assignment_id,
            json!({"taskId": id}),
        )
        .await?;
        tx.commit().await?;
        return Ok(Json(json!({"declined": true})).into_response());
    }

    let config = config.expect("confirmation settings were loaded");
    let new_status = if config.auto_accept_self_tasks {
        "ACCEPTED"
    } else {
        "SUBMITTED"
    };
    let updated = sqlx::query("UPDATE \"TaskAssignment\" SET status=$1::\"TaskAssignmentStatus\",\"acceptedAt\"=CASE WHEN $1='ACCEPTED' THEN NOW() ELSE \"acceptedAt\" END,\"startedAt\"=COALESCE(\"startedAt\",NOW()),\"updatedAt\"=NOW() WHERE id=$2 AND status='ASSIGNED'")
        .bind(new_status).bind(&assignment_id).execute(&mut *tx).await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "Task assignment is no longer awaiting confirmation.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "UNASSIGNED_TASK_CONFIRMED",
        "TaskAssignment",
        &assignment_id,
        json!({"taskId": id, "status": new_status}),
    )
    .await?;
    tx.commit().await?;
    let assignment = sqlx::query("SELECT id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"TaskAssignment\" WHERE id=$1")
        .bind(&assignment_id).fetch_one(&state.db).await?;
    Ok(Json(json!({"assignment": assignment_json(&assignment)})).into_response())
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<TasksQuery>,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let (page, page_size, skip) = super::normalize_pagination(q.page, q.page_size);
    let search = q.search.as_deref().unwrap_or_default().trim().to_string();
    // Status lives on the assignment, not the task; ignore unknown values instead of failing the query.
    let status = match q.status.as_deref() {
        Some(s) if TASK_STATUSES.contains(&s) => s.to_string(),
        _ => String::new(),
    };
    let origin = match q.origin.as_deref() {
        Some("ASSIGNED") => Some("ASSIGNED"),
        Some("UNASSIGNED") => Some("UNASSIGNED"),
        Some(_) => return Err(AppError::BadRequest("Invalid task origin.".into())),
        None => None,
    };

    let mut count_query = QueryBuilder::new("SELECT COUNT(*) as c FROM \"Task\" t WHERE TRUE");
    let mut data_query = QueryBuilder::new(
        "SELECT t.id,t.title,t.instructions,t.category,t.origin,t.\"targetLab\",t.\"targetUnits\",t.deadline::timestamptz,t.\"batchId\",t.\"createdById\",t.\"createdAt\"::timestamptz,t.\"updatedAt\"::timestamptz FROM \"Task\" t WHERE TRUE",
    );
    if auth.0.role == "STUDENT" || !status.is_empty() {
        for query in [&mut count_query, &mut data_query] {
            query.push(" AND EXISTS (SELECT 1 FROM \"TaskAssignment\" ta WHERE ta.\"taskId\"=t.id");
            if auth.0.role == "STUDENT" {
                query.push(" AND ta.\"studentId\"=").push_bind(&auth.0.sub);
            }
            if !status.is_empty() {
                query.push(" AND ta.status::text=").push_bind(&status);
            }
            query.push(")");
        }
    }
    if auth.0.role == "ADMIN" {
        for query in [&mut count_query, &mut data_query] {
            query.push(" AND (t.\"createdById\"=").push_bind(&auth.0.sub)
                .push(" OR (t.origin='UNASSIGNED' AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id=t.\"batchId\" AND b.\"coordinatorId\"=")
                .push_bind(&auth.0.sub).push(")))");
        }
    }
    if let Some(origin) = origin {
        count_query.push(" AND t.origin=").push_bind(origin);
        data_query.push(" AND t.origin=").push_bind(origin);
    }
    if !search.is_empty() {
        let pattern = format!(
            "%{}%",
            search
                .replace('!', "!!")
                .replace('%', "!%")
                .replace('_', "!_")
        );
        count_query
            .push(" AND t.title ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' ");
        data_query
            .push(" AND t.title ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' ");
    }

    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);

    let rows = data_query
        .push(" ORDER BY t.\"createdAt\" DESC LIMIT ")
        .push_bind(page_size)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;

    let task_ids: Vec<String> = rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect();
    let mut assigns_by_task: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !task_ids.is_empty() {
        let assigns = if auth.0.role == "STUDENT" {
            sqlx::query("SELECT ta.id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.id WHERE ta.\"taskId\" = ANY($1) AND ta.\"studentId\"=$2")
                .bind(&task_ids).bind(&auth.0.sub).fetch_all(&state.db).await?
        } else {
            sqlx::query("SELECT ta.id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.id WHERE ta.\"taskId\" = ANY($1)")
                .bind(&task_ids).fetch_all(&state.db).await?
        };
        for a in assigns {
            let tid: String = a.try_get("taskId").unwrap_or_default();
            assigns_by_task.entry(tid.clone()).or_default().push(json!({
                "id": a.try_get::<String,_>("id").unwrap_or_default(),
                "taskId": tid,
                "studentId": a.try_get::<String,_>("studentId").unwrap_or_default(),
                "status": a.try_get::<String,_>("status").unwrap_or_default(),
                "startedAt": a.try_get::<Option<chrono::DateTime<Utc>>,_>("startedAt").ok().flatten().map(|d| d.to_rfc3339()),
                "acceptedAt": a.try_get::<Option<chrono::DateTime<Utc>>,_>("acceptedAt").ok().flatten().map(|d| d.to_rfc3339()),
                "createdAt": a.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
                "updatedAt": a.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
                "student": {
                    "id": a.try_get::<String,_>("studentId").unwrap_or_default(),
                    "fullName": a.try_get::<String,_>("fullName").unwrap_or_default(),
                    "studentIdNo": a.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None),
                }
            }));
        }
    }

    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let task_id: String = r.try_get("id")?;
        let assignments = assigns_by_task.remove(&task_id).unwrap_or_default();

        items.push(json!({
            "id": task_id,
            "title": r.try_get::<String,_>("title").unwrap_or_default(),
            "instructions": r.try_get::<String,_>("instructions").unwrap_or_default(),
            "category": r.try_get::<String,_>("category").unwrap_or_default(),
            "origin": r.try_get::<String,_>("origin").unwrap_or_else(|_| "ASSIGNED".into()),
            "targetLab": r.try_get::<Option<String>,_>("targetLab").unwrap_or(None),
            "targetUnits": r.try_get::<Option<String>,_>("targetUnits").unwrap_or(None),
            "deadline": r.try_get::<chrono::DateTime<Utc>,_>("deadline").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "batchId": r.try_get::<Option<String>,_>("batchId").unwrap_or(None),
            "createdById": r.try_get::<String,_>("createdById").unwrap_or_default(),
            "createdAt": r.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "updatedAt": r.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "assignments": assignments,
        }));
    }

    Ok(Json(
        json!({"items": items, "total": total, "page": page, "pageSize": page_size}),
    ))
}

async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<axum::response::Response> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let input: TaskCreateInput = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Invalid task assignment.".into()))?;
    if input.title.trim().is_empty() || input.title.len() > 160 {
        return Err(AppError::BadRequest("Invalid task assignment.".into()));
    }
    if input.instructions.trim().is_empty() || input.instructions.trim().len() > 10000 {
        return Err(AppError::BadRequest("Invalid task assignment.".into()));
    }
    if input.student_ids.is_empty() {
        return Err(AppError::BadRequest("Invalid task assignment.".into()));
    }
    if input
        .category
        .as_deref()
        .is_some_and(|value| value.trim().is_empty() || value.trim().chars().count() > 80)
        || input
            .target_lab
            .as_deref()
            .is_some_and(|value| value.trim().chars().count() > 120)
        || input
            .target_units
            .as_deref()
            .is_some_and(|value| value.trim().chars().count() > 500)
    {
        return Err(AppError::BadRequest("Invalid task assignment.".into()));
    }
    let deadline = chrono::DateTime::parse_from_rfc3339(&input.deadline)
        .map_err(|_| AppError::BadRequest("Invalid task assignment.".into()))?;

    // validate students in scope with one query, not one per student
    let mut seen_ids = std::collections::HashSet::new();
    let mut valid_ids: Vec<String> = Vec::new();
    for sid in &input.student_ids {
        if !seen_ids.insert(sid) {
            return Err(AppError::Forbidden);
        }
        valid_ids.push(sid.clone());
    }
    let valid_count: i64 = if auth.0.role == "ADMIN" {
        sqlx::query_scalar("SELECT COUNT(*) FROM \"User\" u JOIN \"Batch\" b ON u.\"batchId\"=b.id WHERE u.id = ANY($1) AND u.role::text='STUDENT' AND u.status::text='ACTIVE' AND b.\"coordinatorId\"=$2")
            .bind(&valid_ids).bind(&auth.0.sub).fetch_one(&state.db).await?
    } else {
        sqlx::query_scalar("SELECT COUNT(*) FROM \"User\" WHERE id = ANY($1) AND role::text='STUDENT' AND status::text='ACTIVE'")
            .bind(&valid_ids).fetch_one(&state.db).await?
    };
    if valid_count != valid_ids.len() as i64 {
        return Err(AppError::Forbidden);
    }

    let task_id = Uuid::new_v4().to_string();
    let category = input
        .category
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| "General Technical".to_string());
    let target_lab = input.target_lab.as_deref().map(str::trim);
    let target_units = input.target_units.as_deref().map(str::trim);
    // transaction: create task, assignments, notifications
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO \"Task\" (id,title,instructions,category,\"targetLab\",\"targetUnits\",deadline,\"createdById\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW())")
        .bind(&task_id).bind(input.title.trim()).bind(input.instructions.trim()).bind(&category)
        .bind(target_lab).bind(target_units).bind(deadline.with_timezone(&Utc))
        .bind(&auth.0.sub).execute(&mut *tx).await?;
    for sid in &valid_ids {
        sqlx::query("INSERT INTO \"TaskAssignment\" (id,\"taskId\",\"studentId\",status,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,'ASSIGNED',NOW(),NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(sid).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'ASSIGNMENT','New task assigned',$3,$4,false,NOW())")
            .bind(Uuid::new_v4().to_string()).bind(sid).bind(input.title.trim()).bind(format!("/tasks/{}", task_id)).execute(&mut *tx).await?;
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "TASK_ASSIGNED",
        "Task",
        &task_id,
        json!({"assignmentCount": valid_ids.len()}),
    )
    .await?;
    tx.commit().await?;

    let task_row = sqlx::query("SELECT id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE id=$1")
        .bind(&task_id).fetch_one(&state.db).await?;
    let task = json!({
        "id": task_row.try_get::<String,_>("id").unwrap_or_default(),
        "title": task_row.try_get::<String,_>("title").unwrap_or_default(),
        "instructions": task_row.try_get::<String,_>("instructions").unwrap_or_default(),
        "category": task_row.try_get::<String,_>("category").unwrap_or_default(),
        "origin": task_row.try_get::<String,_>("origin").unwrap_or_else(|_| "ASSIGNED".into()),
        "targetLab": task_row.try_get::<Option<String>,_>("targetLab").unwrap_or(None),
        "targetUnits": task_row.try_get::<Option<String>,_>("targetUnits").unwrap_or(None),
        "deadline": task_row.try_get::<chrono::DateTime<Utc>,_>("deadline").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "batchId": task_row.try_get::<Option<String>,_>("batchId").unwrap_or(None),
        "createdById": task_row.try_get::<String,_>("createdById").unwrap_or_default(),
        "createdAt": task_row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": task_row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    });
    Ok((StatusCode::CREATED, Json(json!({"task": task}))).into_response())
}

async fn get_one(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let task = sqlx::query("SELECT id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE id=$1")
        .bind(&id).fetch_optional(&state.db).await?.ok_or(AppError::NotFound)?;
    let created_by: String = task.try_get("createdById")?;
    // Admins can also access unassigned tasks in batches they coordinate.
    if auth.0.role == "ADMIN" && created_by != auth.0.sub {
        let can_access: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id=$1 AND b.\"coordinatorId\"=$2)",
        )
        .bind(task.try_get::<Option<String>, _>("batchId").unwrap_or(None))
        .bind(&auth.0.sub)
        .fetch_one(&state.db)
        .await?;
        let origin: String = task.try_get("origin").unwrap_or_default();
        if origin != "UNASSIGNED" || !can_access {
            return Err(AppError::NotFound);
        }
    }
    // assignments with student, submissions, remarks
    let mut query = sqlx::QueryBuilder::new("SELECT ta.id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.id WHERE ta.\"taskId\"=");
    query.push_bind(&id);
    if auth.0.role == "STUDENT" {
        query.push(" AND ta.\"studentId\"=").push_bind(&auth.0.sub);
    }
    let assigns = query.build().fetch_all(&state.db).await?;
    if assigns.is_empty() {
        return Err(AppError::NotFound);
    }

    let assignment_ids: Vec<String> = assigns
        .iter()
        .filter_map(|a| a.try_get::<String, _>("id").ok())
        .collect();
    let mut remarks_by_assign: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    let mut subs_by_assign: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !assignment_ids.is_empty() {
        let mut query = sqlx::QueryBuilder::new("SELECT tr.id,tr.\"assignmentId\",tr.\"authorId\",tr.visibility::text,tr.body,tr.\"createdAt\"::timestamptz,u.\"fullName\" AS \"authorFullName\" FROM \"TaskRemark\" tr LEFT JOIN \"User\" u ON u.id=tr.\"authorId\" WHERE tr.\"assignmentId\" = ANY(");
        query.push_bind(&assignment_ids).push(")");
        if auth.0.role == "STUDENT" {
            query.push(" AND tr.visibility::text='STUDENT_VISIBLE'");
        }
        query.push(" ORDER BY tr.\"createdAt\"::timestamptz ASC");
        for rm in query.build().fetch_all(&state.db).await? {
            let aid: String = rm.try_get("assignmentId").unwrap_or_default();
            remarks_by_assign.entry(aid.clone()).or_default().push(json!({
                "id": rm.try_get::<String,_>("id").unwrap_or_default(),
                "assignmentId": aid,
                "authorId": rm.try_get::<String,_>("authorId").unwrap_or_default(),
                "author": {
                    "id": rm.try_get::<String,_>("authorId").unwrap_or_default(),
                    "fullName": rm.try_get::<Option<String>,_>("authorFullName").ok().flatten().unwrap_or_else(|| "Coordinator".to_string()),
                },
                "visibility": rm.try_get::<String,_>("visibility").unwrap_or_default(),
                "body": rm.try_get::<String,_>("body").unwrap_or_default(),
                "createdAt": rm.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            }));
        }
        for s in sqlx::query("SELECT id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\"::timestamptz FROM \"TaskSubmission\" WHERE \"assignmentId\" = ANY($1) ORDER BY version DESC")
            .bind(&assignment_ids).fetch_all(&state.db).await?
        {
            let aid: String = s.try_get("assignmentId").unwrap_or_default();
            subs_by_assign.entry(aid.clone()).or_default().push(json!({
                "id": s.try_get::<String,_>("id").unwrap_or_default(),
                "assignmentId": aid,
                "version": s.try_get::<i32,_>("version").unwrap_or(0),
                "summary": s.try_get::<String,_>("summary").unwrap_or_default(),
                "attachmentKeys": s.try_get::<serde_json::Value,_>("attachmentKeys").unwrap_or(json!([])),
                "submittedAt": s.try_get::<chrono::DateTime<Utc>,_>("submittedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            }));
        }
    }

    let mut assignments = Vec::new();
    for a in assigns {
        let aid: String = a.try_get("id")?;
        let student_id: String = a.try_get("studentId")?;
        let remarks_json = remarks_by_assign.remove(&aid).unwrap_or_default();
        let subs_json = subs_by_assign.remove(&aid).unwrap_or_default();

        assignments.push(json!({
            "id": aid,
            "taskId": a.try_get::<String,_>("taskId").unwrap_or_default(),
            "studentId": student_id,
            "status": a.try_get::<String,_>("status").unwrap_or_default(),
            "startedAt": a.try_get::<Option<chrono::DateTime<Utc>>,_>("startedAt").ok().flatten().map(|d| d.to_rfc3339()),
            "acceptedAt": a.try_get::<Option<chrono::DateTime<Utc>>,_>("acceptedAt").ok().flatten().map(|d| d.to_rfc3339()),
            "createdAt": a.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "updatedAt": a.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "student": {
                "id": student_id,
                "fullName": a.try_get::<String,_>("fullName").unwrap_or_default(),
                "studentIdNo": a.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None),
            },
            "submissions": subs_json,
            "remarks": remarks_json,
        }));
    }

    let task_json = json!({
        "id": task.try_get::<String,_>("id").unwrap_or_default(),
        "title": task.try_get::<String,_>("title").unwrap_or_default(),
        "instructions": task.try_get::<String,_>("instructions").unwrap_or_default(),
        "category": task.try_get::<String,_>("category").unwrap_or_default(),
        "origin": task.try_get::<String,_>("origin").unwrap_or_else(|_| "ASSIGNED".into()),
        "targetLab": task.try_get::<Option<String>,_>("targetLab").unwrap_or(None),
        "targetUnits": task.try_get::<Option<String>,_>("targetUnits").unwrap_or(None),
        "deadline": task.try_get::<chrono::DateTime<Utc>,_>("deadline").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "batchId": task.try_get::<Option<String>,_>("batchId").unwrap_or(None),
        "createdById": task.try_get::<String,_>("createdById").unwrap_or_default(),
        "createdAt": task.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": task.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "assignments": assignments,
    });
    Ok(Json(json!({"task": task_json})))
}

async fn start(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }
    // find assignment
    let assign = sqlx::query(
        "SELECT id,status::text FROM \"TaskAssignment\" WHERE \"taskId\"=$1 AND \"studentId\"=$2",
    )
    .bind(&id)
    .bind(&auth.0.sub)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let aid: String = assign.try_get("id")?;
    // conditional update prevents concurrent starts (only ASSIGNED/RETURNED may start)
    let res = sqlx::query(
        "UPDATE \"TaskAssignment\" SET status='IN_PROGRESS',\"startedAt\"=COALESCE(\"startedAt\",NOW()),\"updatedAt\"=NOW() WHERE id=$1 AND status IN ('ASSIGNED','RETURNED')",
    )
    .bind(&aid)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "Task cannot be started in its current state.".into(),
        ));
    }
    let updated = sqlx::query("SELECT id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"TaskAssignment\" WHERE id=$1")
        .bind(&aid).fetch_one(&state.db).await?;
    Ok(Json(json!({"assignment": assignment_json(&updated)})))
}

fn assignment_json(row: &sqlx::postgres::PgRow) -> serde_json::Value {
    json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "taskId": row.try_get::<String,_>("taskId").unwrap_or_default(),
        "studentId": row.try_get::<String,_>("studentId").unwrap_or_default(),
        "status": row.try_get::<String,_>("status").unwrap_or_default(),
        "startedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("startedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "acceptedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("acceptedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    })
}

async fn submit(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    mut multipart: Multipart,
) -> Result<axum::response::Response> {
    if auth.0.role != "STUDENT" {
        return Err(AppError::Forbidden);
    }
    // Reject an unsubmittable assignment before writing any attachment to disk.
    let assign = sqlx::query("SELECT id,status::text AS assignment_status FROM \"TaskAssignment\" WHERE \"taskId\"=$1 AND \"studentId\"=$2")
        .bind(&id)
        .bind(&auth.0.sub)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let assignment_status: String = assign.try_get("assignment_status")?;
    if !["IN_PROGRESS", "RETURNED"].contains(&assignment_status.as_str()) {
        return Err(AppError::Conflict(
            "Task is not ready for submission.".into(),
        ));
    }
    let aid: String = assign.try_get("id")?;
    let mut summary: Option<String> = None;
    let mut uploads: Vec<(Vec<u8>, &'static str)> = Vec::new();
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "summary" {
            summary = field.text().await.ok();
        } else if name == "attachments" {
            ensure_task_attachment_capacity(&uploads)?;
            let bytes = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                .await
                .map_err(|e| AppError::BadRequest(e.into()))?;
            let (mime, ext) = sniff_mime(&bytes).ok_or_else(|| {
                AppError::BadRequest(
                    "Unsupported file type. Attach a JPEG, PNG, WebP, or PDF file.".into(),
                )
            })?;
            if !["image/jpeg", "image/png", "image/webp", "application/pdf"].contains(&mime) {
                return Err(AppError::BadRequest(format!(
                    "Unsupported file type ({}).",
                    mime
                )));
            }
            let bytes = strip_image_metadata_for_upload(bytes, mime)?;
            uploads.push((bytes, ext));
        }
    }
    let summary = summary.unwrap_or_default().trim().to_string();
    if summary.is_empty() {
        return Err(AppError::BadRequest(
            "Completion summary is required.".into(),
        ));
    }
    let keys = uploads
        .iter()
        .map(|(_, ext)| format!("tasks/{}{}", Uuid::new_v4(), ext))
        .collect::<Vec<_>>();
    for ((bytes, _), key) in uploads.iter().zip(&keys) {
        if let Err(error) = crate::storage::save_bytes(key, bytes).await {
            for saved in &keys {
                let _ = tokio::fs::remove_file(crate::storage::storage_root().join(saved)).await;
            }
            return Err(AppError::Internal(error.to_string()));
        }
    }
    let keys_val = serde_json::json!(&keys);
    let sid = Uuid::new_v4().to_string();
    let mut tx = match state.db.begin().await {
        Ok(tx) => tx,
        Err(error) => {
            for key in &keys {
                let _ = tokio::fs::remove_file(crate::storage::storage_root().join(key)).await;
            }
            return Err(error.into());
        }
    };
    let submit_result: Result<()> = async {
        let upd = sqlx::query(
            "UPDATE \"TaskAssignment\" SET status='SUBMITTED',\"updatedAt\"=NOW() WHERE id=$1 AND status IN ('IN_PROGRESS','RETURNED')",
        )
        .bind(&aid)
        .execute(&mut *tx)
        .await?;
        if upd.rows_affected() == 0 {
            return Err(AppError::Conflict(
                "Task is not ready for submission.".into(),
            ));
        }
        let v: i32 = sqlx::query(
            "SELECT COALESCE(MAX(version),0) as v FROM \"TaskSubmission\" WHERE \"assignmentId\"=$1",
        )
        .bind(&aid)
        .fetch_one(&mut *tx)
        .await?
        .try_get("v")?;
        let new_v = v + 1;
        sqlx::query("INSERT INTO \"TaskSubmission\" (id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\") VALUES ($1,$2,$3,$4,$5,NOW())")
            .bind(&sid).bind(&aid).bind(new_v).bind(&summary).bind(&keys_val).execute(&mut *tx).await?;
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(&auth.0.sub),
            "TASK_SUBMITTED",
            "TaskAssignment",
            &aid,
            json!({"submissionId": sid, "version": new_v}),
        )
        .await
        .ok();
        Ok(())
    }
    .await;
    if let Err(error) = submit_result {
        let _ = tx.rollback().await;
        for key in &keys {
            let _ = tokio::fs::remove_file(crate::storage::storage_root().join(key)).await;
        }
        return Err(error);
    }
    if let Err(error) = tx.commit().await {
        for key in &keys {
            let _ = tokio::fs::remove_file(crate::storage::storage_root().join(key)).await;
        }
        return Err(error.into());
    }
    let submission = sqlx::query("SELECT id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\"::timestamptz FROM \"TaskSubmission\" WHERE id=$1").bind(&sid).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(json!({"submission": {
        "id": submission.try_get::<String,_>("id")?,
        "assignmentId": submission.try_get::<String,_>("assignmentId")?,
        "version": submission.try_get::<i32,_>("version")?,
        "summary": submission.try_get::<String,_>("summary")?,
        "attachmentKeys": submission.try_get::<serde_json::Value,_>("attachmentKeys")?,
        "submittedAt": submission.try_get::<chrono::DateTime<Utc>,_>("submittedAt")?.to_rfc3339(),
    }}))).into_response())
}

async fn review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    #[derive(Deserialize)]
    struct B {
        #[serde(rename = "assignmentId")]
        assignment_id: Option<String>,
        status: String,
        #[serde(rename = "studentRemark", alias = "studentVisibleRemark")]
        student_visible_remark: Option<String>,
        #[serde(rename = "internalNote")]
        internal_note: Option<String>,
    }
    let b: B =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid review.".into()))?;
    if b.status != "ACCEPTED" && b.status != "RETURNED" {
        return Err(AppError::BadRequest("Invalid status.".into()));
    }
    if b.status == "RETURNED"
        && b.student_visible_remark
            .as_ref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        return Err(AppError::BadRequest("Return remarks are mandatory.".into()));
    }
    if b.student_visible_remark
        .as_deref()
        .is_some_and(|remark| remark.chars().count() > 4000)
        || b.internal_note
            .as_deref()
            .is_some_and(|note| note.chars().count() > 4000)
    {
        return Err(AppError::BadRequest("Invalid review.".into()));
    }
    // verify task ownership for admin
    let task = sqlx::query("SELECT \"createdById\",origin,\"batchId\" FROM \"Task\" WHERE id=$1")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let created_by: String = task.try_get("createdById")?;
    if auth.0.role == "ADMIN" && created_by != auth.0.sub {
        let batch_id: Option<String> = task.try_get("batchId").unwrap_or(None);
        let origin: String = task.try_get("origin").unwrap_or_default();
        let can_access = if origin == "UNASSIGNED" {
            sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM \"Batch\" WHERE id=$1 AND \"coordinatorId\"=$2)",
            )
            .bind(batch_id)
            .bind(&auth.0.sub)
            .fetch_one(&state.db)
            .await?
        } else {
            false
        };
        if !can_access {
            return Err(AppError::Forbidden);
        }
    }
    let assignment_id = b
        .assignment_id
        .ok_or_else(|| AppError::BadRequest("Assignment ID is required.".into()))?;
    let assignment = sqlx::query("SELECT id,\"studentId\",status::text AS assignment_status FROM \"TaskAssignment\" WHERE id=$1 AND \"taskId\"=$2")
        .bind(&assignment_id)
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let assignment_status: String = assignment.try_get("assignment_status")?;
    if assignment_status != "SUBMITTED" {
        return Err(AppError::Conflict(
            "Only submitted assignments can be reviewed.".into(),
        ));
    }
    let aid: String = assignment.try_get("id")?;
    let student_id: String = assignment.try_get("studentId")?;
    let new_status = if b.status == "ACCEPTED" {
        "ACCEPTED"
    } else {
        "RETURNED"
    };
    let mut tx = state.db.begin().await?;
    let updated_rows = sqlx::query("UPDATE \"TaskAssignment\" SET status=$1::\"TaskAssignmentStatus\",\"acceptedAt\"=CASE WHEN $1::text='ACCEPTED' THEN COALESCE(\"acceptedAt\", NOW()) ELSE \"acceptedAt\" END,\"updatedAt\"=NOW() WHERE id=$2 AND status='SUBMITTED'")
        .bind(new_status)
        .bind(&aid)
        .execute(&mut *tx)
        .await?;
    if updated_rows.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "Only submitted assignments can be reviewed.".into(),
        ));
    }
    if let Some(r) = &b.student_visible_remark {
        if !r.trim().is_empty() {
            sqlx::query("INSERT INTO \"TaskRemark\" (id,\"assignmentId\",\"authorId\",visibility,body,\"createdAt\") VALUES ($1,$2,$3,'STUDENT_VISIBLE',$4,NOW())")
                .bind(Uuid::new_v4().to_string())
                .bind(&aid)
                .bind(&auth.0.sub)
                .bind(r.trim())
                .execute(&mut *tx)
                .await?;
        }
    }
    if let Some(n) = &b.internal_note {
        if !n.trim().is_empty() {
            sqlx::query("INSERT INTO \"TaskRemark\" (id,\"assignmentId\",\"authorId\",visibility,body,\"createdAt\") VALUES ($1,$2,$3,'INTERNAL_STAFF_ONLY',$4,NOW())")
                .bind(Uuid::new_v4().to_string())
                .bind(&aid)
                .bind(&auth.0.sub)
                .bind(n.trim())
                .execute(&mut *tx)
                .await?;
        }
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "TASK_REVIEW",
        "TaskAssignment",
        &aid,
        json!({"status": new_status}),
    )
    .await
    .ok();
    let student_body = b
        .student_visible_remark
        .as_deref()
        .unwrap_or("Your task review was updated.");
    let notification_title = if new_status == "ACCEPTED" {
        "Task accepted"
    } else {
        "Task returned for revision"
    };
    sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'TASK_REVIEW',$3,$4,$5,false,NOW())")
        .bind(Uuid::new_v4().to_string()).bind(&student_id).bind(notification_title).bind(student_body).bind(format!("/tasks/{id}")).execute(&mut *tx).await?;
    tx.commit().await?;
    let updated = sqlx::query("SELECT id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"TaskAssignment\" WHERE id=$1").bind(&aid).fetch_one(&state.db).await?;
    Ok(Json(json!({"assignment": assignment_json(&updated)})))
}

#[cfg(test)]
mod tests {
    use super::{
        ensure_task_attachment_capacity, strip_image_metadata_for_upload, MAX_TASK_ATTACHMENTS,
    };
    use crate::error::AppError;
    use crate::storage::sniff_mime;

    #[test]
    fn task_upload_strips_jpeg_app1_metadata_and_preserves_pdf_bytes() {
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

    #[test]
    fn task_submission_allows_five_attachments_and_rejects_the_sixth() {
        let mut uploads = Vec::new();
        for _ in 0..MAX_TASK_ATTACHMENTS {
            ensure_task_attachment_capacity(&uploads).unwrap();
            uploads.push((Vec::new(), ".jpg"));
        }
        assert_eq!(uploads.len(), MAX_TASK_ATTACHMENTS);
        assert!(matches!(
            ensure_task_attachment_capacity(&uploads),
            Err(AppError::BadRequest(message))
                if message == "Maximum of 5 attachments allowed per submission."
        ));
    }
}
