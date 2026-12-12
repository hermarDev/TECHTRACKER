use crate::auth::{sign_session_jwt, SessionPayload};
use crate::config::Config;
use crate::duty::tests::test_pool;
use crate::state::AppState;
use axum::body::{to_bytes, Body};
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use sqlx::PgPool;
use std::net::SocketAddr;
use tower::ServiceExt;
use uuid::Uuid;

struct Fixture {
    db: PgPool,
    app: Router,
    config: Config,
}

impl Fixture {
    async fn new() -> Self {
        let db = test_pool(3).await;
        let config = Config {
            database_url: String::new(),
            jwt_secret: "notification-test-secret".into(),
            app_url: "http://localhost:3219".into(),
            env: "test".into(),
            mail: None,
            storage_root: std::env::temp_dir(),
        };
        let app = crate::routes::router().with_state(AppState::new(config.clone(), db.clone()));
        Self { db, app, config }
    }

    async fn user(&self, role: &str, status: &str, batch: Option<&str>) -> SessionPayload {
        let id = Uuid::new_v4().to_string();
        let email = format!("{id}@test.local");
        sqlx::query(
            r#"INSERT INTO "User" (user_id,email,"passwordHash","fullName",role,status,"batchId","updatedAt")
               VALUES ($1,$2,'unused-test-hash',$1,$3::"Role",$4::"UserStatus",$5,NOW())"#,
        )
        .bind(&id).bind(&email).bind(role).bind(status).bind(batch)
        .execute(&self.db).await.unwrap();
        SessionPayload {
            full_name: id.clone(),
            sub: id,
            email,
            role: role.into(),
            batch_id: batch.map(str::to_owned),
            token_version: 0,
        }
    }

