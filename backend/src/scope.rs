use crate::auth::SessionPayload;
use crate::error::AppError;
use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder, Row};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Student,
    Admin,
    SuperAdmin,
}

/// Deep authorization and coordinator-scope module enforcing role gates,
/// batch/room isolation, and cross-domain evidence read access.
#[derive(Clone, Debug)]
pub struct ActorScope<'a> {
    pub user_id: &'a str,
    pub role: Role,
}

impl<'a> ActorScope<'a> {
    pub fn from_session(user: &'a SessionPayload) -> Result<Self, AppError> {
        let role = match user.role.as_str() {
            "STUDENT" => Role::Student,
            "ADMIN" => Role::Admin,
            "SUPERADMIN" => Role::SuperAdmin,
            _ => return Err(AppError::Forbidden),
        };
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

    pub fn coordinator_id(&self) -> Option<&'a str> {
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
        if let Some(coordinator_id) = self.coordinator_id() {
            qb.push(format!(" AND {batch_alias}.\"coordinatorId\" = "));
            qb.push_bind(coordinator_id.to_string());
        }
    }

    pub fn push_room_scope(&self, qb: &mut QueryBuilder<'_, Postgres>, room_alias: &str) {
        if let Some(coordinator_id) = self.coordinator_id() {
            qb.push(format!(" AND {room_alias}.\"assignedAdminId\" = "));
            qb.push_bind(coordinator_id.to_string());
        }
    }

