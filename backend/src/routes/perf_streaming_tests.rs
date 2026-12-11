use super::{
    files, inspections, messages, normalize_pagination, notifications, superadmin, total_pages,
};
use crate::auth::SessionPayload;
use crate::config::Config;
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::storage::EvidenceStorage;
use axum::body::to_bytes;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use uuid::Uuid;

fn test_state(db: sqlx::PgPool, storage_root: std::path::PathBuf) -> AppState {
    AppState::new(
        Config {
            database_url: String::new(),
            jwt_secret: "test-secret".into(),
            app_url: "http://127.0.0.1:3000".into(),
            env: "test".into(),
            mail: None,
            storage_root,
        },
        db,
    )
}

fn auth_user(sub: &str, role: &str, batch_id: Option<&str>) -> AuthUser {
    AuthUser::test_user(SessionPayload {
        sub: sub.to_string(),
        email: format!("{sub}@example.test"),
        full_name: format!("User {sub}"),
        role: role.to_string(),
        batch_id: batch_id.map(str::to_string),
        token_version: 0,
    })
}

#[test]
fn pagination_allows_page_size_5_and_computes_exact_integer_total_pages() {
    assert_eq!(normalize_pagination(Some(1), Some(5)).unwrap(), (1, 5, 0));
    assert_eq!(normalize_pagination(Some(3), Some(5)).unwrap(), (3, 5, 10));
    assert_eq!(normalize_pagination(Some(1), Some(7)).unwrap(), (1, 15, 0));
    assert_eq!(total_pages(0, 5), 0);
    assert_eq!(total_pages(5, 5), 1);
    assert_eq!(total_pages(6, 5), 2);
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn notifications_sql_category_filter_page_size_5_and_integer_total_pages() {
    let db = crate::duty::tests::test_pool(1).await;
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE "Notification" (LIKE "Notification" INCLUDING ALL);
        INSERT INTO "Notification" (notification_id, "userId", type, title, body, "isRead", "createdAt")
        VALUES
          ('n1', 'u1', 'ATTENDANCE', 'Att 1', 'body', false, NOW() - interval '4 minutes'),
          ('n2', 'u1', 'ASSIGNMENT', 'Task 1', 'body', false, NOW() - interval '3 minutes'),
          ('n3', 'u1', 'TASK_REVIEW', 'Task 2', 'body', true, NOW() - interval '2 minutes'),
          ('n4', 'u1', 'SYSTEM_ALERT', 'Sys 1', 'body', false, NOW() - interval '1 minutes');
        "#,
    )
    .execute(&db)
    .await
    .unwrap();

    let state = test_state(db, std::env::temp_dir());
    let res = notifications::list(
        State(state.clone()),
        auth_user("u1", "STUDENT", None),
        Query(notifications::NotifQuery {
            page: Some(1),
            page_size: Some(5),
            unread_only: None,
            category: Some("TASKS".into()),
        }),
    )
    .await
    .unwrap()
    .0;

    assert_eq!(res["page"], 1);
    assert_eq!(res["pageSize"], 5);
    assert_eq!(res["total"], 2);
    assert_eq!(res["totalPages"].as_i64(), Some(1));
    assert_eq!(res["unread"], 3);
    assert_eq!(res["data"].as_array().unwrap().len(), 2);

    let err = notifications::list(
        State(state),
        auth_user("u1", "STUDENT", None),
        Query(notifications::NotifQuery {
            page: Some(1),
            page_size: Some(5),
            unread_only: None,
            category: Some("INVALID".into()),
        }),
    )
    .await
    .unwrap_err();
    assert!(matches!(err, crate::error::AppError::BadRequest(_)));
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn escalation_detail_and_resolved_filter_scope() {
    let db = crate::duty::tests::test_pool(1).await;
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
        CREATE TEMP TABLE "Batch" (LIKE "Batch" INCLUDING ALL);
        CREATE TEMP TABLE "AttendanceLog" (LIKE "AttendanceLog" INCLUDING ALL);
        CREATE TEMP TABLE "EscalationCase" (LIKE "EscalationCase" INCLUDING ALL);

        INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "studentIdNo", "createdAt", "updatedAt")
        VALUES
          ('sa1', 'sa@example.test', '', 'Tech Head', 'SUPERADMIN', 'ACTIVE', NULL, NOW(), NOW()),
          ('staff1', 'staff@example.test', '', 'Staff One', 'ADMIN', 'ACTIVE', NULL, NOW(), NOW()),
          ('stu1', 'stu@example.test', '', 'Student One', 'STUDENT', 'ACTIVE', '2026-0001', NOW(), NOW());

        INSERT INTO "Batch" (batch_id, name, section, "academicYear", technical_staff_id, "createdAt", "updatedAt")
        VALUES ('b1', 'Batch 1', 'A', '2026', 'staff1', NOW(), NOW());

        INSERT INTO "AttendanceLog" (attendance_log_id, "studentId", "batchId", "shiftDate", "timeIn", "timeOut", "photoInKey", "recordedMinutes", "creditedMinutes", status, "isIrregular", "createdAt", "updatedAt")
        VALUES
          ('att1', 'stu1', 'b1', NOW(), NOW() - interval '2 hours', NOW(), 'uploads/stu1/in.png', 120, 0, 'ESCALATED', true, NOW(), NOW());

        INSERT INTO "EscalationCase" (escalation_case_id, "sourceType", "sourceId", "raisedById", "studentId", summary, "policyDetails", status, "createdAt")
        VALUES
          ('esc_open', 'ATTENDANCE', 'att1', 'staff1', 'stu1', 'Open summary', 'Details', 'OPEN', NOW()),
          ('esc_done', 'ATTENDANCE', 'att1', 'staff1', 'stu1', 'Done summary', 'Details', 'APPROVED', NOW() - interval '1 hour');
        "#,
    )
    .execute(&db)
    .await
    .unwrap();

    let state = test_state(db, std::env::temp_dir());
    let resolved = superadmin::esc_list(
        State(state.clone()),
        auth_user("sa1", "SUPERADMIN", None),
        Query(superadmin::PageQ {
            page: Some(1),
            page_size: Some(5),
            status: Some("RESOLVED".into()),
            source_type: None,
        }),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(resolved["total"], 1);
    assert_eq!(resolved["data"][0]["id"], "esc_done");

    let detail = superadmin::esc_detail(
        State(state.clone()),
        auth_user("sa1", "SUPERADMIN", None),
        Path("esc_open".to_string()),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(detail["escalation"]["id"], "esc_open");
    assert_eq!(detail["linkedRecord"]["kind"], "attendance");
    assert_eq!(detail["linkedRecord"]["record"]["id"], "att1");

    let forbidden = superadmin::esc_detail(
        State(state),
        auth_user("staff1", "ADMIN", None),
        Path("esc_open".to_string()),
    )
    .await
    .unwrap_err();
    assert!(matches!(forbidden, crate::error::AppError::Forbidden));
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn messages_inbox_rn1_and_student_id_lookup() {
    let db = crate::duty::tests::test_pool(1).await;
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
        CREATE TEMP TABLE "Batch" (LIKE "Batch" INCLUDING ALL);
        CREATE TEMP TABLE "Conversation" (LIKE "Conversation" INCLUDING ALL);
        CREATE TEMP TABLE "ConversationMember" (LIKE "ConversationMember" INCLUDING ALL);
        CREATE TEMP TABLE "Message" (LIKE "Message" INCLUDING ALL);

        INSERT INTO "Batch" (batch_id, name, section, "academicYear", technical_staff_id, "createdAt", "updatedAt")
        VALUES ('b1', 'Batch 1', 'A', '2026', 'staff1', NOW(), NOW());

        INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "batchId", "createdAt", "updatedAt")
        VALUES
          ('staff1', 'staff@example.test', '', 'Staff One', 'ADMIN', 'ACTIVE', NULL, NOW(), NOW()),
          ('stu1', 'stu@example.test', '', 'Student One', 'STUDENT', 'ACTIVE', 'b1', NOW(), NOW());

        INSERT INTO "Conversation" (conversation_id, type, "createdAt", "updatedAt")
        VALUES ('c1', 'DIRECT', NOW(), NOW());

        INSERT INTO "ConversationMember" (conversation_member_id, "conversationId", "userId", "joinedAt")
        VALUES ('cm1', 'c1', 'staff1', NOW()), ('cm2', 'c1', 'stu1', NOW());

        INSERT INTO "Message" (message_id, "conversationId", "senderId", body, "createdAt")
        VALUES
          ('m1', 'c1', 'stu1', 'Older', NOW() - interval '2 minutes'),
          ('m2', 'c1', 'staff1', 'Latest', NOW() - interval '1 minute');
        "#,
    )
    .execute(&db)
    .await
    .unwrap();

    let state = test_state(db, std::env::temp_dir());
    let inbox = messages::list(
        State(state.clone()),
        auth_user("staff1", "ADMIN", None),
        Query(messages::MsgQuery::default()),
    )
    .await
    .unwrap()
    .0;
    let convs = inbox["conversations"].as_array().unwrap();
    assert_eq!(convs.len(), 1);
    let msgs = convs[0]["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 1);
    assert_eq!(msgs[0]["body"], "Latest");

    let lookup = messages::list(
        State(state),
        auth_user("staff1", "ADMIN", None),
        Query(messages::MsgQuery {
            student_id: Some("stu1".into()),
            ..Default::default()
        }),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(lookup["conversation"]["id"], "c1");
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn inspections_list_returns_item_counts_instead_of_items() {
    let db = crate::duty::tests::test_pool(1).await;
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
        CREATE TEMP TABLE "LabRoom" (LIKE "LabRoom" INCLUDING ALL);
        CREATE TEMP TABLE "ComputerUnit" (LIKE "ComputerUnit" INCLUDING ALL);
        CREATE TEMP TABLE "Inspection" (LIKE "Inspection" INCLUDING ALL);
        CREATE TEMP TABLE "InspectionItem" (LIKE "InspectionItem" INCLUDING ALL);

        INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "createdAt", "updatedAt")
        VALUES ('sa1', 'sa@example.test', '', 'Tech Head', 'SUPERADMIN', 'ACTIVE', NOW(), NOW());

        INSERT INTO "LabRoom" (lab_room_id, name, building, capacity, "isActive", "createdAt")
        VALUES ('r1', 'Lab 1', 'Main', 20, true, NOW());

        INSERT INTO "ComputerUnit" (computer_unit_id, "roomId", "unitCode", condition)
        VALUES ('u1', 'r1', 'PC-01', 'FUNCTIONING'), ('u2', 'r1', 'PC-02', 'NEEDS_REPAIR');

        INSERT INTO "Inspection" (inspection_id, "roomId", "inspectorId", status, "createdAt")
        VALUES ('i1', 'r1', 'sa1', 'SUBMITTED', NOW());

        INSERT INTO "InspectionItem" (inspection_item_id, "inspectionId", "unitId", condition, "photoKey")
        VALUES
          ('ii1', 'i1', 'u1', 'FUNCTIONING', NULL),
          ('ii2', 'i1', 'u2', 'NEEDS_REPAIR', 'uploads/sa1/pic.png');
        "#,
    )
    .execute(&db)
    .await
    .unwrap();

    let state = test_state(db, std::env::temp_dir());
    let list = inspections::list(
        State(state),
        auth_user("sa1", "SUPERADMIN", None),
        Query(inspections::InspQuery::default()),
    )
    .await
    .unwrap()
    .0;
    let row = &list["data"][0];
    assert!(row.get("items").is_none());
    assert_eq!(row["itemCounts"]["total"], 2);
    assert_eq!(row["itemCounts"]["functioning"], 1);
    assert_eq!(row["itemCounts"]["repair"], 1);
    assert_eq!(row["itemCounts"]["photos"], 1);
}

#[tokio::test]
#[ignore = "requires local Postgres"]
async fn evidence_serve_streams_with_etag_cache_control_and_304() {
    let db = crate::duty::tests::test_pool(1).await;
    sqlx::raw_sql(
        r#"
        CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
        CREATE TEMP TABLE "Batch" (LIKE "Batch" INCLUDING ALL);
        CREATE TEMP TABLE "AttendanceLog" (LIKE "AttendanceLog" INCLUDING ALL);
        CREATE TEMP TABLE "Task" (LIKE "Task" INCLUDING ALL);
        CREATE TEMP TABLE "TaskAssignment" (LIKE "TaskAssignment" INCLUDING ALL);
        CREATE TEMP TABLE "TaskSubmission" (LIKE "TaskSubmission" INCLUDING ALL);
        CREATE TEMP TABLE "Inspection" (LIKE "Inspection" INCLUDING ALL);
        CREATE TEMP TABLE "InspectionItem" (LIKE "InspectionItem" INCLUDING ALL);
        CREATE TEMP TABLE "LabRoom" (LIKE "LabRoom" INCLUDING ALL);
        CREATE TEMP TABLE "Message" (LIKE "Message" INCLUDING ALL);
        CREATE TEMP TABLE "ConversationMember" (LIKE "ConversationMember" INCLUDING ALL);
        INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "createdAt", "updatedAt")
        VALUES ('sa1', 'sa@example.test', '', 'Tech Head', 'SUPERADMIN', 'ACTIVE', NOW(), NOW());
        "#,
    )
    .execute(&db)
    .await
    .unwrap();

    let root = std::env::temp_dir().join(format!("tt-evidence-test-{}", Uuid::new_v4()));
    let storage = EvidenceStorage::new(root.clone());
    let payload = b"\x89PNG\r\n\x1a\nhello".to_vec();
    let mut guard = storage
        .save_one("uploads/sa1/proof.png", &payload)
        .await
        .unwrap();
    guard.commit();

    let state = test_state(db, root.clone());
    let resp = files::serve(
        auth_user("sa1", "SUPERADMIN", None),
        State(state.clone()),
        Path("uploads/sa1/proof.png".to_string()),
        HeaderMap::new(),
    )
    .await
    .unwrap();

    assert_eq!(resp.status(), StatusCode::OK);
    assert_eq!(
        resp.headers().get(header::CACHE_CONTROL).unwrap(),
        "private, max-age=300"
    );
    assert_eq!(resp.headers().get("x-content-type-options").unwrap(), "nosniff");
    let etag = resp
        .headers()
        .get(header::ETAG)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let bytes = to_bytes(resp.into_body(), usize::MAX).await.unwrap();
    assert_eq!(bytes.as_ref(), payload.as_slice());

    let mut req_headers = HeaderMap::new();
    req_headers.insert(header::IF_NONE_MATCH, HeaderValue::from_str(&etag).unwrap());
    let not_modified = files::serve(
        auth_user("sa1", "SUPERADMIN", None),
        State(state),
        Path("uploads/sa1/proof.png".to_string()),
        req_headers,
    )
    .await
    .unwrap();

    assert_eq!(not_modified.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(
        not_modified.headers().get(header::CACHE_CONTROL).unwrap(),
        "private, max-age=300"
    );
    assert_eq!(not_modified.headers().get(header::ETAG).unwrap(), &etag);
    let empty_bytes = to_bytes(not_modified.into_body(), usize::MAX).await.unwrap();
    assert!(empty_bytes.is_empty());

    let _ = tokio::fs::remove_dir_all(&root).await;
}
