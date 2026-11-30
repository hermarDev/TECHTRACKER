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
