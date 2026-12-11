use crate::auth::{
    complete_password_reset, is_trusted_proxy, register_student, request_password_reset, sign_in,
    sign_out, verify_email, SignInOutcome,
};
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use crate::validation::{is_valid_password_length, ForgotPasswordInput, LoginInput, RegisterInput};
use axum::extract::{ConnectInfo, Query, State};
use axum::http::{header::SET_COOKIE, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::Row;
use std::net::{IpAddr, SocketAddr};
use validator::Validate;

fn auth_source_limit(default: i64) -> i64 {
    std::env::var("TECHTRACKER_AUTH_SOURCE_LIMIT")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(default)
}

fn auth_login_limit(default: i64) -> i64 {
    std::env::var("TECHTRACKER_AUTH_LOGIN_LIMIT")
        .ok()
        .and_then(|v| v.parse::<i64>().ok())
        .filter(|&v| v > 0)
        .unwrap_or(default)
}

fn source_ip(
    peer_addr: SocketAddr,
    headers: &HeaderMap,
    is_trusted_proxy: impl Fn(IpAddr) -> bool,
) -> String {
    if !is_trusted_proxy(peer_addr.ip()) {
        return peer_addr.ip().to_string();
    }

    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .into_iter()
        .flat_map(|value| value.rsplit(','))
        .filter_map(|value| value.trim().parse::<IpAddr>().ok())
        .find(|ip| !is_trusted_proxy(*ip))
        .map_or_else(|| peer_addr.ip().to_string(), |ip| ip.to_string())
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/verify", get(verify_get).post(verify_post))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/forgot-password", post(forgot_password))
        .route("/api/auth/reset-password", post(reset_password))
        .route("/api/auth/me", get(me))
}

#[derive(Deserialize)]
struct VerifyQuery {
    token: Option<String>,
}

async fn register(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let input: RegisterInput = serde_json::from_value(body.clone())
        .map_err(|_| AppError::BadRequest("Invalid registration details".into()))?;
    input
        .validate()
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    if let Some(cp) = &input.confirm_password {
        if cp != &input.password {
            return Err(AppError::BadRequest("Passwords do not match".into()));
        }
    }
    let email = input.email.to_lowercase();
    let source_bucket = format!(
        "register:src:{}",
        source_ip(peer_addr, &headers, is_trusted_proxy)
    );
    if !state
        .rate_limiter
        .allow(
            &state.db,
            &source_bucket,
            auth_source_limit(60),
            chrono::Duration::minutes(10),
        )
        .await
        .unwrap_or(false)
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "Too many registration attempts. Try again shortly."})),
        )
            .into_response());
    }
    if !state
        .rate_limiter
        .allow(
            &state.db,
            &format!("register:{email}"),
            10,
            chrono::Duration::minutes(10),
        )
        .await
        .unwrap_or(false)
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "Too many registration attempts. Try again shortly."})),
        )
            .into_response());
    }

    let student = register_student(&state.db, &state.config, input, Utc::now()).await?;
    let resp = json!({
        "user": {"id": student.user_id, "email": student.email, "fullName": student.full_name, "role": "STUDENT", "status": "PENDING_VERIFICATION"},
        "message": "Registration received. Check your email for the verification link."
    });
    Ok((StatusCode::CREATED, Json(resp)).into_response())
}

async fn enforce_source_rate_limit(
    state: &AppState,
    prefix: &str,
    peer_addr: SocketAddr,
    headers: &HeaderMap,
    max_attempts: i64,
    window: chrono::Duration,
    error_message: &str,
) -> Option<Response> {
    let source_bucket = format!(
        "{prefix}:src:{}",
        source_ip(peer_addr, headers, is_trusted_proxy)
    );
    if !state
        .rate_limiter
        .allow(&state.db, &source_bucket, max_attempts, window)
        .await
        .unwrap_or(false)
    {
        return Some(
            (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"error": error_message})),
            )
                .into_response(),
        );
    }
    None
}

async fn verify_get(State(state): State<AppState>, Query(q): Query<VerifyQuery>) -> Response {
    let base = state.config.app_url.trim_end_matches('/');
    let location = match q.token.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        Some(token) if token.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => {
            format!("{base}/verify?token={token}")
        }
        _ => format!("{base}/verify"),
    };
    Redirect::temporary(&location).into_response()
}

