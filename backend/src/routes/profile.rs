use crate::audit::write_audit_log;
use crate::auth::{hash_password_async, verify_password_async};
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::Utc;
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

fn is_valid_ph_phone(phone: &str) -> bool {
    let digits = phone.as_bytes();
    digits.len() == 11
        && digits.starts_with(b"09")
        && digits.iter().all(|digit| digit.is_ascii_digit())
}

fn can_update_student_details(role: &str, input: &ProfileUpdateInput) -> bool {
    role == "STUDENT" || (input.program.is_none() && input.section.is_none())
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
    let row = sqlx::query("SELECT id,email,\"fullName\",role::text,status::text,\"studentIdNo\",program,section,phone,\"batchId\",\"requiredHours\",\"createdAt\"::timestamptz FROM \"User\" WHERE id=$1")
        .bind(&auth.0.sub).fetch_optional(&state.db).await?
        .ok_or(AppError::NotFound)?;
    let user = json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "email": row.try_get::<String,_>("email").unwrap_or_default(),
        "fullName": row.try_get::<String,_>("fullName").unwrap_or_default(),
        "role": row.try_get::<String,_>("role").unwrap_or_default(),
        "status": row.try_get::<String,_>("status").unwrap_or_default(),
        "studentIdNo": row.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None),
        "program": row.try_get::<Option<String>,_>("program").unwrap_or(None),
        "section": row.try_get::<Option<String>,_>("section").unwrap_or(None),
        "phone": row.try_get::<Option<String>,_>("phone").unwrap_or(None),
        "batchId": row.try_get::<Option<String>,_>("batchId").unwrap_or(None),
        "requiredHours": row.try_get::<f64,_>("requiredHours").unwrap_or(100.0),
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    });
    Ok(Json(json!({"user": user})))
}

async fn update_profile(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    let input: ProfileUpdateInput = serde_json::from_value(body)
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
    if let Some(ref phone) = input.phone {
        if !phone.is_empty() && !is_valid_ph_phone(phone) {
            return Err(AppError::BadRequest(
                "Phone number must be 11 digits starting with 09".into(),
            ));
        }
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
        sqlx::query("UPDATE \"User\" SET \"fullName\"=$1, \"updatedAt\"=NOW() WHERE id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.phone {
        let pv: Option<&str> = if v.is_empty() { None } else { Some(v) };
        sqlx::query("UPDATE \"User\" SET phone=$1, \"updatedAt\"=NOW() WHERE id=$2")
            .bind(pv)
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.program {
        sqlx::query("UPDATE \"User\" SET program=$1, \"updatedAt\"=NOW() WHERE id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(v) = &input.section {
        sqlx::query("UPDATE \"User\" SET section=$1, \"updatedAt\"=NOW() WHERE id=$2")
            .bind(v.trim())
            .bind(&auth.0.sub)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let row =
        sqlx::query("SELECT id,email,\"fullName\",phone,program,section FROM \"User\" WHERE id=$1")
            .bind(&auth.0.sub)
            .fetch_one(&state.db)
            .await?;
    let user = json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "email": row.try_get::<String,_>("email").unwrap_or_default(),
        "fullName": row.try_get::<String,_>("fullName").unwrap_or_default(),
        "phone": row.try_get::<Option<String>,_>("phone").unwrap_or(None),
        "program": row.try_get::<Option<String>,_>("program").unwrap_or(None),
        "section": row.try_get::<Option<String>,_>("section").unwrap_or(None),
    });
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "PROFILE_UPDATED",
        "User",
        &auth.0.sub,
        json!({"fullName": user.get("fullName"), "phone": user.get("phone")}),
    )
    .await
    .ok();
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
    let new_password_length = input.new_password.chars().count();
    if !(8..=128).contains(&new_password_length) {
        return Err(AppError::BadRequest(
            "New password must be between 8 and 128 characters".into(),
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

    let row = sqlx::query("SELECT \"passwordHash\" FROM \"User\" WHERE id=$1")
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
    let updated_row = sqlx::query("UPDATE \"User\" SET \"passwordHash\"=$1, \"tokenVersion\"=\"tokenVersion\"+1, \"updatedAt\"=NOW() WHERE id=$2 RETURNING \"tokenVersion\"")
        .bind(&new_hash)
        .bind(&auth.0.sub)
        .fetch_one(&state.db)
        .await?;
    let token_version: i32 = updated_row.try_get("tokenVersion")?;
    let mut refreshed_payload = auth.0.clone();
    refreshed_payload.token_version = token_version;
    let new_token = crate::auth::sign_session_jwt(&state.config, &refreshed_payload)?;
    let cookie = crate::routes::auth::cookie_str(
        &new_token,
        crate::auth::SESSION_MAX_AGE_SECONDS,
        state.config.is_prod(),
    );
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "AUTH_PASSWORD_CHANGED",
        "User",
        &auth.0.sub,
        json!({"email": auth.0.email, "via": "PROFILE"}),
    )
    .await
    .ok();
    let mut response = Json(json!({"message": "Password changed successfully."})).into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, cookie.parse().unwrap());
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::{can_update_student_details, is_valid_ph_phone, ProfileUpdateInput};

    #[test]
    fn accepts_only_11_digits_starting_with_09() {
        assert!(is_valid_ph_phone("09123456789"));
        assert!(!is_valid_ph_phone("0912345678"));
        assert!(!is_valid_ph_phone("091234567890"));
        assert!(!is_valid_ph_phone("08123456789"));
        assert!(!is_valid_ph_phone("0912345678a"));
        assert!(!is_valid_ph_phone("+639123456789"));
        assert!(!is_valid_ph_phone("09123456789 "));
        assert!(!is_valid_ph_phone("09 123456789"));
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
}
