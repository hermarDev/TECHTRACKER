use crate::audit::{
    log_audit_failure, queue_email_outbox_db, queue_email_outbox_tx, write_audit_log_db,
    write_audit_log_tx,
};
use crate::config::Config;
use crate::error::AppError;
use crate::policy::SystemPolicy;
use crate::validation::RegisterInput;
use bcrypt::{hash, verify};
use chrono::{DateTime, Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgPool, Postgres, Row, Transaction};
use std::net::IpAddr;
use std::sync::OnceLock;
use uuid::Uuid;

pub const SESSION_COOKIE_NAME: &str = "techtracker_session";
pub const SESSION_MAX_AGE_SECONDS: i64 = 12 * 60 * 60;
const MAX_FAILED_LOGIN_ATTEMPTS: i32 = 5;
const LOCKOUT_DURATION: Duration = Duration::minutes(15);
pub const PASSWORD_HASH_COST: u32 = 12;
pub const SESSION_ISSUER: &str = "techtracker";
pub const SESSION_AUDIENCE: &str = "techtracker-web";
const DUMMY_PASSWORD_HASH: &str = "$2y$12$AD4qmcLLOT033CTB0yhn.OcaboePeFVYqUX2NBUvUUe0HlvKEU39u";

pub(crate) fn cookie_str(token: &str, max_age: i64, secure: bool) -> String {
    let expires = if max_age == 0 {
        "; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
    } else {
        ""
    };
    format!(
        "techtracker_session={}; HttpOnly; Path=/; SameSite=Lax; Max-Age={}{}{}",
        token,
        max_age,
        expires,
        if secure { "; Secure" } else { "" }
    )
}

fn issue_session_cookie(config: &Config, session: &SessionPayload) -> Result<String, AppError> {
    let token = sign_session_jwt(config, session)?;
    Ok(cookie_str(
        &token,
        SESSION_MAX_AGE_SECONDS,
        secure_cookie(config),
    ))
}

pub(crate) fn secure_cookie(config: &Config) -> bool {
    config.is_prod() || config.app_url.starts_with("https://")
}

#[derive(Clone, Copy)]
struct IpNetwork {
    address: IpAddr,
    prefix: u8,
}

impl IpNetwork {
    fn contains(self, ip: IpAddr) -> bool {
        match (self.address, ip) {
            (IpAddr::V4(network), IpAddr::V4(candidate)) => {
                let mask = if self.prefix == 0 {
                    0
                } else {
                    u32::MAX << (32 - u32::from(self.prefix))
                };
                u32::from(network) & mask == u32::from(candidate) & mask
            }
            (IpAddr::V6(network), IpAddr::V6(candidate)) => {
                let mask = if self.prefix == 0 {
                    0
                } else {
                    u128::MAX << (128 - u32::from(self.prefix))
                };
                u128::from(network) & mask == u128::from(candidate) & mask
            }
            _ => false,
        }
    }
}

fn parse_trusted_proxy(value: &str) -> Option<IpNetwork> {
    let (address, prefix) = value.trim().split_once('/').unwrap_or((value.trim(), ""));
    let address = address.parse::<IpAddr>().ok()?;
    let max_prefix = if address.is_ipv4() { 32 } else { 128 };
    let prefix = if prefix.is_empty() {
        max_prefix
    } else {
        prefix.parse::<u8>().ok()?
    };
    (prefix <= max_prefix).then_some(IpNetwork { address, prefix })
}

fn parse_trusted_proxies(value: &str) -> Vec<IpNetwork> {
    value.split(',').filter_map(parse_trusted_proxy).collect()
}

fn trusted_proxy_networks() -> &'static [IpNetwork] {
    static TRUSTED_PROXIES: OnceLock<Vec<IpNetwork>> = OnceLock::new();
    TRUSTED_PROXIES
        .get_or_init(|| {
            std::env::var("TRUSTED_PROXIES")
                .map(|value| parse_trusted_proxies(&value))
                .unwrap_or_default()
        })
        .as_slice()
}

pub(crate) fn is_trusted_proxy(ip: IpAddr) -> bool {
    trusted_proxy_networks()
        .iter()
        .any(|network| network.contains(ip))
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SessionPayload {
    pub sub: String,
    pub email: String,
    #[serde(rename = "fullName")]
    pub full_name: String,
    pub role: String,
    #[serde(rename = "batchId")]
    pub batch_id: Option<String>,
    #[serde(rename = "tv", default)]
    pub token_version: i32,
}

pub fn hash_password(plain: &str) -> Result<String, AppError> {
    hash(plain, PASSWORD_HASH_COST).map_err(|e| AppError::Internal(e.to_string()))
}

pub fn verify_password(plain: &str, hashed: &str) -> bool {
    verify(plain, hashed).unwrap_or(false)
}

fn password_hash_cost(hashed: &str) -> Option<u32> {
    let mut parts = hashed.split('$');
    if !parts.next()?.is_empty() || !matches!(parts.next()?, "2a" | "2b" | "2x" | "2y") {
        return None;
    }
    parts.next()?.parse().ok()
}

pub async fn hash_password_async(plain: String) -> Result<String, AppError> {
    tokio::task::spawn_blocking(move || hash_password(&plain))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
}

pub async fn verify_password_async(plain: String, hashed: String) -> bool {
    tokio::task::spawn_blocking(move || verify_password(&plain, &hashed))
        .await
        .unwrap_or(false)
}

pub fn sign_session_jwt(config: &Config, payload: &SessionPayload) -> Result<String, AppError> {
    let now = Utc::now();
    let exp = (now + Duration::seconds(SESSION_MAX_AGE_SECONDS)).timestamp() as usize;
    #[derive(Serialize)]
    struct Claims {
        sub: String,
        email: String,
        #[serde(rename = "fullName")]
        full_name: String,
        role: String,
        #[serde(rename = "batchId")]
        batch_id: Option<String>,
        #[serde(rename = "tv")]
        token_version: i32,
        iss: &'static str,
        aud: &'static str,
        iat: usize,
        exp: usize,
    }
    let claims = Claims {
        sub: payload.sub.clone(),
        email: payload.email.clone(),
        full_name: payload.full_name.clone(),
        role: payload.role.clone(),
        batch_id: payload.batch_id.clone(),
        token_version: payload.token_version,
        iss: SESSION_ISSUER,
        aud: SESSION_AUDIENCE,
        iat: now.timestamp() as usize,
        exp,
    };
    let key = EncodingKey::from_secret(config.jwt_secret.as_bytes());
    encode(&Header::default(), &claims, &key).map_err(|e| AppError::Internal(e.to_string()))
}

fn verify_session_jwt(config: &Config, token: &str) -> Option<SessionPayload> {
    let key = DecodingKey::from_secret(config.jwt_secret.as_bytes());
    let mut validation = Validation::default();
    validation.validate_exp = true;
    validation.set_issuer(&[SESSION_ISSUER]);
    validation.set_audience(&[SESSION_AUDIENCE]);
    let data = decode::<serde_json::Value>(token, &key, &validation).ok()?;
    let v = data.claims;
    let sub = v.get("sub")?.as_str()?.to_string();
    let email = v.get("email")?.as_str()?.to_string();
    let full_name = v
        .get("fullName")
        .and_then(|x| x.as_str())
        .unwrap_or("")
        .to_string();
    let role = v.get("role")?.as_str()?.to_string();
    let batch_id = v
        .get("batchId")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string());
    let token_version = v.get("tv").and_then(|x| x.as_i64()).unwrap_or(0) as i32;
    Some(SessionPayload {
        sub,
        email,
        full_name,
        role,
        batch_id,
        token_version,
    })
}

pub(crate) async fn authenticate_session(
    db: &PgPool,
    config: &Config,
    token: &str,
) -> Result<(SessionPayload, bool), AppError> {
    let mut payload = verify_session_jwt(config, token).ok_or(AppError::Unauthorized)?;

    // A valid signature is not enough: suspended or deleted users must lose access immediately,
    // and identity/role/batch claims must match the database rather than a stale token.
    let row = sqlx::query(
        r#"SELECT status::text, role::text, "fullName", email, "batchId", "tokenVersion",
                  "mustChangePassword" FROM "User" WHERE user_id = $1"#,
    )
    .bind(&payload.sub)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::Unauthorized)?;
    let status: String = row.try_get("status")?;
    if status != "ACTIVE" || row.try_get::<i32, _>("tokenVersion")? != payload.token_version {
        return Err(AppError::Unauthorized);
    }

    let must_change_password = row.try_get("mustChangePassword")?;
    payload.email = row.try_get("email")?;
    payload.full_name = row.try_get("fullName")?;
    payload.role = row.try_get("role")?;
    payload.batch_id = row.try_get("batchId").unwrap_or(None);
    Ok((payload, must_change_password))
}

