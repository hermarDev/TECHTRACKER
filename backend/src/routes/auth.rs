use crate::audit::{
    queue_email_outbox, queue_email_outbox_tx, write_audit_log, write_audit_log_tx,
};
use crate::auth::{
    cookie_str, create_opaque_token, hash_password_async, hash_token, is_trusted_proxy,
    password_hash_cost, secure_cookie, sign_session_jwt, verify_password_async, SessionPayload,
    DUMMY_PASSWORD_HASH, LOCKOUT_DURATION_MS, MAX_FAILED_LOGIN_ATTEMPTS, PASSWORD_HASH_COST,
    SESSION_MAX_AGE_SECONDS,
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
use uuid::Uuid;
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

    // system config
    let policy = crate::policy::SystemPolicy::load(&state.db).await?;
    if !policy.allow_self_registration {
        return Err(AppError::Forbidden);
    }
    let required_hours = policy.required_pre_ojt_hours;

    let existing = sqlx::query("SELECT user_id AS id FROM \"User\" WHERE email=$1")
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(
            "An account with this email address already exists.".into(),
        ));
    }

    let sid = sqlx::query("SELECT user_id AS id FROM \"User\" WHERE \"studentIdNo\"=$1")
        .bind(&input.student_id_no)
        .fetch_optional(&state.db)
        .await?;
    if sid.is_some() {
        return Err(AppError::Conflict(
            "This student ID number is already registered.".into(),
        ));
    }

    let (raw_tok, hash_tok) = create_opaque_token();
    let pw_hash = hash_password_async(input.password).await?;
    let user_id = Uuid::new_v4().to_string();
    let mut tx = state.db.begin().await?;
    let insert = sqlx::query(
        "INSERT INTO \"User\" (user_id, email, \"passwordHash\", \"fullName\", role, status, \"studentIdNo\", program, section, \"verificationToken\", \"verificationSentAt\", \"createdAt\", \"updatedAt\", \"requiredHours\", \"failedLoginCount\",\"mustChangePassword\") VALUES ($1,$2,$3,$4,'STUDENT','PENDING_VERIFICATION',$5,$6,$7,$8,NOW(),NOW(),NOW(),$9,0,false)"
    )
    .bind(&user_id).bind(&email).bind(&pw_hash).bind(&input.full_name)
    .bind(&input.student_id_no).bind(&input.program).bind(&input.section).bind(&hash_tok).bind(required_hours)
    .execute(&mut *tx).await;
    match insert {
        Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => {
            return Err(AppError::Conflict(
                "An account with this email address or student ID number already exists.".into(),
            ));
        }
        result => {
            result?;
        }
    }

    let verify_url = format!(
        "{}/api/auth/verify?token={}",
        state.config.app_url.trim_end_matches('/'),
        raw_tok
    );
    queue_email_outbox_tx(
        &mut tx,
        &email,
        "TechTracker — Verify Your Student Account",
        "VERIFICATION",
        &format!("Hello {},\n\nVerify: {}\n", input.full_name, verify_url),
    )
    .await?;

    write_audit_log_tx(
        &mut tx,
        Some(&user_id),
        "AUTH_REGISTER",
        "User",
        &user_id,
        json!({"email": email, "studentIdNo": input.student_id_no}),
    )
    .await?;
    tx.commit().await?;

    let resp = json!({
        "user": {"id": user_id, "email": email, "fullName": input.full_name, "role": "STUDENT", "status": "PENDING_VERIFICATION"},
        "message": "Registration received. Check your email for the verification link."
    });
    Ok((StatusCode::CREATED, Json(resp)).into_response())
}

async fn verify_get(State(state): State<AppState>, Query(q): Query<VerifyQuery>) -> Response {
    let token = match q.token {
        Some(t) if !t.is_empty() => t,
        _ => {
            return Redirect::temporary(&format!(
                "{}/login?verified=invalid",
                state.config.app_url.trim_end_matches('/')
            ))
            .into_response();
        }
    };
    if consume_token(&state, &token).await.is_err() {
        return Redirect::temporary(&format!(
            "{}/login?verified=invalid",
            state.config.app_url.trim_end_matches('/')
        ))
        .into_response();
    }
    Redirect::temporary(&format!(
        "{}/login?verified=1",
        state.config.app_url.trim_end_matches('/')
    ))
    .into_response()
}

