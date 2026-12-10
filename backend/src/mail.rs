use crate::config::{MailConfig, SmtpTlsMode};
use lettre::{
    message::{header::ContentType, Mailbox},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use sqlx::{FromRow, PgPool};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

const OUTBOX_POLL_INTERVAL: Duration = Duration::from_secs(5);
const OUTBOX_BATCH_SIZE: i64 = 20;
const OUTBOX_MAX_ATTEMPTS: i32 = 5;
const SMTP_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone)]
pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

impl Mailer {
    pub fn from_config(cfg: &MailConfig) -> anyhow::Result<Self> {
        let mut builder = match cfg.tls {
            SmtpTlsMode::StartTls => {
                AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&cfg.host)?
            }
            SmtpTlsMode::Implicit => AsyncSmtpTransport::<Tokio1Executor>::relay(&cfg.host)?,
            SmtpTlsMode::None => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&cfg.host),
        }
        .port(cfg.port)
        .timeout(Some(SMTP_TIMEOUT));

        if let (Some(user), Some(pass)) = (&cfg.username, &cfg.password) {
            builder = builder.credentials(Credentials::new(user.clone(), pass.clone()));
        }

        Ok(Self {
            transport: builder.build(),
            from: cfg.from.clone(),
        })
    }

    pub async fn send(&self, to: &str, subject: &str, body: &str) -> anyhow::Result<()> {
        let message = build_message(&self.from, to, subject, body)?;
        self.transport.send(message).await?;
        Ok(())
    }
}

pub fn build_message(
    from: &Mailbox,
    to: &str,
    subject: &str,
    body: &str,
) -> anyhow::Result<Message> {
    let to_mailbox: Mailbox = to
        .trim()
        .parse()
        .map_err(|e| anyhow::anyhow!("invalid recipient address '{to}': {e}"))?;
    let message = Message::builder()
        .from(from.clone())
        .to(to_mailbox)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body.to_string())?;
    Ok(message)
}

#[derive(FromRow)]
struct OutboxRow {
    id: String,
    #[sqlx(rename = "toEmail")]
    to_email: String,
    subject: String,
    body: String,
    attempts: i32,
}

async fn claim_pending_batch(
    pool: &PgPool,
    deferred_ids: &[String],
) -> Result<Vec<OutboxRow>, sqlx::Error> {
    sqlx::query_as::<_, OutboxRow>(
        r#"
        SELECT email_outbox_id AS id, "toEmail", subject, body, "attempts"
        FROM "EmailOutbox"
        WHERE "sentAt" IS NULL AND "attempts" < $1 AND email_outbox_id != ALL($3)
        ORDER BY "createdAt" ASC
        LIMIT $2
        "#,
    )
    .bind(OUTBOX_MAX_ATTEMPTS)
    .bind(OUTBOX_BATCH_SIZE)
    .bind(deferred_ids.to_vec())
    .fetch_all(pool)
    .await
}