async fn verify_post(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    if let Some(resp) = enforce_source_rate_limit(
        &state,
        "verify",
        peer_addr,
        &headers,
        auth_source_limit(60),
        chrono::Duration::minutes(10),
        "Too many verification attempts. Try again shortly.",
    )
    .await
    {
        return Ok(resp);
    }
    let token = body
        .get("token")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 10)
        .ok_or_else(|| AppError::BadRequest("Invalid or expired verification token.".into()))?;
    let (user_id, email) = verify_email(&state.db, &token, Utc::now()).await?;
    let resp = json!({"message": "Email verified. Your account is now active — you can sign in.", "user": {"id": user_id, "email": email, "status": "ACTIVE"}});
    Ok(Json(resp).into_response())
}

async fn login(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let input: LoginInput = match serde_json::from_value(body) {
        Ok(v) => v,
        Err(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({"error": "Invalid sign-in details"})),
            )
                .into_response()
        }
    };
    if input.validate().is_err() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "Invalid sign-in details"})),
        )
            .into_response();
    }
    let email = input.email.to_lowercase();
    let password = input.password;
    let source_limit_key = format!(
        "login:src:{}",
        source_ip(peer_addr, &headers, is_trusted_proxy)
    );
    let limit_key = format!("login:{email}");
    let source_limit = auth_source_limit(120);
    let login_limit = auth_login_limit(20);

    for (key, max_attempts) in [(&source_limit_key, source_limit), (&limit_key, login_limit)] {
        if !state
            .rate_limiter
            .allow(&state.db, key, max_attempts, chrono::Duration::seconds(60))
            .await
            .unwrap_or(false)
        {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({"error": "Too many sign-in attempts. Try again shortly."})),
            )
                .into_response();
        }
    }

    match sign_in(&state.db, &state.config, &email, password, Utc::now()).await {
        Ok(SignInOutcome::Authenticated {
            session,
            must_change_password,
            cookie,
        }) => {
            let body = json!({
                "user": {"id": session.sub, "email": session.email, "fullName": session.full_name, "role": session.role, "status": "ACTIVE", "batchId": session.batch_id, "mustChangePassword": must_change_password},
                "message": "Signed in successfully."
            });
            let mut response = (StatusCode::OK, Json(body)).into_response();
            response.headers_mut().insert(SET_COOKIE, cookie.parse().unwrap());
            response
        }
        Ok(SignInOutcome::InvalidCredentials) => (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "Invalid email or password."})),
        )
            .into_response(),
        Ok(SignInOutcome::Locked { remaining_minutes }) => (
            StatusCode::LOCKED,
            Json(json!({
                "error": format!("Account is locked due to too many failed sign-in attempts. Try again in {} minute(s).", remaining_minutes),
                "remainingMinutes": remaining_minutes,
            })),
        )
            .into_response(),
        Ok(SignInOutcome::LockoutTriggered { remaining_minutes }) => (
            StatusCode::LOCKED,
            Json(json!({
                "error": "Account is locked due to 5 consecutive failed sign-in attempts. A security alert has been logged. Try again in 15 minutes.",
                "remainingMinutes": remaining_minutes,
                "remainingAttempts": 0,
            })),
        )
            .into_response(),
        Ok(SignInOutcome::PendingVerification) => (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "Verify your email address first. Check your inbox for the verification link."})),
        )
            .into_response(),
        Ok(SignInOutcome::SuspendedOrDeactivated) => (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "This account is suspended or deactivated. Contact your Technical Staff."})),
        )
            .into_response(),
        Err(error) => error.into_response(),
    }
}

async fn logout(State(state): State<AppState>, auth: Option<AuthUser>) -> Response {
    let cookie = sign_out(
        &state.db,
        &state.config,
        auth.as_ref().map(|auth| auth.0.sub.as_str()),
    )
    .await;
    let mut response = (
        StatusCode::OK,
        Json(json!({"message": "Signed out successfully."})),
    )
        .into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, cookie.parse().unwrap());
    response
}

