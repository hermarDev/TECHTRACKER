use crate::audit::{log_audit_failure, queue_email_outbox_db, write_audit_log_db};
use crate::config::Config;
use crate::error::AppError;
use bcrypt::{hash, verify};
use chrono::{DateTime, Duration, Utc};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, PgPool, Row};
use std::net::IpAddr;
use std::sync::OnceLock;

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
    let token = sign_session_jwt(config, &session)?;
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
        cookie: cookie_str(&token, SESSION_MAX_AGE_SECONDS, secure_cookie(config)),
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
    .fetch_optional(db)
    .await?;

    if let Some((MAX_FAILED_LOGIN_ATTEMPTS, _)) = failure {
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
