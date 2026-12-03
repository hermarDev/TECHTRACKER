mod audit;
mod auth;
mod config;
mod db;
pub mod duty;
mod error;
mod import;
mod lab_inventory;
mod mail;
mod middleware;
mod pdf;
mod policy;
mod routes;
mod scope;
mod state;
mod storage;
mod validation;

use axum::{
    extract::State,
    http::{HeaderValue, Request},
    middleware::Next,
    response::Response,
    Router,
};
use std::net::SocketAddr;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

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
    db::upgrade_user_schema(&pool).await?;
    db::upgrade_email_outbox_schema(&pool).await?;
    let cleanup_pool = pool.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10 * 60)).await;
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

    let app = Router::new()
        .merge(routes::router())
        .layer(axum::extract::DefaultBodyLimit::max(12 * 1024 * 1024))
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
        .with_state(state);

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