async fn verify_post(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let token = body
        .get("token")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| s.len() >= 10)
        .ok_or_else(|| AppError::BadRequest("Invalid or expired verification token.".into()))?;
    let user_id = consume_token(&state, &token).await?;
    // fetch user
    let row = sqlx::query("SELECT user_id AS id,email FROM \"User\" WHERE user_id=$1")
        .bind(&user_id)
        .fetch_one(&state.db)
        .await?;
    let email: String = row.try_get("email")?;
    let resp = json!({"message": "Email verified. Your account is now active — you can sign in.", "user": {"id": user_id, "email": email, "status": "ACTIVE"}});
    Ok(Json(resp).into_response())
}

async fn consume_token(state: &AppState, raw: &str) -> Result<String> {
    let hashed = hash_token(raw);
    // Atomic claim: only the first request can flip PENDING -> ACTIVE.
    let row = sqlx::query(
        "UPDATE \"User\" SET status='ACTIVE', \"verificationToken\"=NULL, \"updatedAt\"=NOW() \
         WHERE \"verificationToken\"=$1 AND status='PENDING_VERIFICATION' \
           AND \"verificationSentAt\" > NOW() - INTERVAL '24 hours' \
         RETURNING user_id AS id",
    )
    .bind(&hashed)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::BadRequest("Invalid or expired verification token.".into()))?;
    let id: String = row.try_get("id")?;
    write_audit_log(
        state,
        Some(&id),
        "AUTH_EMAIL_VERIFIED",
        "User",
        &id,
        json!({"email": ""}),
    )
    .await?;
    Ok(id)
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
    let source_limit = auth_source_limit(20);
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

    let row = match sqlx::query("SELECT user_id AS id,email,\"passwordHash\",\"fullName\",role::text,status::text,\"batchId\",\"failedLoginCount\",\"lockedUntil\"::timestamptz,\"tokenVersion\",\"mustChangePassword\" FROM \"User\" WHERE email=$1")
        .bind(&email).fetch_optional(&state.db).await {
        Ok(r) => r,
        Err(e) => return AppError::Db(e).into_response(),
    };
    let row = match row {
        Some(r) => r,
        None => {
            let _ = verify_password_async(password, DUMMY_PASSWORD_HASH.to_owned()).await;
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error": "Invalid email or password."})),
            )
                .into_response();
        }
    };

    let (
        user_id,
        pw_hash,
        full_name,
        role,
        status,
        batch_id,
        failed,
        locked_until,
        token_version,
        must_change_password,
    ) = match (|| -> Result<_> {
        Ok((
            row.try_get::<String, _>("id")?,
            row.try_get::<String, _>("passwordHash")?,
            row.try_get::<String, _>("fullName")?,
            row.try_get::<String, _>("role")?,
            row.try_get::<String, _>("status")?,
            row.try_get::<Option<String>, _>("batchId")?,
            row.try_get::<i32, _>("failedLoginCount")?,
            row.try_get::<Option<chrono::DateTime<Utc>>, _>("lockedUntil")?,
            row.try_get::<i32, _>("tokenVersion")?,
            row.try_get::<bool, _>("mustChangePassword")?,
        ))
    })() {
        Ok(values) => values,
        Err(error) => return error.into_response(),
    };

    let (is_locked, mins, _) = crate::auth::evaluate_lockout(failed, locked_until, Utc::now());
    if is_locked {
        return (StatusCode::LOCKED, Json(json!({"error": format!("Account is locked due to too many failed sign-in attempts. Try again in {} minute(s).", mins), "remainingMinutes": mins}))).into_response();
    }

    if !verify_password_async(password.clone(), pw_hash.clone()).await {
        let failure_row = match sqlx::query(
            "UPDATE \"User\" SET \"failedLoginCount\"=CASE WHEN \"lockedUntil\" IS NOT NULL AND \"lockedUntil\" <= NOW() THEN 1 ELSE COALESCE(\"failedLoginCount\", 0) + 1 END, \"lockedUntil\"=CASE WHEN \"lockedUntil\" IS NOT NULL AND \"lockedUntil\" <= NOW() THEN NULL WHEN COALESCE(\"failedLoginCount\", 0) + 1 >= $1 THEN NOW() + ($2::double precision * INTERVAL '1 millisecond') ELSE NULL END WHERE user_id=$3 AND \"tokenVersion\"=$4 RETURNING \"failedLoginCount\", \"lockedUntil\"::timestamptz AS \"lockedUntil\"",
        )
        .bind(MAX_FAILED_LOGIN_ATTEMPTS)
        .bind(LOCKOUT_DURATION_MS)
        .bind(&user_id)
        .bind(token_version)
        .fetch_optional(&state.db)
        .await
        {
            Ok(Some(row)) => row,
            Ok(None) => {
                return (
                    StatusCode::UNAUTHORIZED,
                    Json(json!({"error": "Invalid email or password."})),
                )
                    .into_response();
            }
            Err(error) => return AppError::Db(error).into_response(),
        };
        let failed_count: i32 = match failure_row.try_get("failedLoginCount") {
            Ok(value) => value,
            Err(error) => return AppError::Db(error).into_response(),
        };
        let failure_locked_until: Option<chrono::DateTime<Utc>> =
            match failure_row.try_get("lockedUntil") {
                Ok(value) => value,
                Err(error) => return AppError::Db(error).into_response(),
            };
        if failed_count == MAX_FAILED_LOGIN_ATTEMPTS {
            let _ = queue_email_outbox(
                &state,
                &email,
                "TechTracker Security Alert — Account Locked",
                "SECURITY_ALERT",
                &format!("Security alert for {} ({}).", full_name, email),
            )
            .await;
            crate::audit::log_audit_failure(
                write_audit_log(
                &state,
                Some(&user_id),
                "AUTH_LOCKOUT_TRIGGERED",
                "User",
                &user_id,
                json!({"email": email, "failedLoginCount": failed_count}),
                )
                .await,
                "lock account after failed sign-ins",
            );
            return (StatusCode::LOCKED, Json(json!({"error": "Account is locked due to 5 consecutive failed sign-in attempts. A security alert has been logged. Try again in 15 minutes.", "remainingMinutes": 15, "remainingAttempts": 0}))).into_response();
        }
        let (is_locked, mins, _) =
            crate::auth::evaluate_lockout(failed_count, failure_locked_until, Utc::now());
        if is_locked {
            return (StatusCode::LOCKED, Json(json!({"error": format!("Account is locked due to too many failed sign-in attempts. Try again in {} minute(s).", mins), "remainingMinutes": mins}))).into_response();
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error": "Invalid email or password."})),
        )
            .into_response();
    }

    if status == "PENDING_VERIFICATION" {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "Verify your email address first. Check your inbox for the verification link."}))).into_response();
    }
    if status != "ACTIVE" {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "This account is suspended or deactivated. Contact your Admin."})),
        )
            .into_response();
    }

    if password_hash_cost(&pw_hash).is_some_and(|cost| cost < PASSWORD_HASH_COST) {
        match hash_password_async(password).await {
            Ok(new_hash) => {
                if let Err(error) = sqlx::query(
                    "UPDATE \"User\" SET \"passwordHash\"=$1,\"updatedAt\"=NOW() WHERE user_id=$2 AND \"tokenVersion\"=$3",
                )
                .bind(new_hash)
                .bind(&user_id)
                .bind(token_version)
                .execute(&state.db)
                .await
                {
                    tracing::error!(user_id = %user_id, error = %error, "failed to rehash password after successful login");
                }
            }
            Err(error) => {
                tracing::error!(user_id = %user_id, error = %error, "failed to rehash password after successful login");
            }
        }
    }

    let _ =
        sqlx::query("UPDATE \"User\" SET \"failedLoginCount\"=0, \"lockedUntil\"=NULL WHERE user_id=$1 AND \"tokenVersion\"=$2")
            .bind(&user_id)
            .bind(token_version)
            .execute(&state.db)
            .await;

    let token = match sign_session_jwt(
        &state.config,
        &SessionPayload {
            sub: user_id.clone(),
            email: email.clone(),
            full_name: full_name.clone(),
            role: role.clone(),
            batch_id: batch_id.clone(),
            token_version,
        },
    ) {
        Ok(t) => t,
        Err(e) => {
            tracing::error!(user_id = %user_id, error = %e, "failed to sign session JWT");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({"error": "Internal server error"})),
            )
                .into_response();
        }
    };

    crate::audit::log_audit_failure(
        write_audit_log(
        &state,
        Some(&user_id),
        "AUTH_LOGIN",
        "User",
        &user_id,
        json!({"email": email, "role": role}),
        )
        .await,
        "sign in",
    );

    let resp = json!({
        "user": {"id": user_id, "email": email, "fullName": full_name, "role": role, "status": status, "batchId": batch_id, "mustChangePassword": must_change_password},
        "message": "Signed in successfully."
    });

    let secure = secure_cookie(&state.config);
    let cookie = cookie_str(&token, SESSION_MAX_AGE_SECONDS, secure);
    let mut response = (StatusCode::OK, Json(resp)).into_response();
    response
        .headers_mut()
        .insert(SET_COOKIE, cookie.parse().unwrap());
    response
}

