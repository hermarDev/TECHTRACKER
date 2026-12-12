use crate::auth::SessionPayload;
use crate::error::AppError;
use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder, Row, Transaction};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Student,
    Admin,
    SuperAdmin,
}

impl Role {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "STUDENT" => Some(Self::Student),
            "ADMIN" => Some(Self::Admin),
            "SUPERADMIN" => Some(Self::SuperAdmin),
            _ => None,
        }
    }
}

pub(crate) const CONVERSATION_ACCESS_PREDICATE: &str = r#"(
    (u.role::text='STUDENT' AND c.type::text='BATCH' AND u."batchId"=c."batchId")
    OR (u.role::text='ADMIN' AND c.type::text='BATCH' AND EXISTS (
        SELECT 1 FROM "Batch" b WHERE b.batch_id=c."batchId" AND b.technical_staff_id=u.user_id
    ))
    OR ((c.type::text<>'BATCH' OR u.role::text='SUPERADMIN') AND EXISTS (
        SELECT 1 FROM "ConversationMember" cm
        WHERE cm."conversationId"=c.conversation_id AND cm."userId"=u.user_id
    ))
)"#;

pub(crate) const CONVERSATION_MEMBER_CANDIDATES: &str = r#"
    SELECT stored."userId" FROM "ConversationMember" stored
    WHERE stored."conversationId" = c.conversation_id
    UNION
    SELECT student.user_id FROM "User" student
    WHERE c.type = 'BATCH' AND student."batchId" = c."batchId" AND student.role = 'STUDENT'
    UNION
    SELECT b.technical_staff_id FROM "Batch" b
    WHERE c.type = 'BATCH' AND b.batch_id = c."batchId" AND b.technical_staff_id IS NOT NULL
"#;

pub(crate) async fn has_conversation_access<'e>(
    db: impl sqlx::PgExecutor<'e>,
    conversation_id: &str,
    user_id: &str,
) -> Result<bool, AppError> {
    let query = format!(
        "SELECT EXISTS (SELECT 1 FROM \"Conversation\" c JOIN \"User\" u ON u.user_id=$2 WHERE c.conversation_id=$1 AND {CONVERSATION_ACCESS_PREDICATE})"
    );
    Ok(sqlx::query_scalar(&query)
        .bind(conversation_id)
        .bind(user_id)
        .fetch_one(db)
        .await?)
}

pub(crate) async fn fetch_batch_staff_for_share(
    tx: &mut Transaction<'_, Postgres>,
    batch_id: &str,
) -> Result<Option<String>, AppError> {
    sqlx::query_scalar::<_, Option<String>>(
        "SELECT technical_staff_id FROM \"Batch\" WHERE batch_id=$1 FOR SHARE",
    )
    .bind(batch_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or(AppError::NotFound)
}

/// Deep authorization and Technical Staff Scope module enforcing role gates,
/// batch/room isolation, and cross-domain evidence read access.
#[derive(Clone, Debug)]
pub struct ActorScope<'a> {
    pub user_id: &'a str,
    pub role: Role,
}

impl<'a> ActorScope<'a> {
    pub fn from_session(user: &'a SessionPayload) -> Result<Self, AppError> {
        let role = Role::parse(user.role.as_str()).ok_or(AppError::Forbidden)?;
        Ok(Self {
            user_id: user.sub.as_str(),
            role,
        })
    }

    pub fn require_staff(&self) -> Result<(), AppError> {
        match self.role {
            Role::Admin | Role::SuperAdmin => Ok(()),
            Role::Student => Err(AppError::Forbidden),
        }
    }

    pub fn require_superadmin(&self) -> Result<(), AppError> {
        match self.role {
            Role::SuperAdmin => Ok(()),
            Role::Admin | Role::Student => Err(AppError::Forbidden),
        }
    }

    pub fn require_student(&self) -> Result<(), AppError> {
        match self.role {
            Role::Student => Ok(()),
            Role::Admin | Role::SuperAdmin => Err(AppError::Forbidden),
        }
    }

