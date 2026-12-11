mod audit;
mod auth;
mod config;
mod db;
pub mod duty;
mod error;
mod import;
mod lab_inspections;
mod lab_inventory;
mod mail;
mod messaging;
mod middleware;
mod notifications;
mod pdf;
mod policy;
mod routes;
mod scope;
mod state;
mod storage;
mod tasks;
mod validation;

use axum::{
    extract::State,
    http::{HeaderValue, Request},
    middleware::Next,
    response::Response,
    Router,
};
use std::collections::HashSet;
use std::io::{self, ErrorKind};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tokio::fs;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

const DEFAULT_BODY_LIMIT_BYTES: usize = 12 * 1024 * 1024;
const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const STRICT_TRANSPORT_SECURITY: &str = "max-age=31536000; includeSubDomains";

async fn security_headers(
    State(is_production): State<bool>,
    request: axum::extract::Request,
    next: Next,
) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        "content-security-policy",
        HeaderValue::from_static(CONTENT_SECURITY_POLICY),
    );
    if is_production {
        headers.insert(
            "strict-transport-security",
            HeaderValue::from_static(STRICT_TRANSPORT_SECURITY),
        );
    }
    headers.insert("x-frame-options", HeaderValue::from_static("DENY"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        "referrer-policy",
        HeaderValue::from_static("strict-origin-when-cross-origin"),
    );
    response
}

async fn stale_uploads(root: &Path, cutoff: SystemTime) -> io::Result<Vec<(String, PathBuf)>> {
    let uploads = root.join("uploads");
    match fs::symlink_metadata(&uploads).await {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Ok(Vec::new()),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    }
    let mut dirs = vec![uploads];
    let mut candidates = Vec::new();
    while let Some(dir) = dirs.pop() {
        let mut entries = fs::read_dir(dir).await?;
        while let Some(entry) = entries.next_entry().await? {
            let metadata = match entry.metadata().await {
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                result => result?,
            };
            let path = entry.path();
            if metadata.is_dir() {
                dirs.push(path);
            } else if metadata.is_file() && metadata.modified()? < cutoff {
                if let Some(key) = path.strip_prefix(root).ok().and_then(Path::to_str) {
                    candidates.push((key.replace(std::path::MAIN_SEPARATOR, "/"), path));
                }
            }
        }
    }
    Ok(candidates)
}

async fn cleanup_orphan_uploads(pool: &sqlx::PgPool, root: &Path) -> anyhow::Result<()> {
    let cutoff = SystemTime::now() - Duration::from_secs(24 * 60 * 60);
    let candidates = stale_uploads(root, cutoff).await?;
    if candidates.is_empty() {
        return Ok(());
    }
    let keys: Vec<&str> = candidates.iter().map(|(key, _)| key.as_str()).collect();
    let referenced: HashSet<String> = sqlx::query_scalar(
        r#"WITH referenced_keys AS (
               SELECT "attachmentKey" AS key FROM "Message"
               UNION ALL
               SELECT "photoKey" FROM "InspectionItem"
               UNION ALL
               SELECT CASE WHEN jsonb_typeof(attachment) = 'string'
                           THEN attachment #>> '{}' ELSE attachment ->> 'key' END
               FROM "TaskSubmission",
               LATERAL jsonb_array_elements(
                   CASE WHEN jsonb_typeof("attachmentKeys") = 'array'
                        THEN "attachmentKeys" ELSE '[]'::jsonb END
               ) AS attachments(attachment)
           )
           SELECT DISTINCT key FROM referenced_keys WHERE key = ANY($1)"#,
    )
    .bind(&keys)
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();

    for (key, path) in candidates {
        if !referenced.contains(&key) {
            if let Err(error) = fs::remove_file(&path).await {
                if error.kind() != ErrorKind::NotFound {
                    tracing::warn!(%error, path = %path.display(), "failed to remove orphan upload");
                }
            }
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    dotenvy::dotenv().ok();
    tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::new(
            std::env::var("RUST_LOG").unwrap_or_else(|_| "info".to_string()),
        ))
        .with(tracing_subscriber::fmt::layer())
        .init();

    let config = config::Config::from_env()?;
    let pool = db::create_pool(&config.database_url).await?;
    let cleanup_pool = pool.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(10 * 60)).await;
            if let Err(error) = sqlx::query(
                "DELETE FROM \"RateLimitHit\" WHERE \"attemptedAt\" < NOW() - INTERVAL '1 hour'",
            )
            .execute(&cleanup_pool)
            .await
            {
                tracing::warn!(%error, "failed to purge expired rate-limit hits");
            }
        }
    });
    let upload_pool = pool.clone();
    let storage_root = config.storage_root.clone();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(60 * 60));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            interval.tick().await;
            if let Err(error) = cleanup_orphan_uploads(&upload_pool, &storage_root).await {
                tracing::warn!(%error, "failed to clean up orphan uploads");
            }
        }
    });

    let allowed_origin = config
        .app_url
        .parse::<axum::http::HeaderValue>()
        .map_err(|e| anyhow::anyhow!("invalid APP_URL/NEXT_PUBLIC_APP_URL: {e}"))?;
    let is_production = config.is_prod();
    if let Some(ref mail_cfg) = config.mail {
        let mailer = mail::Mailer::from_config(mail_cfg)?;
        tracing::info!(
            smtp_host = %mail_cfg.host,
            smtp_port = mail_cfg.port,
            smtp_tls = mail_cfg.tls.as_str(),
            "SMTP outbox worker enabled"
        );
        mail::spawn_outbox_worker(pool.clone(), mailer);
    } else {
        tracing::info!("SMTP_HOST not set; emails will remain queued in EmailOutbox");
    }
    let state = state::AppState::new(config, pool);
    let app = build_app(state, allowed_origin, is_production);

    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
        .unwrap_or(8080);
    let addr: SocketAddr = format!("0.0.0.0:{port}").parse()?;
    tracing::info!("techtracker-backend listening on {}", addr);
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}

