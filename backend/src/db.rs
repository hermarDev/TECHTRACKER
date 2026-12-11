use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

pub fn max_connections() -> u32 {
    std::env::var("DB_MAX_CONNECTIONS")
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(25)
        .clamp(1, 100)
}

pub async fn create_pool(database_url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new()
        .max_connections(max_connections())
        .connect(database_url)
        .await?;
    Ok(pool)
}

#[cfg(test)]
mod tests {
    use super::max_connections;

    #[test]
    fn default_and_bounds_are_sane() {
        let value = max_connections();
        assert!((1..=100).contains(&value));
    }

    #[tokio::test]
    #[ignore = "requires local Postgres with post-push SQL applied"]
    async fn targeted_indexes_match_query_columns_and_predicates() {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").expect("DATABASE_URL is required");
        let pool = super::create_pool(&db_url).await.unwrap();
        let indexes: Vec<(String, String)> = sqlx::query_as(
            "SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = current_schema()",
        )
        .fetch_all(&pool)
        .await
        .unwrap();

        let expected = [
            (
                "AttendanceLog",
                r#"btree ("photoInKey") WHERE ("photoInKey" IS NOT NULL)"#,
            ),
            (
                "AttendanceLog",
                r#"btree ("photoOutKey") WHERE ("photoOutKey" IS NOT NULL)"#,
            ),
            (
                "InspectionItem",
                r#"btree ("photoKey") WHERE ("photoKey" IS NOT NULL)"#,
            ),
            (
                "Message",
                r#"btree ("attachmentKey") WHERE ("attachmentKey" IS NOT NULL)"#,
            ),
            (
                "EmailOutbox",
                r#"btree ("createdAt") WHERE ("sentAt" IS NULL)"#,
            ),
            (
                "Notification",
                r#"btree ("userId") WHERE ("isRead" = false)"#,
            ),
            ("TaskSubmission", r#"gin ("attachmentKeys")"#),
            ("TaskSubmission", r#"btree ("assignmentId")"#),
            ("Schedule", r#"btree ("batchId")"#),
            ("Task", r#"btree ("batchId", "createdById")"#),
            ("Task", r#"btree ("createdById")"#),
            ("Inspection", r#"btree ("roomId", "createdAt")"#),
            ("InspectionItem", r#"btree ("inspectionId", "unitId")"#),
            ("ConversationMember", r#"btree ("userId")"#),
            ("EscalationCase", r#"btree (status, "createdAt")"#),
        ];

        for (table, definition) in expected {
            assert!(
                indexes.iter().any(|(actual_table, index)| {
                    actual_table == table
                        && index
                            .split_once(" USING ")
                            .is_some_and(|(_, actual)| actual == definition)
                }),
                "missing index on {table} USING {definition}"
            );
        }
    }
}
