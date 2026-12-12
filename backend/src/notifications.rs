use crate::error::Result;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

pub(crate) async fn insert_notification_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_id: &str,
    kind: &str,
    title: &str,
    body: &str,
    link: &str,
) -> Result<()> {
    insert_notifications_tx(tx, &[user_id.to_owned()], kind, title, body, link).await
}

pub(crate) async fn insert_notifications_tx(
    tx: &mut Transaction<'_, Postgres>,
    user_ids: &[String],
    kind: &str,
    title: &str,
    body: &str,
    link: &str,
) -> Result<()> {
    if user_ids.is_empty() {
        return Ok(());
    }
    let notification_ids: Vec<String> = (0..user_ids.len())
        .map(|_| Uuid::new_v4().to_string())
        .collect();
    sqlx::query(
        "INSERT INTO \"Notification\" (notification_id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") \
         SELECT notification_id,user_id,$3::\"NotificationType\",$4,$5,$6,false,NOW() \
         FROM UNNEST($1::text[],$2::text[]) AS n(notification_id,user_id)",
    )
    .bind(&notification_ids)
    .bind(user_ids)
    .bind(kind)
    .bind(title)
    .bind(body)
    .bind(link)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
