use lettre::message::Mailbox;
use std::env;
use std::path::PathBuf;

const DEV_JWT_SECRET: &str = "techtracker-local-dev-secret-change-me";
const DEV_DATABASE_URL: &str = "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker";
const DEFAULT_APP_URL: &str = "http://127.0.0.1:3219";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SmtpTlsMode {
    StartTls,
    Implicit,
    None,
}

impl SmtpTlsMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::StartTls => "starttls",
            Self::Implicit => "implicit",
            Self::None => "none",
        }
    }
}

#[derive(Clone)]
pub struct MailConfig {
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
    pub from: Mailbox,
    pub tls: SmtpTlsMode,
}

#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub app_url: String,
    pub env: String,
    pub mail: Option<MailConfig>,
    pub storage_root: PathBuf,
}

impl Config {
    pub fn from_env() -> anyhow::Result<Self> {
        let env = env::var("APP_ENV")
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| env::var("NODE_ENV").ok().filter(|v| !v.is_empty()))
            .unwrap_or_else(|| "development".to_string());
        let is_prod = env == "production";

        let database_url = env::var("DATABASE_URL")
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| {
                if is_prod {
                    None
                } else {
                    Some(DEV_DATABASE_URL.to_string())
                }
            })
            .ok_or_else(|| anyhow::anyhow!("DATABASE_URL is required in production"))?;

        let allow_dev_defaults = env::var("ALLOW_DEV_DEFAULTS")
            .map(|value| value == "1")
            .unwrap_or(false);
        let jwt_secret =
            configured_jwt_secret(env::var("JWT_SECRET").ok(), is_prod, allow_dev_defaults)?;
        validate_production(&env, &jwt_secret)?;

        let app_url = env::var("APP_URL")
            .ok()
            .filter(|v| !v.is_empty())
            .or_else(|| {
                env::var("NEXT_PUBLIC_APP_URL")
                    .ok()
                    .filter(|v| !v.is_empty())
            })
            .unwrap_or_else(|| DEFAULT_APP_URL.to_string());
        validate_production_app_url(&env, &app_url)?;

        let mail = configured_mail(
            is_prod,
            env::var("SMTP_HOST").ok(),
            env::var("SMTP_PORT").ok(),
            env::var("SMTP_USER").ok(),
            env::var("SMTP_PASS").ok(),
            env::var("MAIL_FROM").ok(),
            env::var("SMTP_TLS").ok(),
        )?;

        let storage_root = env::var("STORAGE_ROOT")
            .ok()
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(".storage"));

        Ok(Self {
            database_url,
            jwt_secret,
            app_url,
            env,
            mail,
            storage_root,
        })
    }

    pub fn is_prod(&self) -> bool {
        self.env == "production"
    }
}

fn validate_production(env: &str, jwt_secret: &str) -> anyhow::Result<()> {
    if env == "production" && (jwt_secret == DEV_JWT_SECRET || jwt_secret.len() < 32) {
        anyhow::bail!("JWT_SECRET must be a strong value (>= 32 chars) in production");
    }
    Ok(())
}

fn configured_jwt_secret(
    jwt_secret: Option<String>,
    is_prod: bool,
    allow_dev_defaults: bool,
) -> anyhow::Result<String> {
    if let Some(jwt_secret) = jwt_secret.filter(|value| !value.is_empty()) {
        return Ok(jwt_secret);
    }
    if allow_dev_defaults && !is_prod {
        return Ok(DEV_JWT_SECRET.to_string());
    }
    anyhow::bail!(
        "JWT_SECRET is required; ALLOW_DEV_DEFAULTS=1 enables the development default only outside production"
    )
}

fn validate_production_app_url(env: &str, app_url: &str) -> anyhow::Result<()> {
    if env == "production" && app_url == DEFAULT_APP_URL {
        anyhow::bail!("APP_URL or NEXT_PUBLIC_APP_URL is required in production");
    }
    if env == "production" && !app_url.starts_with("https://") {
        anyhow::bail!("APP_URL or NEXT_PUBLIC_APP_URL must use HTTPS in production");
    }
    Ok(())
}

