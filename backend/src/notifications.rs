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
