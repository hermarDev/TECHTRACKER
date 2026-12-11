use crate::auth::{authenticate_session, SessionPayload, SESSION_COOKIE_NAME};
use crate::error::AppError;
use crate::state::AppState;
use axum::async_trait;
use axum::extract::FromRequestParts;
use axum::http::request::Parts;

#[derive(Clone, Debug)]
pub struct AuthUser(pub SessionPayload, bool);

impl AuthUser {
    #[cfg(test)]
    pub fn test_user(payload: SessionPayload) -> Self {
        Self(payload, false)
    }

    pub fn must_change_password(&self) -> bool {
        self.1
    }

    pub fn scope(&self) -> Result<crate::scope::ActorScope<'_>, AppError> {
        crate::scope::ActorScope::from_session(&self.0)
    }
}

fn can_access_with_password_change_required(method: &axum::http::Method, path: &str) -> bool {
    use axum::http::Method;
    matches!(
        (method, path),
        (
            &Method::GET | &Method::HEAD,
            "/api/auth/me" | "/api/profile"
        ) | (&Method::PATCH, "/api/profile")
            | (&Method::POST, "/api/auth/logout")
    )
}

#[async_trait]
impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;
    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        // cookie first
        let mut token: Option<String> = None;
        let cookie_prefix = format!("{SESSION_COOKIE_NAME}=");
        if let Some(cookie) = parts.headers.get(axum::http::header::COOKIE) {
            if let Ok(s) = cookie.to_str() {
                for part in s.split(';') {
                    let part = part.trim();
                    if let Some(rest) = part.strip_prefix(&cookie_prefix) {
                        token = Some(rest.to_string());
                    }
                }
            }
        }
        if token.is_none() {
            if let Some(auth) = parts.headers.get(axum::http::header::AUTHORIZATION) {
                if let Ok(s) = auth.to_str() {
                    if let Some(rest) = s.strip_prefix("Bearer ") {
                        token = Some(rest.to_string());
                    }
                }
            }
        }
        let token = token.ok_or(AppError::Unauthorized)?;
        let (payload, must_change_password) =
            authenticate_session(&state.db, &state.config, &token).await?;
        if must_change_password
            && !can_access_with_password_change_required(&parts.method, parts.uri.path())
        {
            return Err(AppError::Forbidden);
        }
        Ok(AuthUser(payload, must_change_password))
    }
}

#[cfg(test)]
mod tests {
    use super::can_access_with_password_change_required;
    use axum::http::Method;

    #[test]
    fn temporary_password_session_can_only_read_session_or_change_password_and_sign_out() {
        for (method, path) in [
            (Method::GET, "/api/auth/me"),
            (Method::GET, "/api/profile"),
            (Method::PATCH, "/api/profile"),
            (Method::POST, "/api/auth/logout"),
        ] {
            assert!(can_access_with_password_change_required(&method, path));
        }
        for (method, path) in [
            (Method::PUT, "/api/profile"),
            (Method::GET, "/api/admin/students"),
            (Method::GET, "/api/tasks"),
        ] {
            assert!(!can_access_with_password_change_required(&method, path));
        }
    }
}
