use crate::audit::write_audit_log;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::extract::Query;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;
use std::collections::HashMap;
use uuid::Uuid;

fn can_access_messages(role: &str) -> bool {
    matches!(role, "STUDENT" | "ADMIN" | "SUPERADMIN")
}

fn student_direct_recipient_in_scope(
    role: &str,
    status: &str,
    recipient_batch_id: Option<&str>,
    student_batch_id: Option<&str>,
    coordinates_batch: bool,
) -> bool {
    status == "ACTIVE"
        && match role {
            "SUPERADMIN" => true,
            "ADMIN" => student_batch_id.is_none() || coordinates_batch,
            "STUDENT" => student_batch_id.is_some() && recipient_batch_id == student_batch_id,
            _ => false,
        }
}

/// An attachment must be an upload owned by the caller. This stops a user
/// from referencing someone else's unattached file and then reading it back.
fn owns_attachment_key(user_id: &str, key: Option<&String>) -> bool {
    key.map(|key| {
        crate::storage::is_safe_key(key) && key.starts_with(&format!("uploads/{user_id}/"))
    })
    .unwrap_or(true)
}

#[derive(Deserialize, Default)]
struct MsgSendInput {
    #[serde(rename = "conversationId")]
    conversation_id: Option<String>,
    #[serde(rename = "type")]
    conv_type: Option<String>,
    #[serde(rename = "recipientIds")]
    recipient_ids: Option<Vec<String>>,
    #[serde(rename = "batchId")]
    batch_id: Option<String>,
    body: String,
    #[serde(rename = "attachmentKey")]
    attachment_key: Option<String>,
    #[serde(rename = "attachmentName")]
    attachment_name: Option<String>,
    #[serde(rename = "attachmentMime")]
    attachment_mime: Option<String>,
    #[serde(rename = "attachmentSize")]
    attachment_size: Option<i64>,
}

#[derive(Deserialize, Default)]
struct MsgQuery {
    page: Option<String>,
    #[serde(rename = "pageSize")]
    page_size: Option<String>,
    #[serde(rename = "conversationId")]
    conversation_id: Option<String>,
    before: Option<String>,
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/messages/contacts", get(contacts))
        .route("/api/messages", get(list).post(create_or_send))
        .route("/api/messages/:conversation_id", post(send_to_conv))
}