async fn logout(State(state): State<AppState>, auth: Option<AuthUser>) -> Response {
    if let Some(auth) = auth {
        let _ =
            sqlx::query("UPDATE \"User\" SET \"tokenVersion\"=\"tokenVersion\"+1 WHERE user_id=$1")
                .bind(&auth.0.sub)
                .execute(&state.db)
                .await;
        crate::audit::log_audit_failure(
            write_audit_log(
            &state,
            Some(&auth.0.sub),
            "LOGOUT",
            "User",
            &auth.0.sub,
            json!({}),
            )
            .await,
            "sign out",
        );
    }
    let cookie = cookie_str("", 0, secure_cookie(&state.config));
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

    let row = sqlx::query("SELECT user_id AS id, \"fullName\" FROM \"User\" WHERE email=$1")
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;
    if let Some(r) = row {
        let user_id: String = r.try_get("id")?;
        let full_name: String = r.try_get("fullName")?;
        let mut tx = state.db.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))")
            .bind("password-reset")
            .bind(&user_id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "DELETE FROM \"PasswordResetToken\" WHERE \"userId\"=$1 AND \"usedAt\" IS NULL",
        )
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
        let (raw, hash) = create_opaque_token();
        let expires = Utc::now() + chrono::Duration::hours(1);
        sqlx::query("INSERT INTO \"PasswordResetToken\" (prt_id, \"userId\", \"tokenHash\", \"expiresAt\", \"createdAt\") VALUES ($1,$2,$3,$4,NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&user_id).bind(&hash).bind(expires).execute(&mut *tx).await?;
        let reset_url = format!(
            "{}/reset-password?token={}",
            state.config.app_url.trim_end_matches('/'),
            raw
        );
        queue_email_outbox_tx(
            &mut tx,
            &email,
            "TechTracker — Reset Your Password",
            "PASSWORD_RESET",
            &format!(
                "Hello {},\n\nReset your password (valid for 1 hour): {}\n",
                full_name, reset_url
            ),
        )
        .await?;
        tx.commit().await?;
    }

    Ok(Json(json!({"message": generic})).into_response())
}