    pub fn can_view_inspection(
        &self,
        inspector_id: &str,
        assigned_admin_id: Option<&str>,
        assigned_student_id: Option<&str>,
        allow_open_lab_inspections: bool,
    ) -> bool {
        match self.role {
            Role::SuperAdmin => true,
            Role::Admin => assigned_admin_id == Some(self.user_id),
            Role::Student => {
                inspector_id == self.user_id
                    || assigned_student_id == Some(self.user_id)
                    || allow_open_lab_inspections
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

    pub fn can_coordinate_batch(&self, coordinator_id: &str) -> Result<(), AppError> {
        match self.role {
            Role::SuperAdmin => Ok(()),
            Role::Admin if coordinator_id == self.user_id => Ok(()),
            Role::Admin | Role::Student => Err(AppError::Forbidden),
        }
    }

    /// Enforce role and Coordinator Scope on direct-message recipients, matching `contacts`.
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
            "SELECT u.id, u.role::text AS role, u.status::text AS status, u.\"batchId\", \
             EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id = $2 AND b.\"coordinatorId\" = u.id) AS \"coordinatesSenderBatch\", \
             EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id = u.\"batchId\" AND b.\"coordinatorId\" = $3) AS \"actorCoordinatesRecipientBatch\" \
             FROM \"User\" u WHERE u.id = ANY($1)",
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
            let recipient_role: String = recipient.try_get("role")?;
            let recipient_status: String = recipient.try_get("status")?;
            let recipient_batch_id: Option<String> = recipient.try_get("batchId")?;

            if recipient_status != "ACTIVE"
                || !matches!(recipient_role.as_str(), "SUPERADMIN" | "ADMIN" | "STUDENT")
            {
                return Err(if self.role == Role::Student {
                    AppError::Forbidden
                } else {
                    AppError::NotFound
                });
            }

            let allowed = match self.role {
                Role::SuperAdmin => true,
                Role::Admin => match recipient_role.as_str() {
                    "SUPERADMIN" | "ADMIN" => true,
                    "STUDENT" => recipient.try_get("actorCoordinatesRecipientBatch")?,
                    _ => false,
                },
                Role::Student => match recipient_role.as_str() {
                    "SUPERADMIN" => true,
                    "ADMIN" => {
                        let coordinates_sender_batch: bool =
                            recipient.try_get("coordinatesSenderBatch")?;
                        sender_batch_id.is_none() || coordinates_sender_batch
                    }
                    "STUDENT" => {
                        sender_batch_id.is_some()
                            && recipient_batch_id.as_deref() == sender_batch_id
                    }
                    _ => false,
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
            let in_message = sqlx::query(
                "SELECT 1 FROM \"Message\" m JOIN \"ConversationMember\" cm ON cm.\"conversationId\"=m.\"conversationId\" WHERE m.\"attachmentKey\"=$1 AND cm.\"userId\"=$2 LIMIT 1",
            )
            .bind(key)
            .bind(self.user_id)
            .fetch_optional(&mut *conn)
            .await?;
            if in_message.is_some() {
                return Ok(true);
            }
            let in_inspection = sqlx::query(
                "SELECT 1 FROM \"InspectionItem\" ii JOIN \"Inspection\" i ON i.id=ii.\"inspectionId\" JOIN \"LabRoom\" r ON r.id=i.\"roomId\" WHERE ii.\"photoKey\"=$1 AND (($3='SUPERADMIN') OR ($3='ADMIN' AND r.\"assignedAdminId\"=$2) OR ($3='STUDENT' AND (r.\"assignedStudentId\"=$2 OR i.\"inspectorId\"=$2))) LIMIT 1",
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
                "SELECT 1 FROM \"TaskSubmission\" ts JOIN \"TaskAssignment\" ta ON ta.id=ts.\"assignmentId\" JOIN \"Task\" t ON t.id=ta.\"taskId\" WHERE t.origin='UNASSIGNED' AND (ts.\"attachmentKeys\" @> jsonb_build_array($1::text) OR ts.\"attachmentKeys\" @> jsonb_build_array(jsonb_build_object('key', $1::text))) AND (ta.\"studentId\"=$2 OR t.\"createdById\"=$2 OR EXISTS (SELECT 1 FROM \"TaskAssignment\" teammate WHERE teammate.\"taskId\"=t.id AND teammate.\"studentId\"=$2) OR EXISTS (SELECT 1 FROM \"User\" u JOIN \"Batch\" b ON b.id=u.\"batchId\" WHERE u.id=ta.\"studentId\" AND b.\"coordinatorId\"=$2) OR $3='SUPERADMIN') LIMIT 1",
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
                "SELECT 1 FROM \"AttendanceLog\" a JOIN \"Batch\" b ON b.id=a.\"batchId\" WHERE (a.\"photoInKey\"=$1 OR a.\"photoOutKey\"=$1) AND (($3='SUPERADMIN') OR ($3='ADMIN' AND b.\"coordinatorId\"=$2) OR ($3='STUDENT' AND a.\"studentId\"=$2)) LIMIT 1",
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
                "SELECT 1 FROM \"TaskSubmission\" ts JOIN \"TaskAssignment\" ta ON ta.id=ts.\"assignmentId\" JOIN \"Task\" t ON t.id=ta.\"taskId\" WHERE (ts.\"attachmentKeys\" @> jsonb_build_array($1::text) OR ts.\"attachmentKeys\" @> jsonb_build_array(jsonb_build_object('key', $1::text))) AND (ta.\"studentId\"=$2 OR t.\"createdById\"=$2 OR (t.origin='UNASSIGNED' AND EXISTS (SELECT 1 FROM \"TaskAssignment\" teammate WHERE teammate.\"taskId\"=t.id AND teammate.\"studentId\"=$2)) OR EXISTS (SELECT 1 FROM \"User\" u JOIN \"Batch\" b ON b.id=u.\"batchId\" WHERE u.id=ta.\"studentId\" AND b.\"coordinatorId\"=$2) OR $3='SUPERADMIN') LIMIT 1",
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
    fn role_gates_and_coordinator_id_enforce_least_privilege() {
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
        assert_eq!(stu.coordinator_id(), None);

        assert!(adm.require_staff().is_ok());
        assert!(adm.require_student().is_err());
        assert!(adm.require_superadmin().is_err());
        assert_eq!(adm.coordinator_id(), Some("adm-1"));

        assert!(sa.require_staff().is_ok());
        assert!(sa.require_superadmin().is_ok());
        assert_eq!(sa.coordinator_id(), None);
    }

    #[test]
    fn inspection_visibility_respects_role_and_open_policy() {
        let adm_sess = session("adm-1", "ADMIN", None);
        let stu_sess = session("stu-1", "STUDENT", None);
        let sa_sess = session("sa-1", "SUPERADMIN", None);
        let adm = ActorScope::from_session(&adm_sess).unwrap();
        let stu = ActorScope::from_session(&stu_sess).unwrap();
        let sa = ActorScope::from_session(&sa_sess).unwrap();

        assert!(sa.can_view_inspection("other", None, None, false));
        assert!(adm.can_view_inspection("other", Some("adm-1"), None, false));
        assert!(!adm.can_view_inspection("other", Some("adm-2"), None, true));

        assert!(stu.can_view_inspection("stu-1", None, None, false));
        assert!(stu.can_view_inspection("other", None, Some("stu-1"), false));
        assert!(!stu.can_view_inspection("other", None, None, false));
        assert!(stu.can_view_inspection("other", None, None, true));
    }

    #[test]
    fn lab_inspection_room_access_and_review_respect_role_and_open_policy() {
        let adm_sess = session("adm-1", "ADMIN", None);
        let stu_sess = session("stu-1", "STUDENT", None);
        let sa_sess = session("sa-1", "SUPERADMIN", None);
        let adm = ActorScope::from_session(&adm_sess).unwrap();
        let stu = ActorScope::from_session(&stu_sess).unwrap();
        let sa = ActorScope::from_session(&sa_sess).unwrap();

        // System Owner can inspect, is assigned, and can review any room
        assert!(sa.can_inspect_room(None, None, false, false));
        assert!(sa.is_assigned_to_room(None, None));
        assert!(sa.can_review_inspection(None));

        // Coordinator can inspect/review only assigned rooms; open policy does not grant other rooms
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
        assert!(sa.can_coordinate_batch("adm-1").is_ok());
        assert!(adm.can_coordinate_batch("adm-1").is_ok());
        assert!(matches!(
            adm.can_coordinate_batch("adm-2"),
            Err(AppError::Forbidden)
        ));
        assert!(matches!(
            stu.can_coordinate_batch("adm-1"),
            Err(AppError::Forbidden)
        ));
    }

    #[tokio::test]
    async fn sql_scope_enforces_coordinator_and_evidence_isolation() {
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
                "INSERT INTO \"User\" (id,email,\"passwordHash\",\"fullName\",role,status,\"updatedAt\") VALUES ($1,$2,'hash',$1,$3::\"Role\",'ACTIVE',NOW())",
            )
            .bind(id)
            .bind(format!("{id}@test.local"))
            .bind(role)
            .execute(&mut *tx)
            .await
            .unwrap();
        }

        sqlx::query(
            "INSERT INTO \"Batch\" (id,name,section,\"academicYear\",\"coordinatorId\",\"updatedAt\") VALUES ($1,$2,'A','2026-2027',$3,NOW())",
        )
        .bind(&batch1)
        .bind(format!("Batch-{tag}"))
        .bind(&coord1)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query("UPDATE \"User\" SET \"batchId\"=$1 WHERE id=$2")
            .bind(&batch1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();

        sqlx::query(
            "INSERT INTO \"LabRoom\" (id,name,building,\"assignedAdminId\") VALUES ($1,$2,'Main',$3)",
        )
        .bind(&room1)
        .bind(format!("Room-{tag}"))
        .bind(&coord1)
        .execute(&mut *tx)
        .await
        .unwrap();

        sqlx::query("INSERT INTO \"ComputerUnit\" (id,\"roomId\",\"unitCode\") VALUES ($1,$2,'PC-01')")
            .bind(&unit1)
            .bind(&room1)
            .execute(&mut *tx)
            .await
            .unwrap();

        let insp_photo = format!("uploads/other-{tag}/insp.jpg");
        sqlx::query("INSERT INTO \"Inspection\" (id,\"roomId\",\"inspectorId\") VALUES ($1,$2,$3)")
            .bind(&insp1)
            .bind(&room1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query(
            "INSERT INTO \"InspectionItem\" (id,\"inspectionId\",\"unitId\",condition,\"photoKey\") VALUES ($1,$2,$3,'FUNCTIONING',$4)",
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
            "INSERT INTO \"AttendanceLog\" (id,\"studentId\",\"batchId\",\"shiftDate\",\"timeIn\",\"photoInKey\",\"updatedAt\") VALUES ($1,$2,$3,NOW(),NOW(),$4,NOW())",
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
            "INSERT INTO \"Task\" (id,title,instructions,origin,deadline,\"batchId\",\"createdById\",\"updatedAt\") VALUES ($1,'T','I','UNASSIGNED',NOW(),$2,$3,NOW())",
        )
        .bind(&task1)
        .bind(&batch1)
        .bind(&stu1)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO \"TaskAssignment\" (id,\"taskId\",\"studentId\",\"updatedAt\") VALUES ($1,$2,$3,NOW())",
        )
        .bind(&assign1)
        .bind(&task1)
        .bind(&stu1)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO \"TaskSubmission\" (id,\"assignmentId\",summary,\"attachmentKeys\") VALUES ($1,$2,'done',jsonb_build_array($3::text))",
        )
        .bind(format!("scope-sub-{tag}"))
        .bind(&assign1)
        .bind(&task_key)
        .execute(&mut *tx)
        .await
        .unwrap();

        let msg_key = format!("uploads/sender-{tag}/msg.png");
        sqlx::query("INSERT INTO \"Conversation\" (id,type,\"updatedAt\") VALUES ($1,'DIRECT',NOW())")
            .bind(&conv1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO \"ConversationMember\" (id,\"conversationId\",\"userId\") VALUES ($1,$2,$3)")
            .bind(format!("scope-cm-{tag}"))
            .bind(&conv1)
            .bind(&stu1)
            .execute(&mut *tx)
            .await
            .unwrap();
        sqlx::query("INSERT INTO \"Message\" (id,\"conversationId\",\"senderId\",body,\"attachmentKey\") VALUES ($1,$2,$3,'hi',$4)")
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

        // Direct-message recipient scope (Coordinator, Student, System Owner)
        // Coordinator 1 can message in-scope Student 1, other Coordinators, and System Owner,
        // but NOT out-of-scope Student 2 (no batch) or a student in another Coordinator's batch.
        let batch2 = format!("scope-batch2-{tag}");
        let stu3 = format!("scope-stu3-{tag}");
        let stu4 = format!("scope-stu4-{tag}");
        sqlx::query(
            "INSERT INTO \"Batch\" (id,name,section,\"academicYear\",\"coordinatorId\",\"updatedAt\") VALUES ($1,$2,'B','2026-2027',$3,NOW())",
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
                "INSERT INTO \"User\" (id,email,\"passwordHash\",\"fullName\",role,status,\"batchId\",\"updatedAt\") VALUES ($1,$2,'hash',$1,'STUDENT'::\"Role\",'ACTIVE',$3,NOW())",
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
            "INSERT INTO \"LabRoom\" (id,name,building,\"assignedAdminId\",\"assignedStudentId\") VALUES ($1,$2,'Main',$3,$4)",
        )
        .bind(&room2)
        .bind(format!("Room2-{tag}"))
        .bind(&coord2)
        .bind(&stu2)
        .execute(&mut *tx)
        .await
        .unwrap();
        sqlx::query("INSERT INTO \"Inspection\" (id,\"roomId\",\"inspectorId\") VALUES ($1,$2,$3)")
            .bind(&insp2)
            .bind(&room2)
            .bind(&stu2)
            .execute(&mut *tx)
            .await
            .unwrap();

        let count_for = |actor: &ActorScope<'_>, allow_open: bool| {
            let mut qb = QueryBuilder::new(
                "SELECT COUNT(*) FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.id=i.\"roomId\" WHERE i.id IN (",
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
    }
}