async fn contacts(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    if !can_access_messages(&auth.0.role) {
        return Err(AppError::Forbidden);
    }
    let rows = sqlx::query(
        "SELECT u.id,u.\"fullName\",u.email,u.role::text AS role FROM \"User\" u WHERE u.status::text='ACTIVE' AND u.id <> $2 AND (($1='STUDENT' AND (u.role::text='SUPERADMIN' OR (u.role::text='ADMIN' AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id=$3 AND b.\"coordinatorId\"=u.id)) OR (u.role::text='STUDENT' AND $3::text IS NOT NULL AND u.\"batchId\"=$3))) OR ($1='ADMIN' AND (u.role::text IN ('SUPERADMIN','ADMIN') OR (u.role::text='STUDENT' AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.\"coordinatorId\"=$2 AND b.id=u.\"batchId\")))) OR ($1='SUPERADMIN' AND u.role::text IN ('SUPERADMIN','ADMIN','STUDENT'))) ORDER BY CASE u.role::text WHEN 'SUPERADMIN' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END,u.\"fullName\" ASC",
    )
    .bind(&auth.0.role)
    .bind(&auth.0.sub)
    .bind(auth.0.batch_id.as_deref())
    .fetch_all(&state.db)
    .await?;
    let contacts = rows
        .iter()
        .map(|row| {
            json!({
                "id": row.try_get::<String, _>("id").unwrap_or_default(),
                "fullName": row.try_get::<String, _>("fullName").unwrap_or_default(),
                "email": row.try_get::<String, _>("email").unwrap_or_default(),
                "role": row.try_get::<String, _>("role").unwrap_or_default(),
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(json!({ "contacts": contacts })))
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<MsgQuery>,
) -> Result<Json<serde_json::Value>> {
    if !can_access_messages(&auth.0.role) {
        return Err(AppError::Forbidden);
    }
    if let Some(conversation_id) = q.conversation_id.as_deref() {
        return list_history(&state, &auth.0.sub, conversation_id, &q).await;
    }
    let page = q
        .page
        .as_deref()
        .unwrap_or("1")
        .parse::<i64>()
        .map_err(|_| AppError::BadRequest("Invalid pagination params".into()))?;
    let page_size = q
        .page_size
        .as_deref()
        .unwrap_or("5")
        .parse::<i64>()
        .map_err(|_| AppError::BadRequest("Invalid pagination params".into()))?;
    if page < 1 || page_size < 1 {
        return Err(AppError::BadRequest("Invalid pagination params".into()));
    }
    let page_size = page_size.min(50);
    let skip = page.saturating_sub(1).saturating_mul(page_size);
    // conversations where user is member, paginated independently of the message window
    let total: i64 = sqlx::query("SELECT COUNT(*) AS c FROM \"Conversation\" WHERE id IN (SELECT \"conversationId\" FROM \"ConversationMember\" WHERE \"userId\"=$1)")
        .bind(&auth.0.sub)
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let convs = sqlx::query("SELECT id,title,type::text,\"batchId\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Conversation\" WHERE id IN (SELECT \"conversationId\" FROM \"ConversationMember\" WHERE \"userId\"=$1) ORDER BY \"updatedAt\"::timestamptz DESC LIMIT $2 OFFSET $3")
        .bind(&auth.0.sub).bind(page_size).bind(skip).fetch_all(&state.db).await?;
    let conv_ids: Vec<String> = convs
        .iter()
        .map(|c| c.try_get::<String, _>("id").unwrap_or_default())
        .collect();
    let batch_ids: Vec<String> = convs
        .iter()
        .filter_map(|c| c.try_get::<Option<String>, _>("batchId").ok().flatten())
        .collect();

    let mut members_by_conv: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    for m in sqlx::query("SELECT cm.id,cm.\"conversationId\",cm.\"userId\",cm.\"joinedAt\"::timestamptz,u.\"fullName\",u.email,u.role::text FROM \"ConversationMember\" cm JOIN \"User\" u ON cm.\"userId\"=u.id WHERE cm.\"conversationId\" = ANY($1)")
        .bind(&conv_ids).fetch_all(&state.db).await?
    {
        let cid: String = m.try_get("conversationId").unwrap_or_default();
        members_by_conv.entry(cid).or_default().push(json!({
            "id": m.try_get::<String,_>("id").unwrap_or_default(),
            "conversationId": m.try_get::<String,_>("conversationId").unwrap_or_default(),
            "userId": m.try_get::<String,_>("userId").unwrap_or_default(),
            "joinedAt": m.try_get::<chrono::DateTime<Utc>,_>("joinedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "user": {
                "id": m.try_get::<String,_>("userId").unwrap_or_default(),
                "fullName": m.try_get::<String,_>("fullName").unwrap_or_default(),
                "email": m.try_get::<String,_>("email").unwrap_or_default(),
                "role": m.try_get::<String,_>("role").unwrap_or_default(),
            }
        }));
    }
    let mut messages_by_conv: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    for m in sqlx::query("SELECT id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\"::timestamptz FROM (SELECT id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\", ROW_NUMBER() OVER (PARTITION BY \"conversationId\" ORDER BY \"createdAt\" DESC) AS rn FROM \"Message\" WHERE \"conversationId\" = ANY($1)) ranked WHERE rn <= 50 ORDER BY \"conversationId\", \"createdAt\" DESC")
        .bind(&conv_ids).fetch_all(&state.db).await?
    {
        let cid: String = m.try_get("conversationId").unwrap_or_default();
        messages_by_conv.entry(cid).or_default().push(json!({
            "id": m.try_get::<String,_>("id").unwrap_or_default(),
            "conversationId": m.try_get::<String,_>("conversationId").unwrap_or_default(),
            "senderId": m.try_get::<String,_>("senderId").unwrap_or_default(),
            "body": m.try_get::<String,_>("body").unwrap_or_default(),
            "attachmentKey": m.try_get::<Option<String>,_>("attachmentKey").unwrap_or(None),
            "attachmentName": m.try_get::<Option<String>,_>("attachmentName").unwrap_or(None),
            "attachmentMime": m.try_get::<Option<String>,_>("attachmentMime").unwrap_or(None),
            "attachmentSize": m.try_get::<Option<i32>,_>("attachmentSize").unwrap_or(None),
            "createdAt": m.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        }));
    }
    let mut batches_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for b in sqlx::query("SELECT id,name,section FROM \"Batch\" WHERE id = ANY($1)")
        .bind(&batch_ids)
        .fetch_all(&state.db)
        .await?
    {
        let id: String = b.try_get("id").unwrap_or_default();
        batches_by_id.insert(
            id.clone(),
            json!({
                "id": id,
                "name": b.try_get::<String,_>("name").unwrap_or_default(),
                "section": b.try_get::<String,_>("section").unwrap_or_default(),
            }),
        );
    }

    let mut out = Vec::new();
    for c in convs {
        let cid: String = c.try_get("id")?;
        let members_json = members_by_conv.get(&cid).cloned().unwrap_or_default();
        let msgs_json = messages_by_conv.get(&cid).cloned().unwrap_or_default();
        let batch_id: Option<String> = c.try_get("batchId").ok();
        let batch_json = batch_id
            .as_ref()
            .and_then(|bid| batches_by_id.get(bid).cloned());
        out.push(json!({
            "id": cid,
            "title": c.try_get::<Option<String>,_>("title").unwrap_or(None),
            "type": c.try_get::<String,_>("type").unwrap_or_default(),
            "batchId": batch_id,
            "createdAt": c.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "updatedAt": c.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "members": members_json,
            "messages": msgs_json,
            "batch": batch_json,
        }));
    }
    Ok(Json(
        json!({"conversations": out, "page": page, "pageSize": page_size, "total": total}),
    ))
}

fn parse_message_cursor(value: &str) -> Result<(DateTime<Utc>, String)> {
    let (timestamp, message_id) = value
        .split_once('~')
        .ok_or_else(|| AppError::BadRequest("Invalid before cursor".into()))?;
    if message_id.is_empty() || message_id.contains('~') {
        return Err(AppError::BadRequest("Invalid before cursor".into()));
    }
    let timestamp = DateTime::parse_from_rfc3339(timestamp)
        .map_err(|_| AppError::BadRequest("Invalid before cursor".into()))?
        .with_timezone(&Utc);
    Ok((timestamp, message_id.to_string()))
}

async fn list_history(
    state: &AppState,
    user_id: &str,
    conversation_id: &str,
    query: &MsgQuery,
) -> Result<Json<serde_json::Value>> {
    if conversation_id.is_empty() {
        return Err(AppError::NotFound);
    }
    let exists = sqlx::query("SELECT id FROM \"Conversation\" WHERE id=$1")
        .bind(conversation_id)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    let is_member: i64 = sqlx::query("SELECT COUNT(*) AS c FROM \"ConversationMember\" WHERE \"conversationId\"=$1 AND \"userId\"=$2")
        .bind(conversation_id)
        .bind(user_id)
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    if is_member == 0 {
        return Err(AppError::Forbidden);
    }

    let page_size = query
        .page_size
        .as_deref()
        .unwrap_or("25")
        .parse::<i64>()
        .map_err(|_| AppError::BadRequest("Invalid pagination params".into()))?;
    if page_size < 1 {
        return Err(AppError::BadRequest("Invalid pagination params".into()));
    }
    let page_size = page_size.min(50);
    let before = query
        .before
        .as_deref()
        .map(parse_message_cursor)
        .transpose()?;
    let fetch_limit = page_size + 1;

    let rows = if let Some((before_time, before_id)) = before {
        sqlx::query("SELECT m.id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.id=m.\"senderId\" WHERE m.\"conversationId\"=$1 AND (m.\"createdAt\"::timestamptz,m.id) < ($2,$3) ORDER BY m.\"createdAt\"::timestamptz DESC,m.id DESC LIMIT $4")
            .bind(conversation_id)
            .bind(before_time)
            .bind(before_id)
            .bind(fetch_limit)
            .fetch_all(&state.db)
            .await?
    } else {
        sqlx::query("SELECT m.id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.id=m.\"senderId\" WHERE m.\"conversationId\"=$1 ORDER BY m.\"createdAt\"::timestamptz DESC,m.id DESC LIMIT $2")
            .bind(conversation_id)
            .bind(fetch_limit)
            .fetch_all(&state.db)
            .await?
    };

    let has_more = rows.len() > page_size as usize;
    let rows = rows
        .into_iter()
        .take(page_size as usize)
        .collect::<Vec<_>>();
    let items = rows
        .iter()
        .map(|message| {
            let sender_id = message
                .try_get::<String, _>("senderId")
                .unwrap_or_default();
            json!({
                "id": message.try_get::<String,_>("id").unwrap_or_default(),
                "conversationId": message.try_get::<String,_>("conversationId").unwrap_or_default(),
                "senderId": sender_id,
                "body": message.try_get::<String,_>("body").unwrap_or_default(),
                "attachmentKey": message.try_get::<Option<String>,_>("attachmentKey").unwrap_or(None),
                "attachmentName": message.try_get::<Option<String>,_>("attachmentName").unwrap_or(None),
                "attachmentMime": message.try_get::<Option<String>,_>("attachmentMime").unwrap_or(None),
                "attachmentSize": message.try_get::<Option<i32>,_>("attachmentSize").unwrap_or(None),
                "createdAt": message.try_get::<DateTime<Utc>,_>("createdAt").map(|date| date.to_rfc3339()).unwrap_or_default(),
                "sender": {
                    "id": sender_id,
                    "fullName": message.try_get::<String,_>("senderFullName").unwrap_or_default(),
                    "email": message.try_get::<String,_>("senderEmail").unwrap_or_default(),
                },
            })
        })
        .collect::<Vec<_>>();

    let next_cursor = if has_more {
        rows.last().map(|message| {
            let created_at = message
                .try_get::<DateTime<Utc>, _>("createdAt")
                .map(|date| date.to_rfc3339_opts(SecondsFormat::Micros, true))
                .unwrap_or_default();
            let id = message.try_get::<String, _>("id").unwrap_or_default();
            format!("{created_at}~{id}")
        })
    } else {
        None
    };

    Ok(Json(json!({
        "conversationId": conversation_id,
        "items": items,
        "hasMore": has_more,
        "nextCursor": next_cursor,
    })))
}

fn direct_recipient_ids(ids: Option<&[String]>) -> Result<&[String]> {
    let ids = ids
        .filter(|ids| !ids.is_empty())
        .ok_or_else(|| AppError::BadRequest("recipientIds is required for DIRECT type".into()))?;
    if ids.len() > 50 {
        return Err(AppError::BadRequest(
            "DIRECT messages allow at most 50 recipients".into(),
        ));
    }
    Ok(ids)
}

fn direct_pair_key<'a>(sender: &str, recipients: &'a [String]) -> Option<(String, &'a str)> {
    let mut others = recipients
        .iter()
        .map(String::as_str)
        .filter(|id| *id != sender);
    let recipient = others.next()?;
    if others.any(|id| id != recipient) {
        return None;
    }
    let mut pair = [sender, recipient];
    pair.sort_unstable();
    Some((pair.join(":"), recipient))
}

async fn create_or_send(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<axum::response::Response> {
    if !can_access_messages(&auth.0.role) {
        return Err(AppError::Forbidden);
    }
    let input: MsgSendInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid input".into()))?;
    if input.body.is_empty() {
        return Err(AppError::BadRequest("Message body is required".into()));
    }
    if !owns_attachment_key(&auth.0.sub, input.attachment_key.as_ref()) {
        return Err(AppError::BadRequest("Attachment key is not yours.".into()));
    }

    // existing conversation
    if let Some(cid) = &input.conversation_id {
        let conv = sqlx::query("SELECT id FROM \"Conversation\" WHERE id=$1")
            .bind(cid)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::NotFound)?;
        let _ = conv;
        // membership check
        let is_member: i64 = sqlx::query("SELECT COUNT(*) as c FROM \"ConversationMember\" WHERE \"conversationId\"=$1 AND \"userId\"=$2")
            .bind(cid).bind(&auth.0.sub).fetch_one(&state.db).await?.try_get("c").unwrap_or(0);
        if is_member == 0 {
            return Err(AppError::Forbidden);
        }
        // create message
        let mid = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO \"Message\" (id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())")
            .bind(&mid).bind(cid).bind(&auth.0.sub).bind(&input.body)
            .bind(input.attachment_key.as_deref()).bind(input.attachment_name.as_deref())
            .bind(input.attachment_mime.as_deref()).bind(input.attachment_size.map(|x| x as i32))
            .execute(&state.db).await?;
        sqlx::query("UPDATE \"Conversation\" SET \"updatedAt\"=NOW() WHERE id=$1")
            .bind(cid)
            .execute(&state.db)
            .await?;
        write_audit_log(
            &state,
            Some(&auth.0.sub),
            "MESSAGE_SENT",
            "Message",
            &mid,
            json!({"conversationId": cid}),
        )
        .await
        .ok();
        let msg = sqlx::query("SELECT m.id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.id=m.\"senderId\" WHERE m.id=$1")
            .bind(&mid).fetch_one(&state.db).await?;
        let msg_json = json!({
            "id": msg.try_get::<String,_>("id").unwrap_or_default(),
            "conversationId": msg.try_get::<String,_>("conversationId").unwrap_or_default(),
            "senderId": msg.try_get::<String,_>("senderId").unwrap_or_default(),
            "body": msg.try_get::<String,_>("body").unwrap_or_default(),
            "attachmentKey": msg.try_get::<Option<String>,_>("attachmentKey").unwrap_or(None),
            "attachmentName": msg.try_get::<Option<String>,_>("attachmentName").unwrap_or(None),
            "attachmentMime": msg.try_get::<Option<String>,_>("attachmentMime").unwrap_or(None),
            "attachmentSize": msg.try_get::<Option<i32>,_>("attachmentSize").unwrap_or(None),
            "createdAt": msg.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "sender": {"id": msg.try_get::<String,_>("senderId").unwrap_or_default(), "fullName": msg.try_get::<String,_>("senderFullName").unwrap_or_default(), "email": msg.try_get::<String,_>("senderEmail").unwrap_or_default()},
        });
        let conversation = conversation_with_members(&state, cid, false, false).await?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({"message": msg_json, "conversation": conversation})),
        )
            .into_response());
    }

    // new conversation
    let ctype = input.conv_type.clone().ok_or_else(|| {
        AppError::BadRequest(
            "type (DIRECT | BATCH) is required when conversationId is omitted".into(),
        )
    })?;
    let direct_recipients = (ctype == "DIRECT")
        .then(|| direct_recipient_ids(input.recipient_ids.as_deref()))
        .transpose()?;
    let mut conv_id = Uuid::new_v4().to_string();
    let mut tx = state.db.begin().await?;
    if ctype == "BATCH" {
        let bid = input
            .batch_id
            .clone()
            .ok_or_else(|| AppError::BadRequest("batchId is required for BATCH type".into()))?;
        let batch = sqlx::query("SELECT id,\"coordinatorId\" FROM \"Batch\" WHERE id=$1")
            .bind(&bid)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::NotFound)?;
        let coord: String = batch.try_get("coordinatorId")?;
        if auth.0.role != "SUPERADMIN" && coord != auth.0.sub {
            return Err(AppError::Forbidden);
        }
        sqlx::query("INSERT INTO \"Conversation\" (id,type,\"batchId\",\"createdAt\",\"updatedAt\") VALUES ($1,'BATCH',$2,NOW(),NOW())")
            .bind(&conv_id).bind(&bid).execute(&mut *tx).await?;
        // members: coordinator + students
        sqlx::query("INSERT INTO \"ConversationMember\" (id,\"conversationId\",\"userId\",\"joinedAt\") VALUES ($1,$2,$3,NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&conv_id).bind(&auth.0.sub).execute(&mut *tx).await?;
        sqlx::query("INSERT INTO \"ConversationMember\" (id,\"conversationId\",\"userId\",\"joinedAt\") SELECT gen_random_uuid()::text, $1, id, NOW() FROM \"User\" WHERE \"batchId\"=$2 AND id != $3 ON CONFLICT DO NOTHING")
            .bind(&conv_id).bind(&bid).bind(&auth.0.sub).execute(&mut *tx).await?;
    } else if let Some(rids) = direct_recipients {
        // validate recipients
        let recipients = sqlx::query("SELECT u.id,u.role::text AS role,u.status::text AS status,u.\"batchId\",EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.id=$2 AND b.\"coordinatorId\"=u.id) AS \"coordinatesBatch\" FROM \"User\" u WHERE u.id=ANY($1)")
            .bind(rids).bind(auth.0.batch_id.as_deref()).fetch_all(&mut *tx).await?;
        let recipients = recipients
            .into_iter()
            .map(|row| Ok((row.try_get::<String, _>("id")?, row)))
            .collect::<std::result::Result<HashMap<_, _>, sqlx::Error>>()?;
        for rid in rids {
            let recipient = recipients.get(rid).ok_or(AppError::NotFound)?;
            let recipient_role: String = recipient.try_get("role")?;
            let recipient_status: String = recipient.try_get("status")?;
            let recipient_batch_id: Option<String> = recipient.try_get("batchId")?;
            if auth.0.role == "STUDENT" {
                let coordinates_batch: bool = recipient.try_get("coordinatesBatch")?;
                if !student_direct_recipient_in_scope(
                    &recipient_role,
                    &recipient_status,
                    recipient_batch_id.as_deref(),
                    auth.0.batch_id.as_deref(),
                    coordinates_batch,
                ) {
                    return Err(AppError::Forbidden);
                }
            } else if recipient_status != "ACTIVE"
                || !matches!(recipient_role.as_str(), "SUPERADMIN" | "ADMIN" | "STUDENT")
            {
                return Err(AppError::NotFound);
            }
        }
        let existing_conversation = if let Some((key, recipient)) =
            direct_pair_key(&auth.0.sub, rids)
        {
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(key)
                .execute(&mut *tx)
                .await?;
            sqlx::query("SELECT c.id FROM \"Conversation\" c WHERE c.type::text='DIRECT' AND EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.id AND cm.\"userId\"=$1) AND EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.id AND cm.\"userId\"=$2) AND (SELECT COUNT(*) FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.id)=2 ORDER BY c.\"updatedAt\" DESC,c.id ASC LIMIT 1")
                .bind(&auth.0.sub)
                .bind(recipient)
                .fetch_optional(&mut *tx)
                .await?
                .map(|row| row.try_get::<String, _>("id"))
                .transpose()?
        } else {
            None
        };
        if let Some(existing_id) = existing_conversation {
            conv_id = existing_id;
        } else {
            sqlx::query("INSERT INTO \"Conversation\" (id,type,\"createdAt\",\"updatedAt\") VALUES ($1,'DIRECT',NOW(),NOW())")
                .bind(&conv_id).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO \"ConversationMember\" (id,\"conversationId\",\"userId\",\"joinedAt\") VALUES ($1,$2,$3,NOW())")
                .bind(Uuid::new_v4().to_string()).bind(&conv_id).bind(&auth.0.sub).execute(&mut *tx).await?;
            for rid in rids {
                sqlx::query("INSERT INTO \"ConversationMember\" (id,\"conversationId\",\"userId\",\"joinedAt\") VALUES ($1,$2,$3,NOW()) ON CONFLICT DO NOTHING")
                    .bind(Uuid::new_v4().to_string()).bind(&conv_id).bind(rid).execute(&mut *tx).await?;
            }
        }
    } else {
        return Err(AppError::BadRequest("Invalid type".into()));
    }

    // create message
    let mid = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO \"Message\" (id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())")
        .bind(&mid).bind(&conv_id).bind(&auth.0.sub).bind(&input.body)
        .bind(input.attachment_key.as_deref()).bind(input.attachment_name.as_deref())
        .bind(input.attachment_mime.as_deref()).bind(input.attachment_size.map(|x| x as i32))
        .execute(&mut *tx).await?;
    sqlx::query("UPDATE \"Conversation\" SET \"updatedAt\"=NOW() WHERE id=$1")
        .bind(&conv_id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "MESSAGE_SENT",
        "Message",
        &mid,
        json!({"conversationId": conv_id}),
    )
    .await
    .ok();

    // fetch conversation
    let conv_json = conversation_with_members(&state, &conv_id, true, true).await?;
    let msg = sqlx::query("SELECT m.id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.id=m.\"senderId\" WHERE m.id=$1").bind(&mid).fetch_one(&state.db).await?;
    let msg_json = json!({
        "id": msg.try_get::<String,_>("id").unwrap_or_default(),
        "conversationId": msg.try_get::<String,_>("conversationId").unwrap_or_default(),
        "senderId": msg.try_get::<String,_>("senderId").unwrap_or_default(),
        "body": msg.try_get::<String,_>("body").unwrap_or_default(),
        "attachmentKey": msg.try_get::<Option<String>,_>("attachmentKey").unwrap_or(None),
        "attachmentName": msg.try_get::<Option<String>,_>("attachmentName").unwrap_or(None),
        "attachmentMime": msg.try_get::<Option<String>,_>("attachmentMime").unwrap_or(None),
        "attachmentSize": msg.try_get::<Option<i32>,_>("attachmentSize").unwrap_or(None),
        "createdAt": msg.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "sender": {"id": msg.try_get::<String,_>("senderId").unwrap_or_default(), "fullName": msg.try_get::<String,_>("senderFullName").unwrap_or_default(), "email": msg.try_get::<String,_>("senderEmail").unwrap_or_default()},
    });
    Ok((
        StatusCode::CREATED,
        Json(json!({"message": msg_json, "conversation": conv_json})),
    )
        .into_response())
}

