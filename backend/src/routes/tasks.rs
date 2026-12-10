use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::{read_field_capped, AllowedMedia, EvidenceStorage, MAX_UPLOAD_BYTES};
use crate::tasks::{self, PreparedAttachment, TasksQuery, MAX_TASK_ATTACHMENTS};
use axum::extract::{DefaultBodyLimit, Multipart, Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize)]
struct TaskTemplateInput {
    title: String,
    category: String,
    instructions: String,
}

const TASK_UPLOAD_BODY_LIMIT_BYTES: usize = 27 * 1024 * 1024;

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
        .route(
            "/api/tasks/self",
            post(create_self).layer(DefaultBodyLimit::max(TASK_UPLOAD_BODY_LIMIT_BYTES)),
        )
        .route("/api/tasks/:id", get(get_one))
        .route("/api/tasks/:id/confirm", post(confirm_self_task))
        .route("/api/tasks/:id/start", post(start))
        .route(
            "/api/tasks/:id/submit",
            post(submit).layer(DefaultBodyLimit::max(TASK_UPLOAD_BODY_LIMIT_BYTES)),
        )
        .route("/api/tasks/:id/review", post(review))
}

async fn options_get(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let policy = crate::policy::SystemPolicy::load(&state.db).await?;
    Ok(Json(json!({
        "taskCategories": policy.task_categories,
        "taskTemplates": policy.task_templates,
        "allowStudentSelfTasks": policy.allow_student_self_tasks,
        "autoAcceptSelfTasks": policy.auto_accept_self_tasks,
        "requireSelfTaskEvidence": policy.require_self_task_evidence,
        "requireActiveShiftForUnassigned": policy.require_active_shift_for_unassigned,
        "allowOpenLabInspections": policy.allow_open_lab_inspections,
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

    let updated =
        crate::policy::SystemPolicy::update_task_meta(&state.db, categories.as_ref(), templates.as_ref())
            .await?;
    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "TASK_OPTIONS_UPDATED",
        "SystemConfig",
        "singleton",
        json!({"taskCategories": categories, "taskTemplates": templates}),
    )
    .await?;
    Ok(Json(json!({
        "taskCategories": updated.task_categories,
        "taskTemplates": updated.task_templates,
    })))
}

#[derive(Serialize)]
struct BatchmatesResponse {
    batchmates: Vec<tasks::BatchmateRecord>,
}

async fn batchmates(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<BatchmatesResponse>> {
    let batchmates =
        tasks::batchmates(&state.db, &auth.scope()?, auth.0.batch_id.as_deref()).await?;
    Ok(Json(BatchmatesResponse { batchmates }))
}

async fn create_self(
    State(state): State<AppState>,
    auth: AuthUser,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<TaskResponse<tasks::TaskListItem>>)> {
    let scope = auth.scope()?;
    scope.require_student()?;
    let mut title = None;
    let mut category = None;
    let mut summary = None;
    let mut target_lab = None;
    let mut target_units = None;
    let mut teammate_ids = Vec::new();
    let mut uploads = Vec::new();
    let mut too_many_attachments = false;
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
                if uploads.len() == MAX_TASK_ATTACHMENTS {
                    too_many_attachments = true;
                    // Drain the rest of the body before rejecting so the client
                    // receives the 400 instead of a broken pipe.
                    let _ = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                        .await
                        .map_err(|e| AppError::BadRequest(e.to_string()))?;
                    continue;
                }
                let prepared = EvidenceStorage::prepare_multipart_upload(
                    &mut field,
                    AllowedMedia::ImageOrPdf,
                    "Unsupported file type. Attach a JPEG, PNG, WebP, or PDF file.",
                )
                .await?;
                uploads.push(prepared);
            }
            _ => {}
        }
    }

    tasks::validate_attachment_count(uploads.len() + usize::from(too_many_attachments))?;
    let task = tasks::create_self(
        &state.db,
        &state.storage,
        &scope,
        auth.0.batch_id.as_deref(),
        &auth.0.full_name,
        tasks::SelfTaskInput {
            title,
            category,
            summary,
            target_lab,
            target_units,
            teammate_ids,
        },
        uploads,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(TaskResponse { task })))
}

