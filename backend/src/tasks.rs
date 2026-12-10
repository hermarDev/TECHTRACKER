use crate::error::{AppError, Result};
use crate::scope::{ActorScope, Role};
use crate::validation::{like_pattern, normalize_pagination};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::{postgres::PgRow, PgPool, Postgres, QueryBuilder, Row, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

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
    let (page, page_size, skip) = normalize_pagination(q.page, q.page_size);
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
    for sid in valid_ids {
        sqlx::query("INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",status,\"createdAt\",\"updatedAt\") VALUES ($1,$2,$3,'ASSIGNED',NOW(),NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&task_id).bind(sid).execute(&mut *tx).await?;
        insert_notification_tx(
            &mut tx,
            sid,
            "ASSIGNMENT",
            "New task assigned",
            input.title.trim(),
            &format!("/tasks/{task_id}"),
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
        subs_by_assign.entry(aid.clone()).or_default().push(TaskSubmissionRecord {
            id: s.try_get("id")?,
            assignment_id: aid,
            version: s.try_get("version")?,
            summary: s.try_get("summary")?,
            attachment_keys: s.try_get("attachmentKeys")?,
            submitted_at: s.try_get::<DateTime<Utc>, _>("submittedAt")?.to_rfc3339(),
        });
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

async fn insert_notification_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: &str,
    kind: &str,
    title: &str,
    body: &str,
    link: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO \"Notification\" (notification_id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,$3::\"NotificationType\",$4,$5,$6,false,NOW())")
        .bind(Uuid::new_v4().to_string())
        .bind(user_id)
        .bind(kind)
        .bind(title)
        .bind(body)
        .bind(link)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::duty::tests::test_pool;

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
}