async fn send_to_conv(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(conv_id): Path<String>,
    Json(body): Json<serde_json::Value>,
) -> Result<axum::response::Response> {
    if !can_access_messages(&auth.0.role) {
        return Err(AppError::Forbidden);
    }
    #[derive(Deserialize)]
    struct B {
        body: String,
        #[serde(rename = "attachmentKey")]
        attachment_key: Option<String>,
        #[serde(rename = "attachmentName")]
        attachment_name: Option<String>,
        #[serde(rename = "attachmentMime")]
        attachment_mime: Option<String>,
        #[serde(rename = "attachmentSize")]
        attachment_size: Option<i64>,
    }
    let b: B =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid input".into()))?;
    if b.body.is_empty() {
        return Err(AppError::BadRequest("Message body is required".into()));
    }
    if !owns_attachment_key(&auth.0.sub, b.attachment_key.as_ref()) {
        return Err(AppError::BadRequest("Attachment key is not yours.".into()));
    }
    let exists = sqlx::query("SELECT id FROM \"Conversation\" WHERE id=$1")
        .bind(&conv_id)
        .fetch_optional(&state.db)
        .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    let is_member: i64 = sqlx::query("SELECT COUNT(*) as c FROM \"ConversationMember\" WHERE \"conversationId\"=$1 AND \"userId\"=$2")
        .bind(&conv_id).bind(&auth.0.sub).fetch_one(&state.db).await?.try_get("c").unwrap_or(0);
    if is_member == 0 {
        return Err(AppError::Forbidden);
    }
    let mid = Uuid::new_v4().to_string();
    sqlx::query("INSERT INTO \"Message\" (id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())")
        .bind(&mid).bind(&conv_id).bind(&auth.0.sub).bind(&b.body)
        .bind(b.attachment_key.as_deref()).bind(b.attachment_name.as_deref())
        .bind(b.attachment_mime.as_deref()).bind(b.attachment_size.map(|x| x as i32))
        .execute(&state.db).await?;
    sqlx::query("UPDATE \"Conversation\" SET \"updatedAt\"=NOW() WHERE id=$1")
        .bind(&conv_id)
        .execute(&state.db)
        .await?;
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "MESSAGE_SENT",
        "Message",
        &mid,
        json!({"conversationId": conv_id}),
    )
    .await
    .ok();
    let msg = sqlx::query("SELECT m.id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.id=m.\"senderId\" WHERE m.id=$1")
        .bind(&mid).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(json!({"message": {
        "id": msg.try_get::<String,_>("id").unwrap_or_default(),
        "conversationId": msg.try_get::<String,_>("conversationId").unwrap_or_default(),
        "senderId": msg.try_get::<String,_>("senderId").unwrap_or_default(),
        "body": msg.try_get::<String,_>("body").unwrap_or_default(),
        "attachmentKey": msg.try_get::<Option<String>,_>("attachmentKey").unwrap_or(None),
        "attachmentName": msg.try_get::<Option<String>,_>("attachmentName").unwrap_or(None),
        "attachmentMime": msg.try_get::<Option<String>,_>("attachmentMime").unwrap_or(None),
        "attachmentSize": msg.try_get::<Option<i32>,_>("attachmentSize").unwrap_or(None),
        "createdAt": msg.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "sender": {"id": msg.try_get::<String,_>("senderId").unwrap_or_default(), "fullName": msg.try_get::<String,_>("senderFullName").unwrap_or_default(), "email": msg.try_get::<String,_>("senderEmail").unwrap_or_default()},
    }}))).into_response())
}