    pub fn technical_staff_id(&self) -> Option<&'a str> {
        (self.role == Role::Admin).then_some(self.user_id)
    }

    pub fn role_str(&self) -> &'static str {
        match self.role {
            Role::Student => "STUDENT",
            Role::Admin => "ADMIN",
            Role::SuperAdmin => "SUPERADMIN",
        }
    }

    pub fn push_batch_scope(&self, qb: &mut QueryBuilder<'_, Postgres>, batch_alias: &str) {
        if let Some(technical_staff_id) = self.technical_staff_id() {
            qb.push(format!(" AND {batch_alias}.technical_staff_id = "));
            qb.push_bind(technical_staff_id.to_string());
        }
    }

    pub fn push_room_scope(&self, qb: &mut QueryBuilder<'_, Postgres>, room_alias: &str) {
        if let Some(technical_staff_id) = self.technical_staff_id() {
            qb.push(format!(" AND {room_alias}.\"assignedAdminId\" = "));
            qb.push_bind(technical_staff_id.to_string());
        }
    }

    pub fn push_task_scope(&self, qb: &mut QueryBuilder<'_, Postgres>, task_alias: &str) {
        match self.role {
            Role::Student => {
                qb.push(format!(
                    " AND EXISTS (SELECT 1 FROM \"TaskAssignment\" ta WHERE ta.\"taskId\"={task_alias}.task_id AND ta.\"studentId\"="
                ));
                qb.push_bind(self.user_id.to_string());
                qb.push(")");
            }
            Role::Admin => {
                qb.push(format!(" AND ({task_alias}.\"createdById\"="));
                qb.push_bind(self.user_id.to_string());
                qb.push(format!(
                    " OR ({task_alias}.origin='UNASSIGNED' AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id={task_alias}.\"batchId\" AND b.technical_staff_id="
                ));
                qb.push_bind(self.user_id.to_string());
                qb.push(")))");
            }
            Role::SuperAdmin => {}
        }
    }

    pub fn can_view_inspection(
        &self,
        inspector_id: &str,
        assigned_admin_id: Option<&str>,
        assigned_student_id: Option<&str>,
    ) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => assigned_admin_id == Some(self.user_id),
            Role::Student => {
                inspector_id == self.user_id || assigned_student_id == Some(self.user_id)
            }
        }
    }

    pub fn can_inspect_room(
        &self,
        assigned_admin_id: Option<&str>,
        assigned_student_id: Option<&str>,
        is_active: bool,
        allow_open_lab_inspections: bool,
    ) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => assigned_admin_id == Some(self.user_id),
            Role::Student => {
                (allow_open_lab_inspections && is_active)
                    || assigned_student_id == Some(self.user_id)
            }
        }
    }

    pub fn is_assigned_to_room(
        &self,
        assigned_admin_id: Option<&str>,
        assigned_student_id: Option<&str>,
    ) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => assigned_admin_id == Some(self.user_id),
            Role::Student => assigned_student_id == Some(self.user_id),
        }
    }

    pub fn can_review_inspection(&self, assigned_admin_id: Option<&str>) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => assigned_admin_id == Some(self.user_id),
            Role::Student => false,
        }
    }

    pub fn push_inspection_list_scope(
        &self,
        qb: &mut QueryBuilder<'_, Postgres>,
        inspection_alias: &str,
        room_alias: &str,
        allow_open_lab_inspections: bool,
    ) {
        match self.role {
            Role::Student => {
                if allow_open_lab_inspections {
                    qb.push(format!(" AND ({inspection_alias}.\"inspectorId\" = "));
                    qb.push_bind(self.user_id.to_string());
                    qb.push(format!(" OR {room_alias}.\"assignedStudentId\" = "));
                    qb.push_bind(self.user_id.to_string());
                    qb.push(")");
                } else {
                    qb.push(format!(" AND {room_alias}.\"assignedStudentId\" = "));
                    qb.push_bind(self.user_id.to_string());
                }
            }
            Role::Admin => self.push_room_scope(qb, room_alias),
            Role::SuperAdmin => {}
        }
    }

    pub fn can_manage_batch(&self, technical_staff_id: Option<&str>) -> Result<(), AppError> {
        match self.role {
            Role::SuperAdmin => Ok(()),
            Role::Admin if technical_staff_id == Some(self.user_id) => Ok(()),
            Role::Admin | Role::Student => Err(AppError::Forbidden),
        }
    }

    pub fn can_access_attendance_record(
        &self,
        student_id: &str,
        technical_staff_id: Option<&str>,
    ) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => technical_staff_id == Some(self.user_id),
            Role::Student => student_id == self.user_id,
        }
    }

    pub async fn can_access_attendance(
        &self,
        db: &PgPool,
        attendance_id: &str,
    ) -> Result<(String, Option<String>), AppError> {
        let mut conn = db.acquire().await?;
        self.can_access_attendance_conn(&mut conn, attendance_id).await
    }

    pub async fn can_access_attendance_conn(
        &self,
        conn: &mut PgConnection,
        attendance_id: &str,
    ) -> Result<(String, Option<String>), AppError> {
        let row = sqlx::query(
            "SELECT a.\"studentId\", b.technical_staff_id FROM \"AttendanceLog\" a JOIN \"Batch\" b ON a.\"batchId\"=b.batch_id WHERE a.attendance_log_id=$1",
        )
        .bind(attendance_id)
        .fetch_optional(&mut *conn)
        .await?
        .ok_or(AppError::NotFound)?;
        let student_id: String = row.try_get("studentId")?;
        let technical_staff_id: Option<String> = row.try_get("technical_staff_id")?;
        if !self.can_access_attendance_record(&student_id, technical_staff_id.as_deref()) {
            return Err(AppError::NotFound);
        }
        Ok((student_id, technical_staff_id))
    }

    /// Ensure every assignee is an active Student within the actor's Technical Staff Scope (and unique).
    pub async fn ensure_task_assignees_in_scope(
        &self,
        conn: &mut PgConnection,
        student_ids: &[String],
    ) -> Result<(), AppError> {
        self.require_staff()?;
        let mut seen = HashSet::with_capacity(student_ids.len());
        for sid in student_ids {
            if !seen.insert(sid) {
                return Err(AppError::Forbidden);
            }
        }
        let valid_count: i64 = match self.role {
            Role::SuperAdmin => {
                sqlx::query_scalar(
                    "SELECT COUNT(*) FROM \"User\" WHERE user_id = ANY($1) AND role::text='STUDENT' AND status::text='ACTIVE'",
                )
                .bind(student_ids)
                .fetch_one(&mut *conn)
                .await?
            }
            Role::Admin => {
                sqlx::query_scalar(
                    "SELECT COUNT(*) FROM \"User\" u JOIN \"Batch\" b ON u.\"batchId\"=b.batch_id WHERE u.user_id = ANY($1) AND u.role::text='STUDENT' AND u.status::text='ACTIVE' AND b.technical_staff_id=$2",
                )
                .bind(student_ids)
                .bind(self.user_id)
                .fetch_one(&mut *conn)
                .await?
            }
            Role::Student => return Err(AppError::Forbidden),
        };
        if valid_count != student_ids.len() as i64 {
            return Err(AppError::Forbidden);
        }
        Ok(())
    }

    /// Staff can manage/review a Task if Technical Head, creator, or Technical Staff of an unassigned task's batch.
    pub async fn can_manage_task_conn(
        &self,
        conn: &mut PgConnection,
        created_by_id: &str,
        origin: &str,
        batch_id: Option<&str>,
    ) -> Result<bool, AppError> {
        match self.role {
            Role::SuperAdmin => Ok(true),
            Role::Admin => {
                if created_by_id == self.user_id {
                    return Ok(true);
                }
                if origin != "UNASSIGNED" {
                    return Ok(false);
                }
                let ok: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM \"Batch\" WHERE batch_id=$1 AND technical_staff_id=$2)",
                )
                .bind(batch_id)
                .bind(self.user_id)
                .fetch_one(&mut *conn)
                .await?;
                Ok(ok)
            }
            Role::Student => Ok(false),
        }
    }

    /// Enforce role and Technical Staff Scope on direct-message recipients, matching `contacts`.
    pub async fn ensure_direct_recipients_in_scope(
        &self,
        conn: &mut PgConnection,
        sender_batch_id: Option<&str>,
        recipient_ids: &[String],
    ) -> Result<(), AppError> {
        if recipient_ids.is_empty() {
            return Ok(());
        }
        let rows = sqlx::query(
            "SELECT u.user_id AS id, u.role::text AS role, u.status::text AS status, u.\"batchId\", \
             EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id = $2 AND b.technical_staff_id = u.user_id) AS \"coordinatesSenderBatch\", \
             EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id = u.\"batchId\" AND b.technical_staff_id = $3) AS \"actorCoordinatesRecipientBatch\" \
             FROM \"User\" u WHERE u.user_id = ANY($1)",
        )
        .bind(recipient_ids)
        .bind(sender_batch_id)
        .bind(self.user_id)
        .fetch_all(&mut *conn)
        .await?;

        let recipients = rows
            .into_iter()
            .map(|row| Ok((row.try_get::<String, _>("id")?, row)))
            .collect::<std::result::Result<HashMap<_, _>, sqlx::Error>>()?;

        for rid in recipient_ids {
            let recipient = recipients.get(rid).ok_or(AppError::NotFound)?;
            let recipient_role_str: String = recipient.try_get("role")?;
            let recipient_status: String = recipient.try_get("status")?;
            let recipient_batch_id: Option<String> = recipient.try_get("batchId")?;

            let Some(recipient_role) = Role::parse(&recipient_role_str) else {
                return Err(if self.role == Role::Student {
                    AppError::Forbidden
                } else {
                    AppError::NotFound
                });
            };
            if recipient_status != "ACTIVE" {
                return Err(if self.role == Role::Student {
                    AppError::Forbidden
                } else {
                    AppError::NotFound
                });
            }

            let allowed = match self.role {
                Role::SuperAdmin => true,
                Role::Admin => match recipient_role {
                    Role::SuperAdmin | Role::Admin => true,
                    Role::Student => recipient.try_get("actorCoordinatesRecipientBatch")?,
                },
                Role::Student => match recipient_role {
                    Role::SuperAdmin => true,
                    Role::Admin => {
                        let coordinates_sender_batch: bool =
                            recipient.try_get("coordinatesSenderBatch")?;
                        sender_batch_id.is_none() || coordinates_sender_batch
                    }
                    Role::Student => {
                        sender_batch_id.is_some()
                            && recipient_batch_id.as_deref() == sender_batch_id
                    }
                },
            };

            if !allowed {
                return Err(AppError::Forbidden);
            }
        }
        Ok(())
    }

    pub async fn can_read_evidence(&self, db: &PgPool, key: &str) -> Result<bool, AppError> {
        let mut conn = db.acquire().await?;
        self.can_read_evidence_conn(&mut conn, key).await
    }

    /// A key is readable only when the caller owns or coordinates the record that references it.
    pub async fn can_read_evidence_conn(
        &self,
        conn: &mut PgConnection,
        key: &str,
    ) -> Result<bool, AppError> {
        let role = self.role_str();
        if let Some(rest) = key.strip_prefix("uploads/") {
            if rest.split('/').next() == Some(self.user_id) {
                return Ok(true);
            }
            let query = format!(
                "SELECT 1 FROM \"Message\" m JOIN \"Conversation\" c ON c.conversation_id=m.\"conversationId\" JOIN \"User\" u ON u.user_id=$2 WHERE m.\"attachmentKey\"=$1 AND {CONVERSATION_ACCESS_PREDICATE} LIMIT 1"
            );
            let in_message = sqlx::query(&query)
                .bind(key)
                .bind(self.user_id)
                .fetch_optional(&mut *conn)
                .await?;
            if in_message.is_some() {
                return Ok(true);
            }
            let in_inspection = sqlx::query(
                "SELECT 1 FROM \"InspectionItem\" ii JOIN \"Inspection\" i ON i.inspection_id=ii.\"inspectionId\" JOIN \"LabRoom\" r ON r.lab_room_id=i.\"roomId\" WHERE ii.\"photoKey\"=$1 AND (($3='SUPERADMIN') OR ($3='ADMIN' AND r.\"assignedAdminId\"=$2) OR ($3='STUDENT' AND (r.\"assignedStudentId\"=$2 OR i.\"inspectorId\"=$2))) LIMIT 1",
            )
            .bind(key)
            .bind(self.user_id)
            .bind(role)
            .fetch_optional(&mut *conn)
            .await?;
            if in_inspection.is_some() {
                return Ok(true);
            }
            let in_self_task = sqlx::query(
                "SELECT 1 FROM \"TaskSubmission\" ts JOIN \"TaskAssignment\" ta ON ta.task_assignment_id=ts.\"assignmentId\" JOIN \"Task\" t ON t.task_id=ta.\"taskId\" WHERE t.origin='UNASSIGNED' AND (ts.\"attachmentKeys\" @> jsonb_build_array($1::text) OR ts.\"attachmentKeys\" @> jsonb_build_array(jsonb_build_object('key', $1::text))) AND (ta.\"studentId\"=$2 OR t.\"createdById\"=$2 OR EXISTS (SELECT 1 FROM \"TaskAssignment\" teammate WHERE teammate.\"taskId\"=t.task_id AND teammate.\"studentId\"=$2) OR EXISTS (SELECT 1 FROM \"User\" u JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.user_id=ta.\"studentId\" AND b.technical_staff_id=$2) OR $3='SUPERADMIN') LIMIT 1",
            )
            .bind(key)
            .bind(self.user_id)
            .bind(role)
            .fetch_optional(&mut *conn)
            .await?;
            return Ok(in_self_task.is_some());
        }

        if key.starts_with("attendance/") {
            let row = sqlx::query(
                "SELECT 1 FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.batch_id=a.\"batchId\" WHERE (a.\"photoInKey\"=$1 OR a.\"photoOutKey\"=$1) AND (($3='SUPERADMIN') OR ($3='ADMIN' AND b.technical_staff_id=$2) OR ($3='STUDENT' AND a.\"studentId\"=$2)) LIMIT 1",
            )
            .bind(key)
            .bind(self.user_id)
            .bind(role)
            .fetch_optional(&mut *conn)
            .await?;
            return Ok(row.is_some());
        }

        if key.starts_with("tasks/") {
            let row = sqlx::query(
                "SELECT 1 FROM \"TaskSubmission\" ts JOIN \"TaskAssignment\" ta ON ta.task_assignment_id=ts.\"assignmentId\" JOIN \"Task\" t ON t.task_id=ta.\"taskId\" WHERE (ts.\"attachmentKeys\" @> jsonb_build_array($1::text) OR ts.\"attachmentKeys\" @> jsonb_build_array(jsonb_build_object('key', $1::text))) AND (ta.\"studentId\"=$2 OR t.\"createdById\"=$2 OR (t.origin='UNASSIGNED' AND EXISTS (SELECT 1 FROM \"TaskAssignment\" teammate WHERE teammate.\"taskId\"=t.task_id AND teammate.\"studentId\"=$2)) OR EXISTS (SELECT 1 FROM \"User\" u JOIN \"Batch\" b ON b.batch_id=u.\"batchId\" WHERE u.user_id=ta.\"studentId\" AND b.technical_staff_id=$2) OR $3='SUPERADMIN') LIMIT 1",
            )
            .bind(key)
            .bind(self.user_id)
            .bind(role)
            .fetch_optional(&mut *conn)
            .await?;
            return Ok(row.is_some());
        }

        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;
    use uuid::Uuid;

    fn session(sub: &str, role: &str, batch_id: Option<&str>) -> SessionPayload {
        SessionPayload {
            sub: sub.into(),
            email: format!("{sub}@test.local"),
            full_name: sub.into(),
            role: role.into(),
            batch_id: batch_id.map(str::to_string),
            token_version: 0,
        }
    }

    #[test]
    fn role_gates_and_technical_staff_id_enforce_least_privilege() {
        let stu_sess = session("stu-1", "STUDENT", Some("b-1"));
        let adm_sess = session("adm-1", "ADMIN", None);
        let sa_sess = session("sa-1", "SUPERADMIN", None);
        let bad_sess = session("x-1", "GUEST", None);

        assert!(matches!(
            ActorScope::from_session(&bad_sess),
            Err(AppError::Forbidden)
        ));

        let stu = ActorScope::from_session(&stu_sess).unwrap();
        let adm = ActorScope::from_session(&adm_sess).unwrap();
        let sa = ActorScope::from_session(&sa_sess).unwrap();

        assert!(stu.require_student().is_ok());
        assert!(stu.require_staff().is_err());
        assert!(stu.require_superadmin().is_err());
        assert_eq!(stu.technical_staff_id(), None);

        assert!(adm.require_staff().is_ok());
        assert!(adm.require_student().is_err());
        assert!(adm.require_superadmin().is_err());
        assert_eq!(adm.technical_staff_id(), Some("adm-1"));

        assert!(sa.require_staff().is_ok());
        assert!(sa.require_superadmin().is_ok());
        assert_eq!(sa.technical_staff_id(), None);
    }

    #[test]
    fn inspection_visibility_respects_role_and_assignment() {
        let adm_sess = session("adm-1", "ADMIN", None);
        let stu_sess = session("stu-1", "STUDENT", None);
        let sa_sess = session("sa-1", "SUPERADMIN", None);
        let adm = ActorScope::from_session(&adm_sess).unwrap();
        let stu = ActorScope::from_session(&stu_sess).unwrap();
        let sa = ActorScope::from_session(&sa_sess).unwrap();

        assert!(sa.can_view_inspection("other", None, None));
        assert!(adm.can_view_inspection("other", Some("adm-1"), None));
        assert!(!adm.can_view_inspection("other", Some("adm-2"), None));

        assert!(stu.can_view_inspection("stu-1", None, None));
        assert!(stu.can_view_inspection("other", None, Some("stu-1")));
        assert!(!stu.can_view_inspection("other", None, None));
    }

    #[test]
    fn lab_inspection_room_access_and_review_respect_role_and_open_policy() {
        let adm_sess = session("adm-1", "ADMIN", None);
        let stu_sess = session("stu-1", "STUDENT", None);
        let sa_sess = session("sa-1", "SUPERADMIN", None);
        let adm = ActorScope::from_session(&adm_sess).unwrap();
        let stu = ActorScope::from_session(&stu_sess).unwrap();
        let sa = ActorScope::from_session(&sa_sess).unwrap();

        // Technical Head can inspect, is assigned, and can review any room
        assert!(sa.can_inspect_room(None, None, false, false));
        assert!(sa.is_assigned_to_room(None, None));
        assert!(sa.can_review_inspection(None));

        // Technical Staff can inspect/review only assigned rooms; open policy does not grant other rooms
        assert!(adm.can_inspect_room(Some("adm-1"), None, true, false));
        assert!(!adm.can_inspect_room(Some("adm-2"), None, true, true));
        assert!(adm.is_assigned_to_room(Some("adm-1"), None));
        assert!(!adm.is_assigned_to_room(Some("adm-2"), None));
        assert!(adm.can_review_inspection(Some("adm-1")));
        assert!(!adm.can_review_inspection(Some("adm-2")));

        // Student can inspect assigned room even when open policy is off, or any active room when open
        assert!(stu.can_inspect_room(None, Some("stu-1"), true, false));
        assert!(!stu.can_inspect_room(None, Some("stu-2"), true, false));
        assert!(stu.can_inspect_room(None, None, true, true));
        assert!(!stu.can_inspect_room(None, None, false, true));
        assert!(stu.is_assigned_to_room(None, Some("stu-1")));
        assert!(!stu.is_assigned_to_room(None, Some("stu-2")));
        assert!(!stu.can_review_inspection(None));

        // Batch coordination gate
        assert!(sa.can_manage_batch(Some("adm-1")).is_ok());
        assert!(sa.can_manage_batch(None).is_ok());
        assert!(matches!(adm.can_manage_batch(None), Err(AppError::Forbidden)));
        assert!(adm.can_manage_batch(Some("adm-1")).is_ok());
        assert!(matches!(
            adm.can_manage_batch(Some("adm-2")),
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            stu.can_manage_batch(Some("adm-1")),
            Err(AppError::Forbidden)
        ));
    }

    #[tokio::test]
    async fn sql_scope_enforces_staff_and_evidence_isolation() {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into()
        });
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .expect("local Postgres must be reachable for SQL scope tests");
        let mut tx = pool.begin().await.unwrap();

        let tag = Uuid::new_v4().to_string();
        let coord1 = format!("scope-coord1-{tag}");
        let coord2 = format!("scope-coord2-{tag}");
        let stu1 = format!("scope-stu1-{tag}");
        let stu2 = format!("scope-stu2-{tag}");
        let sa = format!("scope-sa-{tag}");
        let batch1 = format!("scope-batch1-{tag}");
        let room1 = format!("scope-room1-{tag}");
        let unit1 = format!("scope-unit1-{tag}");
        let insp1 = format!("scope-insp1-{tag}");
        let att1 = format!("scope-att1-{tag}");
        let task1 = format!("scope-task1-{tag}");
        let assign1 = format!("scope-assign1-{tag}");
        let conv1 = format!("scope-conv1-{tag}");

        for (id, role) in [
            (&coord1, "ADMIN"),
            (&coord2, "ADMIN"),
            (&stu1, "STUDENT"),
            (&stu2, "STUDENT"),
            (&sa, "SUPERADMIN"),
        ] {
            sqlx::query(
                "INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"updatedAt\") VALUES ($1,$2,'hash',$1,$3::\"Role\",'ACTIVE',NOW())",
            )
            .bind(id)
            .bind(format!("{id}@test.local"))
            .bind(role)
            .execute(&mut *tx)
            .await
            .unwrap();
        }

        sqlx::query(
            "INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",technical_staff_id,\"updatedAt\") VALUES ($1,$2,'A','2026-2027',$3,NOW())",
        )
        .bind(&batch1)
        .bind(format!("Batch-{tag}"))
        .bind(&coord1)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query("UPDATE \"User\" SET \"batchId\"=$1 WHERE user_id=$2")
            .bind(&batch1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO \"LabRoom\" (lab_room_id,name,building,\"assignedAdminId\") VALUES ($1,$2,'Main',$3)",
        )
        .bind(&room1)
        .bind(format!("Room-{tag}"))
        .bind(&coord1)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query("INSERT INTO \"ComputerUnit\" (computer_unit_id,\"roomId\",\"unitCode\") VALUES ($1,$2,'PC-01')")
            .bind(&unit1)
            .bind(&room1)
            .execute(&mut *tx)
            .await
            .unwrap();

        let insp_photo = format!("uploads/other-{tag}/insp.jpg");
        sqlx::query("INSERT INTO \"Inspection\" (inspection_id,\"roomId\",\"inspectorId\") VALUES ($1,$2,$3)")
            .bind(&insp1)
            .bind(&room1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO \"InspectionItem\" (inspection_item_id,\"inspectionId\",\"unitId\",condition,\"photoKey\") VALUES ($1,$2,$3,'FUNCTIONING',$4)",
        )
        .bind(format!("scope-item-{tag}"))
        .bind(&insp1)
        .bind(&unit1)
        .bind(&insp_photo)
        .execute(&mut *tx)
        .await
        .unwrap();

        let att_photo = format!("attendance/{tag}.jpg");
        sqlx::query(
            "INSERT INTO \"AttendanceLog\" (attendance_log_id,\"studentId\",\"batchId\",\"shiftDate\",\"timeIn\",\"photoInKey\",\"updatedAt\") VALUES ($1,$2,$3,NOW(),NOW(),$4,NOW())",
        )
        .bind(&att1)
        .bind(&stu1)
        .bind(&batch1)
        .bind(&att_photo)
        .execute(&mut *tx)
        .await
        .unwrap();

        let task_key = format!("tasks/{tag}.pdf");
        sqlx::query(
            "INSERT INTO \"Task\" (task_id,title,instructions,origin,deadline,\"batchId\",\"createdById\",\"updatedAt\") VALUES ($1,'T','I','UNASSIGNED',NOW(),$2,$3,NOW())",
        )
        .bind(&task1)
        .bind(&batch1)
        .bind(&stu1)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO \"TaskAssignment\" (task_assignment_id,\"taskId\",\"studentId\",\"updatedAt\") VALUES ($1,$2,$3,NOW())",
        )
        .bind(&assign1)
        .bind(&task1)
        .bind(&stu1)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO \"TaskSubmission\" (task_submission_id,\"assignmentId\",summary,\"attachmentKeys\") VALUES ($1,$2,'done',jsonb_build_array($3::text))",
        )
        .bind(format!("scope-sub-{tag}"))
        .bind(&assign1)
        .bind(&task_key)
        .execute(&mut *tx)
        .await
        .unwrap();

        let msg_key = format!("uploads/sender-{tag}/msg.png");
        sqlx::query("INSERT INTO \"Conversation\" (conversation_id,type,\"updatedAt\") VALUES ($1,'DIRECT',NOW())")
            .bind(&conv1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\") VALUES ($1,$2,$3)")
            .bind(format!("scope-cm-{tag}"))
            .bind(&conv1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO \"Message\" (message_id,\"conversationId\",\"senderId\",body,\"attachmentKey\") VALUES ($1,$2,$3,'hi',$4)")
            .bind(format!("scope-msg-{tag}"))
            .bind(&conv1)
            .bind(&stu1)
            .bind(&msg_key)
            .execute(&mut *tx)
            .await
            .unwrap();

        let s_coord1 = session(&coord1, "ADMIN", None);
        let s_coord2 = session(&coord2, "ADMIN", None);
        let s_stu1 = session(&stu1, "STUDENT", Some(&batch1));
        let s_stu2 = session(&stu2, "STUDENT", None);
        let s_sa = session(&sa, "SUPERADMIN", None);

        let a_c1 = ActorScope::from_session(&s_coord1).unwrap();
        let a_c2 = ActorScope::from_session(&s_coord2).unwrap();
        let a_s1 = ActorScope::from_session(&s_stu1).unwrap();
        let a_s2 = ActorScope::from_session(&s_stu2).unwrap();
        let a_sa = ActorScope::from_session(&s_sa).unwrap();

        // 4-domain evidence read isolation
        let own_upload = format!("uploads/{stu1}/self.jpg");
        assert!(a_s1.can_read_evidence_conn(&mut tx, &own_upload).await.unwrap());
        assert!(!a_s2.can_read_evidence_conn(&mut tx, &own_upload).await.unwrap());

        assert!(a_s1.can_read_evidence_conn(&mut tx, &msg_key).await.unwrap());
        assert!(!a_s2.can_read_evidence_conn(&mut tx, &msg_key).await.unwrap());

        assert!(a_c1.can_read_evidence_conn(&mut tx, &insp_photo).await.unwrap());
        assert!(!a_c2.can_read_evidence_conn(&mut tx, &insp_photo).await.unwrap());
        assert!(a_s1.can_read_evidence_conn(&mut tx, &insp_photo).await.unwrap());
        assert!(!a_s2.can_read_evidence_conn(&mut tx, &insp_photo).await.unwrap());

        assert!(a_c1.can_read_evidence_conn(&mut tx, &att_photo).await.unwrap());
        assert!(!a_c2.can_read_evidence_conn(&mut tx, &att_photo).await.unwrap());
        assert!(a_s1.can_read_evidence_conn(&mut tx, &att_photo).await.unwrap());
        assert!(!a_s2.can_read_evidence_conn(&mut tx, &att_photo).await.unwrap());

        assert!(a_c1.can_read_evidence_conn(&mut tx, &task_key).await.unwrap());
        assert!(!a_c2.can_read_evidence_conn(&mut tx, &task_key).await.unwrap());
        assert!(a_s1.can_read_evidence_conn(&mut tx, &task_key).await.unwrap());
        assert!(!a_s2.can_read_evidence_conn(&mut tx, &task_key).await.unwrap());
        assert!(a_sa.can_read_evidence_conn(&mut tx, &task_key).await.unwrap());

        // Direct-message recipient scope (Technical Staff, Student, Technical Head)
        // Technical Staff 1 can message in-scope Student 1, other Technical Staff members, and Technical Head,
        // but NOT out-of-scope Student 2 (no batch) or a student in another Technical Staff's batch.
        let batch2 = format!("scope-batch2-{tag}");
        let stu3 = format!("scope-stu3-{tag}");
        let stu4 = format!("scope-stu4-{tag}");
        sqlx::query(
            "INSERT INTO \"Batch\" (batch_id,name,section,\"academicYear\",technical_staff_id,\"updatedAt\") VALUES ($1,$2,'B','2026-2027',$3,NOW())",
        )
        .bind(&batch2)
        .bind(format!("Batch2-{tag}"))
        .bind(&coord2)
        .execute(&mut *tx)
        .await
        .unwrap();
        for id in [&stu3, &stu4] {
            let bid = if id == &stu3 { &batch2 } else { &batch1 };
            sqlx::query(
                "INSERT INTO \"User\" (user_id,email,\"passwordHash\",\"fullName\",role,status,\"batchId\",\"updatedAt\") VALUES ($1,$2,'hash',$1,'STUDENT'::\"Role\",'ACTIVE',$3,NOW())",
            )
            .bind(id)
            .bind(format!("{id}@test.local"))
            .bind(bid)
            .execute(&mut *tx)
            .await
            .unwrap();
        }

        assert!(a_c1
            .ensure_direct_recipients_in_scope(&mut tx, None, std::slice::from_ref(&stu1))
            .await
            .is_ok());
        assert!(a_c1
            .ensure_direct_recipients_in_scope(&mut tx, None, std::slice::from_ref(&coord2))
            .await
            .is_ok());
        assert!(a_c1
            .ensure_direct_recipients_in_scope(&mut tx, None, std::slice::from_ref(&sa))
            .await
            .is_ok());
        assert!(matches!(
            a_c1.ensure_direct_recipients_in_scope(&mut tx, None, std::slice::from_ref(&stu2))
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            a_c1.ensure_direct_recipients_in_scope(&mut tx, None, std::slice::from_ref(&stu3))
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(a_sa
            .ensure_direct_recipients_in_scope(&mut tx, None, &[stu1.clone(), stu2.clone(), stu3.clone(), coord1.clone()])
            .await
            .is_ok());
        assert!(a_s1
            .ensure_direct_recipients_in_scope(&mut tx, Some(&batch1), &[stu4.clone(), coord1.clone(), sa.clone()])
            .await
            .is_ok());
        assert!(matches!(
            a_s1.ensure_direct_recipients_in_scope(&mut tx, Some(&batch1), std::slice::from_ref(&coord2))
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            a_s1.ensure_direct_recipients_in_scope(&mut tx, Some(&batch1), std::slice::from_ref(&stu3))
                .await,
            Err(AppError::Forbidden)
        ));

        // Lab Inspection list query scoping
        let room2 = format!("scope-room2-{tag}");
        let insp2 = format!("scope-insp2-{tag}");
        sqlx::query(
            "INSERT INTO \"LabRoom\" (lab_room_id,name,building,\"assignedAdminId\",\"assignedStudentId\") VALUES ($1,$2,'Main',$3,$4)",
        )
        .bind(&room2)
        .bind(format!("Room2-{tag}"))
        .bind(&coord2)
        .bind(&stu2)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("INSERT INTO \"Inspection\" (inspection_id,\"roomId\",\"inspectorId\") VALUES ($1,$2,$3)")
            .bind(&insp2)
            .bind(&room2)
            .bind(&stu2)
            .execute(&mut *tx)
            .await
            .unwrap();

        let count_for = |actor: &ActorScope<'_>, allow_open: bool| {
            let mut qb = QueryBuilder::new(
                "SELECT COUNT(*) FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.lab_room_id=i.\"roomId\" WHERE i.inspection_id IN (",
            );
            qb.push_bind(insp1.clone())
                .push(", ")
                .push_bind(insp2.clone())
                .push(")");
            actor.push_inspection_list_scope(&mut qb, "i", "r", allow_open);
            qb
        };
        let c1_count: i64 = count_for(&a_c1, false)
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        let s1_closed_count: i64 = count_for(&a_s1, false)
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        let s1_open_count: i64 = count_for(&a_s1, true)
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        let sa_count: i64 = count_for(&a_sa, false)
            .build_query_scalar()
            .fetch_one(&mut *tx)
            .await
            .unwrap();

        assert_eq!(c1_count, 1);
        assert_eq!(s1_closed_count, 0);
        assert_eq!(s1_open_count, 1);
        assert_eq!(sa_count, 2);

        // Task list query scoping: creator, unassigned batch-coordinated, assigned student, superadmin
        let task_assigned_c2 = format!("scope-task-c2-{tag}");
        let task_unassigned_b2 = format!("scope-task-b2-{tag}");
        sqlx::query(
            "INSERT INTO \"Task\" (task_id,title,instructions,origin,deadline,\"batchId\",\"createdById\",\"updatedAt\") VALUES ($1,'C2','I','ASSIGNED',NOW(),$2,$3,NOW())",
        )
        .bind(&task_assigned_c2)
        .bind(&batch2)
        .bind(&coord2)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO \"Task\" (task_id,title,instructions,origin,deadline,\"batchId\",\"createdById\",\"updatedAt\") VALUES ($1,'B2','I','UNASSIGNED',NOW(),$2,$3,NOW())",
        )
        .bind(&task_unassigned_b2)
        .bind(&batch2)
        .bind(&stu3)
        .execute(&mut *tx)
        .await
        .unwrap();

        let task_count_for = |actor: &ActorScope<'_>| {
            let mut qb = QueryBuilder::new("SELECT COUNT(*) FROM \"Task\" t WHERE t.task_id IN (");
            qb.push_bind(task1.clone())
                .push(", ")
                .push_bind(task_assigned_c2.clone())
                .push(", ")
                .push_bind(task_unassigned_b2.clone())
                .push(")");
            actor.push_task_scope(&mut qb, "t");
            qb
        };
        assert_eq!(
            task_count_for(&a_c1)
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            task_count_for(&a_c2)
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            2
        );
        assert_eq!(
            task_count_for(&a_s1)
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            task_count_for(&a_s2)
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            0
        );
        assert_eq!(
            task_count_for(&a_sa)
                .build_query_scalar::<i64>()
                .fetch_one(&mut *tx)
                .await
                .unwrap(),
            3
        );

        // Task assignee scope validation (create)
        assert!(a_c1
            .ensure_task_assignees_in_scope(&mut tx, &[stu1.clone(), stu4.clone()])
            .await
            .is_ok());
        assert!(matches!(
            a_c1.ensure_task_assignees_in_scope(&mut tx, &[stu1.clone(), stu1.clone()])
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            a_c1.ensure_task_assignees_in_scope(&mut tx, std::slice::from_ref(&stu3))
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            a_c1.ensure_task_assignees_in_scope(&mut tx, std::slice::from_ref(&stu2))
                .await,
            Err(AppError::Forbidden)
        ));
        assert!(a_sa
            .ensure_task_assignees_in_scope(&mut tx, &[stu1.clone(), stu2.clone(), stu3.clone()])
            .await
            .is_ok());
        assert!(matches!(
            a_s1.ensure_task_assignees_in_scope(&mut tx, std::slice::from_ref(&stu1))
                .await,
            Err(AppError::Forbidden)
        ));

        // Task record management access (get_one / review)
        assert!(a_c1
            .can_manage_task_conn(&mut tx, &stu1, "UNASSIGNED", Some(&batch1))
            .await
            .unwrap());
        assert!(!a_c1
            .can_manage_task_conn(&mut tx, &stu3, "UNASSIGNED", Some(&batch2))
            .await
            .unwrap());
        assert!(!a_c1
            .can_manage_task_conn(&mut tx, &coord2, "ASSIGNED", Some(&batch1))
            .await
            .unwrap());
        assert!(a_c2
            .can_manage_task_conn(&mut tx, &coord2, "ASSIGNED", Some(&batch2))
            .await
            .unwrap());
        assert!(a_sa
            .can_manage_task_conn(&mut tx, &coord2, "ASSIGNED", Some(&batch2))
            .await
            .unwrap());
        assert!(!a_s1
            .can_manage_task_conn(&mut tx, &stu1, "UNASSIGNED", Some(&batch1))
            .await
            .unwrap());

        // Duty Shift record access checks (attendance::correct / escalate / accreditation_pdf)
        assert!(a_c1.can_access_attendance_record(&stu1, Some(&coord1)));
        assert!(!a_c2.can_access_attendance_record(&stu1, Some(&coord1)));
        assert!(a_s1.can_access_attendance_record(&stu1, Some(&coord1)));
        assert!(!a_s2.can_access_attendance_record(&stu1, Some(&coord1)));
        assert!(a_sa.can_access_attendance_record(&stu1, Some(&coord1)));

        assert_eq!(
            a_c1.can_access_attendance_conn(&mut tx, &att1).await.unwrap(),
            (stu1.clone(), Some(coord1.clone()))
        );
        assert_eq!(
            a_s1.can_access_attendance_conn(&mut tx, &att1).await.unwrap(),
            (stu1.clone(), Some(coord1.clone()))
        );
        assert_eq!(
            a_sa.can_access_attendance_conn(&mut tx, &att1).await.unwrap(),
            (stu1.clone(), Some(coord1.clone()))
        );
        assert!(matches!(
            a_c2.can_access_attendance_conn(&mut tx, &att1).await,
            Err(AppError::NotFound)
        ));
        assert!(matches!(
            a_s2.can_access_attendance_conn(&mut tx, &att1).await,
            Err(AppError::NotFound)
        ));
    }
}
