use crate::error::AppError;
use chrono::Utc;
use serde_json::{json, Value};
use sqlx::{PgConnection, PgPool, Row};

const ALLOWED_ROUNDING_RULES: [&str; 4] = [
    "EXACT_MINUTES",
    "ROUND_DOWN_15",
    "ROUND_UP_15",
    "NEAREST_QUARTER",
];

const BOOL_POLICY_KEYS: [&str; 7] = [
    "allowSelfRegistration",
    "allowStudentSelfTasks",
    "autoAcceptSelfTasks",
    "requireSelfTaskEvidence",
    "requireActiveShiftForUnassigned",
    "allowOpenLabInspections",
    "autoApproveCleanAttendance",
];

/// Deep singleton institutional policy module owning defaults, validation,
/// atomic updates, and audit snapshots for `"SystemConfig"`.
#[derive(Clone, Debug)]
pub struct SystemPolicy {
    pub required_pre_ojt_hours: f64,
    pub task_categories: Value,
    pub task_templates: Value,
    pub credit_rounding_rule: String,
    pub allow_self_registration: bool,
    pub allow_student_self_tasks: bool,
    pub auto_accept_self_tasks: bool,
    pub require_self_task_evidence: bool,
    pub require_active_shift_for_unassigned: bool,
    pub allow_open_lab_inspections: bool,
    pub auto_approve_clean_attendance: bool,
    pub updated_at: String,
}

impl SystemPolicy {
    pub fn to_json(&self) -> Value {
        let mut value = self.audit_snapshot();
        value["updatedAt"] = json!(self.updated_at);
        value
    }

    pub fn audit_snapshot(&self) -> Value {
        json!({
            "requiredPreOjtHours": self.required_pre_ojt_hours,
            "taskCategories": self.task_categories,
            "taskTemplates": self.task_templates,
            "creditRoundingRule": self.credit_rounding_rule,
            "allowSelfRegistration": self.allow_self_registration,
            "allowStudentSelfTasks": self.allow_student_self_tasks,
            "autoAcceptSelfTasks": self.auto_accept_self_tasks,
            "requireSelfTaskEvidence": self.require_self_task_evidence,
            "requireActiveShiftForUnassigned": self.require_active_shift_for_unassigned,
            "allowOpenLabInspections": self.allow_open_lab_inspections,
            "autoApproveCleanAttendance": self.auto_approve_clean_attendance,
        })
    }

    pub async fn load(db: &PgPool) -> Result<Self, AppError> {
        let mut conn = db.acquire().await?;
        Self::load_conn(&mut conn).await
    }

    pub async fn load_conn(conn: &mut PgConnection) -> Result<Self, AppError> {
        let select = "SELECT \"requiredPreOjtHours\",\"taskCategories\",\"taskTemplates\",\"creditRoundingRule\",\"allowSelfRegistration\",\"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\",\"allowOpenLabInspections\",\"autoApproveCleanAttendance\",\"updatedAt\"::timestamptz FROM \"SystemConfig\" WHERE system_config_id='singleton'";
        let row = if let Some(row) = sqlx::query(select).fetch_optional(&mut *conn).await? {
            row
        } else {
            sqlx::query(
                "INSERT INTO \"SystemConfig\" (system_config_id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (system_config_id) DO NOTHING",
            )
            .execute(&mut *conn)
            .await?;
            sqlx::query(select).fetch_one(&mut *conn).await?
        };
        Ok(Self {
            required_pre_ojt_hours: row.try_get("requiredPreOjtHours").unwrap_or(100.0),
            task_categories: row.try_get("taskCategories").unwrap_or_else(|_| json!([])),
            task_templates: row.try_get("taskTemplates").unwrap_or_else(|_| json!([])),
            credit_rounding_rule: row
                .try_get::<String, _>("creditRoundingRule")
                .unwrap_or_else(|_| "EXACT_MINUTES".to_string()),
            allow_self_registration: row.try_get("allowSelfRegistration").unwrap_or(true),
            allow_student_self_tasks: row.try_get("allowStudentSelfTasks").unwrap_or(true),
            auto_accept_self_tasks: row.try_get("autoAcceptSelfTasks").unwrap_or(true),
            require_self_task_evidence: row.try_get("requireSelfTaskEvidence").unwrap_or(false),
            require_active_shift_for_unassigned: row
                .try_get("requireActiveShiftForUnassigned")
                .unwrap_or(true),
            allow_open_lab_inspections: row.try_get("allowOpenLabInspections").unwrap_or(true),
            auto_approve_clean_attendance: row
                .try_get("autoApproveCleanAttendance")
                .unwrap_or(false),
            updated_at: row
                .try_get::<chrono::DateTime<Utc>, _>("updatedAt")
                .map(|d| d.to_rfc3339())
                .unwrap_or_default(),
        })
    }