pub(crate) enum SignInOutcome {
    Authenticated {
        session: SessionPayload,
        must_change_password: bool,
        cookie: String,
    },
    InvalidCredentials,
    Locked {
        remaining_minutes: i64,
    },
    LockoutTriggered {
        remaining_minutes: i64,
    },
    PendingVerification,
    SuspendedOrDeactivated,
}

#[derive(FromRow)]
#[sqlx(rename_all = "camelCase")]
struct SignInAccount {
    id: String,
    password_hash: String,
    full_name: String,
    role: String,
    status: String,
    batch_id: Option<String>,
    locked_until: Option<DateTime<Utc>>,
    token_version: i32,
    must_change_password: bool,
}

pub(crate) async fn sign_in(
    db: &PgPool,
    config: &Config,
    email: &str,
    password: String,
    now: DateTime<Utc>,
) -> Result<SignInOutcome, AppError> {
    let account = sqlx::query_as::<_, SignInAccount>(
        r#"SELECT user_id AS id, "passwordHash", "fullName", role::text, status::text,
                  "batchId", "lockedUntil" AT TIME ZONE 'UTC' AS "lockedUntil",
                  "tokenVersion", "mustChangePassword"
           FROM "User" WHERE email = $1"#,
    )
    .bind(email)
    .fetch_optional(db)
    .await?;
    let Some(account) = account else {
        let _ = verify_password_async(password, DUMMY_PASSWORD_HASH.to_owned()).await;
        return Ok(SignInOutcome::InvalidCredentials);
    };

    if let Some(remaining_minutes) = lockout_minutes(account.locked_until, now) {
        return Ok(SignInOutcome::Locked { remaining_minutes });
    }

    if !verify_password_async(password.clone(), account.password_hash.clone()).await {
        return record_sign_in_failure(db, email, &account, now).await;
    }

    match account.status.as_str() {
        "ACTIVE" => {}
        "PENDING_VERIFICATION" => return Ok(SignInOutcome::PendingVerification),
        _ => return Ok(SignInOutcome::SuspendedOrDeactivated),
    }

    if password_hash_cost(&account.password_hash).is_some_and(|cost| cost < PASSWORD_HASH_COST) {
        let upgrade = async {
            let hash = hash_password_async(password).await?;
            sqlx::query(
                r#"UPDATE "User" SET "passwordHash" = $1, "updatedAt" = NOW()
                   WHERE user_id = $2 AND "tokenVersion" = $3"#,
            )
            .bind(hash)
            .bind(&account.id)
            .bind(account.token_version)
            .execute(db)
            .await?;
            Ok::<_, AppError>(())
        }
        .await;
        if let Err(error) = upgrade {
            tracing::error!(user_id = %account.id, %error, "failed to rehash password after successful login");
        }
    }

    let _ = sqlx::query(
        r#"UPDATE "User" SET "failedLoginCount" = 0, "lockedUntil" = NULL
           WHERE user_id = $1 AND "tokenVersion" = $2"#,
    )
    .bind(&account.id)
    .bind(account.token_version)
    .execute(db)
    .await;

    let session = SessionPayload {
        sub: account.id,
        email: email.to_owned(),
        full_name: account.full_name,
        role: account.role,
        batch_id: account.batch_id,
        token_version: account.token_version,
    };
    let cookie = issue_session_cookie(config, &session)?;
    log_audit_failure(
        write_audit_log_db(
            db,
            Some(&session.sub),
            "AUTH_LOGIN",
            "User",
            &session.sub,
            json!({"email": email, "role": session.role}),
        )
        .await,
        "sign in",
    );

    Ok(SignInOutcome::Authenticated {
        session,
        must_change_password: account.must_change_password,
        cookie,
    })
}

