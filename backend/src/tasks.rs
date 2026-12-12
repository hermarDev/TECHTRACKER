use crate::duty::{self, ACTIVE_DUTY_TODAY_SQL};
use crate::error::{AppError, Result};
use crate::notifications::{insert_notification_tx, insert_notifications_tx};
use crate::policy::SystemPolicy;
use crate::scope::{ActorScope, Role};
use crate::storage::{EvidenceStorage, PreparedUpload, UploadGuard};
use crate::validation::{like_pattern, normalize_pagination};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, PgPool, QueryBuilder, Row};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub const MAX_TASK_ATTACHMENTS: usize = 5;

const TASK_STATUSES: [&str; 5] = [
    "ASSIGNED",
    "IN_PROGRESS",
    "SUBMITTED",
    "RETURNED",
    "ACCEPTED",
];

#[derive(Deserialize, Default)]
pub struct TasksQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    status: Option<String>,
    #[serde(rename = "activeOnly")]
    active_only: Option<bool>,
    origin: Option<String>,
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRecord {
    pub id: String,
    pub title: String,
    pub instructions: String,
    pub category: String,
    pub origin: String,
    pub target_lab: Option<String>,
    pub target_units: Option<String>,
    pub deadline: String,
    pub batch_id: Option<String>,
    pub created_by_id: String,
    pub created_at: String,
    pub updated_at: String,
}

