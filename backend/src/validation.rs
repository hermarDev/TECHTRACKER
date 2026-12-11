use crate::error::{AppError, Result as AppResult};
use serde::Deserialize;
use validator::{Validate, ValidationError};

pub fn is_valid_password_length(password: &str) -> bool {
    password.chars().count() >= 8 && password.len() <= 72
}

fn validate_password_length(password: &str) -> Result<(), ValidationError> {
    if is_valid_password_length(password) {
        Ok(())
    } else {
        Err(ValidationError::new("password_length"))
    }
}

#[derive(Debug, Deserialize, Validate)]
#[serde(rename_all = "camelCase")]
pub struct RegisterInput {
    #[validate(email)]
    pub email: String,
    #[validate(custom(
        function = "validate_password_length",
        message = "Password must be at least 8 characters and no more than 72 UTF-8 bytes"
    ))]
    pub password: String,
    pub confirm_password: Option<String>,
    #[validate(length(min = 1))]
    pub full_name: String,
    #[validate(length(min = 1))]
    pub student_id_no: String,
    #[validate(length(min = 1))]
    pub program: String,
    #[validate(length(min = 1))]
    pub section: String,
}

#[derive(Debug, Deserialize, Validate)]
pub struct LoginInput {
    #[validate(email)]
    pub email: String,
    #[validate(length(min = 1))]
    pub password: String,
}

#[derive(Debug, Deserialize, Validate)]
pub struct ForgotPasswordInput {
    #[validate(email)]
    pub email: String,
}

pub(crate) fn like_pattern(value: &str) -> String {
    format!(
        "%{}%",
        value
            .replace('!', "!!")
            .replace('%', "!%")
            .replace('_', "!_")
    )
}

pub(crate) fn normalize_pagination(
    page: Option<i64>,
    page_size: Option<i64>,
) -> AppResult<(i64, i64, i64)> {
    let page = page.unwrap_or(1).max(1);
    let mut ps = page_size.unwrap_or(15);
    if ![5, 15, 25, 50].contains(&ps) {
        ps = 15;
    }
    let skip = (page - 1)
        .checked_mul(ps)
        .ok_or_else(|| AppError::BadRequest("Invalid pagination params".into()))?;
    Ok((page, ps, skip))
}

pub(crate) fn total_pages(total: i64, page_size: i64) -> i64 {
    if total <= 0 || page_size <= 0 {
        0
    } else {
        (total + page_size - 1) / page_size
    }
}

#[cfg(test)]
mod pagination_tests {
    #[test]
    fn extreme_page_returns_bad_request() {
        assert!(matches!(
            super::normalize_pagination(Some(i64::MAX), Some(50)),
            Err(super::AppError::BadRequest(_))
        ));
    }
}
