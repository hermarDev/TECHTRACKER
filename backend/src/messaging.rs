use crate::error::{AppError, Result};
use crate::scope::{
    has_conversation_access, CONVERSATION_ACCESS_PREDICATE, CONVERSATION_MEMBER_CANDIDATES,
};
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct MessageInput {
    pub body: String,
    #[serde(rename = "attachmentKey")]
    pub attachment_key: Option<String>,
    #[serde(rename = "attachmentName")]
    pub attachment_name: Option<String>,
    #[serde(rename = "attachmentMime")]
    pub attachment_mime: Option<String>,
    #[serde(rename = "attachmentSize")]
    pub attachment_size: Option<i64>,
}

pub(crate) async fn insert_message(
    mut tx: Transaction<'_, Postgres>,
    conversation_id: &str,
    sender_id: &str,
    input: &MessageInput,
) -> Result<String> {
    // Keep Batch assignment stable between the authorization check and commit.
    sqlx::query(
        r#"SELECT b.batch_id FROM "Conversation" c JOIN "Batch" b ON b.batch_id=c."batchId"
           WHERE c.conversation_id=$1 AND c.type='BATCH' FOR SHARE OF b"#,
    )
    .bind(conversation_id)
    .fetch_optional(&mut *tx)
    .await?;
    if !has_conversation_access(&mut *tx, conversation_id, sender_id).await? {
        return Err(AppError::Forbidden);
    }

    let id = Uuid::new_v4().to_string();
    // The conversation update serializes sends before checking for unread notices.
    sqlx::query(r#"UPDATE "Conversation" SET "updatedAt"=NOW() WHERE conversation_id=$1"#)
        .bind(conversation_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        r#"INSERT INTO "Message" (message_id,"conversationId","senderId",body,"attachmentKey","attachmentName","attachmentMime","attachmentSize","createdAt")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())"#,
    )
    .bind(&id)
    .bind(conversation_id)
    .bind(sender_id)
    .bind(&input.body)
    .bind(input.attachment_key.as_deref())
    .bind(input.attachment_name.as_deref())
    .bind(input.attachment_mime.as_deref())
    .bind(input.attachment_size.map(|size| size as i32))
    .execute(&mut *tx)
    .await?;

    let link = format!("/messages?conversationId={conversation_id}");
    let query = format!(
        r#"INSERT INTO "Notification" (notification_id, "userId", type, title, body, link)
           SELECT gen_random_uuid()::text, u.user_id, 'MESSAGE', 'New message',
                  'You have a new message in this conversation.', $3
           FROM "Conversation" c
           JOIN LATERAL ({CONVERSATION_MEMBER_CANDIDATES}) candidate ON true
           JOIN "User" u ON u.user_id = candidate."userId"
           WHERE c.conversation_id = $1 AND u.user_id <> $2 AND {CONVERSATION_ACCESS_PREDICATE}
             AND NOT EXISTS (
                 SELECT 1 FROM "Notification" n
                 WHERE n."userId" = u.user_id AND n.type = 'MESSAGE'
                   AND n.link = $3 AND NOT n."isRead"
             )"#,
    );
    sqlx::query(&query)
        .bind(conversation_id)
        .bind(sender_id)
        .bind(link)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(id)
}