impl TaskRecord {
    fn from_row(row: &PgRow) -> sqlx::Result<Self> {
        Ok(Self {
            id: row.try_get("id")?,
            title: row.try_get("title")?,
            instructions: row.try_get("instructions")?,
            category: row.try_get("category")?,
            origin: row.try_get("origin")?,
            target_lab: row.try_get("targetLab")?,
            target_units: row.try_get("targetUnits")?,
            deadline: row.try_get::<DateTime<Utc>, _>("deadline")?.to_rfc3339(),
            batch_id: row.try_get("batchId")?,
            created_by_id: row.try_get("createdById")?,
            created_at: row.try_get::<DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            updated_at: row.try_get::<DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskAssignmentRecord {
    pub id: String,
    pub task_id: String,
    pub student_id: String,
    pub status: String,
    pub started_at: Option<String>,
    pub accepted_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl TaskAssignmentRecord {
    fn from_row(row: &PgRow) -> sqlx::Result<Self> {
        Ok(Self {
            id: row.try_get("id")?,
            task_id: row.try_get("taskId")?,
            student_id: row.try_get("studentId")?,
            status: row.try_get("status")?,
            started_at: row
                .try_get::<Option<DateTime<Utc>>, _>("startedAt")?
                .map(|date| date.to_rfc3339()),
            accepted_at: row
                .try_get::<Option<DateTime<Utc>>, _>("acceptedAt")?
                .map(|date| date.to_rfc3339()),
            created_at: row.try_get::<DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            updated_at: row.try_get::<DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskStudentRecord {
    pub id: String,
    pub full_name: String,
    pub student_id_no: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskAssignmentWithStudentRecord {
    #[serde(flatten)]
    pub assignment: TaskAssignmentRecord,
    pub student: TaskStudentRecord,
}

impl TaskAssignmentWithStudentRecord {
    fn from_row(row: &PgRow) -> sqlx::Result<Self> {
        let assignment = TaskAssignmentRecord::from_row(row)?;
        let student = TaskStudentRecord {
            id: assignment.student_id.clone(),
            full_name: row.try_get("fullName")?,
            student_id_no: row.try_get("studentIdNo")?,
        };
        Ok(Self {
            assignment,
            student,
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSubmissionRecord {
    pub id: String,
    pub assignment_id: String,
    pub version: i32,
    pub summary: String,
    pub attachment_keys: Value,
    pub submitted_at: String,
}

impl TaskSubmissionRecord {
    fn from_row(row: &PgRow) -> sqlx::Result<Self> {
        Ok(Self {
            id: row.try_get("id")?,
            assignment_id: row.try_get("assignmentId")?,
            version: row.try_get("version")?,
            summary: row.try_get("summary")?,
            attachment_keys: row.try_get("attachmentKeys")?,
            submitted_at: row.try_get::<DateTime<Utc>, _>("submittedAt")?.to_rfc3339(),
        })
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRemarkAuthor {
    pub id: String,
    pub full_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRemarkRecord {
    pub id: String,
    pub assignment_id: String,
    pub author_id: String,
    pub author: TaskRemarkAuthor,
    pub visibility: String,
    pub body: String,
    pub created_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskAssignmentDetailRecord {
    #[serde(flatten)]
    pub assignment: TaskAssignmentWithStudentRecord,
    pub submissions: Vec<TaskSubmissionRecord>,
    pub remarks: Vec<TaskRemarkRecord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskDetailRecord {
    #[serde(flatten)]
    pub task: TaskRecord,
    pub assignments: Vec<TaskAssignmentDetailRecord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListItem {
    #[serde(flatten)]
    pub task: TaskRecord,
    pub assignments: Vec<TaskAssignmentWithStudentRecord>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListPage {
    pub items: Vec<TaskListItem>,
    pub total: i64,
    pub page: i64,
    pub page_size: i64,
}

pub async fn list(db: &PgPool, scope: &ActorScope<'_>, q: TasksQuery) -> Result<TaskListPage> {
    let (page, page_size, skip) = normalize_pagination(q.page, q.page_size)?;
    let search = q.search.as_deref().unwrap_or_default().trim().to_string();
    // Status lives on the assignment, not the task; ignore unknown values instead of failing the query.
    let status = match q.status.as_deref() {
        Some(s) if TASK_STATUSES.contains(&s) => s.to_string(),
        _ => String::new(),
    };
    let active_only = q.status.is_none() && q.active_only == Some(true);
    let overdue = q.status.as_deref() == Some("OVERDUE");
    let origin = match q.origin.as_deref() {
        Some("ASSIGNED") => Some("ASSIGNED"),
        Some("UNASSIGNED") => Some("UNASSIGNED"),
        Some(_) => return Err(AppError::BadRequest("Invalid task origin.".into())),
        None => None,
    };

    let mut count_query = QueryBuilder::new("SELECT COUNT(*) as c FROM \"Task\" t WHERE TRUE");
    let mut data_query = QueryBuilder::new(
        "SELECT t.task_id AS id,t.title,t.instructions,t.category,t.origin,t.\"targetLab\",t.\"targetUnits\",t.deadline::timestamptz,t.\"batchId\",t.\"createdById\",t.\"createdAt\"::timestamptz,t.\"updatedAt\"::timestamptz FROM \"Task\" t WHERE TRUE",
    );
    if !status.is_empty() || active_only || overdue {
        for query in [&mut count_query, &mut data_query] {
            query.push(
                " AND EXISTS (SELECT 1 FROM \"TaskAssignment\" ta WHERE ta.\"taskId\"=t.task_id",
            );
            if scope.role == Role::Student {
                query
                    .push(" AND ta.\"studentId\"=")
                    .push_bind(scope.user_id);
            }
            if overdue {
                // Overdue is a derived queue: past deadline with an assignment
                // still awaiting work/review. Student scope must apply to the
                // same assignment row, not merely any assignment on the task.
                query.push(" AND ta.status::text IN ('ASSIGNED', 'IN_PROGRESS', 'RETURNED')");
            } else if !status.is_empty() {
                query.push(" AND ta.status::text=").push_bind(&status);
            } else if active_only {
                query.push(" AND ta.status::text IN ('ASSIGNED', 'IN_PROGRESS', 'RETURNED')");
            }
            query.push(")");
            if overdue {
                query.push(" AND t.deadline < NOW()");
            }
        }
    }
    scope.push_task_scope(&mut count_query, "t");
    scope.push_task_scope(&mut data_query, "t");
    if let Some(origin) = origin {
        count_query.push(" AND t.origin=").push_bind(origin);
        data_query.push(" AND t.origin=").push_bind(origin);
    }
    if !search.is_empty() {
        let pattern = like_pattern(&search);
        count_query
            .push(" AND t.title ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' ");
        data_query
            .push(" AND t.title ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' ");
    }

    let total: i64 = count_query.build().fetch_one(db).await?.try_get("c")?;

    let rows = data_query
        .push(" ORDER BY t.\"createdAt\" DESC LIMIT ")
        .push_bind(page_size)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(db)
        .await?;

    let task_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut assigns_by_task: HashMap<String, Vec<TaskAssignmentWithStudentRecord>> = HashMap::new();
    if !task_ids.is_empty() {
        let assigns = if scope.role == Role::Student {
            sqlx::query("SELECT ta.task_assignment_id AS id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.user_id WHERE ta.\"taskId\" = ANY($1) AND ta.\"studentId\"=$2")
                .bind(&task_ids).bind(scope.user_id).fetch_all(db).await?
        } else {
            sqlx::query("SELECT ta.task_assignment_id AS id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.user_id WHERE ta.\"taskId\" = ANY($1)")
                .bind(&task_ids).fetch_all(db).await?
        };
        for a in assigns {
            let tid: String = a.try_get("taskId")?;
            assigns_by_task
                .entry(tid)
                .or_default()
                .push(TaskAssignmentWithStudentRecord::from_row(&a)?);
        }
    }

    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let task_id: String = r.try_get("id")?;
        let assignments = assigns_by_task.remove(&task_id).unwrap_or_default();
        items.push(TaskListItem {
            task: TaskRecord::from_row(&r)?,
            assignments,
        });
    }

    Ok(TaskListPage {
        items,
        total,
        page,
        page_size,
    })
}

pub async fn create(db: &PgPool, scope: &ActorScope<'_>, body: Value) -> Result<TaskRecord> {
    scope.require_staff()?;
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
    let mut conn = db.acquire().await?;
    scope
        .ensure_task_assignees_in_scope(&mut conn, &input.student_ids)
        .await?;
    drop(conn);
    let valid_ids = &input.student_ids;

    let task_id = Uuid::new_v4().to_string();
    let category = input
        .category
        .map(|value| value.trim().to_string())
        .unwrap_or_else(|| "General Technical".to_string());
    let target_lab = input.target_lab.as_deref().map(str::trim);
    let target_units = input.target_units.as_deref().map(str::trim);
    // transaction: create task, assignments, notifications
    let mut tx = db.begin().await?;
    sqlx::query("INSERT INTO \"Task\" (task_id,title,instructions,category,\"targetLab\",\"targetUnits\",deadline,\"createdById\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW())")
        .bind(&task_id).bind(input.title.trim()).bind(input.instructions.trim()).bind(&category)
        .bind(target_lab).bind(target_units).bind(deadline.with_timezone(&Utc))
        .bind(scope.user_id).execute(&mut *tx).await?;
    const BULK_WRITE_CHUNK_SIZE: usize = 500;
    let notification_link = format!("/tasks/{task_id}");
    for chunk in valid_ids.chunks(BULK_WRITE_CHUNK_SIZE) {
        let assignment_ids: Vec<String> = (0..chunk.len())
            .map(|_| Uuid::new_v4().to_string())
            .collect();
        sqlx::query(
            "INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",status,\"createdAt\",\"updatedAt\") \
             SELECT assignment_id,$2,student_id,'ASSIGNED',NOW(),NOW() \
             FROM UNNEST($1::text[],$3::text[]) AS a(assignment_id,student_id)",
        )
        .bind(&assignment_ids)
        .bind(&task_id)
        .bind(chunk)
        .execute(&mut *tx)
        .await?;
        insert_notifications_tx(
            &mut tx,
            chunk,
            "ASSIGNMENT",
            "New task assigned",
            input.title.trim(),
            &notification_link,
        )
        .await?;
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "TASK_ASSIGNED",
        "Task",
        &task_id,
        json!({"assignmentCount": valid_ids.len()}),
    )
    .await?;
    tx.commit().await?;

    let task_row = sqlx::query("SELECT task_id AS id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE task_id=$1")
        .bind(&task_id).fetch_one(db).await?;
    Ok(TaskRecord::from_row(&task_row)?)
}

pub async fn get_one(db: &PgPool, scope: &ActorScope<'_>, id: &str) -> Result<TaskDetailRecord> {
    let task = sqlx::query("SELECT task_id AS id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE task_id=$1")
        .bind(id).fetch_optional(db).await?.ok_or(AppError::NotFound)?;
    let created_by: String = task.try_get("createdById")?;
    if scope.role == Role::Admin {
        let origin: String = task.try_get("origin")?;
        let batch_id: Option<String> = task.try_get("batchId")?;
        let mut conn = db.acquire().await?;
        if !scope
            .can_manage_task_conn(&mut conn, &created_by, &origin, batch_id.as_deref())
            .await?
        {
            return Err(AppError::NotFound);
        }
    }
    // assignments with student, submissions, remarks
    let mut query = sqlx::QueryBuilder::new("SELECT ta.task_assignment_id AS id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz, u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON ta.\"studentId\"=u.user_id WHERE ta.\"taskId\"=");
    query.push_bind(id);
    if scope.role == Role::Student {
        query
            .push(" AND ta.\"studentId\"=")
            .push_bind(scope.user_id);
    }
    let assigns = query.build().fetch_all(db).await?;
    if assigns.is_empty() {
        return Err(AppError::NotFound);
    }

    let assignment_ids: Vec<String> = assigns
        .iter()
        .map(|a| a.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut remarks_by_assign: HashMap<String, Vec<TaskRemarkRecord>> = HashMap::new();
    let mut subs_by_assign: HashMap<String, Vec<TaskSubmissionRecord>> = HashMap::new();
    let mut query = sqlx::QueryBuilder::new("SELECT tr.task_remark_id AS id,tr.\"assignmentId\",tr.\"authorId\",tr.visibility::text,tr.body,tr.\"createdAt\"::timestamptz,u.\"fullName\" AS \"authorFullName\" FROM \"TaskRemark\" tr LEFT JOIN \"User\" u ON u.user_id=tr.\"authorId\" WHERE tr.\"assignmentId\" = ANY(");
    query.push_bind(&assignment_ids).push(")");
    if scope.role == Role::Student {
        query.push(" AND tr.visibility::text='STUDENT_VISIBLE'");
    }
    query.push(" ORDER BY tr.\"createdAt\"::timestamptz ASC");
    for rm in query.build().fetch_all(db).await? {
        let aid: String = rm.try_get("assignmentId")?;
        let author_id: String = rm.try_get("authorId")?;
        remarks_by_assign
            .entry(aid.clone())
            .or_default()
            .push(TaskRemarkRecord {
                id: rm.try_get("id")?,
                assignment_id: aid,
                author_id: author_id.clone(),
                author: TaskRemarkAuthor {
                    id: author_id,
                    full_name: rm
                        .try_get::<Option<String>, _>("authorFullName")?
                        .unwrap_or_else(|| "Technical Staff".to_string()),
                },
                visibility: rm.try_get("visibility")?,
                body: rm.try_get("body")?,
                created_at: rm.try_get::<DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            });
    }
    for s in sqlx::query("SELECT task_submission_id AS id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\"::timestamptz FROM \"TaskSubmission\" WHERE \"assignmentId\" = ANY($1) ORDER BY version DESC")
        .bind(&assignment_ids).fetch_all(db).await?
    {
        let aid: String = s.try_get("assignmentId")?;
        subs_by_assign
            .entry(aid)
            .or_default()
            .push(TaskSubmissionRecord::from_row(&s)?);
    }

    let mut assignments = Vec::with_capacity(assigns.len());
    for a in assigns {
        let aid: String = a.try_get("id")?;
        assignments.push(TaskAssignmentDetailRecord {
            assignment: TaskAssignmentWithStudentRecord::from_row(&a)?,
            submissions: subs_by_assign.remove(&aid).unwrap_or_default(),
            remarks: remarks_by_assign.remove(&aid).unwrap_or_default(),
        });
    }

    Ok(TaskDetailRecord {
        task: TaskRecord::from_row(&task)?,
        assignments,
    })
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BatchmateRecord {
    pub id: String,
    pub full_name: String,
    pub student_id_no: Option<String>,
    pub on_duty: bool,
}

pub async fn batchmates(
    db: &PgPool,
    scope: &ActorScope<'_>,
    batch_id: Option<&str>,
) -> Result<Vec<BatchmateRecord>> {
    scope.require_student()?;
    let Some(batch_id) = batch_id else {
        return Ok(Vec::new());
    };
    let sql = format!(
        r#"SELECT u.user_id AS id,u."fullName" AS full_name,u."studentIdNo" AS student_id_no,
                  EXISTS (SELECT 1 FROM "AttendanceLog" a WHERE a."studentId"=u.user_id AND {ACTIVE_DUTY_TODAY_SQL}) AS on_duty
           FROM "User" u WHERE u.role::text='STUDENT' AND u.status::text='ACTIVE' AND u."batchId"=$1 AND u.user_id<>$2
           ORDER BY u."fullName" ASC"#
    );
    Ok(sqlx::query_as(&sql)
        .bind(batch_id)
        .bind(scope.user_id)
        .fetch_all(db)
        .await?)
}

pub struct SelfTaskInput {
    pub title: Option<String>,
    pub category: Option<String>,
    pub summary: Option<String>,
    pub target_lab: Option<String>,
    pub target_units: Option<String>,
    pub teammate_ids: Vec<String>,
}

async fn save_task_evidence(
    storage: &EvidenceStorage,
    uploads: Vec<PreparedUpload>,
) -> Result<(Vec<String>, UploadGuard)> {
    let items = uploads
        .into_iter()
        .map(|upload| {
            (
                format!("tasks/{}{}", Uuid::new_v4(), upload.ext),
                upload.bytes,
            )
        })
        .collect::<Vec<_>>();
    let keys = items.iter().map(|(key, _)| key.clone()).collect::<Vec<_>>();
    let guard = storage.save_batch(&items).await?;
    Ok((keys, guard))
}

pub async fn create_self(
    db: &PgPool,
    storage: &EvidenceStorage,
    scope: &ActorScope<'_>,
    batch_id: Option<&str>,
    full_name: &str,
    input: SelfTaskInput,
    uploads: Vec<PreparedUpload>,
) -> Result<TaskListItem> {
    scope.require_student()?;
    validate_attachment_count(uploads.len())?;
    let SelfTaskInput {
        title,
        category,
        summary,
        target_lab,
        target_units,
        teammate_ids,
    } = input;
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
    let mut unique_ids = HashSet::new();
    let teammate_ids = teammate_ids
        .into_iter()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty() && id != scope.user_id)
        .filter(|id| unique_ids.insert(id.clone()))
        .collect::<Vec<_>>();
    if teammate_ids.iter().any(|id| id.chars().count() > 160) {
        return Err(AppError::BadRequest("Invalid teammate IDs.".into()));
    }

    let config = SystemPolicy::load(db).await?;
    if !config.allow_student_self_tasks {
        return Err(AppError::Forbidden);
    }
    let batch_id = batch_id
        .ok_or_else(|| AppError::BadRequest("Student is not assigned to a batch.".into()))?;
    if config.require_active_shift_for_unassigned
        && !duty::is_student_on_duty_today(db, scope.user_id).await?
    {
        return Err(AppError::ForbiddenMessage(
            "You must be timed in on an active shift to log an unassigned task.".into(),
        ));
    }
    if config.require_self_task_evidence && uploads.is_empty() {
        return Err(AppError::BadRequest(
            "At least one Evidence item is required for this task.".into(),
        ));
    }

    if !teammate_ids.is_empty() {
        let sql = format!(
            r#"SELECT EXISTS (SELECT 1 FROM "AttendanceLog" a WHERE a."studentId"=u.user_id AND {ACTIVE_DUTY_TODAY_SQL})
               FROM "User" u WHERE u.user_id=ANY($1) AND u.role::text='STUDENT' AND u.status::text='ACTIVE' AND u."batchId"=$2"#
        );
        let teammate_duty: Vec<bool> = sqlx::query_scalar(&sql)
            .bind(&teammate_ids)
            .bind(batch_id)
            .fetch_all(db)
            .await?;
        if teammate_duty.len() != teammate_ids.len() {
            return Err(AppError::BadRequest(
                "All teammates must be active students in your batch.".into(),
            ));
        }
        if config.require_active_shift_for_unassigned && teammate_duty.contains(&false) {
            return Err(AppError::ForbiddenMessage(
                "Every tagged teammate must be timed in on an active shift to log this task."
                    .into(),
            ));
        }
    }
    let technical_staff_id: Option<String> =
        sqlx::query_scalar::<_, Option<String>>(
            "SELECT technical_staff_id FROM \"Batch\" WHERE batch_id=$1",
        )
        .bind(batch_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::BadRequest(
            "Student is not assigned to an active batch.".into(),
        ))?;

    let mut tx = db.begin().await?;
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
    let (attachment_keys, upload) = save_task_evidence(storage, uploads).await?;

    let create_result: Result<()> = async {
        sqlx::query("INSERT INTO \"Task\" (task_id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline,\"batchId\",\"createdById\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4,'UNASSIGNED',$5,$6,NOW(),$7,$8,NOW(),NOW())")
            .bind(&task_id).bind(&title).bind(&summary).bind(&category)
            .bind(target_lab.as_deref()).bind(target_units.as_deref()).bind(batch_id).bind(scope.user_id)
            .execute(&mut *tx).await?;
        let logger_status = if config.auto_accept_self_tasks { "ACCEPTED" } else { "SUBMITTED" };
        sqlx::query("INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",status,\"startedAt\",\"acceptedAt\",\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,$4::\"TaskAssignmentStatus\",NOW(),CASE WHEN $4='ACCEPTED' THEN NOW() ELSE NULL END,NOW(),NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(scope.user_id).bind(logger_status)
            .execute(&mut *tx).await?;
        sqlx::query("INSERT INTO \"TaskSubmission\" (task_submission_id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\") SELECT $1,task_assignment_id AS id,1,$2,$3,NOW() FROM \"TaskAssignment\" WHERE \"taskId\"=$4 AND \"studentId\"=$5")
            .bind(Uuid::new_v4().to_string()).bind(&summary).bind(json!(attachment_keys)).bind(&task_id).bind(scope.user_id)
            .execute(&mut *tx).await?;
        for teammate_id in &teammate_ids {
            sqlx::query("INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",status,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,'ASSIGNED',NOW(),NOW())")
                .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(teammate_id)
                .execute(&mut *tx).await?;
            insert_notification_tx(
                &mut tx,
                teammate_id,
                "ASSIGNMENT",
                "Confirm task participation",
                &format!("{full_name} tagged you in '{title}'. Confirm or decline participation."),
                &format!("/tasks/{task_id}"),
            )
            .await?;
        }
        if let Some(technical_staff_id) = technical_staff_id.as_deref() {
            insert_notification_tx(
                &mut tx,
                technical_staff_id,
                "ASSIGNMENT",
                "Student logged an unassigned task",
                &format!("{full_name} logged '{title}'."),
                &format!("/admin/tasks/{task_id}"),
            )
            .await?;
        }
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(scope.user_id),
            "UNASSIGNED_TASK_LOGGED",
            "Task",
            &task_id,
            json!({"origin": "UNASSIGNED", "teammateCount": teammate_ids.len(), "category": category, "targetLab": target_lab}),
        ).await?;
        Ok(())
    }.await;
    upload.finish_tx(tx, create_result).await?;

    let task = sqlx::query("SELECT task_id AS id,title,instructions,category,origin,\"targetLab\",\"targetUnits\",deadline::timestamptz,\"batchId\",\"createdById\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Task\" WHERE task_id=$1")
        .bind(&task_id).fetch_one(db).await?;
    let assignment_rows = sqlx::query("SELECT ta.task_assignment_id AS id,ta.\"taskId\",ta.\"studentId\",ta.status::text,ta.\"startedAt\"::timestamptz,ta.\"acceptedAt\"::timestamptz,ta.\"createdAt\"::timestamptz,ta.\"updatedAt\"::timestamptz,u.\"fullName\",u.\"studentIdNo\" FROM \"TaskAssignment\" ta JOIN \"User\" u ON u.user_id=ta.\"studentId\" WHERE ta.\"taskId\"=$1 ORDER BY ta.\"createdAt\" ASC")
        .bind(&task_id).fetch_all(db).await?;
    let assignments = assignment_rows
        .iter()
        .map(TaskAssignmentWithStudentRecord::from_row)
        .collect::<sqlx::Result<Vec<_>>>()?;
    Ok(TaskListItem {
        task: TaskRecord::from_row(&task)?,
        assignments,
    })
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum SelfTaskConfirmation {
    Declined { declined: bool },
    Confirmed { assignment: TaskAssignmentRecord },
}

pub async fn confirm_self_task(
    db: &PgPool,
    scope: &ActorScope<'_>,
    id: &str,
    action: &str,
) -> Result<SelfTaskConfirmation> {
    scope.require_student()?;
    if !["CONFIRM", "DECLINE"].contains(&action) {
        return Err(AppError::BadRequest("Invalid confirmation action.".into()));
    }
    let origin: Option<String> = sqlx::query_scalar("SELECT origin FROM \"Task\" WHERE task_id=$1")
        .bind(id)
        .fetch_optional(db)
        .await?;
    if origin.as_deref() != Some("UNASSIGNED") {
        return Err(AppError::NotFound);
    }
    let assignment = sqlx::query(
        "SELECT task_assignment_id AS id,status::text FROM \"TaskAssignment\" WHERE \"taskId\"=$1 AND \"studentId\"=$2",
    )
    .bind(id)
    .bind(scope.user_id)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)?;
    let assignment_id: String = assignment.try_get("id")?;
    let status: String = assignment.try_get("status")?;
    if status != "ASSIGNED" {
        return Err(AppError::Conflict(
            "Task assignment is no longer awaiting confirmation.".into(),
        ));
    }

    let config = if action == "CONFIRM" {
        Some(SystemPolicy::load(db).await?)
    } else {
        None
    };
    if config
        .as_ref()
        .is_some_and(|config| config.require_active_shift_for_unassigned)
        && !duty::is_student_on_duty_today(db, scope.user_id).await?
    {
        return Err(AppError::ForbiddenMessage(
            "You must be timed in on an active shift to confirm this task.".into(),
        ));
    }

    let mut tx = db.begin().await?;
    if action == "DECLINE" {
        let deleted = sqlx::query(
            "DELETE FROM \"TaskAssignment\" WHERE task_assignment_id=$1 AND status='ASSIGNED'",
        )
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
            Some(scope.user_id),
            "UNASSIGNED_TASK_DECLINED",
            "TaskAssignment",
            &assignment_id,
            json!({"taskId": id}),
        )
        .await?;
        tx.commit().await?;
        return Ok(SelfTaskConfirmation::Declined { declined: true });
    }

    let config = config.expect("confirmation settings were loaded");
    // Non-auto-accepted teammates still owe a submission; keep them out of the
    // review queue until they submit work (SUBMITTED requires a TaskSubmission).
    let new_status = if config.auto_accept_self_tasks {
        "ACCEPTED"
    } else {
        "IN_PROGRESS"
    };
    let updated = sqlx::query("UPDATE \"TaskAssignment\" SET status=$1::\"TaskAssignmentStatus\",\"acceptedAt\"=CASE WHEN $1='ACCEPTED' THEN NOW() ELSE \"acceptedAt\" END,\"startedAt\"=COALESCE(\"startedAt\",NOW()),\"updatedAt\"=NOW() WHERE task_assignment_id=$2 AND status='ASSIGNED'")
        .bind(new_status).bind(&assignment_id).execute(&mut *tx).await?;
    if updated.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "Task assignment is no longer awaiting confirmation.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "UNASSIGNED_TASK_CONFIRMED",
        "TaskAssignment",
        &assignment_id,
        json!({"taskId": id, "status": new_status}),
    )
    .await?;
    tx.commit().await?;
    let assignment = sqlx::query("SELECT task_assignment_id AS id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"TaskAssignment\" WHERE task_assignment_id=$1")
        .bind(&assignment_id).fetch_one(db).await?;
    Ok(SelfTaskConfirmation::Confirmed {
        assignment: TaskAssignmentRecord::from_row(&assignment)?,
    })
}

pub async fn start(db: &PgPool, scope: &ActorScope<'_>, id: &str) -> Result<TaskAssignmentRecord> {
    scope.require_student()?;
    // find assignment
    let assign = sqlx::query(
        "SELECT ta.task_assignment_id AS id,ta.status::text,t.origin FROM \"TaskAssignment\" ta JOIN \"Task\" t ON t.task_id=ta.\"taskId\" WHERE ta.\"taskId\"=$1 AND ta.\"studentId\"=$2",
    )
    .bind(id)
    .bind(scope.user_id)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::NotFound)?;
    let aid: String = assign.try_get("id")?;
    let assignment_status: String = assign.try_get("status")?;
    let origin: String = assign.try_get("origin")?;
    if origin == "UNASSIGNED" {
        // Tagged teammates must confirm participation before starting; the
        // ASSIGNED row is only an invitation, not consent.
        if assignment_status == "ASSIGNED" {
            return Err(AppError::Conflict(
                "Confirm participation before starting this task.".into(),
            ));
        }
        let policy = crate::policy::SystemPolicy::load(db).await?;
        if policy.require_active_shift_for_unassigned
            && !crate::duty::is_student_on_duty_today(db, scope.user_id).await?
        {
            return Err(AppError::ForbiddenMessage(
                "You must be timed in on an active shift to start this task.".into(),
            ));
        }
    }
    // conditional update prevents concurrent starts (only ASSIGNED/RETURNED may start)
    let updated = sqlx::query(
        "UPDATE \"TaskAssignment\" SET status='IN_PROGRESS',\"startedAt\"=COALESCE(\"startedAt\",NOW()),\"updatedAt\"=NOW() WHERE task_assignment_id=$1 AND status IN ('ASSIGNED','RETURNED') RETURNING task_assignment_id AS id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz",
    )
    .bind(&aid)
    .fetch_optional(db)
    .await?
    .ok_or_else(|| AppError::Conflict("Task cannot be started in its current state.".into()))?;
    Ok(TaskAssignmentRecord::from_row(&updated)?)
}

pub async fn submittable_assignment(
    db: &PgPool,
    scope: &ActorScope<'_>,
    id: &str,
) -> Result<String> {
    scope.require_student()?;
    // Reject an unsubmittable assignment before writing any attachment to disk.
    let assign = sqlx::query("SELECT task_assignment_id AS id,status::text AS assignment_status FROM \"TaskAssignment\" WHERE \"taskId\"=$1 AND \"studentId\"=$2")
        .bind(id)
        .bind(scope.user_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;
    let assignment_status: String = assign.try_get("assignment_status")?;
    if !["IN_PROGRESS", "RETURNED"].contains(&assignment_status.as_str()) {
        return Err(AppError::Conflict(
            "Task is not ready for submission.".into(),
        ));
    }
    Ok(assign.try_get("id")?)
}

pub(crate) fn validate_attachment_count(count: usize) -> Result<()> {
    if count > MAX_TASK_ATTACHMENTS {
        return Err(AppError::BadRequest(
            "Maximum of 5 Evidence items allowed per submission.".into(),
        ));
    }
    Ok(())
}

pub async fn submit(
    db: &PgPool,
    storage: &EvidenceStorage,
    scope: &ActorScope<'_>,
    id: &str,
    summary: Option<String>,
    uploads: Vec<PreparedUpload>,
) -> Result<TaskSubmissionRecord> {
    let aid = submittable_assignment(db, scope, id).await?;
    validate_attachment_count(uploads.len())?;
    let summary = summary.unwrap_or_default().trim().to_string();
    if summary.is_empty() {
        return Err(AppError::BadRequest(
            "Completion summary is required.".into(),
        ));
    }
    let (keys, upload) = save_task_evidence(storage, uploads).await?;
    let keys_val = serde_json::json!(&keys);
    let sid = Uuid::new_v4().to_string();
    let mut tx = match db.begin().await {
        Ok(tx) => tx,
        Err(error) => {
            upload.rollback().await;
            return Err(error.into());
        }
    };
    let submit_result: Result<TaskSubmissionRecord> = async {
        let upd = sqlx::query(
            "UPDATE \"TaskAssignment\" SET status='SUBMITTED',\"updatedAt\"=NOW() WHERE task_assignment_id=$1 AND status IN ('IN_PROGRESS','RETURNED')",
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
        let submission = sqlx::query("INSERT INTO \"TaskSubmission\" (task_submission_id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\") VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING task_submission_id AS id,\"assignmentId\",version,summary,\"attachmentKeys\",\"submittedAt\"::timestamptz")
            .bind(&sid).bind(&aid).bind(new_v).bind(&summary).bind(&keys_val).fetch_one(&mut *tx).await?;
        crate::audit::write_audit_log_tx(
            &mut tx,
            Some(scope.user_id),
            "TASK_SUBMITTED",
            "TaskAssignment",
            &aid,
            json!({"submissionId": sid, "version": new_v}),
        ).await?;
        Ok(TaskSubmissionRecord::from_row(&submission)?)
    }
    .await;
    upload.finish_tx(tx, submit_result).await
}

fn review_notification_body(remark: Option<&str>) -> &str {
    remark
        .map(str::trim)
        .filter(|remark| !remark.is_empty())
        .unwrap_or("Your task review was updated.")
}

pub async fn review(
    db: &PgPool,
    scope: &ActorScope<'_>,
    id: &str,
    body: Value,
) -> Result<TaskAssignmentRecord> {
    scope.require_staff()?;
    #[derive(Deserialize)]
    struct ReviewInput {
        #[serde(rename = "assignmentId")]
        assignment_id: Option<String>,
        status: String,
        #[serde(rename = "studentRemark", alias = "studentVisibleRemark")]
        student_visible_remark: Option<String>,
        #[serde(rename = "internalNote")]
        internal_note: Option<String>,
    }
    let input: ReviewInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid review.".into()))?;
    if input.status != "ACCEPTED" && input.status != "RETURNED" {
        return Err(AppError::BadRequest("Invalid status.".into()));
    }
    if input.status == "RETURNED"
        && input
            .student_visible_remark
            .as_ref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        return Err(AppError::BadRequest("Return remarks are mandatory.".into()));
    }
    if input
        .student_visible_remark
        .as_deref()
        .is_some_and(|remark| remark.chars().count() > 4000)
        || input
            .internal_note
            .as_deref()
            .is_some_and(|note| note.chars().count() > 4000)
    {
        return Err(AppError::BadRequest("Invalid review.".into()));
    }
    // verify task ownership for admin
    let task =
        sqlx::query("SELECT \"createdById\",origin,\"batchId\" FROM \"Task\" WHERE task_id=$1")
            .bind(id)
            .fetch_optional(db)
            .await?
            .ok_or(AppError::NotFound)?;
    let created_by: String = task.try_get("createdById")?;
    let batch_id: Option<String> = task.try_get("batchId")?;
    let origin: String = task.try_get("origin")?;
    let mut conn = db.acquire().await?;
    if !scope
        .can_manage_task_conn(&mut conn, &created_by, &origin, batch_id.as_deref())
        .await?
    {
        return Err(AppError::Forbidden);
    }
    drop(conn);
    let assignment_id = input
        .assignment_id
        .ok_or_else(|| AppError::BadRequest("Assignment ID is required.".into()))?;
    let assignment = sqlx::query("SELECT task_assignment_id AS id,\"studentId\",status::text AS assignment_status FROM \"TaskAssignment\" WHERE task_assignment_id=$1 AND \"taskId\"=$2")
        .bind(&assignment_id)
        .bind(id)
        .fetch_optional(db)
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
    let new_status = if input.status == "ACCEPTED" {
        "ACCEPTED"
    } else {
        "RETURNED"
    };
    let mut tx = db.begin().await?;
    let updated = sqlx::query("UPDATE \"TaskAssignment\" SET status=$1::\"TaskAssignmentStatus\",\"acceptedAt\"=CASE WHEN $1::text='ACCEPTED' THEN COALESCE(\"acceptedAt\", NOW()) ELSE \"acceptedAt\" END,\"updatedAt\"=NOW() WHERE task_assignment_id=$2 AND status='SUBMITTED' RETURNING task_assignment_id AS id,\"taskId\",\"studentId\",status::text,\"startedAt\"::timestamptz,\"acceptedAt\"::timestamptz,\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz")
        .bind(new_status)
        .bind(&aid)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::Conflict("Only submitted assignments can be reviewed.".into()))?;
    if let Some(r) = &input.student_visible_remark {
        if !r.trim().is_empty() {
            sqlx::query("INSERT INTO \"TaskRemark\" (task_remark_id,\"assignmentId\",\"authorId\",visibility,body,\"createdAt\") VALUES ($1,$2,$3,'STUDENT_VISIBLE',$4,NOW())")
                .bind(Uuid::new_v4().to_string())
                .bind(&aid)
                .bind(scope.user_id)
                .bind(r.trim())
                .execute(&mut *tx)
                .await?;
        }
    }
    if let Some(n) = &input.internal_note {
        if !n.trim().is_empty() {
            sqlx::query("INSERT INTO \"TaskRemark\" (task_remark_id,\"assignmentId\",\"authorId\",visibility,body,\"createdAt\") VALUES ($1,$2,$3,'INTERNAL_STAFF_ONLY',$4,NOW())")
                .bind(Uuid::new_v4().to_string())
                .bind(&aid)
                .bind(scope.user_id)
                .bind(n.trim())
                .execute(&mut *tx)
                .await?;
        }
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "TASK_REVIEW",
        "TaskAssignment",
        &aid,
        json!({"status": new_status}),
    )
    .await?;
    let student_body = review_notification_body(input.student_visible_remark.as_deref());
    let notification_title = if new_status == "ACCEPTED" {
        "Task accepted"
    } else {
        "Task returned for revision"
    };
    insert_notification_tx(
        &mut tx,
        &student_id,
        "TASK_REVIEW",
        notification_title,
        student_body,
        &format!("/tasks/{id}"),
    )
    .await?;
    let assignment = TaskAssignmentRecord::from_row(&updated)?;
    tx.commit().await?;
    Ok(assignment)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::duty::tests::test_pool;

    #[test]
    fn task_upload_allows_five_attachments_and_rejects_the_sixth() {
        for count in 0..=5 {
            validate_attachment_count(count).unwrap();
        }
        assert!(matches!(
            validate_attachment_count(6),
            Err(AppError::BadRequest(message))
                if message == "Maximum of 5 Evidence items allowed per submission."
        ));
    }

    #[test]
    fn review_notification_uses_default_for_missing_or_blank_remarks() {
        for remark in [None, Some(""), Some(" \t\n")] {
            assert_eq!(
                review_notification_body(remark),
                "Your task review was updated."
            );
        }
        assert_eq!(
            review_notification_body(Some("  Please clarify.  ")),
            "Please clarify."
        );
    }

    struct Fixture {
        db: PgPool,
        key: String,
        staff: String,
        other_staff: String,
        head: String,
        batch: String,
        student: String,
        classmate: String,
        outsider: String,
    }

    impl Fixture {
        async fn new() -> Self {
            let key = Uuid::new_v4().to_string();
            let fixture = Self {
                db: test_pool(1).await,
                staff: format!("{key}-staff"),
                other_staff: format!("{key}-other-staff"),
                head: format!("{key}-head"),
                batch: format!("{key}-batch"),
                student: format!("{key}-student"),
                classmate: format!("{key}-classmate"),
                outsider: format!("{key}-outsider"),
                key,
            };
            let other_batch = format!("{}-other-batch", fixture.key);
            for (id, role) in [
                (&fixture.staff, "ADMIN"),
                (&fixture.other_staff, "ADMIN"),
                (&fixture.head, "SUPERADMIN"),
            ] {
                fixture.insert_user(id, role, None).await;
            }
            for (batch, staff) in [
                (&fixture.batch, &fixture.staff),
                (&other_batch, &fixture.other_staff),
            ] {
                sqlx::query(
                    r#"INSERT INTO "Batch" (batch_id, name, section, "academicYear", technical_staff_id, "updatedAt")
                       VALUES ($1, $1, 'A', '2026', $2, NOW())"#,
                )
                .bind(batch)
                .bind(staff)
                .execute(&fixture.db)
                .await
                .unwrap();
            }
            for (student, batch) in [
                (&fixture.student, &fixture.batch),
                (&fixture.classmate, &fixture.batch),
                (&fixture.outsider, &other_batch),
            ] {
                fixture.insert_user(student, "STUDENT", Some(batch)).await;
            }
            fixture
        }

        async fn insert_user(&self, id: &str, role: &str, batch: Option<&str>) {
            sqlx::query(
                r#"INSERT INTO "User" (user_id, email, "fullName", "passwordHash", role, status, "batchId", "updatedAt")
                   VALUES ($1, $2, $1, 'unused', $3::"Role", 'ACTIVE', $4, NOW())"#,
            )
            .bind(id)
            .bind(format!("{id}@example.test"))
            .bind(role)
            .bind(batch)
            .execute(&self.db)
            .await
            .unwrap();
        }

        fn staff(&self) -> ActorScope<'_> {
            ActorScope {
                user_id: &self.staff,
                role: Role::Admin,
            }
        }

        fn head(&self) -> ActorScope<'_> {
            ActorScope {
                user_id: &self.head,
                role: Role::SuperAdmin,
            }
        }

        fn student(&self) -> ActorScope<'_> {
            ActorScope {
                user_id: &self.student,
                role: Role::Student,
            }
        }

        fn input(&self, title: &str, students: &[&str], overdue: bool) -> Value {
            let offset = chrono::Duration::days(if overdue { -1 } else { 1 });
            json!({
                "title": format!("  {} {title}  ", self.key),
                "instructions": "  Check the workstation.  ",
                "deadline": (Utc::now() + offset).to_rfc3339(),
                "studentIds": students,
            })
        }

        async fn isolate_self_task_policy(&self) {
            sqlx::raw_sql(
                r#"CREATE TEMP TABLE "SystemConfig" (LIKE "SystemConfig" INCLUDING ALL);
                   INSERT INTO "SystemConfig" (system_config_id, "allowStudentSelfTasks",
                       "requireActiveShiftForUnassigned", "requireSelfTaskEvidence", "autoAcceptSelfTasks", "updatedAt")
                   VALUES ('singleton', true, false, false, false, NOW());"#,
            )
            .execute(&self.db)
            .await
            .unwrap();
        }

        async fn attendance(&self, student_id: &str, days_ago: i32, ended: bool) {
            sqlx::query(
                r#"INSERT INTO "AttendanceLog" (attendance_log_id, "studentId", "batchId",
                       "shiftDate", "timeIn", "timeOut", "photoInKey", "updatedAt")
                   VALUES ($1, $2, $3, (NOW() AT TIME ZONE 'Asia/Manila')::date - $4,
                       NOW(), CASE WHEN $5 THEN NOW() END, 'test', NOW())"#,
            )
            .bind(Uuid::new_v4().to_string())
            .bind(student_id)
            .bind(&self.batch)
            .bind(days_ago)
            .bind(ended)
            .execute(&self.db)
            .await
            .unwrap();
        }

        async fn log_self(
            &self,
            storage: &EvidenceStorage,
            category: &str,
            teammates: &[&str],
            uploads: Vec<PreparedUpload>,
        ) -> Result<TaskListItem> {
            create_self(
                &self.db,
                storage,
                &self.student(),
                Some(&self.batch),
                &self.student,
                SelfTaskInput {
                    title: Some("  Repair  ".into()),
                    category: Some(category.into()),
                    summary: Some("  Fixed workstation.  ".into()),
                    target_lab: None,
                    target_units: None,
                    teammate_ids: teammates.iter().map(|id| (*id).to_owned()).collect(),
                },
                uploads,
            )
            .await
        }

        async fn cleanup(self) {
            let key = like_pattern(&self.key);
            for query in [
                r#"DELETE FROM "AuditLog" WHERE "actorId" LIKE $1"#,
                r#"DELETE FROM "Task" WHERE "createdById" LIKE $1"#,
                r#"DELETE FROM "User" WHERE user_id LIKE $1 AND role = 'STUDENT'"#,
                r#"DELETE FROM "Batch" WHERE batch_id LIKE $1"#,
                r#"DELETE FROM "User" WHERE user_id LIKE $1"#,
            ] {
                sqlx::query(query)
                    .bind(&key)
                    .execute(&self.db)
                    .await
                    .unwrap();
            }
        }
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn create_assigns_notifies_and_audits_within_staff_scope() {
        let f = Fixture::new().await;
        for students in [[&f.student, &f.outsider], [&f.student, &f.student]] {
            assert!(matches!(
                create(
                    &f.db,
                    &f.staff(),
                    f.input("Rejected", &[students[0], students[1]], false),
                )
                .await,
                Err(AppError::Forbidden)
            ));
        }
        assert!(matches!(
            create(&f.db, &f.student(), json!({})).await,
            Err(AppError::Forbidden)
        ));

        let task = create(
            &f.db,
            &f.staff(),
            f.input("Workstation", &[&f.student, &f.classmate], false),
        )
        .await
        .unwrap();
        assert_eq!(task.title, format!("{} Workstation", f.key));
        assert_eq!(task.instructions, "Check the workstation.");
        let payload = serde_json::to_value(&task).unwrap();
        assert_eq!(payload["createdById"], f.staff);
        assert_eq!(payload["category"], "General Technical");
        assert!(payload["deadline"].as_str().unwrap().ends_with("+00:00"));
        assert_eq!(payload.as_object().unwrap().len(), 12);

        let assignments: Vec<(String, String)> = sqlx::query_as(
            r#"SELECT ta."studentId", ta.status::text
               FROM "TaskAssignment" ta JOIN "Task" t ON t.task_id = ta."taskId"
               WHERE t."createdById" = $1 ORDER BY ta."studentId""#,
        )
        .bind(&f.staff)
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            assignments,
            [
                (f.classmate.clone(), "ASSIGNED".into()),
                (f.student.clone(), "ASSIGNED".into()),
            ]
        );

        let notifications: Vec<(String, String, String, String, String, bool)> = sqlx::query_as(
            r#"SELECT "userId", type::text, title, body, link, "isRead"
               FROM "Notification" WHERE "userId" = ANY($1) ORDER BY "userId""#,
        )
        .bind([&f.student, &f.classmate, &f.outsider].map(String::as_str))
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            notifications,
            [&f.classmate, &f.student].map(|id| (
                id.clone(),
                "ASSIGNMENT".into(),
                "New task assigned".into(),
                task.title.clone(),
                format!("/tasks/{}", task.id),
                false,
            ))
        );

        let audit: Vec<(String, String, String, Value)> = sqlx::query_as(
            r#"SELECT action, "entityType", "entityId", details FROM "AuditLog" WHERE "actorId" = $1"#,
        )
        .bind(&f.staff)
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            audit,
            [(
                "TASK_ASSIGNED".into(),
                "Task".into(),
                task.id,
                json!({"assignmentCount": 2})
            )]
        );
        let task_count: i64 =
            sqlx::query_scalar(r#"SELECT COUNT(*) FROM "Task" WHERE "createdById" = $1"#)
                .bind(&f.staff)
                .fetch_one(&f.db)
                .await
                .unwrap();
        assert_eq!(task_count, 1);
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn list_filters_assignments_and_preserves_actor_scope_and_pagination() {
        let f = Fixture::new().await;
        let mixed = create(
            &f.db,
            &f.staff(),
            f.input("Repair_Kit", &[&f.student, &f.classmate], true),
        )
        .await
        .unwrap();
        let self_logged = create(&f.db, &f.head(), f.input("RepairXKit", &[&f.student], true))
            .await
            .unwrap();
        let future = create(&f.db, &f.staff(), f.input("Future", &[&f.student], false))
            .await
            .unwrap();
        let outside = create(
            &f.db,
            &f.head(),
            f.input("Other batch", &[&f.outsider], false),
        )
        .await
        .unwrap();

        sqlx::query(r#"UPDATE "TaskAssignment" SET status = 'ACCEPTED' WHERE "taskId" = $1 AND "studentId" = $2"#)
            .bind(&mixed.id)
            .bind(&f.student)
            .execute(&f.db)
            .await
            .unwrap();
        sqlx::query(r#"UPDATE "Task" SET origin = 'UNASSIGNED', "batchId" = $2, "createdById" = $3 WHERE task_id = $1"#)
            .bind(&self_logged.id)
            .bind(&f.batch)
            .bind(&f.student)
            .execute(&f.db)
            .await
            .unwrap();

        let student = f.student();
        let staff = f.staff();
        let head = f.head();
        for (scope, status, active_only, origin, expected) in [
            (
                &student,
                None,
                None,
                None,
                vec![&mixed.id, &self_logged.id, &future.id],
            ),
            (
                &staff,
                None,
                None,
                None,
                vec![&mixed.id, &self_logged.id, &future.id],
            ),
            (
                &head,
                None,
                None,
                None,
                vec![&mixed.id, &self_logged.id, &future.id, &outside.id],
            ),
            (
                &student,
                Some("ACCEPTED"),
                Some(true),
                None,
                vec![&mixed.id],
            ),
            (
                &student,
                None,
                Some(true),
                None,
                vec![&self_logged.id, &future.id],
            ),
            (&student, Some("OVERDUE"), None, None, vec![&self_logged.id]),
            (
                &staff,
                Some("OVERDUE"),
                None,
                None,
                vec![&mixed.id, &self_logged.id],
            ),
            (
                &staff,
                None,
                None,
                Some("UNASSIGNED"),
                vec![&self_logged.id],
            ),
            (
                &staff,
                None,
                None,
                Some("ASSIGNED"),
                vec![&mixed.id, &future.id],
            ),
        ] {
            let result = list(
                &f.db,
                scope,
                TasksQuery {
                    search: Some(f.key.clone()),
                    status: status.map(str::to_owned),
                    active_only,
                    origin: origin.map(str::to_owned),
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            let mut ids: Vec<_> = result.items.iter().map(|item| &item.task.id).collect();
            let mut expected = expected;
            ids.sort_unstable();
            expected.sort_unstable();
            assert_eq!(ids, expected);
            assert_eq!(result.total, expected.len() as i64);
            if scope.role == Role::Student {
                for item in result.items {
                    assert_eq!(item.assignments.len(), 1);
                    assert_eq!(item.assignments[0].student.id, f.student);
                }
            }
        }

        for n in 0..12 {
            create(
                &f.db,
                &head,
                f.input(&format!("Extra {n}"), &[&f.outsider], false),
            )
            .await
            .unwrap();
        }

        let first_page = list(
            &f.db,
            &head,
            TasksQuery {
                search: Some(f.key.clone()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let second_page = list(
            &f.db,
            &head,
            TasksQuery {
                page: Some(2),
                page_size: Some(15),
                search: Some(f.key.clone()),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!((first_page.total, first_page.items.len()), (16, 15));
        assert_eq!((second_page.total, second_page.items.len()), (16, 1));
        assert!(!first_page
            .items
            .iter()
            .any(|item| item.task.id == second_page.items[0].task.id));
        let serialized = serde_json::to_value(second_page).unwrap();
        assert_eq!(serialized["page"], 2);
        assert_eq!(serialized["pageSize"], 15);

        let escaped_search = list(
            &f.db,
            &head,
            TasksQuery {
                search: Some(format!("  {} repair_kit  ", f.key)),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(escaped_search.total, 1);
        let payload = serde_json::to_value(&escaped_search.items[0]).unwrap();
        assert_eq!(payload["id"], mixed.id);
        assert_eq!(payload["assignments"].as_array().unwrap().len(), 2);
        assert_eq!(payload["assignments"][0]["taskId"], mixed.id);
        assert!(payload["assignments"][0].get("remarks").is_none());
        assert!(payload["assignments"][0]["student"]
            .get("studentIdNo")
            .is_some());
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn get_one_scopes_assignments_submissions_and_remarks() {
        let f = Fixture::new().await;
        let task = create(
            &f.db,
            &f.staff(),
            f.input("Repair", &[&f.student, &f.classmate], false),
        )
        .await
        .unwrap();
        let assignment_id: String = sqlx::query_scalar(
            r#"SELECT task_assignment_id FROM "TaskAssignment" WHERE "taskId" = $1 AND "studentId" = $2"#,
        )
        .bind(&task.id)
        .bind(&f.student)
        .fetch_one(&f.db)
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO "TaskSubmission" (task_submission_id, "assignmentId", version, summary, "attachmentKeys")
               VALUES ($1, $3, 1, 'First repair', '[]'), ($2, $3, 2, 'Second repair', '["evidence-key"]')"#,
        )
        .bind(format!("{}-v1", f.key))
        .bind(format!("{}-v2", f.key))
        .bind(&assignment_id)
        .execute(&f.db)
        .await
        .unwrap();
        sqlx::query(
            r#"INSERT INTO "TaskRemark" (task_remark_id, "assignmentId", "authorId", visibility, body, "createdAt")
               VALUES ($1, $3, $4, 'STUDENT_VISIBLE', 'Try again', NOW() - INTERVAL '1 second'),
                      ($2, $3, $4, 'INTERNAL_STAFF_ONLY', 'Internal note', NOW())"#,
        )
        .bind(format!("{}-visible", f.key))
        .bind(format!("{}-internal", f.key))
        .bind(&assignment_id)
        .bind(&f.staff)
        .execute(&f.db)
        .await
        .unwrap();

        let student_detail = get_one(&f.db, &f.student(), &task.id).await.unwrap();
        assert_eq!(student_detail.assignments.len(), 1);
        let own = &student_detail.assignments[0];
        assert_eq!(own.assignment.student.id, f.student);
        assert_eq!(
            own.submissions
                .iter()
                .map(|s| s.version)
                .collect::<Vec<_>>(),
            [2, 1]
        );
        assert_eq!(own.remarks.len(), 1);
        assert_eq!(own.remarks[0].visibility, "STUDENT_VISIBLE");

        let payload = serde_json::to_value(student_detail).unwrap();
        let assignment = &payload["assignments"][0];
        assert_eq!(assignment["id"], assignment_id);
        assert_eq!(assignment["studentId"], f.student);
        assert_eq!(
            assignment["submissions"][0]["attachmentKeys"],
            json!(["evidence-key"])
        );
        assert_eq!(
            assignment["remarks"][0]["author"],
            json!({"id": f.staff, "fullName": f.staff})
        );

        for scope in [f.staff(), f.head()] {
            let detail = get_one(&f.db, &scope, &task.id).await.unwrap();
            assert_eq!(detail.assignments.len(), 2);
            let own = detail
                .assignments
                .iter()
                .find(|a| a.assignment.student.id == f.student)
                .unwrap();
            assert_eq!(
                own.remarks
                    .iter()
                    .map(|r| r.visibility.as_str())
                    .collect::<Vec<_>>(),
                ["STUDENT_VISIBLE", "INTERNAL_STAFF_ONLY"]
            );
        }
        for scope in [
            ActorScope {
                user_id: &f.other_staff,
                role: Role::Admin,
            },
            ActorScope {
                user_id: &f.outsider,
                role: Role::Student,
            },
        ] {
            assert!(matches!(
                get_one(&f.db, &scope, &task.id).await,
                Err(AppError::NotFound)
            ));
        }

        sqlx::query(r#"DELETE FROM "TaskAssignment" WHERE "taskId" = $1"#)
            .bind(&task.id)
            .execute(&f.db)
            .await
            .unwrap();
        for scope in [f.staff(), f.head(), f.student()] {
            assert!(matches!(
                get_one(&f.db, &scope, &task.id).await,
                Err(AppError::NotFound)
            ));
        }
        f.cleanup().await;
    }

    struct TestStorage(std::path::PathBuf);

    impl TestStorage {
        fn new(key: &str) -> Self {
            let root = std::env::temp_dir().join(format!("tt-tasks-{key}"));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn storage(&self) -> EvidenceStorage {
            EvidenceStorage::new(self.0.clone())
        }
    }

    impl Drop for TestStorage {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn pdf_attachment() -> PreparedUpload {
        EvidenceStorage::prepare_bytes(
            b"%PDF-1.4\n".to_vec(),
            crate::storage::AllowedMedia::ImageOrPdf,
            "Expected a PDF",
        )
        .unwrap()
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn assigned_task_lifecycle_versions_evidence_and_records_reviews() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        let storage = dir.storage();
        let task = create(&f.db, &f.staff(), f.input("Repair", &[&f.student], false))
            .await
            .unwrap();
        let started = start(&f.db, &f.student(), &task.id).await.unwrap();
        assert_eq!(started.status, "IN_PROGRESS");
        assert!(started.started_at.is_some());
        assert_eq!(started.accepted_at, None);

        let v1 = submit(
            &f.db,
            &storage,
            &f.student(),
            &task.id,
            Some("  First repair  ".into()),
            vec![pdf_attachment()],
        )
        .await
        .unwrap();
        assert_eq!(v1.assignment_id, started.id);
        assert_eq!(v1.version, 1);
        assert_eq!(v1.summary, "First repair");
        let keys = v1.attachment_keys.as_array().unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(
            std::fs::read(dir.0.join(keys[0].as_str().unwrap())).unwrap(),
            b"%PDF-1.4\n"
        );

        assert!(matches!(
            review(
                &f.db, &f.staff(), &task.id,
                json!({"assignmentId": started.id, "status": "RETURNED", "studentRemark": "   "}),
            ).await,
            Err(AppError::BadRequest(message)) if message == "Return remarks are mandatory."
        ));
        let returned = review(
            &f.db,
            &f.staff(),
            &task.id,
            json!({"assignmentId": started.id, "status": "RETURNED", "studentRemark": "  Try again  "}),
        )
        .await
        .unwrap();
        assert_eq!(returned.status, "RETURNED");
        assert_eq!(returned.accepted_at, None);

        let v2 = submit(
            &f.db,
            &storage,
            &f.student(),
            &task.id,
            Some("Second repair".into()),
            vec![],
        )
        .await
        .unwrap();
        assert_eq!(v2.assignment_id, started.id);
        assert_eq!(v2.version, 2);
        assert_eq!(v2.attachment_keys, json!([]));

        let accepted = review(
            &f.db,
            &f.head(),
            &task.id,
            json!({
                "assignmentId": started.id,
                "status": "ACCEPTED",
                "studentVisibleRemark": "  Repair confirmed  ",
                "internalNote": "  Staff follow-up  ",
            }),
        )
        .await
        .unwrap();
        assert_eq!(accepted.status, "ACCEPTED");
        assert_eq!(accepted.started_at, started.started_at);
        assert!(accepted.accepted_at.is_some());

        for scope in [f.student(), f.staff()] {
            let detail = get_one(&f.db, &scope, &task.id).await.unwrap();
            let assignment = &detail.assignments[0];
            assert_eq!(assignment.assignment.assignment.status, "ACCEPTED");
            assert_eq!(
                assignment
                    .submissions
                    .iter()
                    .map(|s| (s.version, s.id.as_str()))
                    .collect::<Vec<_>>(),
                [(2, v2.id.as_str()), (1, v1.id.as_str())]
            );
            let mut remarks = assignment
                .remarks
                .iter()
                .map(|r| (r.visibility.as_str(), r.body.as_str()))
                .collect::<Vec<_>>();
            remarks.sort_unstable();
            let mut expected = vec![
                ("STUDENT_VISIBLE", "Repair confirmed"),
                ("STUDENT_VISIBLE", "Try again"),
            ];
            if scope.role == Role::Admin {
                expected.insert(0, ("INTERNAL_STAFF_ONLY", "Staff follow-up"));
            }
            assert_eq!(remarks, expected);
        }

        let notifications: Vec<(String, String, bool)> = sqlx::query_as(
            r#"SELECT title, body, "isRead" FROM "Notification"
               WHERE "userId" = $1 AND type = 'TASK_REVIEW' AND link = $2 ORDER BY title"#,
        )
        .bind(&f.student)
        .bind(format!("/tasks/{}", task.id))
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            notifications,
            [
                ("Task accepted".into(), "Repair confirmed".into(), false),
                (
                    "Task returned for revision".into(),
                    "Try again".into(),
                    false
                ),
            ]
        );

        let audit: Vec<(String, String, Value)> = sqlx::query_as(
            r#"SELECT action, "actorId", details FROM "AuditLog"
               WHERE "entityType" = 'TaskAssignment' AND "entityId" = $1
               ORDER BY action, details->>'status', details->>'version'"#,
        )
        .bind(&started.id)
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            audit,
            [
                (
                    "TASK_REVIEW".into(),
                    f.head.clone(),
                    json!({"status": "ACCEPTED"})
                ),
                (
                    "TASK_REVIEW".into(),
                    f.staff.clone(),
                    json!({"status": "RETURNED"})
                ),
                (
                    "TASK_SUBMITTED".into(),
                    f.student.clone(),
                    json!({"submissionId": v1.id, "version": 1})
                ),
                (
                    "TASK_SUBMITTED".into(),
                    f.student.clone(),
                    json!({"submissionId": v2.id, "version": 2})
                ),
            ]
        );
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn task_transitions_reject_invalid_states_and_out_of_scope_review() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        let storage = dir.storage();
        let student = f.student();
        let staff = f.staff();
        let task = create(&f.db, &staff, f.input("Repair", &[&f.student], false))
            .await
            .unwrap();
        let submit_work = || {
            submit(
                &f.db,
                &storage,
                &student,
                &task.id,
                Some("Done".into()),
                vec![],
            )
        };
        assert!(matches!(
            submit_work().await,
            Err(AppError::Conflict(message)) if message == "Task is not ready for submission."
        ));

        let (first, second) = tokio::join!(
            start(&f.db, &student, &task.id),
            start(&f.db, &student, &task.id)
        );
        let (started, rejected) = match (first, second) {
            (Ok(started), rejected) | (rejected, Ok(started)) => (started, rejected),
            pair => panic!("Expected one successful start, got {pair:?}"),
        };
        assert!(matches!(
            rejected,
            Err(AppError::Conflict(message)) if message == "Task cannot be started in its current state."
        ));
        let acceptance = json!({"assignmentId": started.id, "status": "ACCEPTED"});
        assert!(matches!(
            review(&f.db, &staff, &task.id, acceptance.clone()).await,
            Err(AppError::Conflict(message)) if message == "Only submitted assignments can be reviewed."
        ));
        let (first, second) = tokio::join!(submit_work(), submit_work());
        let (submitted, rejected) = match (first, second) {
            (Ok(submitted), rejected) | (rejected, Ok(submitted)) => (submitted, rejected),
            pair => panic!("Expected one successful submission, got {pair:?}"),
        };
        assert_eq!(submitted.version, 1);
        assert!(matches!(
            rejected,
            Err(AppError::Conflict(message)) if message == "Task is not ready for submission."
        ));

        let outside = ActorScope {
            user_id: &f.other_staff,
            role: Role::Admin,
        };
        assert!(matches!(
            review(&f.db, &outside, &task.id, acceptance).await,
            Err(AppError::Forbidden)
        ));
        review(
            &f.db,
            &staff,
            &task.id,
            json!({"assignmentId": started.id, "status": "RETURNED", "studentRemark": "Retry"}),
        )
        .await
        .unwrap();
        let restarted = start(&f.db, &student, &task.id).await.unwrap();
        assert_eq!(restarted.status, "IN_PROGRESS");
        assert_eq!(restarted.started_at, started.started_at);
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn unassigned_start_requires_confirmation_and_active_shift_under_policy() {
        let f = Fixture::new().await;
        let task = create(&f.db, &f.staff(), f.input("Repair", &[&f.student], false))
            .await
            .unwrap();
        sqlx::query(r#"UPDATE "Task" SET origin = 'UNASSIGNED' WHERE task_id = $1"#)
            .bind(&task.id)
            .execute(&f.db)
            .await
            .unwrap();
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "SystemConfig" (LIKE "SystemConfig" INCLUDING ALL);
               INSERT INTO "SystemConfig" (system_config_id, "requireActiveShiftForUnassigned", "updatedAt")
               VALUES ('singleton', true, NOW());"#,
        )
        .execute(&f.db)
        .await
        .unwrap();
        assert!(matches!(
            start(&f.db, &f.student(), &task.id).await,
            Err(AppError::Conflict(message)) if message == "Confirm participation before starting this task."
        ));
        sqlx::query(r#"UPDATE "TaskAssignment" SET status = 'RETURNED' WHERE "taskId" = $1"#)
            .bind(&task.id)
            .execute(&f.db)
            .await
            .unwrap();
        assert!(matches!(
            start(&f.db, &f.student(), &task.id).await,
            Err(AppError::ForbiddenMessage(message))
                if message == "You must be timed in on an active shift to start this task."
        ));
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn submit_removes_orphan_evidence_and_rolls_back_on_db_failure() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);
               ALTER TABLE "AuditLog" ADD CONSTRAINT reject_task_submission CHECK (action <> 'TASK_SUBMITTED');"#,
        )
        .execute(&f.db)
        .await
        .unwrap();
        let task = create(&f.db, &f.staff(), f.input("Repair", &[&f.student], false))
            .await
            .unwrap();
        start(&f.db, &f.student(), &task.id).await.unwrap();

        let err = submit(
            &f.db,
            &dir.storage(),
            &f.student(),
            &task.id,
            Some("First repair".into()),
            vec![pdf_attachment()],
        )
        .await
        .unwrap_err();
        assert!(matches!(
            err,
            AppError::Db(sqlx::Error::Database(error))
                if error.constraint() == Some("reject_task_submission")
        ));
        assert_eq!(std::fs::read_dir(dir.0.join("tasks")).unwrap().count(), 0);
        let detail = get_one(&f.db, &f.student(), &task.id).await.unwrap();
        assert_eq!(
            detail.assignments[0].assignment.assignment.status,
            "IN_PROGRESS"
        );
        assert!(detail.assignments[0].submissions.is_empty());

        sqlx::query(r#"DROP TABLE pg_temp."AuditLog""#)
            .execute(&f.db)
            .await
            .unwrap();
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn self_task_creation_enforces_policy_and_notifies_batch_participants() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        let storage = dir.storage();
        f.isolate_self_task_policy().await;
        let teammates = [f.classmate.as_str()];

        sqlx::query(r#"UPDATE "SystemConfig" SET "allowStudentSelfTasks" = false"#)
            .execute(&f.db)
            .await
            .unwrap();
        assert!(matches!(
            f.log_self(&storage, "Repair", &teammates, vec![]).await,
            Err(AppError::Forbidden)
        ));

        sqlx::query(r#"UPDATE "SystemConfig" SET "allowStudentSelfTasks" = true, "requireActiveShiftForUnassigned" = true, "requireSelfTaskEvidence" = true, "autoAcceptSelfTasks" = true"#)
            .execute(&f.db)
            .await
            .unwrap();
        assert!(matches!(
            f.log_self(&storage, "Repair", &teammates, vec![pdf_attachment()]).await,
            Err(AppError::ForbiddenMessage(message))
                if message == "You must be timed in on an active shift to log an unassigned task."
        ));
        f.attendance(&f.student, 0, false).await;
        assert!(matches!(
            f.log_self(&storage, "Repair", &teammates, vec![]).await,
            Err(AppError::BadRequest(message))
                if message == "At least one Evidence item is required for this task."
        ));
        assert!(matches!(
            f.log_self(&storage, "Repair", &teammates, vec![pdf_attachment()]).await,
            Err(AppError::ForbiddenMessage(message))
                if message == "Every tagged teammate must be timed in on an active shift to log this task."
        ));
        assert!(matches!(
            f.log_self(&storage, "Repair", &[&f.outsider], vec![pdf_attachment()]).await,
            Err(AppError::BadRequest(message))
                if message == "All teammates must be active students in your batch."
        ));
        f.attendance(&f.classmate, 0, false).await;
        assert!(matches!(
            f.log_self(&storage, "Repair", &teammates, (0..6).map(|_| pdf_attachment()).collect()).await,
            Err(AppError::BadRequest(message))
                if message == "Maximum of 5 Evidence items allowed per submission."
        ));
        let logged = f
            .log_self(&storage, "Repair", &teammates, vec![pdf_attachment()])
            .await
            .unwrap();
        let id = &logged.task.id;
        let payload = serde_json::to_value(&logged).unwrap();
        assert_eq!(payload["title"], "Repair");
        assert_eq!(payload["instructions"], "Fixed workstation.");
        assert_eq!(payload["origin"], "UNASSIGNED");
        assert_eq!(payload["batchId"], f.batch);
        assert!(payload["targetLab"].is_null());
        assert_eq!(payload.as_object().unwrap().len(), 13);
        let logger = logged
            .assignments
            .iter()
            .find(|row| row.student.id == f.student)
            .unwrap();
        assert_eq!(logger.assignment.status, "ACCEPTED");
        assert!(logger.assignment.started_at.is_some());
        assert!(logger.assignment.accepted_at.is_some());
        let tagged = payload["assignments"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["studentId"] == f.classmate)
            .unwrap();
        assert_eq!(tagged["status"], "ASSIGNED");
        assert_eq!(tagged["student"]["id"], f.classmate);
        assert!(tagged["startedAt"].is_null());
        assert_eq!(logged.assignments.len(), 2);

        let detail = get_one(&f.db, &f.student(), id).await.unwrap();
        let submissions = &detail.assignments[0].submissions;
        assert_eq!(submissions.len(), 1);
        assert_eq!(submissions[0].version, 1);
        let keys = submissions[0].attachment_keys.as_array().unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(
            std::fs::read(dir.0.join(keys[0].as_str().unwrap())).unwrap(),
            b"%PDF-1.4\n"
        );

        let notifications: Vec<(String, String, String, String)> = sqlx::query_as(
            r#"SELECT "userId", title, body, link FROM "Notification"
               WHERE link = ANY($1) AND type = 'ASSIGNMENT' AND NOT "isRead" ORDER BY "userId""#,
        )
        .bind([format!("/tasks/{id}"), format!("/admin/tasks/{id}")])
        .fetch_all(&f.db)
        .await
        .unwrap();
        assert_eq!(
            notifications,
            [
                (
                    f.classmate.clone(),
                    "Confirm task participation".into(),
                    format!(
                        "{} tagged you in 'Repair'. Confirm or decline participation.",
                        f.student
                    ),
                    format!("/tasks/{id}"),
                ),
                (
                    f.staff.clone(),
                    "Student logged an unassigned task".into(),
                    format!("{} logged 'Repair'.", f.student),
                    format!("/admin/tasks/{id}"),
                ),
            ]
        );
        let audit: Value = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "actorId" = $1 AND "entityId" = $2
               AND "entityType" = 'Task' AND action = 'UNASSIGNED_TASK_LOGGED'"#,
        )
        .bind(&f.student)
        .bind(id)
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!(
            audit,
            json!({"origin": "UNASSIGNED", "teammateCount": 1, "category": "Repair", "targetLab": null})
        );
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn self_task_duplicate_check_waits_for_batch_lock_and_expires_after_an_hour() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        let storage = dir.storage();
        f.isolate_self_task_policy().await;
        let logged = f.log_self(&storage, "Repair", &[], vec![]).await.unwrap();
        sqlx::query(r#"UPDATE "Task" SET "createdAt" = NOW() - INTERVAL '59 minutes' WHERE task_id = $1"#)
            .bind(&logged.task.id)
            .execute(&f.db)
            .await
            .unwrap();

        {
            let lock_pool = test_pool(1).await;
            let mut lock = lock_pool.begin().await.unwrap();
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))")
                .bind(&f.batch)
                .bind("Repair\u{1f}")
                .execute(&mut *lock)
                .await
                .unwrap();
            let duplicate = f.log_self(&storage, "Repair", &[], vec![]);
            tokio::pin!(duplicate);
            tokio::select! {
                result = &mut duplicate => panic!("Duplicate check bypassed the lock: {result:?}"),
                blocked = tokio::time::timeout(std::time::Duration::from_secs(5), async {
                    loop {
                        let waiting: bool = sqlx::query_scalar(
                            "SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory'
                             AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid)))",
                        )
                        .fetch_one(&mut *lock)
                        .await
                        .unwrap();
                        if waiting {
                            break;
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    }
                }) => blocked.expect("duplicate check must wait for the batch lock"),
            }
            lock.commit().await.unwrap();
            assert!(matches!(
                duplicate.await,
                Err(AppError::Conflict(message))
                    if message == "A similar unassigned task was logged in this batch within the last 60 minutes."
            ));
        }
        sqlx::query(
            r#"UPDATE "Task" SET "createdAt" = NOW() - INTERVAL '61 minutes' WHERE task_id = $1"#,
        )
        .bind(&logged.task.id)
        .execute(&f.db)
        .await
        .unwrap();
        let fresh = f.log_self(&storage, "Repair", &[], vec![]).await.unwrap();
        assert_ne!(fresh.task.id, logged.task.id);
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn tagged_teammates_confirm_under_policy_or_decline_with_audit() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        let storage = dir.storage();
        f.isolate_self_task_policy().await;
        let teammate = ActorScope {
            user_id: &f.classmate,
            role: Role::Student,
        };
        let mut expected_audit = Vec::new();
        for (category, action, expected) in [
            ("Decline", "DECLINE", None),
            ("Manual", "CONFIRM", Some("IN_PROGRESS")),
            ("Auto", "CONFIRM", Some("ACCEPTED")),
        ] {
            let auto = expected == Some("ACCEPTED");
            let require_shift = category != "Manual";
            sqlx::query(r#"UPDATE "SystemConfig" SET "autoAcceptSelfTasks" = $1, "requireActiveShiftForUnassigned" = false"#)
                .bind(auto)
                .execute(&f.db)
                .await
                .unwrap();
            let logged = f
                .log_self(&storage, category, &[&f.classmate], vec![])
                .await
                .unwrap();
            let logger = logged
                .assignments
                .iter()
                .find(|row| row.student.id == f.student)
                .unwrap();
            assert_eq!(
                logger.assignment.status,
                if auto { "ACCEPTED" } else { "SUBMITTED" }
            );
            let assignment = &logged
                .assignments
                .iter()
                .find(|row| row.student.id == f.classmate)
                .unwrap()
                .assignment;
            let id = &logged.task.id;

            sqlx::query(r#"UPDATE "SystemConfig" SET "requireActiveShiftForUnassigned" = $1"#)
                .bind(require_shift)
                .execute(&f.db)
                .await
                .unwrap();
            if auto {
                assert!(matches!(
                    confirm_self_task(&f.db, &teammate, id, action).await,
                    Err(AppError::ForbiddenMessage(message))
                        if message == "You must be timed in on an active shift to confirm this task."
                ));
                f.attendance(&f.classmate, 0, false).await;
            }
            let result = confirm_self_task(&f.db, &teammate, id, action)
                .await
                .unwrap();
            let payload = serde_json::to_value(result).unwrap();
            let stored: Option<String> = sqlx::query_scalar(
                r#"SELECT status::text FROM "TaskAssignment" WHERE task_assignment_id = $1"#,
            )
            .bind(&assignment.id)
            .fetch_optional(&f.db)
            .await
            .unwrap();
            assert_eq!(stored.as_deref(), expected);
            if let Some(status) = expected {
                assert_eq!(payload.as_object().unwrap().len(), 1);
                assert_eq!(payload["assignment"]["status"], status);
                assert_eq!(payload["assignment"]["id"], assignment.id);
                assert!(payload["assignment"]["startedAt"].is_string());
                assert_eq!(payload["assignment"]["acceptedAt"].is_string(), auto);
                assert!(matches!(
                    confirm_self_task(&f.db, &teammate, id, action).await,
                    Err(AppError::Conflict(message))
                        if message == "Task assignment is no longer awaiting confirmation."
                ));
                expected_audit.push((
                    "UNASSIGNED_TASK_CONFIRMED".into(),
                    assignment.id.clone(),
                    json!({"taskId": id, "status": status}),
                ));
            } else {
                assert_eq!(payload, json!({"declined": true}));
                expected_audit.push((
                    "UNASSIGNED_TASK_DECLINED".into(),
                    assignment.id.clone(),
                    json!({"taskId": id}),
                ));
            }
        }
        let mut audit: Vec<(String, String, Value)> = sqlx::query_as(
            r#"SELECT action, "entityId", details FROM "AuditLog"
               WHERE "actorId" = $1 AND "entityType" = 'TaskAssignment'"#,
        )
        .bind(&f.classmate)
        .fetch_all(&f.db)
        .await
        .unwrap();
        audit.sort_by(|a, b| a.1.cmp(&b.1));
        expected_audit.sort_by(|a, b| a.1.cmp(&b.1));
        assert_eq!(audit, expected_audit);
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn batchmates_lists_active_students_in_own_batch_with_live_duty() {
        let f = Fixture::new().await;
        let closed = format!("{}-closed", f.key);
        let previous_day = format!("{}-previous", f.key);
        let inactive = format!("{}-inactive", f.key);
        let batch_staff = format!("{}-batch-staff", f.key);
        for (id, role) in [
            (&closed, "STUDENT"),
            (&previous_day, "STUDENT"),
            (&inactive, "STUDENT"),
            (&batch_staff, "ADMIN"),
        ] {
            f.insert_user(id, role, Some(&f.batch)).await;
        }
        sqlx::query(r#"UPDATE "User" SET status = 'SUSPENDED' WHERE user_id = $1"#)
            .bind(&inactive)
            .execute(&f.db)
            .await
            .unwrap();
        f.attendance(&f.classmate, 0, false).await;
        f.attendance(&closed, 0, true).await;
        f.attendance(&previous_day, 1, false).await;

        let rows = batchmates(&f.db, &f.student(), Some(&f.batch))
            .await
            .unwrap();
        assert_eq!(
            serde_json::to_value(rows).unwrap(),
            json!([
                {"id": f.classmate, "fullName": f.classmate, "studentIdNo": null, "onDuty": true},
                {"id": closed, "fullName": closed, "studentIdNo": null, "onDuty": false},
                {"id": previous_day, "fullName": previous_day, "studentIdNo": null, "onDuty": false},
            ])
        );
        sqlx::query(r#"UPDATE "AttendanceLog" SET status = 'ESCALATED' WHERE "studentId" = $1"#)
            .bind(&f.classmate)
            .execute(&f.db)
            .await
            .unwrap();
        let rows = batchmates(&f.db, &f.student(), Some(&f.batch))
            .await
            .unwrap();
        assert!(rows.iter().all(|row| !row.on_duty));
        assert!(batchmates(&f.db, &f.student(), None)
            .await
            .unwrap()
            .is_empty());
        assert!(matches!(
            batchmates(&f.db, &f.staff(), Some(&f.batch)).await,
            Err(AppError::Forbidden)
        ));
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn self_task_creation_removes_evidence_and_rolls_back_writes_on_db_error() {
        let f = Fixture::new().await;
        let dir = TestStorage::new(&f.key);
        f.isolate_self_task_policy().await;
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);
               ALTER TABLE "AuditLog" ADD CONSTRAINT reject_self_task CHECK (action <> 'UNASSIGNED_TASK_LOGGED');"#,
        )
        .execute(&f.db)
        .await
        .unwrap();
        let err = f
            .log_self(
                &dir.storage(),
                "Repair",
                &[&f.classmate],
                vec![pdf_attachment()],
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err,
            AppError::Db(sqlx::Error::Database(error)) if error.constraint() == Some("reject_self_task")
        ));
        assert_eq!(std::fs::read_dir(dir.0.join("tasks")).unwrap().count(), 0);
        let writes: (i64, i64) = sqlx::query_as(
            r#"SELECT (SELECT COUNT(*) FROM "Task" WHERE "createdById" = $1),
                      (SELECT COUNT(*) FROM "Notification" WHERE "userId" = ANY($2))"#,
        )
        .bind(&f.student)
        .bind([f.classmate.as_str(), f.staff.as_str()])
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!(writes, (0, 0));
        sqlx::query(r#"DROP TABLE pg_temp."AuditLog""#)
            .execute(&f.db)
            .await
            .unwrap();
        f.cleanup().await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn bulk_task_assignment_uses_bounded_queries_and_rolls_back_atomically() {
        let f = Fixture::new().await;
        let student_ids: Vec<String> = (0..200)
            .map(|i| format!("{}-bulk-{i:03}", f.key))
            .collect();
        let emails: Vec<String> = student_ids
            .iter()
            .map(|id| format!("{id}@example.test"))
            .collect();
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "fullName", "passwordHash", role, status, "batchId", "updatedAt")
               SELECT id, email, id, 'unused', 'STUDENT'::"Role", 'ACTIVE'::"UserStatus", $3, NOW()
               FROM UNNEST($1::text[], $2::text[]) AS u(id, email)"#,
        )
        .bind(&student_ids)
        .bind(&emails)
        .bind(&f.batch)
        .execute(&f.db)
        .await
        .unwrap();

        sqlx::raw_sql(
            r#"
            CREATE TEMP TABLE "Task" (LIKE "Task" INCLUDING ALL);
            CREATE TEMP TABLE "TaskAssignment" (LIKE "TaskAssignment" INCLUDING ALL);
            CREATE TEMP TABLE "Notification" (LIKE "Notification" INCLUDING ALL);
            CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);
            CREATE TEMP TABLE _stmt_log (kind text NOT NULL);

            CREATE FUNCTION pg_temp.record_stmt() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                INSERT INTO _stmt_log (kind) VALUES (TG_ARGV[0]);
                RETURN NULL;
            END;
            $$;

            CREATE TRIGGER count_assignment_stmt
                BEFORE INSERT ON "TaskAssignment"
                FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.record_stmt('assignment');
            CREATE TRIGGER count_notification_stmt
                BEFORE INSERT ON "Notification"
                FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.record_stmt('notification');
            "#,
        )
        .execute(&f.db)
        .await
        .unwrap();

        let refs: Vec<&str> = student_ids.iter().map(String::as_str).collect();
        let created = create(&f.db, &f.staff(), f.input("Bulk 200", &refs, false))
            .await
            .unwrap();

        let (assign_stmts, notif_stmts): (i64, i64) = sqlx::query_as(
            r#"SELECT
                COUNT(*) FILTER (WHERE kind = 'assignment'),
                COUNT(*) FILTER (WHERE kind = 'notification')
               FROM _stmt_log"#,
        )
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!(
            (assign_stmts, notif_stmts),
            (1, 1),
            "expected bounded bulk inserts (got assignment_stmts={assign_stmts}, notification_stmts={notif_stmts})"
        );

        let assign_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(DISTINCT "studentId") FROM "TaskAssignment" WHERE "taskId" = $1"#,
        )
        .bind(&created.id)
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!(assign_count, 200);

        let expected_link = format!("/tasks/{}", created.id);
        let notif_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(DISTINCT "userId") FROM "Notification"
               WHERE type = 'ASSIGNMENT' AND title = 'New task assigned' AND link = $1"#,
        )
        .bind(&expected_link)
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!(notif_count, 200);

        // Forced notification write failure rolls back Task, TaskAssignment, Notification, and AuditLog
        let rollback_title = format!("{} Rollback Check", f.key);
        sqlx::raw_sql(
            r#"ALTER TABLE "Notification" ADD CONSTRAINT block_bulk_notif CHECK (body NOT LIKE '%Rollback Check')"#,
        )
        .execute(&f.db)
        .await
        .unwrap();
        assert!(create(
            &f.db,
            &f.staff(),
            json!({
                "title": rollback_title,
                "instructions": "Should roll back",
                "deadline": (Utc::now() + chrono::Duration::days(1)).to_rfc3339(),
                "studentIds": &student_ids[..10],
            }),
        )
        .await
        .is_err());
        let (task_left, assign_left, audit_left): (i64, i64, i64) = sqlx::query_as(
            r#"SELECT
                (SELECT COUNT(*) FROM "Task" WHERE title = $1),
                (SELECT COUNT(*) FROM "TaskAssignment" WHERE "taskId" <> $2),
                (SELECT COUNT(*) FROM "AuditLog" WHERE "entityId" <> $2)"#,
        )
        .bind(&rollback_title)
        .bind(&created.id)
        .fetch_one(&f.db)
        .await
        .unwrap();
        assert_eq!((task_left, assign_left, audit_left), (0, 0, 0));

        // Existing recipient validation remains intact (out-of-scope and duplicate student IDs)
        sqlx::raw_sql(r#"ALTER TABLE "Notification" DROP CONSTRAINT block_bulk_notif"#)
            .execute(&f.db)
            .await
            .unwrap();
        assert!(matches!(
            create(&f.db, &f.staff(), f.input("Out of scope", &[&f.outsider], false)).await,
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            create(
                &f.db,
                &f.staff(),
                f.input("Duplicate", &[&f.student, &f.student], false)
            )
            .await,
            Err(AppError::Forbidden)
        ));

        for table in ["TaskAssignment", "Notification", "Task", "AuditLog"] {
            sqlx::query(&format!(r#"DROP TABLE pg_temp."{table}""#))
                .execute(&f.db)
                .await
                .unwrap();
        }
        sqlx::query(r#"DELETE FROM "User" WHERE user_id = ANY($1)"#)
            .bind(&student_ids)
            .execute(&f.db)
            .await
            .unwrap();
        f.cleanup().await;
    }
}