async fn record_sign_in_failure(
    db: &PgPool,
    email: &str,
    account: &SignInAccount,
    now: DateTime<Utc>,
) -> Result<SignInOutcome, AppError> {
    // Recheck after bcrypt so concurrent failures cannot extend an active lock. An expired
    // lockout resets the counter so one wrong password cannot immediately re-lock.
    let mut tx = db.begin().await?;
    let failure = sqlx::query_as::<_, (i32, Option<DateTime<Utc>>)>(
        r#"UPDATE "User"
           SET "failedLoginCount" = CASE WHEN "lockedUntil" IS NOT NULL THEN 1
                                        ELSE "failedLoginCount" + 1 END,
               "lockedUntil" = CASE WHEN "lockedUntil" IS NULL AND "failedLoginCount" + 1 >= $1
                                    THEN $2 ELSE NULL END
           WHERE user_id = $3 AND "tokenVersion" = $4
             AND ("lockedUntil" IS NULL OR "lockedUntil" <= $5)
           RETURNING "failedLoginCount", "lockedUntil" AT TIME ZONE 'UTC'"#,
    )
    .bind(MAX_FAILED_LOGIN_ATTEMPTS)
    .bind((now + LOCKOUT_DURATION).naive_utc())
    .bind(&account.id)
    .bind(account.token_version)
    .bind(now.naive_utc())
    .fetch_optional(&mut *tx)
    .await?;

    let triggered_lockout = matches!(failure, Some((_, Some(_))));
    if triggered_lockout {
        sqlx::query(
            r#"INSERT INTO "Notification" (notification_id, "userId", type, title, body, link)
               SELECT gen_random_uuid()::text, user_id, 'SYSTEM_ALERT', 'Account locked', $1, '/superadmin'
               FROM "User" WHERE role = 'SUPERADMIN' AND status = 'ACTIVE'"#,
        )
        .bind(format!("Account {email} was locked after {MAX_FAILED_LOGIN_ATTEMPTS} failed sign-in attempts."))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    if triggered_lockout {
        let _ = queue_email_outbox_db(
            db,
            email,
            "TechTracker Security Alert — Account Locked",
            "SECURITY_ALERT",
            &format!("Security alert for {} ({}).", account.full_name, email),
        )
        .await;
        log_audit_failure(
            write_audit_log_db(
                db,
                Some(&account.id),
                "AUTH_LOCKOUT_TRIGGERED",
                "User",
                &account.id,
                json!({"email": email, "failedLoginCount": MAX_FAILED_LOGIN_ATTEMPTS}),
            )
            .await,
            "lock account after failed sign-ins",
        );
        return Ok(SignInOutcome::LockoutTriggered {
            remaining_minutes: LOCKOUT_DURATION.num_minutes(),
        });
    }

    let locked_until = match failure {
        Some((_, locked_until)) => locked_until,
        None => sqlx::query_scalar(
            r#"SELECT "lockedUntil" AT TIME ZONE 'UTC' FROM "User"
               WHERE user_id = $1 AND "tokenVersion" = $2"#,
        )
        .bind(&account.id)
        .bind(account.token_version)
        .fetch_optional(db)
        .await?
        .flatten(),
    };

    Ok(match lockout_minutes(locked_until, now) {
        Some(remaining_minutes) => SignInOutcome::Locked { remaining_minutes },
        None => SignInOutcome::InvalidCredentials,
    })
}

pub(crate) async fn sign_out(db: &PgPool, config: &Config, user_id: Option<&str>) -> String {
    if let Some(user_id) = user_id {
        let _ = sqlx::query(
            r#"UPDATE "User" SET "tokenVersion" = "tokenVersion" + 1 WHERE user_id = $1"#,
        )
        .bind(user_id)
        .execute(db)
        .await;
        log_audit_failure(
            write_audit_log_db(db, Some(user_id), "LOGOUT", "User", user_id, json!({})).await,
            "sign out",
        );
    }
    cookie_str("", 0, secure_cookie(config))
}

pub(crate) async fn change_password(
    db: &PgPool,
    config: &Config,
    session: &SessionPayload,
    current_password: String,
    new_password: String,
) -> Result<String, AppError> {
    let hash = sqlx::query_scalar(r#"SELECT "passwordHash" FROM "User" WHERE user_id = $1"#)
        .bind(&session.sub)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;
    if !verify_password_async(current_password, hash).await {
        return Err(AppError::BadRequest(
            "Current password is incorrect.".into(),
        ));
    }
    let new_hash = hash_password_async(new_password).await?;
    // Guard the update against credential changes that committed while bcrypt was running.
    let token_version = sqlx::query_scalar(
        r#"UPDATE "User"
           SET "passwordHash" = $1, "mustChangePassword" = false,
               "tokenVersion" = "tokenVersion" + 1, "updatedAt" = NOW()
           WHERE user_id = $2 AND "tokenVersion" = $3 RETURNING "tokenVersion""#,
    )
    .bind(new_hash)
    .bind(&session.sub)
    .bind(session.token_version)
    .fetch_optional(db)
    .await?
    .ok_or(AppError::Unauthorized)?;

    let mut refreshed_session = session.clone();
    refreshed_session.token_version = token_version;
    let cookie = issue_session_cookie(config, &refreshed_session)?;
    log_audit_failure(
        write_audit_log_db(
            db,
            Some(&session.sub),
            "AUTH_PASSWORD_CHANGED",
            "User",
            &session.sub,
            json!({"email": session.email, "via": "PROFILE"}),
        )
        .await,
        "change profile password",
    );
    Ok(cookie)
}

pub(crate) async fn set_temporary_password(
    db: &PgPool,
    actor_id: &str,
    target_id: &str,
    temporary_password: String,
) -> Result<(), AppError> {
    let role: String = sqlx::query_scalar(r#"SELECT role::text FROM "User" WHERE user_id = $1"#)
        .bind(target_id)
        .fetch_optional(db)
        .await?
        .ok_or(AppError::NotFound)?;
    if !matches!(
        crate::scope::Role::parse(&role),
        Some(crate::scope::Role::Admin | crate::scope::Role::Student)
    ) {
        return Err(AppError::Forbidden);
    }

    let hash = hash_password_async(temporary_password).await?;
    let mut tx = db.begin().await?;
    let (email, role): (String, String) = sqlx::query_as(
        r#"UPDATE "User"
           SET "passwordHash" = $1, "mustChangePassword" = true, "tokenVersion" = "tokenVersion" + 1,
               "failedLoginCount" = 0, "lockedUntil" = NULL, "updatedAt" = NOW()
           WHERE user_id = $2 AND role IN ('ADMIN', 'STUDENT')
           RETURNING email, role::text"#,
    )
    .bind(hash)
    .bind(target_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::Conflict("Target account changed. Refresh and try again.".into()))?;
    write_audit_log_tx(
        &mut tx,
        Some(actor_id),
        "AUTH_TEMPORARY_PASSWORD_SET",
        "User",
        target_id,
        json!({"email": email, "role": role}),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn revoke_staff_credentials(
    tx: &mut Transaction<'_, Postgres>,
    staff_id: &str,
    status: &str,
) -> Result<(), AppError> {
    if status == "DEACTIVATED" {
        // Assignment writes hold a shared lock on the assignee through commit.
        sqlx::query(r#"SELECT 1 FROM "User" WHERE user_id = $1 FOR NO KEY UPDATE"#)
            .bind(staff_id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or(AppError::NotFound)?;
        let (batch_count, lab_room_count) = sqlx::query_as::<_, (i64, i64)>(
            r#"SELECT
                (SELECT COUNT(*) FROM "Batch" WHERE technical_staff_id = $1 AND "isActive"),
                (SELECT COUNT(*) FROM "LabRoom" WHERE "assignedAdminId" = $1 AND "isActive")"#,
        )
        .bind(staff_id)
        .fetch_one(&mut **tx)
        .await?;
        if batch_count > 0 || lab_room_count > 0 {
            return Err(AppError::ActiveStaffAssignments {
                batch_count,
                lab_room_count,
            });
        }
    }
    sqlx::query(
        r#"UPDATE "User"
           SET status = $1::"UserStatus",
               "tokenVersion" = "tokenVersion" + CASE WHEN status <> $1::"UserStatus" THEN 1 ELSE 0 END,
               "lockedUntil" = NULL, "failedLoginCount" = 0, "updatedAt" = NOW()
           WHERE user_id = $2"#,
    )
    .bind(status)
    .bind(staff_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn lockout_minutes(locked_until: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Option<i64> {
    locked_until
        .filter(|&until| until > now)
        .map(|until| ((until - now).num_seconds() + 59) / 60)
}

pub fn create_opaque_token() -> (String, String) {
    use rand::Rng;
    let mut rng = rand::thread_rng();
    let bytes: [u8; 24] = rng.gen();
    let raw = hex::encode(bytes);
    use sha2::{Digest, Sha256};
    let hash = hex::encode(Sha256::digest(raw.as_bytes()));
    (raw, hash)
}

pub fn hash_token(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(raw.as_bytes()))
}

pub(crate) struct RegisteredStudent {
    pub user_id: String,
    pub email: String,
    pub full_name: String,
}

pub(crate) async fn register_student(
    db: &PgPool,
    config: &Config,
    input: RegisterInput,
    now: DateTime<Utc>,
) -> Result<RegisteredStudent, AppError> {
    let email = input.email.to_lowercase();
    let policy = SystemPolicy::load(db).await?;
    if !policy.allow_self_registration {
        return Err(AppError::Forbidden);
    }
    let required_hours = policy.required_pre_ojt_hours;

    let existing = sqlx::query("SELECT user_id FROM \"User\" WHERE email=$1")
        .bind(&email)
        .fetch_optional(db)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(
            "An account with this email address already exists.".into(),
        ));
    }

    let sid = sqlx::query("SELECT user_id FROM \"User\" WHERE \"studentIdNo\"=$1")
        .bind(&input.student_id_no)
        .fetch_optional(db)
        .await?;
    if sid.is_some() {
        return Err(AppError::Conflict(
            "This student ID number is already registered.".into(),
        ));
    }

    let (raw_token, hashed_token) = create_opaque_token();
    let password_hash = hash_password_async(input.password).await?;
    let user_id = Uuid::new_v4().to_string();
    let mut tx = db.begin().await?;
    let insert = sqlx::query(
        r#"INSERT INTO "User" (
               user_id, email, "passwordHash", "fullName", role, status, "studentIdNo",
               program, section, "verificationToken", "verificationSentAt", "createdAt",
               "updatedAt", "requiredHours", "failedLoginCount", "mustChangePassword"
           ) VALUES ($1, $2, $3, $4, 'STUDENT', 'PENDING_VERIFICATION', $5, $6, $7, $8,
                     $9, $9, $9, $10, 0, FALSE)"#,
    )
    .bind(&user_id)
    .bind(&email)
    .bind(password_hash)
    .bind(&input.full_name)
    .bind(&input.student_id_no)
    .bind(&input.program)
    .bind(&input.section)
    .bind(hashed_token)
    .bind(now.naive_utc())
    .bind(required_hours)
    .execute(&mut *tx)
    .await;
    match insert {
        Err(sqlx::Error::Database(db)) if db.is_unique_violation() => {
            return Err(AppError::Conflict(
                "An account with this email address or student ID number already exists.".into(),
            ));
        }
        result => {
            result?;
        }
    }

    let verify_url = format!(
        "{}/verify?token={}",
        config.app_url.trim_end_matches('/'),
        raw_token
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

    Ok(RegisteredStudent {
        user_id,
        email,
        full_name: input.full_name,
    })
}

pub(crate) async fn verify_email(
    db: &PgPool,
    token: &str,
    now: DateTime<Utc>,
) -> Result<(String, String), AppError> {
    // Atomic claim: only the first request can flip PENDING -> ACTIVE.
    let mut tx = db.begin().await?;
    let (user_id, email): (String, String) = sqlx::query_as(
        r#"UPDATE "User" SET status = 'ACTIVE', "verificationToken" = NULL, "updatedAt" = $2
           WHERE "verificationToken" = $1 AND status = 'PENDING_VERIFICATION'
             AND "verificationSentAt" > $3
           RETURNING user_id, email"#,
    )
    .bind(hash_token(token))
    .bind(now.naive_utc())
    .bind((now - Duration::hours(24)).naive_utc())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::BadRequest("Invalid or expired verification token.".into()))?;

    write_audit_log_tx(
        &mut tx,
        Some(&user_id),
        "AUTH_EMAIL_VERIFIED",
        "User",
        &user_id,
        json!({ "email": email }),
    )
    .await?;
    tx.commit().await?;

    Ok((user_id, email))
}

pub(crate) async fn request_password_reset(
    db: &PgPool,
    config: &Config,
    email: &str,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    let Some((user_id, full_name)) = sqlx::query_as::<_, (String, String)>(
        r#"SELECT user_id, "fullName" FROM "User" WHERE email = $1"#,
    )
    .bind(email)
    .fetch_optional(db)
    .await?
    else {
        return Ok(());
    };

    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))")
        .bind("password-reset")
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(r#"DELETE FROM "PasswordResetToken" WHERE "userId" = $1 AND "usedAt" IS NULL"#)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    let (raw, hash) = create_opaque_token();
    sqlx::query(
        r#"INSERT INTO "PasswordResetToken" (prt_id, "userId", "tokenHash", "expiresAt", "createdAt")
           VALUES ($1, $2, $3, $4, NOW())"#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&user_id)
    .bind(hash)
    .bind((now + Duration::hours(1)).naive_utc())
    .execute(&mut *tx)
    .await?;
    let reset_url = format!(
        "{}/reset-password?token={}",
        config.app_url.trim_end_matches('/'),
        raw
    );
    queue_email_outbox_tx(
        &mut tx,
        email,
        "TechTracker — Reset Your Password",
        "PASSWORD_RESET",
        &format!(
            "Hello {},\n\nReset your password (valid for 1 hour): {}\n",
            full_name, reset_url
        ),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn complete_password_reset(
    db: &PgPool,
    token: &str,
    password: String,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    let invalid_token = || {
        AppError::BadRequest(
            "Invalid or expired reset token. Request a new password reset link.".into(),
        )
    };
    let now = now.naive_utc();
    // Reject invalid tokens before paying the bcrypt cost.
    let token_id: String = sqlx::query_scalar(
        r#"SELECT prt_id FROM "PasswordResetToken"
           WHERE "tokenHash" = $1 AND "usedAt" IS NULL AND "expiresAt" > $2"#,
    )
    .bind(hash_token(token))
    .bind(now)
    .fetch_optional(db)
    .await?
    .ok_or_else(invalid_token)?;

    let password_hash = hash_password_async(password).await?;
    let mut tx = db.begin().await?;
    // Atomic claim: the token can only be consumed once.
    let user_id: String = sqlx::query_scalar(
        r#"UPDATE "PasswordResetToken" SET "usedAt" = NOW()
           WHERE prt_id = $1 AND "usedAt" IS NULL AND "expiresAt" > $2
           RETURNING "userId""#,
    )
    .bind(token_id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(invalid_token)?;

    sqlx::query(
        r#"UPDATE "User" SET "passwordHash" = $1, "mustChangePassword" = FALSE,
               "failedLoginCount" = 0, "lockedUntil" = NULL, "tokenVersion" = "tokenVersion" + 1,
               status = CASE WHEN status = 'PENDING_VERIFICATION' THEN 'ACTIVE' ELSE status END,
               "verificationToken" = CASE WHEN status = 'PENDING_VERIFICATION' THEN NULL
                                          ELSE "verificationToken" END,
               "updatedAt" = NOW()
           WHERE user_id = $2"#,
    )
    .bind(password_hash)
    .bind(&user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    log_audit_failure(
        write_audit_log_db(
            db,
            Some(&user_id),
            "AUTH_PASSWORD_RESET",
            "User",
            &user_id,
            json!({"via": "RESET_TOKEN"}),
        )
        .await,
        "reset password",
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_config() -> Config {
        Config {
            database_url: String::new(),
            jwt_secret: "test-jwt-secret".into(),
            app_url: "http://localhost".into(),
            env: "test".into(),
            mail: None,
            storage_root: std::path::PathBuf::from(".storage"),
        }
    }

    const TEST_PASSWORD: &str = "CorrectHorse1";

    async fn login_fixture(db: &PgPool) -> (String, String) {
        let id = uuid::Uuid::new_v4().to_string();
        let email = format!("{id}@example.test");
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "passwordHash", "fullName", status, "updatedAt")
               VALUES ($1, $2, $3, 'Test Student', 'ACTIVE', NOW())"#,
        )
        .bind(&id)
        .bind(&email)
        .bind(bcrypt::hash(TEST_PASSWORD, 4).unwrap())
        .execute(db)
        .await
        .unwrap();
        (id, email)
    }

    async fn remove_login_fixture(db: &PgPool, id: &str, email: &str) {
        sqlx::query(r#"DELETE FROM "EmailOutbox" WHERE "toEmail" = $1"#)
            .bind(email)
            .execute(db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "AuditLog" WHERE "entityId" = $1"#)
            .bind(id)
            .execute(db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "User" WHERE user_id = $1"#)
            .bind(id)
            .execute(db)
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn forgot_password_serializes_replacement_and_queues_one_hour_links() {
        let db = crate::duty::tests::test_pool(2).await;
        let config = test_config();
        let (id, email) = login_fixture(&db).await;
        let now = DateTime::from_timestamp(Utc::now().timestamp(), 0).unwrap();
        let unknown_email = format!("unknown-{email}");
        request_password_reset(&db, &config, &unknown_email, now)
            .await
            .unwrap();

        let (first, second) = tokio::join!(
            request_password_reset(&db, &config, &email, now),
            request_password_reset(&db, &config, &email, now),
        );
        first.unwrap();
        second.unwrap();

        let invalid_outbox_config = Config {
            app_url: "http://localhost\0".into(),
            ..config
        };
        assert!(matches!(
            request_password_reset(&db, &invalid_outbox_config, &email, now).await,
            Err(AppError::Db(_))
        ));

        let emails: Vec<(String, String)> = sqlx::query_as(
            r#"SELECT "toEmail", body FROM "EmailOutbox"
               WHERE "toEmail" IN ($1, $2) AND category = 'PASSWORD_RESET'"#,
        )
        .bind(&email)
        .bind(&unknown_email)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(emails.len(), 2);
        let hashes: Vec<_> = emails
            .iter()
            .map(|(recipient, body)| {
                assert_eq!(recipient, &email);
                let (_, raw_token) = body
                    .split_once("http://localhost/reset-password?token=")
                    .unwrap();
                hash_token(raw_token.trim())
            })
            .collect();
        assert_ne!(hashes[0], hashes[1]);

        let tokens: Vec<(String, chrono::NaiveDateTime)> = sqlx::query_as(
            r#"SELECT "tokenHash", "expiresAt" FROM "PasswordResetToken"
               WHERE "userId" = $1 AND "usedAt" IS NULL"#,
        )
        .bind(&id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(tokens.len(), 1);
        assert!(hashes.contains(&tokens[0].0));
        assert_eq!(tokens[0].1.and_utc(), now + Duration::hours(1));

        remove_login_fixture(&db, &id, &email).await;
    }

    async fn locked_login_fixture(db: &PgPool, role: &str) -> (String, String) {
        let (id, email) = login_fixture(db).await;
        sqlx::query(
            r#"UPDATE "User" SET role = $2::"Role", "failedLoginCount" = 5,
               "lockedUntil" = NOW() + INTERVAL '15 minutes' WHERE user_id = $1"#,
        )
        .bind(&id)
        .bind(role)
        .execute(db)
        .await
        .unwrap();
        (id, email)
    }

    fn fixture_session(id: &str, email: &str, role: &str) -> SessionPayload {
        SessionPayload {
            sub: id.into(),
            email: email.into(),
            full_name: "Test Student".into(),
            role: role.into(),
            batch_id: None,
            token_version: 0,
        }
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn reset_password_claims_once_activates_account_and_revokes_prior_session() {
        let db = crate::duty::tests::test_pool(2).await;
        let config = test_config();
        let (id, email) = login_fixture(&db).await;
        let now = DateTime::from_timestamp(Utc::now().timestamp(), 0).unwrap();
        let prior_session = sign_session_jwt(
            &config,
            &SessionPayload {
                sub: id.clone(),
                email: email.clone(),
                full_name: "Test Student".into(),
                role: "STUDENT".into(),
                batch_id: None,
                token_version: 0,
            },
        )
        .unwrap();
        authenticate_session(&db, &config, &prior_session)
            .await
            .unwrap();
        sqlx::query(
            r#"UPDATE "User" SET status = 'PENDING_VERIFICATION', "verificationToken" = $2,
                   "verificationSentAt" = $3, "mustChangePassword" = TRUE,
                   "failedLoginCount" = 5, "lockedUntil" = $4 WHERE user_id = $1"#,
        )
        .bind(&id)
        .bind(hash_token("email-verification-token"))
        .bind(now.naive_utc())
        .bind((now + Duration::minutes(15)).naive_utc())
        .execute(&db)
        .await
        .unwrap();
        request_password_reset(&db, &config, &email, now)
            .await
            .unwrap();
        let body: String = sqlx::query_scalar(
            r#"SELECT body FROM "EmailOutbox" WHERE "toEmail" = $1 AND category = 'PASSWORD_RESET'"#,
        )
        .bind(&email)
        .fetch_one(&db)
        .await
        .unwrap();
        let token = body.split_once("token=").unwrap().1.trim();
        let new_password = "ReplacementPassword1";
        let invalid_token = |result: Result<(), AppError>| {
            assert!(matches!(
                result,
                Err(AppError::BadRequest(message))
                    if message == "Invalid or expired reset token. Request a new password reset link."
            ));
        };
        invalid_token(
            complete_password_reset(&db, token, new_password.into(), now + Duration::hours(1))
                .await,
        );

        let (first, second) = tokio::join!(
            complete_password_reset(&db, token, new_password.into(), now),
            complete_password_reset(&db, token, new_password.into(), now),
        );
        match (first, second) {
            (Ok(()), rejected) | (rejected, Ok(())) => invalid_token(rejected),
            _ => panic!("exactly one reset must succeed"),
        }
        invalid_token(complete_password_reset(&db, token, new_password.into(), now).await);

        let (hash, status, verification_token, must_change, failures, unlocked, version): (
            String,
            String,
            Option<String>,
            bool,
            i32,
            bool,
            i32,
        ) = sqlx::query_as(
            r#"SELECT "passwordHash", status::text, "verificationToken", "mustChangePassword",
                      "failedLoginCount", "lockedUntil" IS NULL, "tokenVersion"
               FROM "User" WHERE user_id = $1"#,
        )
        .bind(&id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert!(verify_password(new_password, &hash));
        assert_eq!(
            (
                status.as_str(),
                verification_token,
                must_change,
                failures,
                unlocked,
                version
            ),
            ("ACTIVE", None, false, 0, true, 1),
        );
        assert!(matches!(
            authenticate_session(&db, &config, &prior_session).await,
            Err(AppError::Unauthorized)
        ));
        let audit: Vec<serde_json::Value> = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "actorId" = $1 AND "entityId" = $1
                 AND action = 'AUTH_PASSWORD_RESET'"#,
        )
        .bind(&id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(audit, vec![json!({"via": "RESET_TOKEN"})]);

        remove_login_fixture(&db, &id, &email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn password_change_rejects_stale_session_and_refreshes_cookie() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = Config {
            app_url: "https://example.test".into(),
            ..test_config()
        };
        let (id, email) = login_fixture(&db).await;
        sqlx::query(r#"UPDATE "User" SET "mustChangePassword" = true WHERE user_id = $1"#)
            .bind(&id)
            .execute(&db)
            .await
            .unwrap();
        let claims = fixture_session(&id, &email, "STUDENT");
        let token = sign_session_jwt(&config, &claims).unwrap();
        assert!(authenticate_session(&db, &config, &token).await.unwrap().1);

        let new_password = "Replacement1";
        assert!(matches!(
            change_password(&db, &config, &claims, "wrong".into(), new_password.into()).await,
            Err(AppError::BadRequest(message)) if message == "Current password is incorrect."
        ));
        let submit = || {
            change_password(
                &db,
                &config,
                &claims,
                TEST_PASSWORD.into(),
                new_password.into(),
            )
        };
        let (first, second) = tokio::join!(submit(), submit());
        let (cookie, rejected) = match (first, second) {
            (Ok(cookie), Err(error)) | (Err(error), Ok(cookie)) => (cookie, error),
            _ => panic!("exactly one concurrent password change must succeed"),
        };
        match rejected {
            AppError::Unauthorized => {}
            AppError::BadRequest(message) => assert_eq!(message, "Current password is incorrect."),
            error => panic!("unexpected password change failure: {error}"),
        }
        // Using the correct current password isolates the check against the stale token version.
        assert!(matches!(
            change_password(
                &db,
                &config,
                &claims,
                new_password.into(),
                "Replacement2".into()
            )
            .await,
            Err(AppError::Unauthorized)
        ));
        assert!(matches!(
            authenticate_session(&db, &config, &token).await,
            Err(AppError::Unauthorized)
        ));
        let (credential, attributes) = cookie.split_once("; ").unwrap();
        assert_eq!(
            attributes,
            "HttpOnly; Path=/; SameSite=Lax; Max-Age=43200; Secure"
        );
        let refreshed_token = credential.strip_prefix("techtracker_session=").unwrap();
        let (session, must_change_password) = authenticate_session(&db, &config, refreshed_token)
            .await
            .unwrap();
        assert_eq!(session.sub, id);
        assert_eq!(session.token_version, 1);
        assert!(!must_change_password);
        let audits: Vec<serde_json::Value> = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "actorId" = $1 AND "entityId" = $1
               AND action = 'AUTH_PASSWORD_CHANGED'"#,
        )
        .bind(&id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(audits, [json!({"email": email, "via": "PROFILE"})]);
        remove_login_fixture(&db, &id, &email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn temporary_password_reset_limits_roles_and_commits_audit_with_revocation() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = test_config();
        let (head_id, head_email) = login_fixture(&db).await;
        sqlx::query(r#"UPDATE "User" SET role = 'SUPERADMIN' WHERE user_id = $1"#)
            .bind(&head_id)
            .execute(&db)
            .await
            .unwrap();
        let head_claims = fixture_session(&head_id, &head_email, "SUPERADMIN");
        let head_token = sign_session_jwt(&config, &head_claims).unwrap();
        let password = "TemporaryPassword1";
        assert!(matches!(
            set_temporary_password(&db, &head_id, &head_id, password.into()).await,
            Err(AppError::Forbidden)
        ));
        assert!(
            !authenticate_session(&db, &config, &head_token)
                .await
                .unwrap()
                .1
        );

        for role in ["STUDENT", "ADMIN"] {
            let (id, email) = locked_login_fixture(&db, role).await;
            let token = sign_session_jwt(&config, &fixture_session(&id, &email, role)).unwrap();
            assert!(
                set_temporary_password(&db, "missing-actor", &id, password.into())
                    .await
                    .is_err()
            );
            assert!(!authenticate_session(&db, &config, &token).await.unwrap().1);
            let failed_count: i32 =
                sqlx::query_scalar(r#"SELECT "failedLoginCount" FROM "User" WHERE user_id = $1"#)
                    .bind(&id)
                    .fetch_one(&db)
                    .await
                    .unwrap();
            assert_eq!(failed_count, 5);

            set_temporary_password(&db, &head_id, &id, password.into())
                .await
                .unwrap();
            assert!(matches!(
                authenticate_session(&db, &config, &token).await,
                Err(AppError::Unauthorized)
            ));
            let lockout: (i32, bool) = sqlx::query_as(
                r#"SELECT "failedLoginCount", "lockedUntil" IS NULL FROM "User" WHERE user_id = $1"#,
            )
            .bind(&id)
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(lockout, (0, true));
            assert!(matches!(
                sign_in(&db, &config, &email, password.into(), Utc::now()).await.unwrap(),
                SignInOutcome::Authenticated { session, must_change_password: true, .. }
                    if session.token_version == 1
            ));
            let audits: Vec<(String, serde_json::Value)> = sqlx::query_as(
                r#"SELECT "actorId", details FROM "AuditLog" WHERE "entityId" = $1
                   AND action = 'AUTH_TEMPORARY_PASSWORD_SET'"#,
            )
            .bind(&id)
            .fetch_all(&db)
            .await
            .unwrap();
            assert_eq!(
                audits,
                [(head_id.clone(), json!({"email": email, "role": role}))]
            );
            remove_login_fixture(&db, &id, &email).await;
        }
        remove_login_fixture(&db, &head_id, &head_email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn staff_revocation_rolls_back_with_caller_and_revokes_on_status_change() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = test_config();
        for status in ["SUSPENDED", "DEACTIVATED"] {
            let (id, email) = locked_login_fixture(&db, "ADMIN").await;
            let token = sign_session_jwt(&config, &fixture_session(&id, &email, "ADMIN")).unwrap();
            let mut tx = db.begin().await.unwrap();
            revoke_staff_credentials(&mut tx, &id, status)
                .await
                .unwrap();
            tx.rollback().await.unwrap();
            authenticate_session(&db, &config, &token).await.unwrap();

            let mut tx = db.begin().await.unwrap();
            revoke_staff_credentials(&mut tx, &id, status)
                .await
                .unwrap();
            revoke_staff_credentials(&mut tx, &id, status)
                .await
                .unwrap();
            tx.commit().await.unwrap();
            assert!(matches!(
                authenticate_session(&db, &config, &token).await,
                Err(AppError::Unauthorized)
            ));
            let state: (String, i32, i32, bool) = sqlx::query_as(
                r#"SELECT status::text, "tokenVersion", "failedLoginCount", "lockedUntil" IS NULL
                   FROM "User" WHERE user_id = $1"#,
            )
            .bind(&id)
            .fetch_one(&db)
            .await
            .unwrap();
            assert_eq!(state, (status.into(), 1, 0, true));
            sqlx::query(r#"UPDATE "User" SET status = 'ACTIVE' WHERE user_id = $1"#)
                .bind(&id)
                .execute(&db)
                .await
                .unwrap();
            assert!(matches!(
                authenticate_session(&db, &config, &token).await,
                Err(AppError::Unauthorized)
            ));
            remove_login_fixture(&db, &id, &email).await;
        }
    }
    fn student_registration(student_id_no: String) -> crate::validation::RegisterInput {
        crate::validation::RegisterInput {
            email: format!("{student_id_no}@EXAMPLE.TEST"),
            password: "student-password".into(),
            confirm_password: None,
            full_name: "Test Student".into(),
            student_id_no,
            program: "BSIT".into(),
            section: "A".into(),
        }
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn sign_in_upgrades_hash_and_sign_out_revokes_issued_session() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = Config {
            app_url: "https://example.test".into(),
            ..test_config()
        };
        let (id, email) = login_fixture(&db).await;
        let now = Utc::now();
        assert!(matches!(
            sign_in(&db, &config, &email, "WrongHorse1".into(), now)
                .await
                .unwrap(),
            SignInOutcome::InvalidCredentials
        ));

        let SignInOutcome::Authenticated {
            session,
            must_change_password,
            cookie,
        } = sign_in(&db, &config, &email, TEST_PASSWORD.into(), now)
            .await
            .unwrap()
        else {
            panic!("valid credentials should sign in");
        };
        assert_eq!(session.sub, id);
        assert_eq!(session.email, email);
        assert_eq!(session.full_name, "Test Student");
        assert_eq!(session.role, "STUDENT");
        assert_eq!(session.batch_id, None);
        assert!(!must_change_password);
        let (credential, attributes) = cookie.split_once(';').unwrap();
        assert_eq!(
            attributes,
            " HttpOnly; Path=/; SameSite=Lax; Max-Age=43200; Secure"
        );
        let token = credential.strip_prefix("techtracker_session=").unwrap();
        let (authenticated, _) = authenticate_session(&db, &config, token).await.unwrap();
        assert_eq!(authenticated.sub, id);
        assert_eq!(authenticated.token_version, 0);

        let (hash, failures): (String, i32) = sqlx::query_as(
            r#"SELECT "passwordHash", "failedLoginCount" FROM "User" WHERE user_id = $1"#,
        )
        .bind(&id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(password_hash_cost(&hash), Some(12));
        assert!(verify_password(TEST_PASSWORD, &hash));
        assert_eq!(failures, 0);

        let clear_cookie = sign_out(&db, &config, Some(&id)).await;
        assert_eq!(clear_cookie, "techtracker_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Secure");
        assert!(matches!(
            authenticate_session(&db, &config, token).await,
            Err(AppError::Unauthorized)
        ));
        let version: i32 =
            sqlx::query_scalar(r#"SELECT "tokenVersion" FROM "User" WHERE user_id = $1"#)
                .bind(&id)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(version, 1);
        let actions: Vec<String> = sqlx::query_scalar(
            r#"SELECT action FROM "AuditLog" WHERE "entityId" = $1 ORDER BY action"#,
        )
        .bind(&id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(actions, ["AUTH_LOGIN", "LOGOUT"]);
        remove_login_fixture(&db, &id, &email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn sign_in_locks_after_five_failures_and_resets_after_expiry() {
        let db = crate::duty::tests::test_pool(2).await;
        let config = test_config();
        let (id, email) = login_fixture(&db).await;
        let now = DateTime::from_timestamp_millis(Utc::now().timestamp_millis()).unwrap();
        for _ in 0..4 {
            assert!(matches!(
                sign_in(&db, &config, &email, "WrongHorse1".into(), now)
                    .await
                    .unwrap(),
                SignInOutcome::InvalidCredentials
            ));
        }
        let wrong_password = || sign_in(&db, &config, &email, "WrongHorse1".into(), now);
        let (first, second) = tokio::join!(wrong_password(), wrong_password());
        assert!(matches!(
            (first.unwrap(), second.unwrap()),
            (
                SignInOutcome::LockoutTriggered {
                    remaining_minutes: 15
                },
                SignInOutcome::Locked {
                    remaining_minutes: 15
                }
            ) | (
                SignInOutcome::Locked {
                    remaining_minutes: 15
                },
                SignInOutcome::LockoutTriggered {
                    remaining_minutes: 15
                }
            )
        ));
        assert!(matches!(
            sign_in(
                &db,
                &config,
                &email,
                TEST_PASSWORD.into(),
                now + Duration::minutes(8)
            )
            .await
            .unwrap(),
            SignInOutcome::Locked {
                remaining_minutes: 7
            }
        ));

        let categories: Vec<String> =
            sqlx::query_scalar(r#"SELECT category FROM "EmailOutbox" WHERE "toEmail" = $1"#)
                .bind(&email)
                .fetch_all(&db)
                .await
                .unwrap();
        assert_eq!(categories, ["SECURITY_ALERT"]);
        let audit: Vec<serde_json::Value> = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "entityId" = $1 AND action = 'AUTH_LOCKOUT_TRIGGERED'"#,
        )
        .bind(&id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(
            audit,
            [serde_json::json!({"email": email, "failedLoginCount": 5})]
        );
        assert!(matches!(
            sign_in(
                &db,
                &config,
                &email,
                "WrongHorse1".into(),
                now + Duration::minutes(15)
            )
            .await
            .unwrap(),
            SignInOutcome::InvalidCredentials
        ));
        let (failures, unlocked): (i32, bool) = sqlx::query_as(
            r#"SELECT "failedLoginCount", "lockedUntil" IS NULL FROM "User" WHERE user_id = $1"#,
        )
        .bind(&id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!((failures, unlocked), (1, true));
        remove_login_fixture(&db, &id, &email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn sign_in_distinguishes_invalid_credentials_and_inactive_statuses() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = test_config();
        let (id, email) = login_fixture(&db).await;
        let now = Utc::now();
        assert!(matches!(
            sign_in(
                &db,
                &config,
                &format!("unknown-{email}"),
                TEST_PASSWORD.into(),
                now
            )
            .await
            .unwrap(),
            SignInOutcome::InvalidCredentials
        ));
        for status in ["PENDING_VERIFICATION", "SUSPENDED", "DEACTIVATED"] {
            sqlx::query(r#"UPDATE "User" SET status = $2::"UserStatus" WHERE user_id = $1"#)
                .bind(&id)
                .bind(status)
                .execute(&db)
                .await
                .unwrap();
            assert!(matches!(
                sign_in(&db, &config, &email, "WrongHorse1".into(), now)
                    .await
                    .unwrap(),
                SignInOutcome::InvalidCredentials
            ));
            let outcome = sign_in(&db, &config, &email, TEST_PASSWORD.into(), now)
                .await
                .unwrap();
            assert!(matches!(
                (status, outcome),
                ("PENDING_VERIFICATION", SignInOutcome::PendingVerification)
                    | (
                        "SUSPENDED" | "DEACTIVATED",
                        SignInOutcome::SuspendedOrDeactivated
                    )
            ));
        }
        assert_eq!(
            sign_out(&db, &config, None).await,
            "techtracker_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT"
        );
        remove_login_fixture(&db, &id, &email).await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn student_registration_enforces_policy_and_writes_outbox_and_audit_atomically() {
        let db = crate::duty::tests::test_pool(1).await;
        // Session-local copies isolate changes to the singleton policy and injected constraint.
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "SystemConfig" (LIKE "SystemConfig" INCLUDING ALL);
               CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);
               INSERT INTO "SystemConfig"
                   (system_config_id, "allowSelfRegistration", "requiredPreOjtHours", "updatedAt")
                   VALUES ('singleton', FALSE, 135, NOW());"#,
        )
        .execute(&db)
        .await
        .unwrap();

        let config = test_config();
        let student_id_no = uuid::Uuid::new_v4().to_string();
        let email = format!("{student_id_no}@example.test");
        let now = Utc::now();
        let error = register_student(
            &db,
            &config,
            student_registration(student_id_no.clone()),
            now,
        )
        .await
        .err()
        .unwrap();
        assert!(matches!(error, AppError::Forbidden));

        sqlx::raw_sql(
            r#"UPDATE "SystemConfig" SET "allowSelfRegistration" = TRUE;
               ALTER TABLE "AuditLog" ADD CONSTRAINT reject_registration CHECK (action <> 'AUTH_REGISTER');"#,
        )
        .execute(&db)
        .await
        .unwrap();
        let error = register_student(
            &db,
            &config,
            student_registration(student_id_no.clone()),
            now,
        )
        .await
        .err()
        .unwrap();
        assert!(matches!(error, AppError::Db(_)));
        let rolled_back: (i64, i64) = sqlx::query_as(
            r#"SELECT (SELECT COUNT(*) FROM "User" WHERE email = $1),
                      (SELECT COUNT(*) FROM "EmailOutbox" WHERE "toEmail" = $1)"#,
        )
        .bind(&email)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(rolled_back, (0, 0));

        sqlx::query(r#"ALTER TABLE "AuditLog" DROP CONSTRAINT reject_registration"#)
            .execute(&db)
            .await
            .unwrap();
        let student = register_student(
            &db,
            &config,
            student_registration(student_id_no.clone()),
            now,
        )
        .await
        .unwrap();
        assert_eq!(student.email, email);
        let account: (String, String, f64) = sqlx::query_as(
            r#"SELECT role::text, status::text, "requiredHours" FROM "User" WHERE user_id = $1"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(
            account,
            ("STUDENT".into(), "PENDING_VERIFICATION".into(), 135.0)
        );
        let email_body: String = sqlx::query_scalar(
            r#"SELECT body FROM "EmailOutbox" WHERE "toEmail" = $1 AND category = 'VERIFICATION'"#,
        )
        .bind(&email)
        .fetch_one(&db)
        .await
        .unwrap();
        assert!(email_body.contains("http://localhost/verify?token="));
        let audit: serde_json::Value = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "entityId" = $1 AND "actorId" = $1 AND action = 'AUTH_REGISTER'"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(
            audit,
            serde_json::json!({ "email": email, "studentIdNo": student_id_no })
        );
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn student_registration_rejects_duplicate_email_and_student_id() {
        let db = crate::duty::tests::test_pool(2).await;
        let config = test_config();
        let now = Utc::now();
        let student_id_no = uuid::Uuid::new_v4().to_string();
        let first = student_registration(student_id_no.clone());
        let second = student_registration(student_id_no.clone());
        let (first, second) = tokio::join!(
            register_student(&db, &config, first, now),
            register_student(&db, &config, second, now),
        );
        let (student, error) = match (first, second) {
            (Ok(student), Err(error)) | (Err(error), Ok(student)) => (student, error),
            _ => panic!("exactly one concurrent registration must succeed"),
        };
        assert!(matches!(error, AppError::Conflict(_)));

        let mut duplicate_email = student_registration(uuid::Uuid::new_v4().to_string());
        duplicate_email.email = student.email.to_uppercase();
        assert!(matches!(
            register_student(&db, &config, duplicate_email, now).await,
            Err(AppError::Conflict(message))
                if message == "An account with this email address already exists."
        ));

        let mut duplicate_student_id = student_registration(student_id_no);
        duplicate_student_id.email = format!("other-{}", student.email);
        assert!(matches!(
            register_student(&db, &config, duplicate_student_id, now).await,
            Err(AppError::Conflict(message))
                if message == "This student ID number is already registered."
        ));
    }

    async fn registration_token(db: &PgPool, email: &str) -> String {
        let body: String = sqlx::query_scalar(
            r#"SELECT body FROM "EmailOutbox" WHERE "toEmail" = $1 AND category = 'VERIFICATION'"#,
        )
        .bind(email)
        .fetch_one(db)
        .await
        .unwrap();
        body.split_once("token=").unwrap().1.trim().to_owned()
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn email_verification_expires_at_24_hours_and_claims_valid_tokens_once() {
        let db = crate::duty::tests::test_pool(2).await;
        let config = test_config();
        let now = DateTime::from_timestamp(Utc::now().timestamp(), 0).unwrap();
        let sent_at = now - Duration::hours(24);
        let expired = register_student(
            &db,
            &config,
            student_registration(uuid::Uuid::new_v4().to_string()),
            sent_at,
        )
        .await
        .unwrap();
        let expired_token = registration_token(&db, &expired.email).await;
        assert!(matches!(
            verify_email(&db, &expired_token, now).await,
            Err(AppError::BadRequest(message)) if message == "Invalid or expired verification token."
        ));
        let expired_status: String =
            sqlx::query_scalar(r#"SELECT status::text FROM "User" WHERE user_id = $1"#)
                .bind(&expired.user_id)
                .fetch_one(&db)
                .await
                .unwrap();
        assert_eq!(expired_status, "PENDING_VERIFICATION");

        let student = register_student(
            &db,
            &config,
            student_registration(uuid::Uuid::new_v4().to_string()),
            sent_at + Duration::seconds(1),
        )
        .await
        .unwrap();
        let token = registration_token(&db, &student.email).await;
        let (first, second) = tokio::join!(
            verify_email(&db, &token, now),
            verify_email(&db, &token, now),
        );
        let (account, error) = match (first, second) {
            (Ok(account), Err(error)) | (Err(error), Ok(account)) => (account, error),
            _ => panic!("exactly one attempt must claim the token"),
        };
        assert_eq!(account, (student.user_id.clone(), student.email.clone()));
        assert!(matches!(error, AppError::BadRequest(_)));

        let active: (String, bool) = sqlx::query_as(
            r#"SELECT status::text, "verificationToken" IS NULL FROM "User" WHERE user_id = $1"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(active, ("ACTIVE".into(), true));
        let audits: Vec<serde_json::Value> = sqlx::query_scalar(
            r#"SELECT details FROM "AuditLog" WHERE "entityId" = $1 AND "actorId" = $1 AND action = 'AUTH_EMAIL_VERIFIED'"#,
        )
        .bind(&student.user_id)
        .fetch_all(&db)
        .await
        .unwrap();
        assert_eq!(audits, [serde_json::json!({ "email": student.email })]);
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn email_verification_rolls_back_token_on_audit_failure_and_succeeds_on_retry() {
        let db = crate::duty::tests::test_pool(1).await;
        sqlx::raw_sql(
            r#"
            CREATE TEMP TABLE "User" (LIKE "User" INCLUDING ALL);
            CREATE TEMP TABLE "EmailOutbox" (LIKE "EmailOutbox" INCLUDING ALL);
            CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING ALL);
            "#,
        )
        .execute(&db)
        .await
        .unwrap();

        let config = test_config();
        let now = DateTime::from_timestamp(Utc::now().timestamp(), 0).unwrap();
        let student = register_student(
            &db,
            &config,
            student_registration(uuid::Uuid::new_v4().to_string()),
            now,
        )
        .await
        .unwrap();
        let token = registration_token(&db, &student.email).await;

        sqlx::raw_sql(
            r#"ALTER TABLE "AuditLog" ADD CONSTRAINT block_verify_audit CHECK (action <> 'AUTH_EMAIL_VERIFIED')"#,
        )
        .execute(&db)
        .await
        .unwrap();

        assert!(verify_email(&db, &token, now).await.is_err());

        let (status, has_token): (String, bool) = sqlx::query_as(
            r#"SELECT status::text, "verificationToken" IS NOT NULL FROM "User" WHERE user_id = $1"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(status, "PENDING_VERIFICATION");
        assert!(has_token, "verificationToken must not be spent when audit insert fails");

        let audit_count: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) FROM "AuditLog" WHERE "entityId" = $1 AND action = 'AUTH_EMAIL_VERIFIED'"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(audit_count, 0);

        sqlx::raw_sql(r#"ALTER TABLE "AuditLog" DROP CONSTRAINT block_verify_audit"#)
            .execute(&db)
            .await
            .unwrap();

        let verified = verify_email(&db, &token, now).await.unwrap();
        assert_eq!(verified, (student.user_id.clone(), student.email.clone()));

        let (status_after, token_cleared): (String, bool) = sqlx::query_as(
            r#"SELECT status::text, "verificationToken" IS NULL FROM "User" WHERE user_id = $1"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(status_after, "ACTIVE");
        assert!(token_cleared);

        let audit_count_after: i64 = sqlx::query_scalar(
            r#"SELECT COUNT(*) FROM "AuditLog" WHERE "entityId" = $1 AND action = 'AUTH_EMAIL_VERIFIED'"#,
        )
        .bind(&student.user_id)
        .fetch_one(&db)
        .await
        .unwrap();
        assert_eq!(audit_count_after, 1);
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn session_authentication_tracks_live_account_state() {
        let db = crate::duty::tests::test_pool(1).await;
        let config = test_config();
        let user_id = uuid::Uuid::new_v4().to_string();
        let batch_id = uuid::Uuid::new_v4().to_string();
        let email = format!("{user_id}@example.test");
        sqlx::query(
            r#"INSERT INTO "User" (user_id, email, "passwordHash", "fullName", status, "updatedAt")
               VALUES ($1, $2, 'unused', 'Original Name', 'ACTIVE', NOW())"#,
        )
        .bind(&user_id)
        .bind(&email)
        .execute(&db)
        .await
        .unwrap();

        let claims = SessionPayload {
            sub: user_id.clone(),
            email,
            full_name: "Original Name".into(),
            role: "STUDENT".into(),
            batch_id: None,
            token_version: 0,
        };
        let token = sign_session_jwt(&config, &claims).unwrap();
        let (session, must_change_password) =
            authenticate_session(&db, &config, &token).await.unwrap();
        assert_eq!(session.sub, user_id);
        assert_eq!(session.token_version, 0);
        assert!(!must_change_password);

        let other_config = Config {
            jwt_secret: "different-test-secret".into(),
            ..test_config()
        };
        let invalid_token = sign_session_jwt(&other_config, &claims).unwrap();
        assert!(matches!(
            authenticate_session(&db, &config, &invalid_token).await,
            Err(AppError::Unauthorized)
        ));

        sqlx::query(
            r#"INSERT INTO "Batch" (batch_id, name, section, "academicYear", "updatedAt")
               VALUES ($1, $1, 'A', '2026-2027', NOW())"#,
        )
        .bind(&batch_id)
        .execute(&db)
        .await
        .unwrap();
        let current_email = format!("updated-{user_id}@example.test");
        sqlx::query(
            r#"UPDATE "User" SET email = $2, "fullName" = 'Updated Name', role = 'ADMIN',
               "batchId" = $3, "mustChangePassword" = TRUE WHERE user_id = $1"#,
        )
        .bind(&user_id)
        .bind(&current_email)
        .bind(&batch_id)
        .execute(&db)
        .await
        .unwrap();

        let (session, must_change_password) =
            authenticate_session(&db, &config, &token).await.unwrap();
        assert_eq!(session.email, current_email);
        assert_eq!(session.full_name, "Updated Name");
        assert_eq!(session.role, "ADMIN");
        assert_eq!(session.batch_id.as_deref(), Some(batch_id.as_str()));
        assert!(must_change_password);

        for status in ["SUSPENDED", "DEACTIVATED", "PENDING_VERIFICATION"] {
            sqlx::query(r#"UPDATE "User" SET status = $2::"UserStatus" WHERE user_id = $1"#)
                .bind(&user_id)
                .bind(status)
                .execute(&db)
                .await
                .unwrap();
            assert!(
                matches!(
                    authenticate_session(&db, &config, &token).await,
                    Err(AppError::Unauthorized)
                ),
                "session accepted for {status} account"
            );
        }

        sqlx::query(
            r#"UPDATE "User" SET status = 'ACTIVE', "tokenVersion" = 1 WHERE user_id = $1"#,
        )
        .bind(&user_id)
        .execute(&db)
        .await
        .unwrap();
        assert!(matches!(
            authenticate_session(&db, &config, &token).await,
            Err(AppError::Unauthorized)
        ));

        sqlx::query(r#"DELETE FROM "User" WHERE user_id = $1"#)
            .bind(&user_id)
            .execute(&db)
            .await
            .unwrap();
        sqlx::query(r#"DELETE FROM "Batch" WHERE batch_id = $1"#)
            .bind(&batch_id)
            .execute(&db)
            .await
            .unwrap();
    }

    #[test]
    fn active_lockout_reports_minutes_until_expiry() {
        let now = Utc::now();
        let deadline = now + Duration::seconds(61);
        assert_eq!(lockout_minutes(Some(deadline), now), Some(2));
        assert_eq!(lockout_minutes(Some(deadline), deadline), None);
        assert_eq!(lockout_minutes(None, now), None);
    }

    #[test]
    fn password_hashing_verifies_and_token_hashing_is_stable() {
        let hash = hash_password("CorrectHorse1").unwrap();
        assert_eq!(password_hash_cost(&hash), Some(PASSWORD_HASH_COST));
        assert_eq!(
            password_hash_cost(DUMMY_PASSWORD_HASH),
            Some(PASSWORD_HASH_COST)
        );
        assert!(!verify_password("WrongHorse1", DUMMY_PASSWORD_HASH));
        assert!(verify_password("CorrectHorse1", &hash));
        assert!(!verify_password("WrongHorse1", &hash));
        let (raw, stored) = create_opaque_token();
        assert_eq!(hash_token(&raw), stored);
    }

    #[tokio::test]
    async fn async_password_hashing_verifies() {
        let hash = hash_password_async("CorrectHorse1".into()).await.unwrap();
        assert!(verify_password_async("CorrectHorse1".into(), hash.clone()).await);
        assert!(!verify_password_async("WrongHorse1".into(), hash).await);
    }

    #[test]
    fn session_jwts_include_and_validate_issuer_and_audience() {
        let config = test_config();
        let payload = SessionPayload {
            sub: "user-id".into(),
            email: "user@example.test".into(),
            full_name: "User".into(),
            role: "STUDENT".into(),
            batch_id: None,
            token_version: 0,
        };
        let token = sign_session_jwt(&config, &payload).unwrap();
        let key = DecodingKey::from_secret(config.jwt_secret.as_bytes());
        let mut validation = Validation::default();
        validation.set_issuer(&[SESSION_ISSUER]);
        validation.set_audience(&[SESSION_AUDIENCE]);
        let claims = decode::<serde_json::Value>(&token, &key, &validation)
            .unwrap()
            .claims;
        assert_eq!(claims["iss"], SESSION_ISSUER);
        assert_eq!(claims["aud"], SESSION_AUDIENCE);
        assert!(verify_session_jwt(&config, &token).is_some());

        let now = Utc::now().timestamp() as usize;
        let claims = |issuer: &str, audience: &str| {
            serde_json::json!({
                "sub": "user-id",
                "email": "user@example.test",
                "fullName": "User",
                "role": "STUDENT",
                "batchId": null,
                "tv": 0,
                "iss": issuer,
                "aud": audience,
                "iat": now,
                "exp": now + 3600,
            })
        };
        let wrong_issuer = encode(
            &Header::default(),
            &claims("other-service", SESSION_AUDIENCE),
            &EncodingKey::from_secret(config.jwt_secret.as_bytes()),
        )
        .unwrap();
        let wrong_audience = encode(
            &Header::default(),
            &claims(SESSION_ISSUER, "other-client"),
            &EncodingKey::from_secret(config.jwt_secret.as_bytes()),
        )
        .unwrap();
        assert!(verify_session_jwt(&config, &wrong_issuer).is_none());
        assert!(verify_session_jwt(&config, &wrong_audience).is_none());
    }

    #[test]
    fn trusted_proxy_parser_matches_only_configured_addresses() {
        let proxies = parse_trusted_proxies("10.4.0.0/16, fd12:3456::/32, 203.0.113.9");
        let trusted = |ip: IpAddr| proxies.iter().any(|network| network.contains(ip));
        assert!(trusted("10.4.2.8".parse().unwrap()));
        assert!(trusted("fd12:3456::8".parse().unwrap()));
        assert!(trusted("203.0.113.9".parse().unwrap()));
        assert!(!trusted("10.5.2.8".parse().unwrap()));
        assert!(!trusted("127.0.0.1".parse().unwrap()));
        assert_eq!(parse_trusted_proxies("not-an-ip, 10.0.0.0/33").len(), 0);
    }
}