fn build_app(state: state::AppState, allowed_origin: HeaderValue, is_production: bool) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(allowed_origin)
        .allow_methods([
            axum::http::Method::GET,
            axum::http::Method::POST,
            axum::http::Method::PUT,
            axum::http::Method::PATCH,
            axum::http::Method::DELETE,
            axum::http::Method::OPTIONS,
        ])
        .allow_headers([
            axum::http::header::CONTENT_TYPE,
            axum::http::header::AUTHORIZATION,
            axum::http::header::COOKIE,
            axum::http::header::ACCEPT,
        ])
        .allow_credentials(true);

    Router::new()
        .merge(routes::router())
        .layer(axum::extract::DefaultBodyLimit::max(
            DEFAULT_BODY_LIMIT_BYTES,
        ))
        .layer(cors)
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request<_>| {
                tracing::info_span!(
                    "http_request",
                    method = %request.method(),
                    path = %request.uri().path()
                )
            }),
        )
        .layer(axum::middleware::from_fn_with_state(
            is_production,
            security_headers,
        ))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::{build_app, cleanup_orphan_uploads, stale_uploads, DEFAULT_BODY_LIMIT_BYTES};
    use std::time::{Duration, SystemTime};
    use axum::{
        body::Bytes,
        extract::DefaultBodyLimit,
        http::{HeaderValue, StatusCode},
        routing::post,
        Router,
    };
    use sqlx::postgres::PgPoolOptions;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    async fn send_post_and_read_status(app: Router, path: &str, content_type: &str, body_len: usize) -> u16 {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(
                listener,
                app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .await;
        });

        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let header = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: {content_type}\r\nContent-Length: {body_len}\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(header.as_bytes()).await.unwrap();

        let chunk = vec![b'a'; 64 * 1024];
        let mut remaining = body_len;
        while remaining > 0 {
            let to_write = remaining.min(chunk.len());
            if stream.write_all(&chunk[..to_write]).await.is_err() {
                break;
            }
            remaining -= to_write;
        }
        let _ = stream.flush().await;

        let mut response = Vec::new();
        let mut buf = [0u8; 1024];
        while let Ok(n) = stream.read(&mut buf).await {
            if n == 0 {
                break;
            }
            response.extend_from_slice(&buf[..n]);
            if response.windows(2).any(|w| w == b"\r\n") {
                break;
            }
        }
        server.abort();

        let status_line = String::from_utf8_lossy(&response);
        status_line
            .split_whitespace()
            .nth(1)
            .and_then(|code| code.parse::<u16>().ok())
            .expect("valid HTTP status line")
    }

    #[tokio::test]
    async fn default_body_limit_rejects_over_12mb_on_standard_routes() {
        let config = crate::config::Config {
            database_url: "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into(),
            jwt_secret: "test-secret".into(),
            app_url: "http://127.0.0.1:3219".into(),
            env: "test".into(),
            mail: None,
            storage_root: std::env::temp_dir(),
        };
        let pool = PgPoolOptions::new()
            .connect_lazy(&config.database_url)
            .unwrap();
        let state = crate::state::AppState::new(config, pool);
        let app = build_app(state, HeaderValue::from_static("http://127.0.0.1:3219"), false);

        let status = send_post_and_read_status(
            app,
            "/api/auth/login",
            "application/json",
            DEFAULT_BODY_LIMIT_BYTES + 1,
        )
        .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE.as_u16());
    }

    #[tokio::test]
    async fn route_specific_body_limit_overrides_outer_default_limit() {
        let app = Router::new()
            .route(
                "/limited",
                post(|_: Bytes| async { StatusCode::OK }),
            )
            .route(
                "/expanded",
                post(|_: Bytes| async { StatusCode::OK })
                    .layer(DefaultBodyLimit::max(27 * 1024 * 1024)),
            )
            .layer(DefaultBodyLimit::max(DEFAULT_BODY_LIMIT_BYTES));

        let fifteen_mb = 15 * 1024 * 1024;
        assert_eq!(
            send_post_and_read_status(app.clone(), "/expanded", "application/octet-stream", fifteen_mb).await,
            StatusCode::OK.as_u16()
        );
        assert_eq!(
            send_post_and_read_status(app, "/limited", "application/octet-stream", fifteen_mb).await,
            StatusCode::PAYLOAD_TOO_LARGE.as_u16()
        );
    }

    #[tokio::test]
    async fn selects_only_stale_regular_files_under_uploads() {
        let root =
            std::env::temp_dir().join(format!("techtracker-cleanup-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("uploads/user/nested")).unwrap();
        let now = SystemTime::now();
        let cutoff = now - Duration::from_secs(24 * 60 * 60);
        for (key, modified) in [
            (
                "uploads/user/nested/old.pdf",
                cutoff - Duration::from_secs(1),
            ),
            ("uploads/user/recent.pdf", now),
            ("outside.pdf", cutoff - Duration::from_secs(1)),
        ] {
            let file = std::fs::File::create(root.join(key)).unwrap();
            file.set_modified(modified).unwrap();
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&root, root.join("uploads/external")).unwrap();

        let selected = stale_uploads(&root, cutoff).await.unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(
            selected,
            vec![(
                "uploads/user/nested/old.pdf".into(),
                root.join("uploads/user/nested/old.pdf")
            )]
        );
    }

    #[tokio::test]
    async fn cleanup_preserves_referenced_uploads_and_removes_orphans() {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into()
        });
        let pool = sqlx::postgres::PgPoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .unwrap();
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "Message" ("attachmentKey" text);
               CREATE TEMP TABLE "InspectionItem" ("photoKey" text);
               CREATE TEMP TABLE "TaskSubmission" ("attachmentKeys" jsonb);
               INSERT INTO "Message" VALUES ('uploads/user/message.pdf');
               INSERT INTO "InspectionItem" VALUES ('uploads/user/inspection.jpg');
               INSERT INTO "TaskSubmission" VALUES
                   ('["uploads/user/task.pdf", {"key": "uploads/user/legacy.pdf"}]')"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        let root =
            std::env::temp_dir().join(format!("techtracker-cleanup-{}", uuid::Uuid::new_v4()));
        let user_dir = root.join("uploads/user");
        std::fs::create_dir_all(&user_dir).unwrap();
        let referenced = ["message.pdf", "inspection.jpg", "task.pdf", "legacy.pdf"];
        let age = Duration::from_secs(25 * 60 * 60);
        for name in referenced.into_iter().chain(["orphan.pdf"]) {
            std::fs::File::create(user_dir.join(name))
                .unwrap()
                .set_modified(SystemTime::now() - age)
                .unwrap();
        }
        let result = cleanup_orphan_uploads(&pool, &root).await;
        let retained = referenced.map(|name| user_dir.join(name).is_file());
        let orphan_exists = user_dir.join("orphan.pdf").exists();
        std::fs::remove_dir_all(&root).unwrap();
        result.unwrap();
        assert_eq!(retained, [true; 4]);
        assert!(!orphan_exists);
    }
}

#[cfg(test)]
mod notification_trigger_tests;
