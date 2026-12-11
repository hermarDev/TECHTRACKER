use crate::audit::write_audit_log;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::scope::CONVERSATION_ACCESS_PREDICATE;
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
use sqlx::{Postgres, Row, Transaction};
use uuid::Uuid;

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

#[derive(Deserialize)]
struct MessageInput {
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

async fn has_conversation_access(
    db: &sqlx::PgPool,
    conversation_id: &str,
    user_id: &str,
) -> Result<bool> {
    let query = format!(
        "SELECT EXISTS (SELECT 1 FROM \"Conversation\" c JOIN \"User\" u ON u.user_id=$2 WHERE c.conversation_id=$1 AND {CONVERSATION_ACCESS_PREDICATE})"
    );
    Ok(sqlx::query_scalar(&query)
        .bind(conversation_id)
        .bind(user_id)
        .fetch_one(db)
        .await?)
}

const MAX_MESSAGE_BODY_CHARS: usize = 4000;

async fn prepare_message_input(
    state: &AppState,
    user_id: &str,
    mut input: MessageInput,
) -> Result<MessageInput> {
    let body = input.body.trim().to_string();
    if body.is_empty() {
        return Err(AppError::BadRequest("Message body is required".into()));
    }
    if body.chars().count() > MAX_MESSAGE_BODY_CHARS {
        return Err(AppError::BadRequest(format!(
            "Message body must be at most {MAX_MESSAGE_BODY_CHARS} characters."
        )));
    }
    input.body = body;
    if let Some(key) = input.attachment_key.as_deref() {
        let verified_size = state
            .storage
            .verify_user_upload(user_id, key, input.attachment_size)
            .await?;
        input.attachment_size = Some(i64::from(verified_size));
    }
    Ok(input)
}

async fn ensure_conversation_member(
    tx: &mut Transaction<'_, Postgres>,
    conversation_id: &str,
    user_id: &str,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\",\"joinedAt\") \
         SELECT $1, $2, $3, NOW() \
         WHERE NOT EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=$2 AND cm.\"userId\"=$3)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(conversation_id)
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn contacts(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    let rows = sqlx::query(
        "SELECT u.user_id AS id,u.\"fullName\",u.email,u.role::text AS role FROM \"User\" u WHERE u.status::text='ACTIVE' AND u.user_id <> $2 AND (($1='STUDENT' AND (u.role::text='SUPERADMIN' OR (u.role::text='ADMIN' AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.batch_id=$3 AND b.technical_staff_id=u.user_id))) OR (u.role::text='STUDENT' AND $3::text IS NOT NULL AND u.\"batchId\"=$3))) OR ($1='ADMIN' AND (u.role::text IN ('SUPERADMIN','ADMIN') OR (u.role::text='STUDENT' AND EXISTS (SELECT 1 FROM \"Batch\" b WHERE b.technical_staff_id=$2 AND b.batch_id=u.\"batchId\")))) OR ($1='SUPERADMIN' AND u.role::text IN ('SUPERADMIN','ADMIN','STUDENT'))) ORDER BY CASE u.role::text WHEN 'SUPERADMIN' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END,u.\"fullName\" ASC",
    )
    .bind(scope.role_str())
    .bind(scope.user_id)
    .bind(auth.0.batch_id.as_deref())
    .fetch_all(&state.db)
    .await?;
    let contacts = rows
        .iter()
        .map(|row| {
            Ok::<_, sqlx::Error>(json!({
                "id": row.try_get::<String, _>("id")?,
                "fullName": row.try_get::<String, _>("fullName")?,
                "email": row.try_get::<String, _>("email")?,
                "role": row.try_get::<String, _>("role")?,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(Json(json!({ "contacts": contacts })))
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<MsgQuery>,
) -> Result<Json<serde_json::Value>> {
    let _scope = auth.scope()?;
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
    let total_query = format!("SELECT COUNT(*) AS c FROM \"Conversation\" c JOIN \"User\" u ON u.user_id=$1 WHERE {CONVERSATION_ACCESS_PREDICATE}");
    let total: i64 = sqlx::query(&total_query)
        .bind(&auth.0.sub)
        .fetch_one(&state.db)
        .await?
        .try_get("c")?;
    let conv_query = format!("SELECT c.conversation_id AS id,c.title,c.type::text,c.\"batchId\",c.\"createdAt\"::timestamptz,c.\"updatedAt\"::timestamptz FROM \"Conversation\" c JOIN \"User\" u ON u.user_id=$1 WHERE {CONVERSATION_ACCESS_PREDICATE} ORDER BY c.\"updatedAt\"::timestamptz DESC LIMIT $2 OFFSET $3");
    let convs = sqlx::query(&conv_query)
        .bind(&auth.0.sub)
        .bind(page_size)
        .bind(skip)
        .fetch_all(&state.db)
        .await?;
    let conv_ids: Vec<&str> = convs
        .iter()
        .map(|c| c.try_get::<&str, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let batch_ids: Vec<String> = convs
        .iter()
        .map(|c| c.try_get::<Option<String>, _>("batchId"))
        .collect::<std::result::Result<Vec<_>, _>>()?
        .into_iter()
        .flatten()
        .collect();

    let mut members_by_conv: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    for m in conversation_members(&state.db, &conv_ids).await? {
        let cid: String = m.try_get("conversationId")?;
        members_by_conv
            .entry(cid)
            .or_default()
            .push(conversation_member_json(&m, true)?);
    }
    let mut messages_by_conv: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    for m in sqlx::query("SELECT message_id AS id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\"::timestamptz FROM (SELECT message_id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\", ROW_NUMBER() OVER (PARTITION BY \"conversationId\" ORDER BY \"createdAt\" DESC) AS rn FROM \"Message\" WHERE \"conversationId\" = ANY($1)) ranked WHERE rn <= 50 ORDER BY \"conversationId\", \"createdAt\" DESC")
        .bind(&conv_ids).fetch_all(&state.db).await?
    {
        let cid: String = m.try_get("conversationId")?;
        messages_by_conv.entry(cid).or_default().push(json!({
            "id": m.try_get::<String, _>("id")?,
            "conversationId": m.try_get::<String, _>("conversationId")?,
            "senderId": m.try_get::<String, _>("senderId")?,
            "body": m.try_get::<String, _>("body")?,
            "attachmentKey": m.try_get::<Option<String>, _>("attachmentKey")?,
            "attachmentName": m.try_get::<Option<String>, _>("attachmentName")?,
            "attachmentMime": m.try_get::<Option<String>, _>("attachmentMime")?,
            "attachmentSize": m.try_get::<Option<i32>, _>("attachmentSize")?,
            "createdAt": m.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
        }));
    }
    let mut batches_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for b in
        sqlx::query("SELECT batch_id AS id,name,section FROM \"Batch\" WHERE batch_id = ANY($1)")
            .bind(&batch_ids)
            .fetch_all(&state.db)
            .await?
    {
        let id: String = b.try_get("id")?;
        batches_by_id.insert(
            id.clone(),
            json!({
                "id": id,
                "name": b.try_get::<String, _>("name")?,
                "section": b.try_get::<String, _>("section")?,
            }),
        );
    }

    let mut out = Vec::new();
    for c in convs {
        let cid: String = c.try_get("id")?;
        let members_json = members_by_conv.get(&cid).cloned().unwrap_or_default();
        let msgs_json = messages_by_conv.get(&cid).cloned().unwrap_or_default();
        let batch_id: Option<String> = c.try_get("batchId")?;
        let batch_json = batch_id
            .as_ref()
            .and_then(|bid| batches_by_id.get(bid).cloned());
        out.push(json!({
            "id": cid,
            "title": c.try_get::<Option<String>, _>("title")?,
            "type": c.try_get::<String, _>("type")?,
            "batchId": batch_id,
            "createdAt": c.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            "updatedAt": c.try_get::<chrono::DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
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
    let exists =
        sqlx::query("SELECT conversation_id AS id FROM \"Conversation\" WHERE conversation_id=$1")
            .bind(conversation_id)
            .fetch_optional(&state.db)
            .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    if !has_conversation_access(&state.db, conversation_id, user_id).await? {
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
        sqlx::query("SELECT m.message_id AS id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.user_id=m.\"senderId\" WHERE m.\"conversationId\"=$1 AND (m.\"createdAt\"::timestamptz,m.message_id) < ($2,$3) ORDER BY m.\"createdAt\"::timestamptz DESC,m.message_id DESC LIMIT $4")
            .bind(conversation_id)
            .bind(before_time)
            .bind(before_id)
            .bind(fetch_limit)
            .fetch_all(&state.db)
            .await?
    } else {
        sqlx::query("SELECT m.message_id AS id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.user_id=m.\"senderId\" WHERE m.\"conversationId\"=$1 ORDER BY m.\"createdAt\"::timestamptz DESC,m.message_id DESC LIMIT $2")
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
        .map(message_with_sender_json)
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let next_cursor = if has_more {
        rows.last()
            .map(|message| {
                let created_at = message
                    .try_get::<DateTime<Utc>, _>("createdAt")?
                    .to_rfc3339_opts(SecondsFormat::Micros, true);
                let id = message.try_get::<String, _>("id")?;
                Ok::<_, sqlx::Error>(format!("{created_at}~{id}"))
            })
            .transpose()?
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
    let scope = auth.scope()?;
    let input: MsgSendInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid input".into()))?;
    let message = prepare_message_input(
        &state,
        &auth.0.sub,
        MessageInput {
            body: input.body,
            attachment_key: input.attachment_key,
            attachment_name: input.attachment_name,
            attachment_mime: input.attachment_mime,
            attachment_size: input.attachment_size,
        },
    )
    .await?;

    // existing conversation
    if let Some(cid) = &input.conversation_id {
        let conv = sqlx::query(
            "SELECT conversation_id AS id FROM \"Conversation\" WHERE conversation_id=$1",
        )
        .bind(cid)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::NotFound)?;
        let _ = conv;
        // membership check
        if !has_conversation_access(&state.db, cid, &auth.0.sub).await? {
            return Err(AppError::Forbidden);
        }
        // create message
        let msg_json = insert_and_load_message(&state, cid, &auth.0.sub, &message, None).await?;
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
        let batch =
            sqlx::query("SELECT batch_id AS id,technical_staff_id FROM \"Batch\" WHERE batch_id=$1")
                .bind(&bid)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or_else(|| AppError::NotFound)?;
        let technical_staff_id: Option<String> = batch.try_get("technical_staff_id")?;
        scope.can_manage_batch(technical_staff_id.as_deref())?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(format!("batch:{bid}"))
            .execute(&mut *tx)
            .await?;
        let existing_batch_conv = sqlx::query(
            "SELECT conversation_id AS id FROM \"Conversation\" WHERE type::text='BATCH' AND \"batchId\"=$1 ORDER BY \"updatedAt\" DESC, conversation_id ASC LIMIT 1",
        )
        .bind(&bid)
        .fetch_optional(&mut *tx)
        .await?
        .map(|row| row.try_get::<String, _>("id"))
        .transpose()?;
        if let Some(existing_id) = existing_batch_conv {
            conv_id = existing_id;
        } else {
            sqlx::query("INSERT INTO \"Conversation\" (conversation_id,type,\"batchId\",\"createdAt\",\"updatedAt\") VALUES ($1,'BATCH',$2,NOW(),NOW())")
                .bind(&conv_id).bind(&bid).execute(&mut *tx).await?;
        }
        // Sender, assigned Technical Staff, and batch Students are conversation members.
        ensure_conversation_member(&mut tx, &conv_id, &auth.0.sub).await?;
        if let Some(staff_id) = technical_staff_id.as_deref() {
            ensure_conversation_member(&mut tx, &conv_id, staff_id).await?;
        }
        sqlx::query(
            "INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\",\"joinedAt\") \
             SELECT gen_random_uuid()::text, $1, u.user_id, NOW() \
             FROM \"User\" u \
             WHERE u.\"batchId\"=$2 AND u.role::text='STUDENT' \
               AND NOT EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=$1 AND cm.\"userId\"=u.user_id)",
        )
        .bind(&conv_id)
        .bind(&bid)
        .execute(&mut *tx)
        .await?;
    } else if let Some(rids) = direct_recipients {
        scope
            .ensure_direct_recipients_in_scope(&mut tx, auth.0.batch_id.as_deref(), rids)
            .await?;
        let existing_conversation = if let Some((key, recipient)) =
            direct_pair_key(&auth.0.sub, rids)
        {
            sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
                .bind(key)
                .execute(&mut *tx)
                .await?;
            sqlx::query("SELECT c.conversation_id AS id FROM \"Conversation\" c WHERE c.type::text='DIRECT' AND EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.conversation_id AND cm.\"userId\"=$1) AND EXISTS (SELECT 1 FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.conversation_id AND cm.\"userId\"=$2) AND (SELECT COUNT(*) FROM \"ConversationMember\" cm WHERE cm.\"conversationId\"=c.conversation_id)=2 ORDER BY c.\"updatedAt\" DESC,c.conversation_id ASC LIMIT 1")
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
            sqlx::query("INSERT INTO \"Conversation\" (conversation_id,type,\"createdAt\",\"updatedAt\") VALUES ($1,'DIRECT',NOW(),NOW())")
                .bind(&conv_id).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\",\"joinedAt\") VALUES ($1,$2,$3,NOW())")
                .bind(Uuid::new_v4().to_string()).bind(&conv_id).bind(&auth.0.sub).execute(&mut *tx).await?;
            for rid in rids {
                sqlx::query("INSERT INTO \"ConversationMember\" (conversation_member_id,\"conversationId\",\"userId\",\"joinedAt\") VALUES ($1,$2,$3,NOW()) ON CONFLICT DO NOTHING")
                    .bind(Uuid::new_v4().to_string()).bind(&conv_id).bind(rid).execute(&mut *tx).await?;
            }
        }
    } else {
        return Err(AppError::BadRequest("Invalid type".into()));
    }

    // create message
    let msg_json =
        insert_and_load_message(&state, &conv_id, &auth.0.sub, &message, Some(tx)).await?;
    // fetch conversation
    let conv_json = conversation_with_members(&state, &conv_id, true, true).await?;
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
    let _scope = auth.scope()?;
    let b = prepare_message_input(
        &state,
        &auth.0.sub,
        serde_json::from_value::<MessageInput>(body)
            .map_err(|_| AppError::BadRequest("Invalid input".into()))?,
    )
    .await?;
    let exists =
        sqlx::query("SELECT conversation_id AS id FROM \"Conversation\" WHERE conversation_id=$1")
            .bind(&conv_id)
            .fetch_optional(&state.db)
            .await?;
    if exists.is_none() {
        return Err(AppError::NotFound);
    }
    if !has_conversation_access(&state.db, &conv_id, &auth.0.sub).await? {
        return Err(AppError::Forbidden);
    }
    let msg_json = insert_and_load_message(&state, &conv_id, &auth.0.sub, &b, None).await?;
    Ok((StatusCode::CREATED, Json(json!({"message": msg_json}))).into_response())
}

async fn insert_and_load_message(
    state: &AppState,
    conv_id: &str,
    sender_id: &str,
    input: &MessageInput,
    mut tx: Option<Transaction<'_, Postgres>>,
) -> Result<serde_json::Value> {
    let mid = Uuid::new_v4().to_string();
    // Only conversation creation and direct-pair reuse already have a transaction.
    {
        let mut connection;
        let db = match tx.as_mut() {
            Some(tx) => &mut **tx,
            None => {
                connection = state.db.acquire().await?;
                &mut *connection
            }
        };
        sqlx::query("INSERT INTO \"Message\" (message_id,\"conversationId\",\"senderId\",body,\"attachmentKey\",\"attachmentName\",\"attachmentMime\",\"attachmentSize\",\"createdAt\") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())")
            .bind(&mid).bind(conv_id).bind(sender_id).bind(&input.body)
            .bind(input.attachment_key.as_deref()).bind(input.attachment_name.as_deref())
            .bind(input.attachment_mime.as_deref()).bind(input.attachment_size.map(|x| x as i32))
            .execute(&mut *db).await?;
        sqlx::query("UPDATE \"Conversation\" SET \"updatedAt\"=NOW() WHERE conversation_id=$1")
            .bind(conv_id)
            .execute(&mut *db)
            .await?;
    }
    if let Some(tx) = tx {
        tx.commit().await?;
    }
    crate::audit::log_audit_failure(
        write_audit_log(
        state,
        Some(sender_id),
        "MESSAGE_SENT",
        "Message",
        &mid,
        json!({"conversationId": conv_id}),
    ).await,
        "send message",
    );

    let msg = sqlx::query("SELECT m.message_id AS id,m.\"conversationId\",m.\"senderId\",m.body,m.\"attachmentKey\",m.\"attachmentName\",m.\"attachmentMime\",m.\"attachmentSize\",m.\"createdAt\"::timestamptz,u.\"fullName\" AS \"senderFullName\",u.email AS \"senderEmail\" FROM \"Message\" m JOIN \"User\" u ON u.user_id=m.\"senderId\" WHERE m.message_id=$1").bind(&mid).fetch_one(&state.db).await?;
    Ok(message_with_sender_json(&msg)?)
}

fn message_with_sender_json(
    message: &impl super::RowGet,
) -> std::result::Result<serde_json::Value, sqlx::Error> {
    let sender_id = message.get_str("senderId")?;
    Ok(json!({
        "id": message.get_str("id")?,
        "conversationId": message.get_str("conversationId")?,
        "senderId": sender_id,
        "body": message.get_str("body")?,
        "attachmentKey": message.get_opt_str("attachmentKey")?,
        "attachmentName": message.get_opt_str("attachmentName")?,
        "attachmentMime": message.get_opt_str("attachmentMime")?,
        "attachmentSize": message.get_opt_i32("attachmentSize")?,
        "createdAt": message.get_dt("createdAt")?.to_rfc3339(),
        "sender": {
            "id": sender_id,
            "fullName": message.get_str("senderFullName")?,
            "email": message.get_str("senderEmail")?,
        },
    }))
}

fn conversation_member_json(
    m: &impl super::RowGet,
    include_user: bool,
) -> std::result::Result<serde_json::Value, sqlx::Error> {
    let mut member = json!({
        "id": m.get_str("id")?,
        "conversationId": m.get_str("conversationId")?,
        "userId": m.get_str("userId")?,
        "joinedAt": m.get_dt("joinedAt")?.to_rfc3339(),
    });
    if include_user {
        member["user"] = json!({
            "id": m.get_str("userId")?,
            "fullName": m.get_str("fullName")?,
            "email": m.get_str("email")?,
            "role": m.get_str("role")?,
        });
    }
    Ok(member)
}

async fn conversation_members(
    db: &sqlx::PgPool,
    ids: &[&str],
) -> Result<Vec<sqlx::postgres::PgRow>> {
    // Derived members need stable response metadata even without a stored membership.
    let query = format!(
        r#"SELECT COALESCE(cm.conversation_member_id, c.conversation_id || ':' || u.user_id) AS id,
                  c.conversation_id AS "conversationId", u.user_id AS "userId",
                  COALESCE(cm."joinedAt", GREATEST(c."createdAt", u."createdAt"))::timestamptz AS "joinedAt",
                  u."fullName", u.email, u.role::text
           FROM "Conversation" c
           JOIN LATERAL (
               SELECT stored."userId" FROM "ConversationMember" stored
               WHERE stored."conversationId" = c.conversation_id
               UNION
               SELECT student.user_id FROM "User" student
               WHERE c.type::text = 'BATCH' AND student."batchId" = c."batchId"
                 AND student.role::text = 'STUDENT'
           ) candidate ON true
           JOIN "User" u ON u.user_id = candidate."userId"
           LEFT JOIN "ConversationMember" cm ON cm."conversationId" = c.conversation_id AND cm."userId" = u.user_id
           WHERE c.conversation_id = ANY($1) AND {CONVERSATION_ACCESS_PREDICATE}"#
    );
    Ok(sqlx::query(&query).bind(ids).fetch_all(db).await?)
}

async fn conversation_with_members(
    state: &AppState,
    id: &str,
    include_batch: bool,
    include_member_users: bool,
) -> Result<serde_json::Value> {
    let row = sqlx::query("SELECT conversation_id AS id,title,type::text,\"batchId\",\"createdAt\"::timestamptz,\"updatedAt\"::timestamptz FROM \"Conversation\" WHERE conversation_id=$1")
        .bind(id).fetch_one(&state.db).await?;
    let members = conversation_members(&state.db, &[id]).await?;
    let members = members
        .iter()
        .map(|m| conversation_member_json(m, include_member_users))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let batch_id: Option<String> = row.try_get("batchId")?;
    let mut conversation = json!({
        "id": row.try_get::<String, _>("id")?,
        "title": row.try_get::<Option<String>, _>("title")?,
        "type": row.try_get::<String, _>("type")?,
        "batchId": batch_id,
        "createdAt": row.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>, _>("updatedAt")?.to_rfc3339(),
        "members": members,
    });
    if include_batch {
        let batch = if let Some(batch_id) = batch_id {
            sqlx::query("SELECT batch_id AS id,name,section FROM \"Batch\" WHERE batch_id=$1")
                .bind(batch_id)
                .fetch_optional(&state.db)
                .await?
                .map(|b| {
                    Ok::<_, sqlx::Error>(json!({
                        "id": b.try_get::<String, _>("id")?,
                        "name": b.try_get::<String, _>("name")?,
                        "section": b.try_get::<String, _>("section")?,
                    }))
                })
                .transpose()?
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
        direct_pair_key, direct_recipient_ids, parse_message_cursor, CONVERSATION_ACCESS_PREDICATE,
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
    fn batch_chat_access_uses_the_students_current_batch() {
        let predicate = CONVERSATION_ACCESS_PREDICATE;
        assert!(predicate.contains("u.\"batchId\"=c.\"batchId\""));
        assert!(predicate.contains("u.role::text='STUDENT' AND c.type::text='BATCH'"));
        assert!(predicate.contains("ConversationMember"));
        assert!(predicate.contains("u.role::text<>'STUDENT' OR c.type::text<>'BATCH'"));
    }

    #[test]
    fn message_with_sender_json_preserves_null_attachment_and_errors_on_bad_columns() {
        use super::super::row_test_support::{MockCol, MockRow};
        use super::message_with_sender_json;
        use chrono::Utc;

        let mut row = MockRow::from_pairs([
            ("id", MockCol::Str("m1".into())),
            ("conversationId", MockCol::Str("c1".into())),
            ("senderId", MockCol::Str("u1".into())),
            ("body", MockCol::Str("hi".into())),
            ("attachmentKey", MockCol::OptStr(None)),
            ("attachmentName", MockCol::OptStr(None)),
            ("attachmentMime", MockCol::OptStr(None)),
            ("attachmentSize", MockCol::OptI32(None)),
            ("createdAt", MockCol::Dt(Utc::now())),
            ("senderFullName", MockCol::Str("Alice".into())),
            ("senderEmail", MockCol::Str("a@example.com".into())),
        ]);
        let mapped = message_with_sender_json(&row).expect("valid message row should map");
        assert!(mapped["attachmentSize"].is_null());
        row.remove("attachmentSize");
        assert!(matches!(
            message_with_sender_json(&row),
            Err(sqlx::Error::ColumnNotFound(col)) if col == "attachmentSize"
        ));
    }

    #[tokio::test]
    async fn verify_user_upload_checks_ownership_existence_and_size() {
        let root = std::env::temp_dir().join(format!("tt-msg-test-{}", uuid::Uuid::new_v4()));
        let storage = crate::storage::EvidenceStorage::new(root.clone());
        let key = "uploads/user-1/sample.png";
        let mut guard = storage.save_one(key, b"png-bytes").await.unwrap();
        guard.commit();

        assert_eq!(
            storage.verify_user_upload("user-1", key, Some(9)).await.unwrap(),
            9
        );
        assert!(storage.verify_user_upload("user-2", key, Some(9)).await.is_err());
        assert!(storage
            .verify_user_upload("user-1", "uploads/user-1/missing.png", None)
            .await
            .is_err());
        assert!(storage.verify_user_upload("user-1", key, Some(999)).await.is_err());

        let _ = tokio::fs::remove_dir_all(&root).await;
    }
}