async fn forgot_password(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let input: ForgotPasswordInput = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Enter a valid email address".into()))?;
    input
        .validate()
        .map_err(|e| AppError::BadRequest(e.to_string()))?;
    let email = input.email.to_lowercase();
    let source_bucket = format!(
        "forgot:src:{}",
        source_ip(peer_addr, &headers, is_trusted_proxy)
    );
    let limit_key = format!("forgot:{email}");
    if !state
        .rate_limiter
        .allow(
            &state.db,
            &source_bucket,
            auth_source_limit(60),
            chrono::Duration::minutes(10),
        )
        .await
        .unwrap_or(false)
        || !state
            .rate_limiter
            .allow(&state.db, &limit_key, 20, chrono::Duration::seconds(60))
            .await
            .unwrap_or(false)
    {
        return Ok((
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"error": "Too many password reset requests. Try again shortly."})),
        )
            .into_response());
    }

    let generic = "If an account exists for this email address, a password reset link has been sent. The link expires in 1 hour.";

    request_password_reset(&state.db, &state.config, &email, Utc::now()).await?;

    Ok(Json(json!({"message": generic})).into_response())
}

async fn reset_password(
    State(state): State<AppState>,
    ConnectInfo(peer_addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    if let Some(resp) = enforce_source_rate_limit(
        &state,
        "reset",
        peer_addr,
        &headers,
        auth_source_limit(60),
        chrono::Duration::minutes(10),
        "Too many password reset attempts. Try again shortly.",
    )
    .await
    {
        return Ok(resp);
    }
    #[derive(Deserialize)]
    struct B {
        token: String,
        password: String,
        #[serde(rename = "confirmPassword")]
        confirm_password: String,
    }
    let b: B = serde_json::from_value(body)
        .map_err(|_| AppError::BadRequest("Invalid reset details".into()))?;
    if !is_valid_password_length(&b.password) {
        return Err(AppError::BadRequest(
            "Password must be at least 8 characters and no more than 72 UTF-8 bytes".into(),
        ));
    }
    if b.password != b.confirm_password {
        return Err(AppError::BadRequest("Passwords do not match".into()));
    }
    let token = b.token.trim();
    if token.len() < 16 {
        return Err(AppError::BadRequest(
            "Invalid or expired reset token".into(),
        ));
    }

    complete_password_reset(&state.db, token, b.password, Utc::now()).await?;
    Ok(Json(json!({"message": "Password updated successfully. You can now sign in with your new password."})).into_response())
}

async fn me(State(state): State<AppState>, auth: AuthUser) -> Result<Response> {
    let row = sqlx::query(
        "SELECT \"studentIdNo\", section, \"requiredHours\" FROM \"User\" WHERE user_id=$1",
    )
    .bind(&auth.0.sub)
    .fetch_optional(&state.db)
    .await?;
    let (student_id_no, section, required_hours) = match row {
        Some(r) => (
            r.try_get::<Option<String>, _>("studentIdNo")?,
            r.try_get::<Option<String>, _>("section")?,
            r.try_get::<f64, _>("requiredHours").unwrap_or(100.0),
        ),
        None => (None, None, 100.0),
    };
    let pre = if auth.0.role == "STUDENT" && !auth.must_change_password() {
        crate::duty::is_pre_ojt_completed(&state.db, &auth.0.sub, required_hours).await?
    } else {
        false
    };
    let resp = json!({
        "user": {
            "id": auth.0.sub,
            "email": auth.0.email,
            "fullName": auth.0.full_name,
            "role": auth.0.role,
            "status": "ACTIVE",
            "batchId": auth.0.batch_id,
            "studentIdNo": student_id_no,
            "section": section,
            "requiredHours": required_hours,
            "preOjtCompleted": pre,
            "mustChangePassword": auth.must_change_password(),
        }
    });
    Ok(Json(resp).into_response())
}

#[cfg(test)]
mod tests {
    use super::{login, source_ip};
    use crate::auth::{cookie_str, secure_cookie};
    use crate::state::AppState;
    use axum::extract::{ConnectInfo, State};
    use axum::http::{HeaderMap, StatusCode};
    use axum::Json;
    use serde_json::json;
    use std::net::{IpAddr, SocketAddr};

    #[test]
    fn auth_source_ignores_forwarded_ip_from_public_peer() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            "192.168.1.5, 198.51.100.8".parse().unwrap(),
        );
        assert_eq!(
            source_ip("203.0.113.1:443".parse().unwrap(), &headers, |_| false),
            "203.0.113.1"
        );
    }

    #[test]
    fn auth_source_uses_rightmost_non_proxy_ip() {
        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "198.51.100.8, 10.0.0.1".parse().unwrap());
        let trusted_proxy: IpAddr = "10.0.0.1".parse().unwrap();
        assert_eq!(
            source_ip("10.0.0.1:443".parse().unwrap(), &headers, |ip| {
                ip == trusted_proxy
            }),
            "198.51.100.8"
        );
    }

    #[test]
    fn auth_source_falls_back_to_trusted_peer_without_valid_forwarded_ip() {
        let peer: SocketAddr = "[fd12::1]:443".parse().unwrap();
        let trusted_peer = peer.ip();
        assert_eq!(
            source_ip(peer, &HeaderMap::new(), |ip| ip == trusted_peer),
            "fd12::1"
        );

        let mut headers = HeaderMap::new();
        headers.insert("x-forwarded-for", "not-an-ip, 999.0.0.1".parse().unwrap());
        assert_eq!(
            source_ip(peer, &headers, |ip| ip == trusted_peer),
            "fd12::1"
        );
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn login_source_allows_120_per_minute_for_each_client() {
        let db = crate::duty::tests::test_pool(1).await;
        sqlx::raw_sql(
            r#"
            CREATE TEMP TABLE "RateLimitHit" (LIKE "RateLimitHit" INCLUDING ALL);
            INSERT INTO "RateLimitHit" (rate_limit_hit_id, "bucketKey", "attemptedAt")
            SELECT hit::text, 'login:src:198.51.100.8', CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
            FROM generate_series(1, 119) AS hit
            UNION ALL
            SELECT hit::text, 'login:second@example.test', CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
            FROM generate_series(120, 138) AS hit;
            "#,
        )
        .execute(&db)
        .await
        .unwrap();

        let config = crate::config::Config {
            database_url: String::new(),
            jwt_secret: String::new(),
            app_url: "http://127.0.0.1:3219".into(),
            env: "test".into(),
            mail: None,
            storage_root: std::env::temp_dir(),
        };
        let state = AppState::new(config, db);
        for (peer, email, expected) in [
            (
                "198.51.100.8:443",
                "first@example.test",
                StatusCode::UNAUTHORIZED,
            ),
            (
                "198.51.100.8:443",
                "second@example.test",
                StatusCode::TOO_MANY_REQUESTS,
            ),
            (
                "198.51.100.9:443",
                "second@example.test",
                StatusCode::UNAUTHORIZED,
            ),
            (
                "198.51.100.10:443",
                "second@example.test",
                StatusCode::TOO_MANY_REQUESTS,
            ),
        ] {
            let response = login(
                State(state.clone()),
                ConnectInfo(peer.parse().unwrap()),
                HeaderMap::new(),
                Json(json!({"email": email, "password": "WrongHorse1"})),
            )
            .await;
            assert_eq!(response.status(), expected, "login from {peer}");
        }
    }

    #[test]
    fn secure_cookies_cover_production_and_https_app_urls() {
        let config = crate::config::Config {
            database_url: String::new(),
            jwt_secret: String::new(),
            app_url: "https://tracker.example.test".into(),
            env: "development".into(),
            mail: None,
            storage_root: std::path::PathBuf::from(".storage"),
        };
        assert!(secure_cookie(&config));

        let config = crate::config::Config {
            app_url: "http://tracker.example.test".into(),
            env: "production".into(),
            ..config
        };
        assert!(secure_cookie(&config));

        let config = crate::config::Config {
            env: "development".into(),
            ..config
        };
        assert!(!secure_cookie(&config));
    }

    #[test]
    fn zero_age_cookie_expires_and_keeps_secure_flag() {
        assert_eq!(
            cookie_str("", 0, true),
            "techtracker_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure"
        );
    }
}