fn non_empty_trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn configured_mail(
    is_prod: bool,
    smtp_host: Option<String>,
    smtp_port: Option<String>,
    smtp_user: Option<String>,
    smtp_pass: Option<String>,
    mail_from: Option<String>,
    smtp_tls: Option<String>,
) -> anyhow::Result<Option<MailConfig>> {
    let Some(host) = non_empty_trimmed(smtp_host) else {
        if is_prod {
            anyhow::bail!("SMTP_HOST is required in production");
        }
        return Ok(None);
    };

    let tls = match non_empty_trimmed(smtp_tls)
        .map(|v| v.to_ascii_lowercase())
        .as_deref()
    {
        None | Some("starttls") => SmtpTlsMode::StartTls,
        Some("implicit") => SmtpTlsMode::Implicit,
        Some("none") => {
            if is_prod {
                anyhow::bail!("SMTP_TLS=none is not allowed in production");
            }
            SmtpTlsMode::None
        }
        Some(other) => {
            anyhow::bail!("invalid SMTP_TLS '{other}': expected starttls, implicit, or none")
        }
    };

    let port = match non_empty_trimmed(smtp_port) {
        Some(raw) => raw
            .parse::<u16>()
            .map_err(|e| anyhow::anyhow!("invalid SMTP_PORT '{raw}': {e}"))?,
        None => match tls {
            SmtpTlsMode::Implicit => 465,
            SmtpTlsMode::StartTls | SmtpTlsMode::None => 587,
        },
    };

    let (username, password) = match (non_empty_trimmed(smtp_user), non_empty_trimmed(smtp_pass)) {
        (Some(u), Some(p)) => (Some(u), Some(p)),
        (None, None) => (None, None),
        _ => anyhow::bail!("SMTP_USER and SMTP_PASS must both be set when authenticating"),
    };

    let raw_from = non_empty_trimmed(mail_from)
        .ok_or_else(|| anyhow::anyhow!("MAIL_FROM is required when SMTP_HOST is set"))?;
    let from = raw_from
        .parse::<Mailbox>()
        .map_err(|e| anyhow::anyhow!("invalid MAIL_FROM '{raw_from}': {e}"))?;

    Ok(Some(MailConfig {
        host,
        port,
        username,
        password,
        from,
        tls,
    }))
}

#[cfg(test)]
mod tests {
    use super::{
        configured_jwt_secret, configured_mail, validate_production, validate_production_app_url,
        SmtpTlsMode, DEFAULT_APP_URL, DEV_JWT_SECRET,
    };

    #[test]
    fn missing_jwt_secret_requires_explicit_development_opt_in() {
        assert!(configured_jwt_secret(None, false, false).is_err());
        assert_eq!(
            configured_jwt_secret(None, false, true).unwrap(),
            DEV_JWT_SECRET
        );
        assert!(configured_jwt_secret(None, true, true).is_err());
    }

    #[test]
    fn production_rejects_dev_or_short_secrets() {
        assert!(validate_production("production", DEV_JWT_SECRET).is_err());
        assert!(validate_production("production", "short").is_err());
        assert!(validate_production("production", &"x".repeat(32)).is_ok());
    }

    #[test]
    fn development_accepts_dev_secret() {
        assert!(validate_production("development", DEV_JWT_SECRET).is_ok());
    }

    #[test]
    fn production_requires_an_explicit_app_url() {
        assert!(validate_production_app_url("production", DEFAULT_APP_URL).is_err());
        assert!(
            validate_production_app_url("production", "https://tracker.example.edu.ph").is_ok()
        );
        assert!(validate_production_app_url("development", DEFAULT_APP_URL).is_ok());
    }

    #[test]
    fn production_requires_https_app_url() {
        assert!(
            validate_production_app_url("production", "http://tracker.example.edu.ph").is_err()
        );
        assert!(
            validate_production_app_url("production", "https://tracker.example.edu.ph").is_ok()
        );
    }

    #[test]
    fn mail_optional_in_dev_but_required_in_prod() {
        assert!(configured_mail(false, None, None, None, None, None, None)
            .unwrap()
            .is_none());
        assert!(configured_mail(true, None, None, None, None, None, None).is_err());
    }

    #[test]
    fn mail_rejects_tls_none_in_prod_but_allows_in_dev() {
        assert!(configured_mail(
            true,
            Some("smtp.example.com".into()),
            None,
            None,
            None,
            Some("TechTracker <noreply@example.com>".into()),
            Some("none".into()),
        )
        .is_err());

        let dev_cfg = configured_mail(
            false,
            Some("127.0.0.1".into()),
            Some("1025".into()),
            None,
            None,
            Some("noreply@example.com".into()),
            Some("none".into()),
        )
        .unwrap()
        .unwrap();
        assert_eq!(dev_cfg.tls, SmtpTlsMode::None);
        assert_eq!(dev_cfg.port, 1025);
    }

    #[test]
    fn mail_validates_credentials_and_from_address() {
        // Partial credentials rejected
        assert!(configured_mail(
            true,
            Some("smtp.example.com".into()),
            None,
            Some("user".into()),
            None,
            Some("noreply@example.com".into()),
            None,
        )
        .is_err());

        // Invalid MAIL_FROM rejected
        assert!(configured_mail(
            true,
            Some("smtp.example.com".into()),
            None,
            None,
            None,
            Some("not-an-email".into()),
            None,
        )
        .is_err());

        // Valid StartTLS defaults to port 587
        let starttls = configured_mail(
            true,
            Some("smtp.example.com".into()),
            None,
            Some("user".into()),
            Some("pass".into()),
            Some("TechTracker <noreply@example.com>".into()),
            None,
        )
        .unwrap()
        .unwrap();
        assert_eq!(starttls.tls, SmtpTlsMode::StartTls);
        assert_eq!(starttls.port, 587);

        // Valid Implicit defaults to port 465
        let implicit = configured_mail(
            true,
            Some("smtp.example.com".into()),
            None,
            Some("user".into()),
            Some("pass".into()),
            Some("noreply@example.com".into()),
            Some("IMPLICIT".into()),
        )
        .unwrap()
        .unwrap();
        assert_eq!(implicit.tls, SmtpTlsMode::Implicit);
        assert_eq!(implicit.port, 465);
    }
}