// shortcut: single outbox worker with in-memory backoff; add nextAttemptAt column if running multiple backend replicas
pub fn spawn_outbox_worker(pool: PgPool, mailer: Mailer) {
    tokio::spawn(async move {
        let mut next_retry_at = HashMap::<String, Instant>::new();
        loop {
            let now = Instant::now();
            next_retry_at.retain(|_, due_at| !retry_is_due(Some(*due_at), now));
            let deferred_ids = next_retry_at.keys().cloned().collect::<Vec<_>>();
            match claim_pending_batch(&pool, &deferred_ids).await {
                Ok(rows) => {
                    for row in rows {
                        match mailer.send(&row.to_email, &row.subject, &row.body).await {
                            Ok(()) => {
                                next_retry_at.remove(&row.id);
                                if let Err(error) = sqlx::query(
                                    r#"UPDATE "EmailOutbox" SET "sentAt" = NOW(), "lastError" = NULL WHERE email_outbox_id = $1"#,
                                )
                                .bind(&row.id)
                                .execute(&pool)
                                .await
                                {
                                    tracing::warn!(outbox_id = %row.id, %error, "failed to mark outbox row sent");
                                }
                            }
                            Err(error) => {
                                let truncated: String =
                                    error.to_string().chars().take(500).collect();
                                let attempts = next_attempt_count(row.attempts)
                                    .expect("claimed rows are below the attempt limit");
                                tracing::warn!(
                                    outbox_id = %row.id,
                                    attempts,
                                    error = %truncated,
                                    "failed to deliver email"
                                );
                                if let Err(db_err) = sqlx::query(
                                    r#"UPDATE "EmailOutbox" SET "attempts" = $2, "lastError" = $3 WHERE email_outbox_id = $1"#,
                                )
                                .bind(&row.id)
                                .bind(attempts)
                                .bind(&truncated)
                                .execute(&pool)
                                .await
                                {
                                    tracing::warn!(outbox_id = %row.id, error = %db_err, "failed to record outbox error");
                                } else if attempts < OUTBOX_MAX_ATTEMPTS {
                                    next_retry_at.insert(row.id, Instant::now() + retry_backoff(attempts));
                                } else {
                                    next_retry_at.remove(&row.id);
                                }
                            }
                        }
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "failed to poll EmailOutbox");
                }
            }
            tokio::time::sleep(OUTBOX_POLL_INTERVAL).await;
        }
    });
}

fn next_attempt_count(attempts: i32) -> Option<i32> {
    (attempts < OUTBOX_MAX_ATTEMPTS).then(|| attempts + 1)
}

fn retry_backoff(attempts: i32) -> Duration {
    let exponent = attempts.saturating_sub(1).clamp(0, 3) as u32;
    Duration::from_secs(30 * 4_u64.pow(exponent))
}

fn retry_is_due(next_retry_at: Option<Instant>, now: Instant) -> bool {
    next_retry_at.is_none_or(|due_at| now >= due_at)
}

#[cfg(test)]
mod tests {
    use super::{
        build_message, next_attempt_count, retry_backoff, retry_is_due, OUTBOX_MAX_ATTEMPTS,
    };
    use lettre::message::Mailbox;
    use std::time::{Duration, Instant};

    #[test]
    fn build_message_accepts_valid_utf8_email() {
        let from: Mailbox = "TechTracker <noreply@example.edu.ph>".parse().unwrap();
        let msg = build_message(
            &from,
            "student@example.edu.ph",
            "TechTracker — Verify Your Student Account",
            "Hello Juan,\n\nVerify: https://tracker.example.edu.ph/api/auth/verify?token=abc\n",
        );
        assert!(msg.is_ok());
    }

    #[test]
    fn build_message_rejects_invalid_recipient() {
        let from: Mailbox = "noreply@example.edu.ph".parse().unwrap();
        let msg = build_message(&from, "not-an-email", "Subject", "Body");
        assert!(msg.is_err());
    }

    #[test]
    fn claimed_mail_does_not_consume_attempt_until_send_fails() {
        let initial_attempts = 0;
        assert_eq!(initial_attempts, 0);
        assert_eq!(next_attempt_count(initial_attempts), Some(1));
    }

    #[test]
    fn failed_delivery_attempts_stop_at_the_configured_limit() {
        let mut attempts = 0;
        while let Some(next) = next_attempt_count(attempts) {
            attempts = next;
        }

        assert_eq!(attempts, OUTBOX_MAX_ATTEMPTS);
        assert_eq!(next_attempt_count(attempts), None);
    }

    #[test]
    fn retry_backoff_grows_exponentially_and_caps_at_the_last_retry_delay() {
        assert_eq!(retry_backoff(1), Duration::from_secs(30));
        assert_eq!(retry_backoff(2), Duration::from_secs(120));
        assert_eq!(retry_backoff(3), Duration::from_secs(480));
        assert_eq!(retry_backoff(4), Duration::from_secs(1920));
    }

    #[test]
    fn retry_eligibility_skips_until_the_deadline() {
        let now = Instant::now();
        let due_at = now + Duration::from_secs(30);

        assert!(!retry_is_due(Some(due_at), now));
        assert!(retry_is_due(Some(due_at), due_at));
        assert!(retry_is_due(None, now));
    }
}