    pub fn validate_patch(body: &Value) -> Result<(), AppError> {
        if let Some(v) = body.get("requiredPreOjtHours") {
            let n = v
                .as_f64()
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            if !(n > 0.0 && n <= 1000.0) {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
        }
        for key in BOOL_POLICY_KEYS {
            if body.get(key).is_some_and(|value| value.as_bool().is_none()) {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
        }
        if let Some(v) = body.get("creditRoundingRule") {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            if !ALLOWED_ROUNDING_RULES.contains(&s) {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
        }
        if let Some(v) = body.get("taskCategories") {
            let arr = v
                .as_array()
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            if arr.is_empty() || arr.len() > 20 {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
            for c in arr {
                let s = c
                    .as_str()
                    .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
                if s.trim().is_empty() || s.chars().count() > 80 {
                    return Err(AppError::BadRequest("Invalid config.".into()));
                }
            }
        }
        if let Some(v) = body.get("taskTemplates") {
            let templates: Vec<Value> = serde_json::from_value(v.clone())
                .map_err(|_| AppError::BadRequest("Invalid config.".into()))?;
            if templates.len() > 50 {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
            for template in templates {
                let title = template
                    .get("title")
                    .and_then(|value| value.as_str())
                    .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
                let category = template
                    .get("category")
                    .and_then(|value| value.as_str())
                    .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
                let instructions = template
                    .get("instructions")
                    .and_then(|value| value.as_str())
                    .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
                if title.trim().is_empty()
                    || title.chars().count() > 160
                    || category.trim().is_empty()
                    || category.chars().count() > 80
                    || instructions.trim().is_empty()
                    || instructions.chars().count() > 2000
                {
                    return Err(AppError::BadRequest("Invalid config.".into()));
                }
            }
        }
        Ok(())
    }

    pub async fn apply_patch(db: &PgPool, body: &Value) -> Result<(Self, Self), AppError> {
        Self::validate_patch(body)?;
        let mut tx = db.begin().await?;
        let previous = Self::load_conn(&mut tx).await?;
        let mut any = false;

        if let Some(v) = body.get("requiredPreOjtHours").and_then(|x| x.as_f64()) {
            sqlx::query("UPDATE \"SystemConfig\" SET \"requiredPreOjtHours\"=$1,\"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(v)
                .execute(&mut *tx)
                .await?;
            any = true;
        }
        if let Some(v) = body.get("creditRoundingRule").and_then(|x| x.as_str()) {
            sqlx::query("UPDATE \"SystemConfig\" SET \"creditRoundingRule\"=$1,\"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(v)
                .execute(&mut *tx)
                .await?;
            any = true;
        }
        if let Some(v) = body.get("taskCategories") {
            sqlx::query("UPDATE \"SystemConfig\" SET \"taskCategories\"=$1,\"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(v)
                .execute(&mut *tx)
                .await?;
            any = true;
        }
        for key in BOOL_POLICY_KEYS {
            if let Some(value) = body.get(key).and_then(|x| x.as_bool()) {
                let query = format!(
                    "UPDATE \"SystemConfig\" SET \"{key}\"=$1,\"updatedAt\"=NOW() WHERE system_config_id='singleton'"
                );
                sqlx::query(&query).bind(value).execute(&mut *tx).await?;
                any = true;
            }
        }
        if let Some(value) = body.get("taskTemplates") {
            sqlx::query("UPDATE \"SystemConfig\" SET \"taskTemplates\"=$1,\"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(value)
                .execute(&mut *tx)
                .await?;
            any = true;
        }
        if !any {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }

        let updated = Self::load_conn(&mut tx).await?;
        tx.commit().await?;
        Ok((previous, updated))
    }

    pub async fn update_task_meta(
        db: &PgPool,
        categories: Option<&Value>,
        templates: Option<&Value>,
    ) -> Result<Self, AppError> {
        let mut tx = db.begin().await?;
        let _ = Self::load_conn(&mut tx).await?;
        if let Some(cats) = categories {
            sqlx::query("UPDATE \"SystemConfig\" SET \"taskCategories\"=$1, \"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(cats)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(tpls) = templates {
            sqlx::query("UPDATE \"SystemConfig\" SET \"taskTemplates\"=$1, \"updatedAt\"=NOW() WHERE system_config_id='singleton'")
                .bind(tpls)
                .execute(&mut *tx)
                .await?;
        }
        let updated = Self::load_conn(&mut tx).await?;
        tx.commit().await?;
        Ok(updated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::postgres::PgPoolOptions;

    #[test]
    fn validate_patch_accepts_valid_rules_and_rejects_invalid_values() {
        assert!(SystemPolicy::validate_patch(&json!({
            "requiredPreOjtHours": 120.0,
            "creditRoundingRule": "ROUND_DOWN_15",
            "allowSelfRegistration": false,
            "taskCategories": ["Networking", "Hardware"],
            "taskTemplates": [{
                "title": "Cable Check",
                "category": "Networking",
                "instructions": "Inspect patch panel"
            }]
        }))
        .is_ok());

        for bad in [
            json!({"requiredPreOjtHours": 0.0}),
            json!({"requiredPreOjtHours": 1001.0}),
            json!({"creditRoundingRule": "INVALID"}),
            json!({"allowSelfRegistration": "yes"}),
            json!({"taskCategories": []}),
            json!({"taskCategories": [""]}),
            json!({"taskTemplates": [{"title": "", "category": "A", "instructions": "B"}]}),
        ] {
            assert!(matches!(
                SystemPolicy::validate_patch(&bad),
                Err(AppError::BadRequest(_))
            ));
        }
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn load_conn_bootstraps_then_reads_current_policy_without_inserting() {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into()
        });
        let pool = PgPoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .expect("local Postgres must be reachable for SystemPolicy tests");
        let mut tx = pool.begin().await.unwrap();
        sqlx::query(r#"CREATE TEMP TABLE "SystemConfig" (LIKE public."SystemConfig" INCLUDING ALL) ON COMMIT DROP"#)
            .execute(&mut *tx)
            .await
            .unwrap();

        let policy = SystemPolicy::load_conn(&mut tx).await.unwrap();
        assert_eq!(policy.required_pre_ojt_hours, 100.0);
        assert_eq!(policy.credit_rounding_rule, "EXACT_MINUTES");
        let singleton: String =
            sqlx::query_scalar(r#"SELECT system_config_id FROM "SystemConfig""#)
                .fetch_one(&mut *tx)
                .await
                .unwrap();
        assert_eq!(singleton, "singleton");

        // A statement-level trigger rejects even an INSERT that would skip a conflict.
        sqlx::raw_sql(
            r#"
            CREATE FUNCTION pg_temp.reject_policy_insert() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                RAISE EXCEPTION 'unexpected System Policy INSERT';
            END;
            $$;
            CREATE TRIGGER reject_insert BEFORE INSERT ON "SystemConfig"
            FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.reject_policy_insert();
            UPDATE "SystemConfig" SET "requiredPreOjtHours" = 125;
            "#,
        )
        .execute(&mut *tx)
        .await
        .unwrap();

        let policy = SystemPolicy::load_conn(&mut tx).await.unwrap();
        assert_eq!(policy.required_pre_ojt_hours, 125.0);
        tx.rollback().await.unwrap();
    }

    #[test]
    fn audit_snapshot_captures_all_eleven_policy_fields() {
        let policy = SystemPolicy {
            required_pre_ojt_hours: 120.0,
            task_categories: json!(["Hardware"]),
            task_templates: json!([{"title": "T1"}]),
            credit_rounding_rule: "NEAREST_QUARTER".to_string(),
            allow_self_registration: false,
            allow_student_self_tasks: false,
            auto_accept_self_tasks: false,
            require_self_task_evidence: true,
            require_active_shift_for_unassigned: false,
            allow_open_lab_inspections: false,
            auto_approve_clean_attendance: true,
            updated_at: "2026-12-11T00:00:00Z".to_string(),
        };
        let snapshot = policy.audit_snapshot();
        let obj = snapshot.as_object().expect("snapshot must be an object");
        assert_eq!(obj.len(), 11);
        for key in [
            "requiredPreOjtHours",
            "taskCategories",
            "taskTemplates",
            "creditRoundingRule",
            "allowSelfRegistration",
            "allowStudentSelfTasks",
            "autoAcceptSelfTasks",
            "requireSelfTaskEvidence",
            "requireActiveShiftForUnassigned",
            "allowOpenLabInspections",
            "autoApproveCleanAttendance",
        ] {
            assert!(obj.contains_key(key), "missing policy field {key}");
        }
    }

    #[test]
    fn public_json_is_audit_snapshot_plus_updated_at() {
        let policy = SystemPolicy {
            required_pre_ojt_hours: 120.0,
            task_categories: json!(["Hardware"]),
            task_templates: json!([{"title": "T1"}]),
            credit_rounding_rule: "NEAREST_QUARTER".to_string(),
            allow_self_registration: false,
            allow_student_self_tasks: false,
            auto_accept_self_tasks: false,
            require_self_task_evidence: true,
            require_active_shift_for_unassigned: false,
            allow_open_lab_inspections: false,
            auto_approve_clean_attendance: true,
            updated_at: "2026-12-11T00:00:00Z".to_string(),
        };
        let snapshot = policy.audit_snapshot();
        let api = policy.to_json();
        let snapshot_obj = snapshot.as_object().expect("snapshot must be an object");
        let api_obj = api.as_object().expect("public response must be an object");
        assert_eq!(snapshot_obj.len(), 11);
        assert!(!snapshot_obj.contains_key("updatedAt"));
        assert_eq!(api_obj.len(), 12);
        assert_eq!(api["updatedAt"], json!("2026-12-11T00:00:00Z"));
        for (key, value) in snapshot_obj {
            assert_eq!(api_obj.get(key), Some(value), "public field {key} differs");
        }
    }
}