async fn conversation_with_members(
    state: &AppState,
    id: &str,
    include_batch: bool,
    include_member_users: bool,
) -> Result<serde_json::Value> {
    let row = sqlx::query("SELECT id,title,type::text,\"batchId\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Conversation\" WHERE id=$1")
        .bind(id).fetch_one(&state.db).await?;
    let members = sqlx::query("SELECT cm.id,cm.\"conversationId\",cm.\"userId\",cm.\"joinedAt\"::timestamptz,u.\"fullName\",u.email,u.role::text FROM \"ConversationMember\" cm JOIN \"User\" u ON u.id=cm.\"userId\" WHERE cm.\"conversationId\"=$1")
        .bind(id).fetch_all(&state.db).await?;
    let members: Vec<serde_json::Value> = members.into_iter().map(|m| {
        let mut member = json!({
            "id": m.try_get::<String,_>("id").unwrap_or_default(),
            "conversationId": m.try_get::<String,_>("conversationId").unwrap_or_default(),
            "userId": m.try_get::<String,_>("userId").unwrap_or_default(),
            "joinedAt": m.try_get::<chrono::DateTime<Utc>,_>("joinedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        });
        if include_member_users {
            member["user"] = json!({"id": m.try_get::<String,_>("userId").unwrap_or_default(), "fullName": m.try_get::<String,_>("fullName").unwrap_or_default(), "email": m.try_get::<String,_>("email").unwrap_or_default(), "role": m.try_get::<String,_>("role").unwrap_or_default()});
        }
        member
    }).collect();
    let batch_id: Option<String> = row.try_get("batchId").unwrap_or(None);
    let mut conversation = json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "title": row.try_get::<Option<String>,_>("title").unwrap_or(None),
        "type": row.try_get::<String,_>("type").unwrap_or_default(),
        "batchId": batch_id,
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "members": members,
    });
    if include_batch {
        let batch = if let Some(batch_id) = batch_id {
            sqlx::query("SELECT id,name,section FROM \"Batch\" WHERE id=$1").bind(batch_id).fetch_optional(&state.db).await?
                .map(|b| json!({"id": b.try_get::<String,_>("id").unwrap_or_default(), "name": b.try_get::<String,_>("name").unwrap_or_default(), "section": b.try_get::<String,_>("section").unwrap_or_default()}))
        } else {
            None
        };
        conversation["batch"] = batch.unwrap_or(serde_json::Value::Null);
    }
    Ok(conversation)
}

#[cfg(test)]
mod tests {
    use super::{
        can_access_messages, direct_pair_key, direct_recipient_ids, owns_attachment_key,
        parse_message_cursor, student_direct_recipient_in_scope,
    };
    use chrono::SecondsFormat;

    #[test]
    fn direct_recipient_limit_counts_all_entries() {
        assert!(direct_recipient_ids(None).is_err());
        assert!(direct_recipient_ids(Some(&[])).is_err());
        assert!(direct_recipient_ids(Some(&vec!["a".into(); 50])).is_ok());
        assert!(direct_recipient_ids(Some(&vec!["a".into(); 51])).is_err());
    }

    #[test]
    fn direct_pair_key_is_symmetric_and_ignores_duplicate_members() {
        assert_eq!(
            direct_pair_key("b", &["a".into(), "a".into(), "b".into()]),
            Some(("a:b".into(), "a"))
        );
        assert_eq!(
            direct_pair_key("a", &["b".into()]),
            Some(("a:b".into(), "b"))
        );
        assert!(direct_pair_key("a", &["a".into()]).is_none());
        assert!(direct_pair_key("a", &["b".into(), "c".into()]).is_none());
    }

    #[test]
    fn message_cursor_round_trips_timestamp_and_id() {
        let cursor = "2026-11-29T03:04:05.123456Z~message-123";
        let (timestamp, id) = parse_message_cursor(cursor).expect("valid cursor");
        assert_eq!(
            timestamp.to_rfc3339_opts(SecondsFormat::Micros, true),
            "2026-11-29T03:04:05.123456Z"
        );
        assert_eq!(id, "message-123");
    }

    #[test]
    fn message_cursor_rejects_missing_or_invalid_parts() {
        assert!(parse_message_cursor("message-123").is_err());
        assert!(parse_message_cursor("not-a-time~message-123").is_err());
        assert!(parse_message_cursor("2026-11-29T03:04:05Z~").is_err());
    }

    #[test]
    fn messaging_access_allows_all_user_roles() {
        assert!(can_access_messages("STUDENT"));
        assert!(can_access_messages("ADMIN"));
        assert!(can_access_messages("SUPERADMIN"));
        assert!(!can_access_messages("UNKNOWN"));
    }

    #[test]
    fn attachment_key_must_be_safe_and_owned_by_the_user() {
        let traversal = "uploads/user-1/../other/file.jpg".to_string();
        let owned = "uploads/user-1/ok.jpg".to_string();

        assert!(!owns_attachment_key("user-1", Some(&traversal)));
        assert!(owns_attachment_key("user-1", Some(&owned)));
    }

    #[test]
    fn student_direct_recipients_must_be_active_coordinator_or_batchmate() {
        let cases = [
            (
                "ADMIN",
                "ACTIVE",
                Some("batch-1"),
                Some("batch-1"),
                true,
                true,
            ),
            (
                "ADMIN",
                "ACTIVE",
                Some("batch-2"),
                Some("batch-1"),
                false,
                false,
            ),
            (
                "STUDENT",
                "ACTIVE",
                Some("batch-1"),
                Some("batch-1"),
                false,
                true,
            ),
            (
                "STUDENT",
                "ACTIVE",
                Some("batch-2"),
                Some("batch-1"),
                false,
                false,
            ),
            (
                "STUDENT",
                "INACTIVE",
                Some("batch-1"),
                Some("batch-1"),
                false,
                false,
            ),
            ("ADMIN", "ACTIVE", None, None, false, true),
            ("STUDENT", "ACTIVE", Some("batch-1"), None, false, false),
            ("SUPERADMIN", "ACTIVE", None, Some("batch-1"), false, true),
            (
                "SUPERADMIN",
                "SUSPENDED",
                None,
                Some("batch-1"),
                false,
                false,
            ),
        ];
        for (role, status, recipient_batch, student_batch, coordinates_batch, expected) in cases {
            assert_eq!(
                student_direct_recipient_in_scope(
                    role,
                    status,
                    recipient_batch,
                    student_batch,
                    coordinates_batch,
                ),
                expected,
            );
        }
    }
}