fn password_reset_user_update_sql() -> &'static str {
    "UPDATE \"User\" SET \"passwordHash\"=$1, \"mustChangePassword\"=false, \"failedLoginCount\"=0, \"lockedUntil\"=NULL, \"tokenVersion\"=\"tokenVersion\"+1, status=CASE WHEN status='PENDING_VERIFICATION' THEN 'ACTIVE' ELSE status END, \"verificationToken\"=CASE WHEN status='PENDING_VERIFICATION' THEN NULL ELSE \"verificationToken\" END, \"updatedAt\"=NOW() WHERE user_id=$2"
}

async fn reset_password(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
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
    if b.token.trim().len() < 16 {
        return Err(AppError::BadRequest(
            "Invalid or expired reset token".into(),
        ));
    }

    let hashed = hash_token(b.token.trim());
    let row = sqlx::query("SELECT prt_id AS id, \"userId\", \"expiresAt\"::timestamptz, \"usedAt\"::timestamptz FROM \"PasswordResetToken\" WHERE \"tokenHash\"=$1")
        .bind(&hashed).fetch_optional(&state.db).await?
        .ok_or_else(|| AppError::BadRequest("Invalid or expired reset token. Request a new password reset link.".into()))?;
    let rec_id: String = row.try_get("id")?;
    let user_id: String = row.try_get("userId")?;
    let expires: chrono::DateTime<Utc> = row.try_get("expiresAt")?;
    let used: Option<chrono::DateTime<Utc>> = row.try_get("usedAt")?;
    if used.is_some() || expires <= Utc::now() {
        return Err(AppError::BadRequest(
            "Invalid or expired reset token. Request a new password reset link.".into(),
        ));
    }

    let pw_hash = hash_password_async(b.password).await?;
    let mut tx = state.db.begin().await?;
    // Atomic claim: the token can only be consumed once.
    let claim = sqlx::query(
        "UPDATE \"PasswordResetToken\" SET \"usedAt\"=NOW() WHERE prt_id=$1 AND \"usedAt\" IS NULL",
    )
    .bind(&rec_id)
    .execute(&mut *tx)
    .await?;
    if claim.rows_affected() == 0 {
        return Err(AppError::BadRequest(
            "Invalid or expired reset token. Request a new password reset link.".into(),
        ));
    }

    sqlx::query(password_reset_user_update_sql())
        .bind(&pw_hash).bind(&user_id).execute(&mut *tx).await?;
    tx.commit().await?;

    crate::audit::log_audit_failure(
        write_audit_log(
        &state,
        Some(&user_id),
        "AUTH_PASSWORD_RESET",
        "User",
        &user_id,
        json!({"via": "RESET_TOKEN"}),
        )
        .await,
        "reset password",
    );
    Ok(Json(json!({"message": "Password updated successfully. You can now sign in with your new password."})).into_response())
}

