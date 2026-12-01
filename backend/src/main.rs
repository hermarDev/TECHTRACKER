mod audit;
mod auth;
mod config;
mod db;
mod error;
mod import;
mod middleware;
mod pdf;
mod routes;
mod state;
mod storage;
mod validation;

use axum::Router;
use std::net::SocketAddr;
use tower_http::cors::CorsLayer;
use tower_http::trace::TraceLayer;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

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
        .layer(TraceLayer::new_for_http())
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
