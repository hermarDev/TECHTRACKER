use crate::audit::write_audit_log;
use crate::auth::{
    cookie_str, hash_password_async, secure_cookie, verify_password_async, SESSION_MAX_AGE_SECONDS,
};
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::validation::is_valid_password_length;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;

#[derive(Deserialize)]
struct ProfileUpdateInput {
    #[serde(rename = "fullName")]
    full_name: Option<String>,
    phone: Option<String>,
    program: Option<String>,
    section: Option<String>,
}

#[derive(Deserialize)]
struct ChangePasswordInput {
    #[serde(rename = "currentPassword")]
    current_password: String,
    #[serde(rename = "newPassword")]
    new_password: String,
    #[serde(rename = "confirmPassword")]
    confirm_password: String,
}

fn normalize_ph_phone(phone: &str) -> Option<String> {
    let digits = phone.as_bytes();
    if digits.len() == 11
        && digits.starts_with(b"09")
        && digits.iter().all(|digit| digit.is_ascii_digit())
    {
        Some(phone.to_owned())
    } else if digits.len() == 13
        && digits.starts_with(b"+639")
        && digits[3..].iter().all(|digit| digit.is_ascii_digit())
    {
        Some(format!("0{}", &phone[3..]))
    } else {
        None
    }
}

fn can_update_student_details(role: &str, input: &ProfileUpdateInput) -> bool {
    role == "STUDENT" || (input.program.is_none() && input.section.is_none())
}

fn password_change_cookie(token: &str, config: &crate::config::Config) -> String {
    cookie_str(token, SESSION_MAX_AGE_SECONDS, secure_cookie(config))
}

pub fn router() -> Router<AppState> {
    Router::new().route(
        "/api/profile",
        get(get_profile).put(update_profile).patch(change_password),
    )
}

async fn get_profile(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    let row = sqlx::query("SELECT user_id AS id,email,\"fullName\",role::text,status::text,\"studentIdNo\",program,section,phone,\"batchId\",\"requiredHours\",\"createdAt\"::timestamptz FROM \"User\" WHERE user_id=$1")
        .bind(&auth.0.sub).fetch_optional(&state.db).await?
        .ok_or(AppError::NotFound)?;
    let user = profile_row_json(&row, auth.must_change_password())?;
    Ok(Json(json!({"user": user})))
}

fn profile_row_json(
    row: &impl super::RowGet,
    must_change_password: bool,
) -> std::result::Result<serde_json::Value, sqlx::Error> {
    Ok(json!({
        "id": row.get_str("id")?,
        "email": row.get_str("email")?,
        "fullName": row.get_str("fullName")?,
        "role": row.get_str("role")?,
        "status": row.get_str("status")?,
        "studentIdNo": row.get_opt_str("studentIdNo")?,
        "program": row.get_opt_str("program")?,
        "section": row.get_opt_str("section")?,
        "phone": row.get_opt_str("phone")?,
        "batchId": row.get_opt_str("batchId")?,
        "requiredHours": row.get_f64("requiredHours")?,
        "mustChangePassword": must_change_password,
        "createdAt": row.get_dt("createdAt")?.to_rfc3339(),
    }))
}