async fn me(State(state): State<AppState>, auth: AuthUser) -> Result<Response> {
    let pre = if auth.0.role == "STUDENT" && !auth.must_change_password() {
        let row = sqlx::query("SELECT \"requiredHours\" FROM \"User\" WHERE user_id=$1")
            .bind(&auth.0.sub)
            .fetch_optional(&state.db)
            .await?;
        let required_hours: f64 = row
            .map(|r| r.try_get::<f64, _>("requiredHours"))
            .transpose()?
            .unwrap_or(100.0);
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
            "preOjtCompleted": pre,
            "mustChangePassword": auth.must_change_password(),
        }
    });
    Ok(Json(resp).into_response())
}

#[cfg(test)]
mod tests {
    use super::{password_reset_user_update_sql, source_ip};
    use crate::auth::{cookie_str, secure_cookie};
    use axum::http::HeaderMap;
    use std::net::{IpAddr, SocketAddr};

    #[test]
    fn auth_password_reset_activates_pending_accounts_and_clears_verification_token() {
        let sql = password_reset_user_update_sql();

        assert!(sql.contains("WHEN status='PENDING_VERIFICATION' THEN 'ACTIVE'"));
        assert!(sql.contains("WHEN status='PENDING_VERIFICATION' THEN NULL"));
        assert!(sql.contains("ELSE status END"));
        assert!(sql.contains("ELSE \"verificationToken\" END"));
    }

    #[test]
    fn registration_source_ignores_forwarded_ip_from_public_peer() {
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
    fn registration_source_uses_rightmost_non_proxy_ip() {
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
    fn registration_source_falls_back_to_trusted_peer_without_valid_forwarded_ip() {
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