    async fn batch(&self, staff: &SessionPayload, active: bool) -> String {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            r#"INSERT INTO "Batch" (batch_id,name,section,"academicYear",technical_staff_id,"isActive","updatedAt")
               VALUES ($1,$1,'A','2026-2027',$2,$3,NOW())"#,
        )
        .bind(&id).bind(&staff.sub).bind(active).execute(&self.db).await.unwrap();
        id
    }

    async fn room(
        &self,
        staff: &SessionPayload,
        student: Option<&SessionPayload>,
        active: bool,
    ) -> String {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            r#"INSERT INTO "LabRoom" (lab_room_id,name,building,"assignedAdminId","assignedStudentId","isActive")
               VALUES ($1,$1,'Main',$2,$3,$4)"#,
        )
        .bind(&id).bind(&staff.sub).bind(student.map(|user| &user.sub)).bind(active)
        .execute(&self.db).await.unwrap();
        id
    }

    async fn request(
        &self,
        actor: Option<&SessionPayload>,
        method: &str,
        path: &str,
        body: Value,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("content-type", "application/json")
            .extension(ConnectInfo(
                "127.0.0.57:50000".parse::<SocketAddr>().unwrap(),
            ));
        if let Some(actor) = actor {
            let token = sign_session_jwt(&self.config, actor).unwrap();
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let response = self
            .app
            .clone()
            .oneshot(request.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 1_000_000).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(json!(String::from_utf8_lossy(&bytes))),
        )
    }

    async fn expect(
        &self,
        actor: Option<&SessionPayload>,
        method: &str,
        path: &str,
        body: Value,
        expected: StatusCode,
    ) -> Value {
        let (status, response) = self.request(actor, method, path, body).await;
        assert_eq!(status, expected, "{method} {path}: {response}");
        response
    }

    async fn notices(&self, user: &SessionPayload, kind: &str) -> Vec<Value> {
        let body = self
            .expect(
                Some(user),
                "GET",
                "/api/notifications?unreadOnly=true&pageSize=100",
                Value::Null,
                StatusCode::OK,
            )
            .await;
        body["data"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|notice| notice["type"] == kind)
            .cloned()
            .collect()
    }
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn duty_shift_notifications_cover_staff_decisions_and_bulk_approvals() {
    let f = Fixture::new().await;
    let staff = f.user("ADMIN", "ACTIVE", None).await;
    let batch = f.batch(&staff, true).await;
    let student = f.user("STUDENT", "ACTIVE", Some(&batch)).await;
    let other = f.user("STUDENT", "ACTIVE", Some(&batch)).await;
    let mut ids = Vec::new();
    for (offset, owner) in [&student, &student, &student, &other, &student]
        .into_iter()
        .enumerate()
    {
        let id = Uuid::new_v4().to_string();
        sqlx::query(
            r#"INSERT INTO "AttendanceLog" (attendance_log_id,"studentId","batchId","shiftDate","timeIn","timeOut","photoInKey",status,"recordedMinutes","updatedAt")
               VALUES ($1,$2,$3,CURRENT_DATE+$4,
                       (CURRENT_DATE+$4)+TIME '00:00', (CURRENT_DATE+$4)+TIME '02:00',
                       'fixture.jpg','PENDING',120,NOW())"#,
        )
        .bind(&id).bind(&owner.sub).bind(&batch).bind(offset as i32)
        .execute(&f.db).await.unwrap();
        ids.push(id);
    }
    for (id, status) in [(&ids[0], "APPROVED"), (&ids[1], "REJECTED")] {
        f.expect(
            Some(&staff),
            "POST",
            &format!("/api/attendance/{id}/review"),
            json!({"status":status,"remarks":"Reviewed"}),
            StatusCode::OK,
        )
        .await;
    }
    let shift_date = sqlx::query_scalar::<_, chrono::NaiveDate>(
        r#"SELECT "shiftDate"::date FROM "AttendanceLog" WHERE attendance_log_id = $1"#,
    )
    .bind(&ids[0])
    .fetch_one(&f.db)
    .await
    .unwrap();
    f.expect(
        Some(&staff),
        "POST",
        &format!("/api/attendance/{}/correct", ids[0]),
        json!({
            "timeIn": format!("{shift_date}T08:00:00+08:00"),
            "timeOut": format!("{shift_date}T11:00:00+08:00"),
            "correctionReason": "Fixed Duty Shift"
        }),
        StatusCode::OK,
    )
    .await;
    let bulk = "/api/admin/attendance/approve-selected";
    f.expect(
        Some(&staff),
        "POST",
        bulk,
        json!({"ids":[ids[0], ids[2]]}),
        StatusCode::CONFLICT,
    )
    .await;
    f.expect(
        Some(&staff),
        "POST",
        bulk,
        json!({"ids":[ids[2], ids[3]]}),
        StatusCode::OK,
    )
    .await;
    f.expect(
        Some(&staff),
        "POST",
        "/api/admin/attendance/approve-clean",
        Value::Null,
        StatusCode::OK,
    )
    .await;

    let notices = f.notices(&student, "ATTENDANCE").await;
    assert_eq!(notices.len(), 5);
    for title in [
        "Duty Shift approved",
        "Duty Shift rejected",
        "Duty Shift corrected",
    ] {
        assert!(notices.iter().any(|item| item["title"] == title), "{title}");
    }
    assert_eq!(f.notices(&other, "ATTENDANCE").await.len(), 1);
    assert!(f.notices(&staff, "ATTENDANCE").await.is_empty());
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn inspection_notifies_room_staff_on_clean_and_flagged_submissions() {
    let f = Fixture::new().await;
    let staff = f.user("ADMIN", "ACTIVE", None).await;
    let other = f.user("ADMIN", "ACTIVE", None).await;
    let student = f.user("STUDENT", "ACTIVE", None).await;
    let room = f.room(&staff, Some(&student), true).await;
    let units = [Uuid::new_v4().to_string(), Uuid::new_v4().to_string()];
    for unit in &units {
        sqlx::query(r#"INSERT INTO "ComputerUnit" (computer_unit_id,"roomId","unitCode") VALUES ($1,$2,$1)"#)
            .bind(unit).bind(&room).execute(&f.db).await.unwrap();
    }
    for (first, second) in [
        ("FUNCTIONING", "FUNCTIONING"),
        ("NEEDS_REPAIR", "NEEDS_MAINTENANCE"),
    ] {
        f.expect(Some(&student), "POST", "/api/inspections",
            json!({"roomId":room,"items":[{"unitId":units[0],"condition":first,"remarks":"Observed"},
                {"unitId":units[1],"condition":second,"remarks":"Observed"}]}), StatusCode::CREATED).await;
    }
    let notices = f.notices(&staff, "INSPECTION").await;
    assert_eq!(notices.len(), 2);
    for count in [0, 2] {
        assert!(notices.iter().any(|notice| notice["body"]
            .as_str()
            .unwrap()
            .contains(&format!("{count} flagged units"))));
    }
    assert!(f.notices(&other, "INSPECTION").await.is_empty());
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn message_notices_follow_direct_and_current_batch_members_and_deduplicate_unread() {
    let f = Fixture::new().await;
    let staff = f.user("ADMIN", "ACTIVE", None).await;
    let batch = f.batch(&staff, true).await;
    let student = f.user("STUDENT", "ACTIVE", Some(&batch)).await;
    let moved = f.user("STUDENT", "ACTIVE", Some(&batch)).await;
    let send = "/api/messages";
    let direct = f
        .expect(
            Some(&staff),
            "POST",
            send,
            json!({"type":"DIRECT","recipientIds":[student.sub],"body":"Direct"}),
            StatusCode::CREATED,
        )
        .await;
    let direct_id = &direct["conversation"]["id"];
    let direct_path = format!("{send}/{}", direct_id.as_str().unwrap());
    f.expect(
        Some(&staff),
        "POST",
        &direct_path,
        json!({"body":"Follow-up while unread"}),
        StatusCode::CREATED,
    )
    .await;
    let notices = f.notices(&student, "MESSAGE").await;
    assert_eq!(notices.len(), 1);
    f.expect(
        Some(&student),
        "PATCH",
        "/api/notifications",
        json!({"id":notices[0]["id"]}),
        StatusCode::OK,
    )
    .await;
    let (left, right) = tokio::join!(
        f.expect(
            Some(&staff),
            "POST",
            &direct_path,
            json!({"body":"Follow-up one"}),
            StatusCode::CREATED
        ),
        f.expect(
            Some(&staff),
            "POST",
            send,
            json!({"conversationId":direct_id,"body":"Follow-up two"}),
            StatusCode::CREATED
        ),
    );
    assert_ne!(left["message"]["id"], right["message"]["id"]);
    let renewed = f.notices(&student, "MESSAGE").await;
    assert_eq!(renewed.len(), 1);
    assert_ne!(notices[0]["id"], renewed[0]["id"]);

    let thread = f
        .expect(
            Some(&staff),
            "POST",
            send,
            json!({"type":"BATCH","batchId":batch,"body":"Batch message"}),
            StatusCode::CREATED,
        )
        .await;
    let batch_id = &thread["conversation"]["id"];
    assert_eq!(f.notices(&student, "MESSAGE").await.len(), 2);
    let moved_notices = f.notices(&moved, "MESSAGE").await;
    assert_eq!(moved_notices.len(), 1);
    f.expect(
        Some(&moved),
        "PATCH",
        "/api/notifications",
        json!({"id":moved_notices[0]["id"]}),
        StatusCode::OK,
    )
    .await;
    sqlx::query(r#"UPDATE "User" SET "batchId"=NULL WHERE user_id=$1"#)
        .bind(&moved.sub)
        .execute(&f.db)
        .await
        .unwrap();
    let joined = f.user("STUDENT", "ACTIVE", Some(&batch)).await;
    f.expect(
        Some(&staff),
        "POST",
        send,
        json!({"conversationId":batch_id,"body":"Batch follow-up"}),
        StatusCode::CREATED,
    )
    .await;
    assert_eq!(f.notices(&joined, "MESSAGE").await.len(), 1);
    assert_eq!(f.notices(&student, "MESSAGE").await.len(), 2);
    assert!(f.notices(&moved, "MESSAGE").await.is_empty());
    assert!(f.notices(&staff, "MESSAGE").await.is_empty());
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn new_lockout_notifies_each_active_technical_head_once() {
    let f = Fixture::new().await;
    let student = f.user("STUDENT", "ACTIVE", None).await;
    let head = f.user("SUPERADMIN", "ACTIVE", None).await;
    let other_head = f.user("SUPERADMIN", "ACTIVE", None).await;
    let inactive = f.user("SUPERADMIN", "DEACTIVATED", None).await;
    let staff = f.user("ADMIN", "ACTIVE", None).await;
    let relevant = |notices: Vec<Value>| {
        notices
            .into_iter()
            .filter(|notice| notice["body"].as_str().unwrap().contains(&student.email))
            .count()
    };
    let password = bcrypt::hash("fixture-password", 4).unwrap();
    sqlx::query(r#"UPDATE "User" SET "passwordHash"=$1 WHERE user_id=$2"#)
        .bind(password)
        .bind(&student.sub)
        .execute(&f.db)
        .await
        .unwrap();
    let attempt = || {
        f.request(
            None,
            "POST",
            "/api/auth/login",
            json!({"email":student.email,"password":"wrong-password"}),
        )
    };
    for _ in 0..4 {
        assert_eq!(attempt().await.0, StatusCode::UNAUTHORIZED);
    }
    assert_eq!(relevant(f.notices(&head, "SYSTEM_ALERT").await), 0);
    assert_eq!(attempt().await.0, StatusCode::LOCKED);
    assert_eq!(attempt().await.0, StatusCode::LOCKED);
    for recipient in [&head, &other_head] {
        assert_eq!(relevant(f.notices(recipient, "SYSTEM_ALERT").await), 1);
    }
    assert_eq!(relevant(f.notices(&staff, "SYSTEM_ALERT").await), 0);
    let inactive_count: i64 = sqlx::query_scalar(
        r#"SELECT COUNT(*) FROM "Notification" WHERE "userId"=$1 AND type='SYSTEM_ALERT' AND body LIKE $2"#,
    )
    .bind(&inactive.sub).bind(format!("%{}%", student.email)).fetch_one(&f.db).await.unwrap();
    assert_eq!(inactive_count, 0);
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn technical_staff_deactivation_reports_active_assignment_counts() {
    let f = Fixture::new().await;
    let head = f.user("SUPERADMIN", "ACTIVE", None).await;
    let staff = f.user("ADMIN", "ACTIVE", None).await;
    let batch = f.batch(&staff, true).await;
    f.batch(&staff, false).await;
    f.room(&staff, None, false).await;
    let path = "/api/superadmin/admins";
    let deactivate =
        || json!({"adminId":staff.sub,"status":"DEACTIVATED","fullName":"Updated name"});
    let conflict = f
        .expect(
            Some(&head),
            "PATCH",
            path,
            deactivate(),
            StatusCode::CONFLICT,
        )
        .await;
    assert_eq!(conflict["activeAssignedBatchCount"], 1);
    assert_eq!(conflict["activeAssignedLabRoomCount"], 0);
    let room = f.room(&staff, None, true).await;
    let conflict = f
        .expect(
            Some(&head),
            "PATCH",
            path,
            deactivate(),
            StatusCode::CONFLICT,
        )
        .await;
    assert_eq!(conflict["activeAssignedBatchCount"], 1);
    assert_eq!(conflict["activeAssignedLabRoomCount"], 1);
    let profile = f
        .expect(
            Some(&staff),
            "GET",
            "/api/auth/me",
            Value::Null,
            StatusCode::OK,
        )
        .await;
    assert_eq!(profile["user"]["fullName"], staff.full_name);
    sqlx::query(r#"UPDATE "Batch" SET "isActive"=false WHERE batch_id=$1"#)
        .bind(&batch)
        .execute(&f.db)
        .await
        .unwrap();
    let conflict = f
        .expect(
            Some(&head),
            "PATCH",
            path,
            deactivate(),
            StatusCode::CONFLICT,
        )
        .await;
    assert_eq!(conflict["activeAssignedBatchCount"], 0);
    assert_eq!(conflict["activeAssignedLabRoomCount"], 1);
    sqlx::query(r#"UPDATE "LabRoom" SET "isActive"=false WHERE lab_room_id=$1"#)
        .bind(&room)
        .execute(&f.db)
        .await
        .unwrap();
    let updated = f
        .expect(Some(&head), "PATCH", path, deactivate(), StatusCode::OK)
        .await;
    assert_eq!(updated["admin"]["status"], "DEACTIVATED");
    f.expect(
        Some(&head),
        "PATCH",
        &format!("/api/admin/batches/{batch}"),
        json!({"isActive":true}),
        StatusCode::NOT_FOUND,
    )
    .await;
    f.expect(
        Some(&head),
        "PATCH",
        "/api/superadmin/rooms",
        json!({"roomId":room,"isActive":true}),
        StatusCode::NOT_FOUND,
    )
    .await;

    assert_eq!(
        f.request(Some(&staff), "GET", "/api/auth/me", Value::Null)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
}
