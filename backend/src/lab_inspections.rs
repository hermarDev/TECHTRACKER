use crate::error::{AppError, Result};
use crate::scope::{ActorScope, Role};
use crate::storage::{AllowedMedia, EvidenceStorage};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{PgPool, Row};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Deserialize)]
struct ItemInput {
    #[serde(rename = "unitId")]
    unit_id: String,
    condition: String,
    remarks: Option<String>,
    #[serde(rename = "photoKey")]
    photo_key: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct CreateInput {
    #[serde(rename = "roomId")]
    room_id: String,
    #[serde(rename = "summaryNote")]
    summary_note: Option<String>,
    #[serde(rename = "retryId")]
    retry_id: Option<String>,
    items: Vec<ItemInput>,
}

#[derive(Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RosterUnit {
    id: String,
    #[sqlx(rename = "unitCode")]
    unit_code: String,
    condition: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RosterChange {
    unit_id: String,
    unit_code: Option<String>,
    kind: RosterChangeKind,
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum RosterChangeKind {
    Missing,
    Extra,
    Duplicate,
}

pub(crate) enum Submission {
    Created(String),
    Replayed(String),
    RosterChanged {
        changes: Vec<RosterChange>,
        room_units: Vec<RosterUnit>,
    },
}

pub(crate) async fn submit(
    db: &PgPool,
    storage: &EvidenceStorage,
    scope: &ActorScope<'_>,
    input: CreateInput,
) -> Result<Submission> {
    if input
        .retry_id
        .as_ref()
        .is_some_and(|id| id.trim().is_empty() || id.len() > 128)
    {
        return Err(AppError::BadRequest("Invalid inspection retry ID".into()));
    }

    let allow_open = if scope.role == Role::Student {
        crate::policy::SystemPolicy::load(db)
            .await?
            .allow_open_lab_inspections
    } else {
        true
    };
    let mut tx = db.begin().await?;
    // The room lock blocks new unit foreign keys and serializes same-room retries.
    let room = sqlx::query(
        r#"SELECT "assignedAdminId","assignedStudentId","isActive"
           FROM "LabRoom" WHERE lab_room_id=$1 FOR UPDATE"#,
    )
    .bind(&input.room_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let assigned_admin: Option<String> = room.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = room.try_get("assignedStudentId")?;
    let is_active: bool = room.try_get("isActive")?;
    if !scope.can_inspect_room(
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
        is_active,
        allow_open,
    ) {
        return Err(AppError::Forbidden);
    }
    if let Some(retry_id) = &input.retry_id {
        let existing_id = sqlx::query_scalar::<_, String>(
            r#"SELECT inspection_id FROM "Inspection"
               WHERE "roomId"=$1 AND "inspectorId"=$2 AND "retryId"=$3"#,
        )
        .bind(&input.room_id)
        .bind(scope.user_id)
        .bind(retry_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(id) = existing_id {
            tx.commit().await?;
            return Ok(Submission::Replayed(id));
        }
    }

    let room_units = sqlx::query_as::<_, RosterUnit>(
        r#"SELECT computer_unit_id AS id, "unitCode", condition::text
           FROM "ComputerUnit" WHERE "roomId"=$1 ORDER BY "unitCode" FOR UPDATE"#,
    )
    .bind(&input.room_id)
    .fetch_all(&mut *tx)
    .await?;
    let mut submitted_counts = BTreeMap::new();
    for item in &input.items {
        *submitted_counts.entry(item.unit_id.as_str()).or_insert(0) += 1;
    }
    let current_codes: HashMap<_, _> = room_units
        .iter()
        .map(|unit| (unit.id.as_str(), unit.unit_code.as_str()))
        .collect();
    let mut changes = Vec::new();
    for unit in &room_units {
        if !submitted_counts.contains_key(unit.id.as_str()) {
            changes.push(RosterChange {
                unit_id: unit.id.clone(),
                unit_code: Some(unit.unit_code.clone()),
                kind: RosterChangeKind::Missing,
            });
        }
    }
    let extra_ids: Vec<_> = submitted_counts
        .keys()
        .copied()
        .filter(|id| !current_codes.contains_key(id))
        .collect();
    let extra_codes: HashMap<String, String> = if extra_ids.is_empty() {
        HashMap::new()
    } else {
        sqlx::query_as::<_, (String, String, Option<String>, Option<String>, bool)>(
            r#"SELECT u.computer_unit_id, u."unitCode", r."assignedAdminId", r."assignedStudentId", r."isActive"
               FROM "ComputerUnit" u JOIN "LabRoom" r ON r.lab_room_id=u."roomId"
               WHERE u.computer_unit_id = ANY($1)"#,
        )
        .bind(&extra_ids)
        .fetch_all(&mut *tx)
        .await?
        .into_iter()
        .filter_map(|(id, code, admin, student, active)| {
            scope
                .can_inspect_room(admin.as_deref(), student.as_deref(), active, allow_open)
                .then_some((id, code))
        })
        .collect()
    };
    for (id, count) in submitted_counts {
        let current_code = current_codes.get(id).copied();
        let code = current_code.or_else(|| extra_codes.get(id).map(String::as_str));
        if current_code.is_none() {
            changes.push(RosterChange {
                unit_id: id.to_owned(),
                unit_code: code.map(str::to_owned),
                kind: RosterChangeKind::Extra,
            });
        }
        if count > 1 {
            changes.push(RosterChange {
                unit_id: id.to_owned(),
                unit_code: code.map(str::to_owned),
                kind: RosterChangeKind::Duplicate,
            });
        }
    }
    if !changes.is_empty() {
        return Ok(Submission::RosterChanged {
            changes,
            room_units,
        });
    }

    if input.items.is_empty() {
        return Err(AppError::BadRequest(
            "At least one unit item is required".into(),
        ));
    }
    for item in &input.items {
        if !["FUNCTIONING", "NEEDS_MAINTENANCE", "NEEDS_REPAIR"].contains(&item.condition.as_str())
        {
            return Err(AppError::BadRequest("Invalid unit condition".into()));
        }
        if let Some(key) = &item.photo_key {
            if !EvidenceStorage::owns_user_upload(scope.user_id, key) {
                return Err(AppError::BadRequest("Photo key is not yours.".into()));
            }
            let evidence = match storage.read(key).await {
                Ok(evidence) => evidence,
                Err(AppError::NotFound) => {
                    return Err(AppError::BadRequest(
                        "Inspection Evidence was not found.".into(),
                    ));
                }
                Err(error) => return Err(error),
            };
            EvidenceStorage::prepare_bytes(
                evidence.bytes,
                AllowedMedia::ImageOnly,
                "Inspection Evidence must be a JPEG, PNG, or WebP image.",
            )?;
        }
    }
    // mandatory remarks check
    for it in &input.items {
        if (it.condition == "NEEDS_MAINTENANCE" || it.condition == "NEEDS_REPAIR")
            && it
                .remarks
                .as_ref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
        {
            return Err(AppError::BadRequest(
                "Defect remarks are required for units flagged NEEDS_MAINTENANCE or NEEDS_REPAIR"
                    .into(),
            ));
        }
    }
    let iid = Uuid::new_v4().to_string();
    sqlx::query(
        r#"INSERT INTO "Inspection" (inspection_id,"roomId","inspectorId",status,"summaryNote","retryId","createdAt")
           VALUES ($1,$2,$3,'SUBMITTED',$4,$5,NOW())"#,
    )
    .bind(&iid)
    .bind(&input.room_id)
    .bind(scope.user_id)
    .bind(input.summary_note.as_deref())
    .bind(input.retry_id.as_deref())
    .execute(&mut *tx)
    .await?;
    let unit_ids: Vec<_> = input
        .items
        .iter()
        .map(|item| item.unit_id.as_str())
        .collect();
    let item_ids: Vec<String> = input
        .items
        .iter()
        .map(|_| Uuid::new_v4().to_string())
        .collect();
    let conditions: Vec<String> = input
        .items
        .iter()
        .map(|item| item.condition.clone())
        .collect();
    let remarks: Vec<Option<String>> = input
        .items
        .iter()
        .map(|item| item.remarks.clone())
        .collect();
    let photo_keys: Vec<Option<String>> = input
        .items
        .iter()
        .map(|item| item.photo_key.clone())
        .collect();
    sqlx::query(
        "INSERT INTO \"InspectionItem\" (inspection_item_id,\"inspectionId\",\"unitId\",condition,remarks,\"photoKey\") \
         SELECT new_items.id,$6,new_items.unit_id,new_items.condition::\"UnitCondition\",new_items.remarks,new_items.photo_key \
         FROM UNNEST($1::text[],$2::text[],$3::text[],$4::text[],$5::text[]) \
         AS new_items(id,unit_id,condition,remarks,photo_key)",
    )
    .bind(&item_ids)
    .bind(&unit_ids)
    .bind(&conditions)
    .bind(&remarks)
    .bind(&photo_keys)
    .bind(&iid)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE \"ComputerUnit\" AS u SET condition=unit_updates.condition::\"UnitCondition\", \"lastInspectedAt\"=NOW() \
         FROM UNNEST($1::text[],$2::text[]) AS unit_updates(id,condition) \
         WHERE u.computer_unit_id=unit_updates.id AND u.\"roomId\"=$3",
    )
    .bind(&unit_ids)
    .bind(&conditions)
    .bind(&input.room_id)
    .execute(&mut *tx)
    .await?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "INSPECTION_SUBMITTED",
        "Inspection",
        &iid,
        json!({"roomId": input.room_id, "itemCount": input.items.len()}),
    )
    .await?;
    if let Some(staff_id) = assigned_admin.as_deref() {
        let flagged = input
            .items
            .iter()
            .filter(|item| item.condition != "FUNCTIONING")
            .count();
        let unit_label = if flagged == 1 { "unit" } else { "units" };
        crate::notifications::insert_notification_tx(
            &mut tx,
            staff_id,
            "INSPECTION",
            "Lab Inspection submitted",
            &format!("A Lab Inspection was submitted with {flagged} flagged {unit_label}."),
            "/inspections",
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Submission::Created(iid))
}