async fn confirm_self_task(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<SelfTaskConfirmInput>,
) -> Result<Json<tasks::SelfTaskConfirmation>> {
    Ok(Json(
        tasks::confirm_self_task(&state.db, &auth.scope()?, &id, &body.action).await?,
    ))
}

#[derive(Serialize)]
struct TaskResponse<T> {
    task: T,
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(query): Query<TasksQuery>,
) -> Result<Json<tasks::TaskListPage>> {
    Ok(Json(tasks::list(&state.db, &auth.scope()?, query).await?))
}

async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<(StatusCode, Json<TaskResponse<tasks::TaskRecord>>)> {
    let task = tasks::create(&state.db, &auth.scope()?, body).await?;
    Ok((StatusCode::CREATED, Json(TaskResponse { task })))
}

async fn get_one(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<TaskResponse<tasks::TaskDetailRecord>>> {
    let task = tasks::get_one(&state.db, &auth.scope()?, &id).await?;
    Ok(Json(TaskResponse { task }))
}

#[derive(Serialize)]
struct AssignmentResponse {
    assignment: tasks::TaskAssignmentRecord,
}

async fn start(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<AssignmentResponse>> {
    let assignment = tasks::start(&state.db, &auth.scope()?, &id).await?;
    Ok(Json(AssignmentResponse { assignment }))
}

#[derive(Serialize)]
struct SubmissionResponse {
    submission: tasks::TaskSubmissionRecord,
}

async fn submit(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<SubmissionResponse>)> {
    let scope = auth.scope()?;
    // Preserve authorization and state errors before reading the multipart body.
    tasks::submittable_assignment(&state.db, &scope, &id).await?;
    let mut summary: Option<String> = None;
    let mut uploads: Vec<PreparedAttachment> = Vec::new();
    let mut too_many_attachments = false;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::BadRequest(e.to_string()))?
    {
        let name = field.name().unwrap_or("").to_string();
        if name == "summary" {
            summary = field.text().await.ok();
        } else if name == "attachments" {
            if uploads.len() == MAX_TASK_ATTACHMENTS {
                too_many_attachments = true;
                let _ = read_field_capped(&mut field, MAX_UPLOAD_BYTES)
                    .await
                    .map_err(|e| AppError::BadRequest(e.to_string()))?;
                continue;
            }
            let prepared = EvidenceStorage::prepare_multipart_upload(
                &mut field,
                AllowedMedia::ImageOrPdf,
                "Unsupported file type. Attach a JPEG, PNG, WebP, or PDF file.",
            )
            .await?;
            uploads.push(prepared);
        }
    }
    tasks::validate_attachment_count(uploads.len() + usize::from(too_many_attachments))?;
    let submission =
        tasks::submit(&state.db, &state.storage, &scope, &id, summary, uploads).await?;
    Ok((StatusCode::CREATED, Json(SubmissionResponse { submission })))
}

async fn review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<AssignmentResponse>> {
    let assignment = tasks::review(&state.db, &auth.scope()?, &id, body).await?;
    Ok(Json(AssignmentResponse { assignment }))
}

#[cfg(test)]
mod tests {
    use super::{MAX_TASK_ATTACHMENTS, TASK_UPLOAD_BODY_LIMIT_BYTES};
    use crate::storage::MAX_UPLOAD_BYTES;

    #[test]
    fn task_upload_body_limit_covers_five_max_attachments() {
        let max_combined_files = MAX_TASK_ATTACHMENTS * MAX_UPLOAD_BYTES;
        assert!(TASK_UPLOAD_BODY_LIMIT_BYTES > max_combined_files);
        assert_eq!(TASK_UPLOAD_BODY_LIMIT_BYTES, 27 * 1024 * 1024);
    }
}