async fn update_profile(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let mut input: ProfileUpdateInput = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Invalid profile details".into()))?;
    if !can_update_student_details(&auth.0.role, &input) {
        return Err(AppError::Forbidden);
    }

    // validation
    if let Some(ref name) = input.full_name {
        if name.trim().len() < 2 || name.trim().len() > 120 {
            return Err(AppError::BadRequest("Full name is required".into()));
        }
    }
    if let Some(phone) = input.phone.as_mut().filter(|phone| !phone.is_empty()) {
        *phone = normalize_ph_phone(phone).ok_or_else(|| {
            AppError::BadRequest("Phone number must be 11 digits starting with 09 or +639".into())
        })?;
    }
    if let Some(ref p) = input.program {
        if p.trim().len() < 2 || p.trim().len() > 40 {
            return Err(AppError::BadRequest("Program is required".into()));
        }
    }
    if let Some(ref s) = input.section {
        if s.trim().is_empty() || s.trim().len() > 40 {
            return Err(AppError::BadRequest("Section is required".into()));
        }
    }

    // Update only provided fields (TS sends undefined for absent keys).
    let mut tx = state.db.begin().await?;
    if let Some(v) = &input.full_name {
        sqlx::query("UPDATE \"User\" SET \"fullName\"=$1, \"updatedAt\"=NOW() WHERE user_id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.phone {
        let pv: Option<&str> = if v.is_empty() { None } else { Some(v) };
        sqlx::query("UPDATE \"User\" SET phone=$1, \"updatedAt\"=NOW() WHERE user_id=$2")
            .bind(pv)
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.program {
        sqlx::query("UPDATE \"User\" SET program=$1, \"updatedAt\"=NOW() WHERE user_id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.section {
        sqlx::query("UPDATE \"User\" SET section=$1, \"updatedAt\"=NOW() WHERE user_id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let row =
        sqlx::query("SELECT user_id AS id,email,\"fullName\",phone,program,section FROM \"User\" WHERE user_id=$1")
            .bind(&auth.0.sub)
            .fetch_one(&state.db)
            .await?;
    let user = json!({
        "id": row.try_get::<String, _>("id")?,
        "email": row.try_get::<String, _>("email")?,
        "fullName": row.try_get::<String, _>("fullName")?,
        "phone": row.try_get::<Option<String>, _>("phone")?,
        "program": row.try_get::<Option<String>, _>("program")?,
        "section": row.try_get::<Option<String>, _>("section")?,
    });
    crate::audit::log_audit_failure(
        write_audit_log(
        &state,
        Some(&auth.0.sub),
        "PROFILE_UPDATED",
        "User",
        &auth.0.sub,
        json!({"fullName": user.get("fullName"), "phone": user.get("phone")}),
    ).await,
        "update profile",
    );
    Ok(Json(
        json!({"user": user, "message": "Profile updated successfully."}),
    ))
}

async fn change_password(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<axum::response::Response> {
    use axum::http::header::SET_COOKIE;
    use axum::response::IntoResponse;

    let input: ChangePasswordInput = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Invalid password change details".into()))?;
    if input.current_password.is_empty() {
        return Err(AppError::BadRequest("Current password is required".into()));
    }
    if !is_valid_password_length(&input.new_password) {
        return Err(AppError::BadRequest(
            "New password must be at least 8 characters and no more than 72 UTF-8 bytes".into(),
        ));
    }
    if input.new_password != input.confirm_password {
        return Err(AppError::BadRequest("New passwords do not match".into()));
    }
    if input.new_password == input.current_password {
        return Err(AppError::BadRequest(
            "New password must differ from current password".into(),
        ));
    }

    let row = sqlx::query("SELECT \"passwordHash\" FROM \"User\" WHERE user_id=$1")
        .bind(&auth.0.sub)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::NotFound)?;
    let hash: String = row.try_get("passwordHash")?;
    if !verify_password_async(input.current_password, hash).await {
        return Err(AppError::BadRequest(
            "Current password is incorrect.".into(),
        ));
    }
    let new_hash = hash_password_async(input.new_password).await?;
    let updated_row = sqlx::query("UPDATE \"User\" SET \"passwordHash\"=$1, \"mustChangePassword\"=false, \"tokenVersion\"=\"tokenVersion\"+1, \"updatedAt\"=NOW() WHERE user_id=$2 AND \"tokenVersion\"=$3 RETURNING \"tokenVersion\"")
        .bind(&new_hash)
        .bind(&auth.0.sub)
        .bind(auth.0.token_version)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::Unauthorized)?;
    let token_version: i32 = updated_row.try_get("tokenVersion")?;
    let mut refreshed_payload = auth.0.clone();
    refreshed_payload.token_version = token_version;
    let new_token = crate::auth::sign_session_jwt(&state.config, &refreshed_payload)?;
    let cookie = password_change_cookie(&new_token, &state.config);
    crate::audit::log_audit_failure(
        write_audit_log(
        &state,
        Some(&auth.0.sub),
        "AUTH_PASSWORD_CHANGED",
        "User",
        &auth.0.sub,
        json!({"email": auth.0.email, "via": "PROFILE"}),
    ).await,
        "change profile password",
    );
    let mut response = Json(json!({"message": "Password changed successfully."})).into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, cookie.parse().unwrap());
    Ok(response)
}


#[cfg(test)]
mod tests {
    use super::{
        can_update_student_details, normalize_ph_phone, password_change_cookie, ProfileUpdateInput,
    };
    use crate::validation::is_valid_password_length;

    #[test]
    fn password_change_keeps_the_cookie_secure_over_https_in_development() {
        let mut config = crate::config::Config {
            database_url: String::new(),
            jwt_secret: String::new(),
            app_url: "https://tracker.example.test".into(),
            env: "development".into(),
            mail: None,
            storage_root: ".storage".into(),
        };
        let cookie = super::password_change_cookie("test-token", &config);
        assert!(cookie.split("; ").any(|part| part == "Secure"));

        config.app_url = "http://localhost:3000".into();
        let cookie = super::password_change_cookie("test-token", &config);
        assert!(!cookie.split("; ").any(|part| part == "Secure"));
    }

    #[test]
    fn normalizes_supported_ph_phone_formats() {
        assert_eq!(
            normalize_ph_phone("09123456789").as_deref(),
            Some("09123456789")
        );
        assert_eq!(
            normalize_ph_phone("+639123456789").as_deref(),
            Some("09123456789")
        );
        assert_eq!(normalize_ph_phone("0912345678"), None);
        assert_eq!(normalize_ph_phone("091234567890"), None);
        assert_eq!(normalize_ph_phone("08123456789"), None);
        assert_eq!(normalize_ph_phone("0912345678a"), None);
        assert_eq!(normalize_ph_phone("+638123456789"), None);
        assert_eq!(normalize_ph_phone("09123456789 "), None);
        assert_eq!(normalize_ph_phone("09 123456789"), None);
        assert_eq!(normalize_ph_phone("12345"), None);
    }

    #[test]
    fn password_length_counts_unicode_scalars_and_limits_utf8_bytes() {
        assert!(is_valid_password_length("12345678"));
        assert!(!is_valid_password_length("1234567"));
        assert!(is_valid_password_length(&"a".repeat(72)));
        assert!(!is_valid_password_length(&"a".repeat(73)));
        assert!(is_valid_password_length("éééééééé"));
        assert!(is_valid_password_length(&"é".repeat(36)));
        assert!(!is_valid_password_length(&"é".repeat(37)));
        assert!(is_valid_password_length("🦀🦀🦀🦀🦀🦀🦀🦀"));
    }

    #[test]
    fn only_students_can_update_program_or_section() {
        let class_details_update = ProfileUpdateInput {
            full_name: None,
            phone: None,
            program: Some("BSIT".into()),
            section: None,
        };
        let ordinary_profile_update = ProfileUpdateInput {
            full_name: None,
            phone: None,
            program: None,
            section: None,
        };

        assert!(can_update_student_details("STUDENT", &class_details_update));
        assert!(!can_update_student_details("ADMIN", &class_details_update));
        assert!(!can_update_student_details(
            "SUPERADMIN",
            &class_details_update
        ));
        assert!(can_update_student_details(
            "ADMIN",
            &ordinary_profile_update
        ));
    }

    #[test]
    fn password_change_cookie_secure_flag_matches_env_and_app_url() {
        let config = |env: &str, app_url: &str| crate::config::Config {
            database_url: String::new(),
            jwt_secret: String::new(),
            app_url: app_url.into(),
            env: env.into(),
            mail: None,
            storage_root: std::path::PathBuf::from(".storage"),
        };
        assert!(password_change_cookie(
            "token",
            &config("development", "https://tracker.example.test")
        )
        .contains("; Secure"));
        assert!(!password_change_cookie(
            "token",
            &config("development", "http://tracker.example.test")
        )
        .contains("; Secure"));
        assert!(password_change_cookie(
            "token",
            &config("production", "http://tracker.example.test")
        )
        .contains("; Secure"));
        assert!(password_change_cookie(
            "token",
            &config("production", "https://tracker.example.test")
        )
        .contains("; Secure"));
    }
}
