use std::env;

const DEV_JWT_SECRET: &str = "techtracker-local-dev-secret-change-me";
const DEV_DATABASE_URL: &str = "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker";
const DEFAULT_APP_URL: &str = "http://127.0.0.1:3219";

#[derive(Clone)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub app_url: String,
    pub env: String,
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

        Ok(Self {
            database_url,
            jwt_secret,
            app_url,
            env,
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

#[cfg(test)]
mod tests {
    use super::{
        configured_jwt_secret, validate_production, validate_production_app_url, DEFAULT_APP_URL,
        DEV_JWT_SECRET,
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
}
