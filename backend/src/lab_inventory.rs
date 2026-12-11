use crate::audit::write_audit_log_tx;
use crate::error::{AppError, Result};
use crate::scope::ActorScope;
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::{PgPool, Postgres, Row, Transaction};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkUnitInput {
    pub unit_code: String,
    pub specs: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct NormalizedBulkUnit {
    pub unit_code: String,
    pub specs: String,
}

#[derive(Debug)]
pub struct NumberingPlan {
    pub suggested_prefix: String,
    pub start_number: u64,
    pub pad_width: usize,
    pub unit_codes: Vec<String>,
    pub conflicts: Vec<String>,
}

#[derive(Default)]
struct PrefixGroup {
    count: usize,
    highest_number: u64,
    pad_width: usize,
    variants: BTreeMap<String, usize>,
}

#[derive(Debug)]
pub struct NextIdsPlan {
    pub room_id: String,
    pub capacity: i64,
    pub registered_count: i64,
    pub remaining_capacity: i64,
    pub suggested_prefix: String,
    pub start_number: u64,
    pub pad_width: usize,
    pub unit_codes: Vec<String>,
    pub conflicts: Vec<String>,
    pub capacity_exceeded: bool,
}

#[derive(Debug)]
pub enum BulkCreateOutcome {
    Created {
        created_count: usize,
        units: Vec<serde_json::Value>,
        capacity: i64,
        registered_count: i64,
    },
    DuplicateUnitCodes {
        duplicates: Vec<String>,
    },
    CapacityExceeded {
        remaining_capacity: i64,
        requested: usize,
    },
}

pub fn unit_json(row: &sqlx::postgres::PgRow) -> Result<serde_json::Value> {
    Ok(json!({
        "id": row.try_get::<String, _>("id")?,
        "roomId": row.try_get::<String, _>("roomId")?,
        "unitCode": row.try_get::<String, _>("unitCode")?,
        "specs": row.try_get::<String, _>("specs")?,
        "condition": row.try_get::<String, _>("condition")?,
        "lastInspectedAt": row
            .try_get::<Option<chrono::DateTime<Utc>>, _>("lastInspectedAt")?
            .map(|d| d.to_rfc3339())
    }))
}

pub fn room_json(
    row: &sqlx::postgres::PgRow,
    units: Vec<serde_json::Value>,
) -> Result<serde_json::Value> {
    Ok(json!({
        "id": row.try_get::<String, _>("id")?,
        "name": row.try_get::<String, _>("name")?,
        "building": row.try_get::<String, _>("building")?,
        "capacity": row.try_get::<i32, _>("capacity")?,
        "isActive": row.try_get::<bool, _>("isActive")?,
        "assignedAdminId": row.try_get::<Option<String>, _>("assignedAdminId")?,
        "assignedStudentId": row.try_get::<Option<String>, _>("assignedStudentId")?,
        "createdAt": row
            .try_get::<chrono::DateTime<Utc>, _>("createdAt")?
            .to_rfc3339(),
        "units": units
    }))
}

pub async fn load_room(pool: &PgPool, room_id: &str) -> Result<serde_json::Value> {
    let row = sqlx::query(
        "SELECT lab_room_id AS id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE lab_room_id=$1",
    )
    .bind(room_id)
    .fetch_optional(pool)
    .await?
    .ok_or(AppError::NotFound)?;
    let units = sqlx::query(
        "SELECT computer_unit_id AS id,\"roomId\",\"unitCode\",specs,condition::text,\"lastInspectedAt\"::timestamptz FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\" ASC",
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;
    let mapped_units = units
        .iter()
        .map(unit_json)
        .collect::<Result<Vec<_>>>()?;
    room_json(&row, mapped_units)
}

pub fn remaining_capacity(capacity: i64, registered_count: i64) -> i64 {
    capacity.saturating_sub(registered_count).max(0)
}

pub fn capacity_exceeded(capacity: i64, registered_count: i64, requested: usize) -> bool {
    usize::try_from(remaining_capacity(capacity, registered_count))
        .map_or(true, |remaining| requested > remaining)
}

pub fn validate_bulk_units(units: &[BulkUnitInput]) -> Result<Vec<NormalizedBulkUnit>> {
    if !(1..=500).contains(&units.len()) {
        return Err(AppError::BadRequest(
            "Units must contain between 1 and 500 items".into(),
        ));
    }

    units
        .iter()
        .map(|unit| {
            let unit_code = unit.unit_code.trim();
            if unit_code.is_empty() || unit_code.chars().count() > 40 {
                return Err(AppError::BadRequest("Invalid unit code".into()));
            }

            let specs = unit.specs.as_deref().unwrap_or_default().trim();
            if specs.chars().count() > 200 {
                return Err(AppError::BadRequest("Invalid unit specs".into()));
            }

            Ok(NormalizedBulkUnit {
                unit_code: unit_code.to_owned(),
                specs: if specs.is_empty() {
                    "Desktop Workstation".into()
                } else {
                    specs.to_owned()
                },
            })
        })
        .collect()
}

pub fn duplicate_unit_codes(
    units: &[NormalizedBulkUnit],
    existing_codes: &[String],
) -> Vec<String> {
    let existing: HashSet<String> = existing_codes
        .iter()
        .map(|code| code.to_lowercase())
        .collect();
    let mut seen = HashSet::new();
    let mut reported = HashSet::new();
    let mut duplicates = Vec::new();

    for unit in units {
        let key = unit.unit_code.to_lowercase();
        if (existing.contains(&key) || !seen.insert(key.clone())) && reported.insert(key) {
            duplicates.push(unit.unit_code.clone());
        }
    }
    duplicates
}

pub fn next_unit_code_plan(
    existing_codes: &[String],
    requested_prefix: Option<&str>,
    quantity: usize,
) -> Result<NumberingPlan> {
    let (suggested_prefix, pad_width, highest_number) =
        if let Some(requested_prefix) = requested_prefix {
            let prefix = requested_prefix.trim().to_owned();
            let matching: Vec<(u64, usize)> = existing_codes
                .iter()
                .filter_map(|code| parse_allocated_unit_code(code))
                .filter(|(existing_prefix, _, _)| existing_prefix.eq_ignore_ascii_case(&prefix))
                .map(|(_, number, width)| (number, width))
                .collect();
            let highest_number = matching
                .iter()
                .map(|(number, _)| *number)
                .max()
                .unwrap_or(0);
            let pad_width = matching.iter().map(|(_, width)| *width).max().unwrap_or(2);
            (prefix, pad_width, highest_number)
        } else {
            let mut groups: BTreeMap<String, PrefixGroup> = BTreeMap::new();
            for code in existing_codes {
                let Some((prefix, number, width)) = parse_allocated_unit_code(code) else {
                    continue;
                };
                let key = prefix.to_lowercase();
                let group = groups.entry(key).or_default();
                group.count += 1;
                group.highest_number = group.highest_number.max(number);
                group.pad_width = group.pad_width.max(width);
                *group.variants.entry(prefix.to_owned()).or_default() += 1;
            }

            let selected = groups
                .iter()
                .max_by(|(left_key, left), (right_key, right)| {
                    left.count
                        .cmp(&right.count)
                        .then_with(|| left.highest_number.cmp(&right.highest_number))
                        .then_with(|| right_key.cmp(left_key))
                });
            if let Some((_, group)) = selected {
                let prefix = group
                    .variants
                    .iter()
                    .max_by(|(left, left_count), (right, right_count)| {
                        left_count.cmp(right_count).then_with(|| right.cmp(left))
                    })
                    .map(|(prefix, _)| prefix.clone())
                    .unwrap_or_else(|| "PC-".into());
                (prefix, group.pad_width, group.highest_number)
            } else {
                ("PC-".into(), 2, 0)
            }
        };

    let start_number = highest_number
        .checked_add(1)
        .ok_or_else(|| AppError::BadRequest("Unit code number is out of range".into()))?;
    let existing: HashSet<String> = existing_codes
        .iter()
        .map(|code| code.to_lowercase())
        .collect();
    let mut unit_codes = Vec::with_capacity(quantity);
    let mut conflicts = Vec::new();
    for offset in 0..quantity {
        let offset = u64::try_from(offset)
            .map_err(|_| AppError::BadRequest("Quantity is out of range".into()))?;
        let number = start_number
            .checked_add(offset)
            .ok_or_else(|| AppError::BadRequest("Unit code number is out of range".into()))?;
        let padded_number = format!("{number:0width$}", width = pad_width);
        let unit_code = format!("{suggested_prefix}{padded_number}");
        if unit_code.chars().count() > 40 {
            return Err(AppError::BadRequest(
                "Generated unit code exceeds 40 characters".into(),
            ));
        }
        if existing.contains(&unit_code.to_lowercase()) {
            conflicts.push(unit_code.clone());
        }
        unit_codes.push(unit_code);
    }

    Ok(NumberingPlan {
        suggested_prefix,
        start_number,
        pad_width,
        unit_codes,
        conflicts,
    })
}

fn parse_allocated_unit_code(code: &str) -> Option<(&str, u64, usize)> {
    let suffix_start = code
        .char_indices()
        .rev()
        .find(|(_, character)| !character.is_ascii_digit())
        .map_or(0, |(index, character)| index + character.len_utf8());
    if suffix_start == code.len() {
        return None;
    }

    let suffix = &code[suffix_start..];
    let number = suffix.parse().unwrap_or(u64::MAX);
    Some((&code[..suffix_start], number, suffix.chars().count()))
}

pub async fn plan_next_unit_ids(
    pool: &PgPool,
    scope: &ActorScope<'_>,
    room_id: &str,
    requested_prefix: Option<&str>,
    quantity: usize,
) -> Result<NextIdsPlan> {
    scope.require_superadmin()?;
    if !(1..=500).contains(&quantity) {
        return Err(AppError::BadRequest(
            "Quantity must be between 1 and 500".into(),
        ));
    }

    let room = sqlx::query("SELECT capacity FROM \"LabRoom\" WHERE lab_room_id=$1")
        .bind(room_id)
        .fetch_optional(pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let capacity = i64::from(room.try_get::<i32, _>("capacity")?);
    let rows = sqlx::query(
        "SELECT \"unitCode\" FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\"",
    )
    .bind(room_id)
    .fetch_all(pool)
    .await?;
    let existing_codes: Vec<String> = rows
        .iter()
        .map(|row| row.try_get("unitCode"))
        .collect::<std::result::Result<_, _>>()?;
    let registered_count = existing_codes.len() as i64;
    let plan = next_unit_code_plan(&existing_codes, requested_prefix, quantity)?;
    let remaining = remaining_capacity(capacity, registered_count);

    Ok(NextIdsPlan {
        room_id: room_id.to_owned(),
        capacity,
        registered_count,
        remaining_capacity: remaining,
        suggested_prefix: plan.suggested_prefix,
        start_number: plan.start_number,
        pad_width: plan.pad_width,
        unit_codes: plan.unit_codes,
        conflicts: plan.conflicts,
        capacity_exceeded: capacity_exceeded(capacity, registered_count, quantity),
    })
}

pub async fn bulk_create_units(
    pool: &PgPool,
    scope: &ActorScope<'_>,
    room_id: &str,
    raw_units: &[BulkUnitInput],
) -> Result<BulkCreateOutcome> {
    scope.require_superadmin()?;
    let units = validate_bulk_units(raw_units)?;

    let mut tx = pool.begin().await?;
    let room = sqlx::query(
        "SELECT lab_room_id AS id, capacity FROM \"LabRoom\" WHERE lab_room_id=$1 FOR UPDATE",
    )
    .bind(room_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let locked_room_id: String = room.try_get("id")?;
    let capacity = i64::from(room.try_get::<i32, _>("capacity")?);

    let existing_rows = sqlx::query(
        "SELECT \"unitCode\" FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\"",
    )
    .bind(&locked_room_id)
    .fetch_all(&mut *tx)
    .await?;
    let existing_codes: Vec<String> = existing_rows
        .iter()
        .map(|row| row.try_get("unitCode"))
        .collect::<std::result::Result<_, _>>()?;
    let duplicates = duplicate_unit_codes(&units, &existing_codes);
    if !duplicates.is_empty() {
        return Ok(BulkCreateOutcome::DuplicateUnitCodes { duplicates });
    }

    let registered_count = existing_codes.len() as i64;
    let remaining = remaining_capacity(capacity, registered_count);
    if capacity_exceeded(capacity, registered_count, units.len()) {
        return Ok(BulkCreateOutcome::CapacityExceeded {
            remaining_capacity: remaining,
            requested: units.len(),
        });
    }

    let unit_ids: Vec<String> = (0..units.len())
        .map(|_| Uuid::new_v4().to_string())
        .collect();
    let unit_codes: Vec<String> = units.iter().map(|unit| unit.unit_code.clone()).collect();
    let specs: Vec<String> = units.iter().map(|unit| unit.specs.clone()).collect();
    let inserted = sqlx::query(
        "INSERT INTO \"ComputerUnit\" (computer_unit_id,\"roomId\",\"unitCode\",specs,condition) \
         SELECT unit_id,$1,unit_code,unit_specs,'FUNCTIONING'::\"UnitCondition\" \
         FROM UNNEST($2::text[],$3::text[],$4::text[]) \
         AS unit_values(unit_id,unit_code,unit_specs)",
    )
    .bind(&locked_room_id)
    .bind(&unit_ids)
    .bind(&unit_codes)
    .bind(&specs)
    .execute(&mut *tx)
    .await?;
    let created_count = inserted.rows_affected() as usize;
    write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "UNITS_BULK_CREATED",
        "LabRoom",
        &locked_room_id,
        json!({"createdCount": created_count, "unitCodes": unit_codes}),
    )
    .await?;
    tx.commit().await?;

    let created_units: Vec<serde_json::Value> = units
        .iter()
        .zip(unit_ids.iter())
        .map(|(unit, id)| {
            json!({
                "id": id,
                "roomId": locked_room_id,
                "unitCode": unit.unit_code,
                "specs": unit.specs,
                "condition": "FUNCTIONING",
                "lastInspectedAt": null,
            })
        })
        .collect();
    Ok(BulkCreateOutcome::Created {
        created_count,
        units: created_units,
        capacity,
        registered_count: registered_count.saturating_add(created_count as i64),
    })
}

pub async fn create_room(
    pool: &PgPool,
    scope: &ActorScope<'_>,
    body: &serde_json::Value,
) -> Result<serde_json::Value> {
    scope.require_superadmin()?;
    let name = body
        .get("name")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .trim();
    let building = body
        .get("building")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .trim();
    let capacity = body
        .get("capacity")
        .and_then(serde_json::Value::as_i64)
        .unwrap_or(40);
    if name.chars().count() < 2
        || name.chars().count() > 120
        || building.is_empty()
        || building.chars().count() > 120
        || !(1..=500).contains(&capacity)
    {
        return Err(AppError::BadRequest("Invalid room.".into()));
    }
    let admin_id = body
        .get("assignedAdminId")
        .and_then(serde_json::Value::as_str);
    let student_id = body
        .get("assignedStudentId")
        .and_then(serde_json::Value::as_str);
    let units = body
        .get("units")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    if body.get("units").is_some_and(|value| !value.is_array()) {
        return Err(AppError::BadRequest("Invalid units".into()));
    }
    if capacity_exceeded(capacity, 0, units.len()) {
        return Err(AppError::Conflict("Room capacity exceeded".into()));
    }
    validate_units(&units)?;
    let existing = sqlx::query("SELECT lab_room_id AS id FROM \"LabRoom\" WHERE name=$1")
        .bind(name)
        .fetch_optional(pool)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(
            "A lab room with this name already exists".into(),
        ));
    }
    let id = Uuid::new_v4().to_string();
    let mut tx = pool.begin().await?;
    validate_room_assignees(&mut tx, admin_id, student_id).await?;
    sqlx::query("INSERT INTO \"LabRoom\" (lab_room_id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\") VALUES ($1,$2,$3,$4,true,$5,$6,NOW())")
        .bind(&id)
        .bind(name)
        .bind(building)
        .bind(capacity as i32)
        .bind(admin_id)
        .bind(student_id)
        .execute(&mut *tx)
        .await?;
    for unit in &units {
        insert_unit(&mut tx, &id, unit).await?;
    }
    write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        "LABROOM_CREATED",
        "LabRoom",
        &id,
        json!({"name": name, "building": building, "unitCount": units.len()}),
    )
    .await?;
    tx.commit().await?;
    load_room(pool, &id).await
}

pub async fn patch_room_or_unit(
    pool: &PgPool,
    scope: &ActorScope<'_>,
    body: &serde_json::Value,
) -> Result<serde_json::Value> {
    scope.require_superadmin()?;
    let room_id = body
        .get("roomId")
        .or_else(|| body.get("id"))
        .and_then(serde_json::Value::as_str);
    let unit_id = body.get("unitId").and_then(serde_json::Value::as_str);
    let new_units = body.get("newUnits").and_then(serde_json::Value::as_array);
    if body.get("newUnits").is_some_and(|value| !value.is_array()) {
        return Err(AppError::BadRequest("Invalid units".into()));
    }
    if room_id.is_none() && unit_id.is_none() && new_units.is_none() {
        return Err(AppError::BadRequest(
            "Provide roomId, unitId, or newUnits to add units".into(),
        ));
    }
    if let Some(unit_id) = unit_id {
        if room_id.is_some() || new_units.is_some() {
            return Err(AppError::BadRequest(
                "Provide either unitId or roomId, not both".into(),
            ));
        }
        let unit =
            sqlx::query("SELECT computer_unit_id AS id,\"roomId\",\"unitCode\" FROM \"ComputerUnit\" WHERE computer_unit_id=$1")
                .bind(unit_id)
                .fetch_optional(pool)
                .await?
                .ok_or(AppError::NotFound)?;
        let room_ref: String = unit.try_get("roomId")?;
        let mut tx = pool.begin().await?;
        if let Some(code) = body.get("unitCode").and_then(serde_json::Value::as_str) {
            let code = code.trim();
            if code.is_empty() || code.chars().count() > 40 {
                return Err(AppError::BadRequest("Invalid unit code".into()));
            }
            let taken = sqlx::query(
                "SELECT computer_unit_id AS id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND LOWER(\"unitCode\")=LOWER($2) AND computer_unit_id<>$3",
            )
            .bind(&room_ref)
            .bind(code)
            .bind(unit_id)
            .fetch_optional(&mut *tx)
            .await?;
            if taken.is_some() {
                return Err(AppError::Conflict(
                    "Another unit in this room already uses that unit code".into(),
                ));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET \"unitCode\"=$1 WHERE computer_unit_id=$2")
                .bind(code)
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(specs) = body.get("specs").and_then(serde_json::Value::as_str) {
            if specs.chars().count() > 200 {
                return Err(AppError::BadRequest("Invalid specs".into()));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET specs=$1 WHERE computer_unit_id=$2")
                .bind(specs.trim())
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(condition) = body.get("condition").and_then(serde_json::Value::as_str) {
            if !["FUNCTIONING", "NEEDS_MAINTENANCE", "NEEDS_REPAIR"].contains(&condition) {
                return Err(AppError::BadRequest("Invalid condition".into()));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET condition=$1::\"UnitCondition\" WHERE computer_unit_id=$2")
                .bind(condition)
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        write_audit_log_tx(
            &mut tx,
            Some(scope.user_id),
            "UNIT_UPDATED",
            "ComputerUnit",
            unit_id,
            json!({"roomId": room_ref, "changes": body}),
        )
        .await?;
        tx.commit().await?;
        let updated = sqlx::query("SELECT computer_unit_id AS id,\"roomId\",\"unitCode\",specs,condition::text,\"lastInspectedAt\"::timestamptz FROM \"ComputerUnit\" WHERE computer_unit_id=$1")
            .bind(unit_id)
            .fetch_one(pool)
            .await?;
        return Ok(json!({"unit": unit_json(&updated)?}));
    }

    let room_id = room_id
        .ok_or_else(|| AppError::BadRequest("roomId is required for room-level changes".into()))?;
    let admin_id = body.get("assignedAdminId");
    let student_id = body.get("assignedStudentId");
    for (field, value) in [
        ("assignedAdminId", admin_id),
        ("assignedStudentId", student_id),
    ] {
        if value.is_some_and(|value| !value.is_null() && !value.is_string()) {
            return Err(AppError::BadRequest(format!("Invalid {field}")));
        }
    }
    if let Some(units) = new_units {
        validate_units(units)?;
    }
    let capacity = body.get("capacity").and_then(serde_json::Value::as_i64);
    if capacity.is_some_and(|capacity| !(1..=500).contains(&capacity)) {
        return Err(AppError::BadRequest("Invalid capacity".into()));
    }
    let mut tx = pool.begin().await?;
    let current = sqlx::query(
        r#"SELECT name, capacity, "assignedAdminId" FROM "LabRoom" WHERE lab_room_id=$1 FOR UPDATE"#,
    )
    .bind(room_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let active = body.get("isActive").and_then(serde_json::Value::as_bool);
    let existing_admin: Option<String> = current.try_get("assignedAdminId")?;
    let admin_to_validate = match admin_id {
        Some(value) => value.as_str(),
        None if active == Some(true) => existing_admin.as_deref(),
        None => None,
    };
    validate_room_assignees(
        &mut tx,
        admin_to_validate,
        student_id.and_then(serde_json::Value::as_str),
    )
    .await?;
    let requested = new_units.map_or(0, Vec::len);
    if requested > 0 || capacity.is_some() {
        let current_capacity = i64::from(current.try_get::<i32, _>("capacity")?);
        let effective_capacity = capacity.unwrap_or(current_capacity);
        let registered_count =
            sqlx::query_scalar("SELECT COUNT(*) FROM \"ComputerUnit\" WHERE \"roomId\"=$1")
                .bind(room_id)
                .fetch_one(&mut *tx)
                .await?;
        if capacity_exceeded(effective_capacity, registered_count, requested)
            || (effective_capacity < current_capacity && registered_count > effective_capacity)
        {
            return Err(AppError::Conflict("Room capacity exceeded".into()));
        }
    }
    if let Some(name) = body.get("name").and_then(serde_json::Value::as_str) {
        let name = name.trim();
        if name.chars().count() < 2 || name.chars().count() > 120 {
            return Err(AppError::BadRequest("Invalid room name".into()));
        }
        let taken = sqlx::query(
            "SELECT lab_room_id AS id FROM \"LabRoom\" WHERE name=$1 AND lab_room_id<>$2",
        )
        .bind(name)
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?;
        if taken.is_some() {
            return Err(AppError::Conflict(
                "A lab room with this name already exists".into(),
            ));
        }
        sqlx::query("UPDATE \"LabRoom\" SET name=$1 WHERE lab_room_id=$2")
            .bind(name)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(building) = body.get("building").and_then(serde_json::Value::as_str) {
        let building = building.trim();
        if building.is_empty() || building.chars().count() > 120 {
            return Err(AppError::BadRequest("Invalid building".into()));
        }
        sqlx::query("UPDATE \"LabRoom\" SET building=$1 WHERE lab_room_id=$2")
            .bind(building)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(capacity) = capacity {
        sqlx::query("UPDATE \"LabRoom\" SET capacity=$1 WHERE lab_room_id=$2")
            .bind(capacity as i32)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(active) = active {
        sqlx::query("UPDATE \"LabRoom\" SET \"isActive\"=$1 WHERE lab_room_id=$2")
            .bind(active)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(value) = admin_id {
        let id = value.as_str();
        sqlx::query("UPDATE \"LabRoom\" SET \"assignedAdminId\"=$1 WHERE lab_room_id=$2")
            .bind(id)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(value) = student_id {
        let id = value.as_str();
        sqlx::query("UPDATE \"LabRoom\" SET \"assignedStudentId\"=$1 WHERE lab_room_id=$2")
            .bind(id)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(units) = new_units {
        for unit in units {
            let code = unit
                .get("unitCode")
                .and_then(serde_json::Value::as_str)
                .unwrap_or_default()
                .trim();
            let taken = sqlx::query(
                "SELECT computer_unit_id AS id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND LOWER(\"unitCode\")=LOWER($2)",
            )
            .bind(room_id)
            .bind(code)
            .fetch_optional(&mut *tx)
            .await?;
            if taken.is_some() {
                return Err(AppError::Conflict(format!(
                    "Unit code {code} already exists in this room"
                )));
            }
            insert_unit(&mut tx, room_id, unit).await?;
        }
    }
    let action = if new_units.is_some_and(|units| !units.is_empty()) {
        "UNITS_ADDED"
    } else {
        "LABROOM_UPDATED"
    };
    write_audit_log_tx(
        &mut tx,
        Some(scope.user_id),
        action,
        "LabRoom",
        room_id,
        json!({"room": current.try_get::<String, _>("name").unwrap_or_default(), "changes": body}),
    )
    .await?;
    tx.commit().await?;
    Ok(json!({"room": load_room(pool, room_id).await?}))
}

async fn validate_room_assignees(
    tx: &mut Transaction<'_, Postgres>,
    admin_id: Option<&str>,
    student_id: Option<&str>,
) -> Result<()> {
    if let Some(id) = admin_id {
        let role: Option<String> = sqlx::query_scalar(
            "SELECT role::text FROM \"User\" WHERE user_id=$1 AND status='ACTIVE' FOR SHARE",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
        if !matches!(role.as_deref(), Some("ADMIN" | "SUPERADMIN")) {
            return Err(AppError::NotFound);
        }
    }
    if let Some(id) = student_id {
        let role: Option<String> = sqlx::query_scalar(
            "SELECT role::text FROM \"User\" WHERE user_id=$1 AND status='ACTIVE' FOR SHARE",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
        if role.as_deref() != Some("STUDENT") {
            return Err(AppError::NotFound);
        }
    }
    Ok(())
}

fn validate_units(units: &[serde_json::Value]) -> Result<()> {
    let mut codes = HashSet::new();
    for unit in units {
        let code = unit
            .get("unitCode")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        if code.is_empty() || code.chars().count() > 40 || !codes.insert(code.to_lowercase()) {
            return Err(AppError::BadRequest(
                "Invalid or duplicate unit code".into(),
            ));
        }
        if unit
            .get("specs")
            .and_then(serde_json::Value::as_str)
            .is_some_and(|specs| specs.chars().count() > 200)
        {
            return Err(AppError::BadRequest("Invalid unit specs".into()));
        }
    }
    Ok(())
}

async fn insert_unit(
    tx: &mut Transaction<'_, Postgres>,
    room_id: &str,
    unit: &serde_json::Value,
) -> Result<()> {
    let code = unit
        .get("unitCode")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .trim();
    let specs = unit
        .get("specs")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("Desktop Workstation");
    sqlx::query("INSERT INTO \"ComputerUnit\" (computer_unit_id,\"roomId\",\"unitCode\",specs,condition) VALUES ($1,$2,$3,$4,'FUNCTIONING')")
        .bind(Uuid::new_v4().to_string())
        .bind(room_id)
        .bind(code)
        .bind(specs)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::SessionPayload;
    use sqlx::postgres::PgPoolOptions;

    async fn test_pool() -> PgPool {
        let _ = dotenvy::from_filename("../.env");
        let _ = dotenvy::dotenv();
        let db_url = std::env::var("DATABASE_URL").unwrap_or_else(|_| {
            "postgresql://techtracker:techtracker@127.0.0.1:5444/techtracker".into()
        });
        PgPoolOptions::new()
            .max_connections(1)
            .connect(&db_url)
            .await
            .expect("local Postgres must be reachable for lab_inventory tests")
    }

    fn session(sub: &str, role: &str) -> SessionPayload {
        SessionPayload {
            sub: sub.into(),
            email: format!("{sub}@test.local"),
            full_name: sub.into(),
            role: role.into(),
            batch_id: None,
            token_version: 0,
        }
    }

    async fn cleanup_room(pool: &PgPool, room_id: &str, actor_id: &str) {
        let _ = sqlx::query("DELETE FROM \"AuditLog\" WHERE \"entityId\"=$1")
            .bind(room_id)
            .execute(pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"ComputerUnit\" WHERE \"roomId\"=$1")
            .bind(room_id)
            .execute(pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"LabRoom\" WHERE lab_room_id=$1")
            .bind(room_id)
            .execute(pool)
            .await;
        let _ = sqlx::query("DELETE FROM \"User\" WHERE user_id=$1")
            .bind(actor_id)
            .execute(pool)
            .await;
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn non_superadmin_is_rejected_by_lab_inventory_operations() {
        let pool = test_pool().await;
        let admin_sess = session("adm-inv-1", "ADMIN");
        let admin_scope = ActorScope::from_session(&admin_sess).unwrap();

        let create_err = create_room(
            &pool,
            &admin_scope,
            &json!({"name": "Lab A", "building": "Main", "capacity": 10}),
        )
        .await
        .unwrap_err();
        assert!(matches!(create_err, AppError::Forbidden));

        let plan_err = plan_next_unit_ids(&pool, &admin_scope, "missing-room", None, 1)
            .await
            .unwrap_err();
        assert!(matches!(plan_err, AppError::Forbidden));

        let bulk_err = bulk_create_units(
            &pool,
            &admin_scope,
            "missing-room",
            &[BulkUnitInput {
                unit_code: "PC-01".into(),
                specs: None,
            }],
        )
        .await
        .unwrap_err();
        assert!(matches!(bulk_err, AppError::Forbidden));
    }

    #[tokio::test]
    #[ignore = "requires local Postgres"]
    async fn pgpool_room_creation_capacity_unit_planning_and_bulk_create() {
        let pool = test_pool().await;
        let tag = Uuid::new_v4().to_string();
        let actor_id = format!("sa-inv-{tag}");
        sqlx::query(
            "INSERT INTO \"User\" (user_id, email, \"passwordHash\", \"fullName\", role, status, \"mustChangePassword\", \"tokenVersion\", \"createdAt\", \"updatedAt\") VALUES ($1, $2, 'hash', 'Test SuperAdmin', 'SUPERADMIN', 'ACTIVE', false, 0, NOW(), NOW())",
        )
        .bind(&actor_id)
        .bind(format!("{actor_id}@test.local"))
        .execute(&pool)
        .await
        .unwrap();

        let sa_sess = session(&actor_id, "SUPERADMIN");
        let sa_scope = ActorScope::from_session(&sa_sess).unwrap();
        let room_name = format!("Inv Lab {tag}");

        // Capacity enforcement on room creation
        let over_cap_err = create_room(
            &pool,
            &sa_scope,
            &json!({
                "name": room_name,
                "building": "Annex",
                "capacity": 1,
                "units": [
                    {"unitCode": "PC-01"},
                    {"unitCode": "PC-02"}
                ]
            }),
        )
        .await
        .unwrap_err();
        assert!(matches!(over_cap_err, AppError::Conflict(_)));

        // Room creation rejects unit codes that differ only by case
        let case_duplicate_err = create_room(
            &pool,
            &sa_scope,
            &json!({
                "name": format!("{room_name} case duplicate"),
                "building": "Annex",
                "capacity": 3,
                "units": [
                    {"unitCode": "PC-1"},
                    {"unitCode": "pc-1"}
                ]
            }),
        )
        .await
        .unwrap_err();
        assert!(matches!(case_duplicate_err, AppError::BadRequest(_)));

        // Create room with capacity 3 and 1 initial unit
        let created = create_room(
            &pool,
            &sa_scope,
            &json!({
                "name": room_name,
                "building": "Annex",
                "capacity": 3,
                "units": [{"unitCode": "PC-01", "specs": "Core i5"}]
            }),
        )
        .await
        .unwrap();
        let room_id = created["id"].as_str().unwrap().to_owned();

        // Adding units rejects an existing room code case-insensitively
        let case_duplicate_unit = patch_room_or_unit(
            &pool,
            &sa_scope,
            &json!({"roomId": room_id, "newUnits": [{"unitCode": "pc-01"}]}),
        )
        .await
        .unwrap_err();
        assert!(matches!(case_duplicate_unit, AppError::Conflict(_)));

        // Duplicate room name is rejected
        let dup_room_err = create_room(
            &pool,
            &sa_scope,
            &json!({"name": room_name, "building": "Annex", "capacity": 5}),
        )
        .await
        .unwrap_err();
        assert!(matches!(dup_room_err, AppError::Conflict(_)));

        // Plan next 2 unit IDs -> PC-02, PC-03, capacity not exceeded
        let plan = plan_next_unit_ids(&pool, &sa_scope, &room_id, None, 2)
            .await
            .unwrap();
        assert_eq!(plan.capacity, 3);
        assert_eq!(plan.registered_count, 1);
        assert_eq!(plan.remaining_capacity, 2);
        assert_eq!(plan.unit_codes, ["PC-02", "PC-03"]);
        assert!(!plan.capacity_exceeded);

        // Plan next 3 unit IDs -> capacity_exceeded = true
        let over_plan = plan_next_unit_ids(&pool, &sa_scope, &room_id, None, 3)
            .await
            .unwrap();
        assert!(over_plan.capacity_exceeded);

        // Bulk create rejects duplicate existing unit code (case-insensitive)
        let dup_outcome = bulk_create_units(
            &pool,
            &sa_scope,
            &room_id,
            &[BulkUnitInput {
                unit_code: "pc-01".into(),
                specs: None,
            }],
        )
        .await
        .unwrap();
        assert!(matches!(
            dup_outcome,
            BulkCreateOutcome::DuplicateUnitCodes { ref duplicates } if duplicates == &["pc-01"]
        ));

        // Bulk create rejects exceeding remaining capacity
        let cap_outcome = bulk_create_units(
            &pool,
            &sa_scope,
            &room_id,
            &[
                BulkUnitInput {
                    unit_code: "PC-02".into(),
                    specs: None,
                },
                BulkUnitInput {
                    unit_code: "PC-03".into(),
                    specs: None,
                },
                BulkUnitInput {
                    unit_code: "PC-04".into(),
                    specs: None,
                },
            ],
        )
        .await
        .unwrap();
        assert!(matches!(
            cap_outcome,
            BulkCreateOutcome::CapacityExceeded {
                remaining_capacity: 2,
                requested: 3
            }
        ));

        // Bulk create succeeds within remaining capacity
        let ok_outcome = bulk_create_units(
            &pool,
            &sa_scope,
            &room_id,
            &[
                BulkUnitInput {
                    unit_code: "PC-02".into(),
                    specs: Some("  ".into()),
                },
                BulkUnitInput {
                    unit_code: "PC-03".into(),
                    specs: Some("Core i7".into()),
                },
            ],
        )
        .await
        .unwrap();
        match ok_outcome {
            BulkCreateOutcome::Created {
                created_count,
                units,
                capacity,
                registered_count,
            } => {
                assert_eq!(created_count, 2);
                assert_eq!(capacity, 3);
                assert_eq!(registered_count, 3);
                assert_eq!(units.len(), 2);
                assert_eq!(units[0]["specs"], "Desktop Workstation");
                assert_eq!(units[1]["specs"], "Core i7");
            }
            other => panic!("expected Created, got {other:?}"),
        }

        // Editing a unit rejects another unit's code case-insensitively
        let second_unit_id: String = sqlx::query_scalar(
            "SELECT computer_unit_id AS id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND \"unitCode\"='PC-02'",
        )
        .bind(&room_id)
        .fetch_one(&pool)
        .await
        .unwrap();
        let case_edit_conflict = patch_room_or_unit(
            &pool,
            &sa_scope,
            &json!({"unitId": second_unit_id, "unitCode": "pc-01"}),
        )
        .await
        .unwrap_err();
        assert!(matches!(case_edit_conflict, AppError::Conflict(_)));

        cleanup_room(&pool, &room_id, &actor_id).await;
    }

    #[test]
    fn next_unit_ids_continue_after_highest_number_and_keep_padding() {
        let existing = vec![
            "PC-01".to_owned(),
            "PC-03".to_owned(),
            "PC-09".to_owned(),
            "MON-04".to_owned(),
        ];
        let plan = next_unit_code_plan(&existing, None, 3).unwrap();

        assert_eq!(plan.suggested_prefix, "PC-");
        assert_eq!(plan.start_number, 10);
        assert_eq!(plan.pad_width, 2);
        assert_eq!(plan.unit_codes, ["PC-10", "PC-11", "PC-12"]);
        assert!(plan.conflicts.is_empty());

        let oversized = vec!["PC-18446744073709551616".to_owned()];
        assert!(next_unit_code_plan(&oversized, None, 1).is_err());
    }

    #[test]
    fn next_unit_ids_use_default_prefix_and_explicit_prefix_continuation() {
        let empty_plan = next_unit_code_plan(&[], None, 2).unwrap();
        assert_eq!(empty_plan.suggested_prefix, "PC-");
        assert_eq!(empty_plan.pad_width, 2);
        assert_eq!(empty_plan.unit_codes, ["PC-01", "PC-02"]);

        let existing = vec!["MON-01".to_owned(), "MON-04".to_owned()];
        let explicit_plan = next_unit_code_plan(&existing, Some("mon-"), 1).unwrap();
        assert_eq!(explicit_plan.suggested_prefix, "mon-");
        assert_eq!(explicit_plan.start_number, 5);
        assert_eq!(explicit_plan.pad_width, 2);
        assert_eq!(explicit_plan.unit_codes, ["mon-05"]);
    }

    #[test]
    fn room_unit_validation_rejects_case_insensitive_duplicates() {
        let duplicate = json!([{"unitCode": "PC-1"}, {"unitCode": "pc-1"}]);
        assert!(matches!(
            validate_units(duplicate.as_array().unwrap()),
            Err(AppError::BadRequest(message)) if message == "Invalid or duplicate unit code"
        ));

        let distinct = json!([{"unitCode": "PC-1"}, {"unitCode": "PC-2"}]);
        assert!(validate_units(distinct.as_array().unwrap()).is_ok());
    }

    #[test]
    fn bulk_duplicate_detection_is_case_insensitive_for_payload_and_room() {
        let units = validate_bulk_units(&[
            BulkUnitInput {
                unit_code: "PC-01".into(),
                specs: None,
            },
            BulkUnitInput {
                unit_code: "pc-01".into(),
                specs: None,
            },
            BulkUnitInput {
                unit_code: "PC-02".into(),
                specs: None,
            },
        ])
        .unwrap();
        let duplicates = duplicate_unit_codes(&units, &["pc-02".into()]);

        assert_eq!(duplicates, ["pc-01", "PC-02"]);
    }

    #[test]
    fn room_capacity_enforcement_uses_nonnegative_remaining_capacity() {
        assert_eq!(remaining_capacity(10, 7), 3);
        assert!(!capacity_exceeded(10, 7, 3));
        assert!(capacity_exceeded(10, 7, 4));
        assert_eq!(remaining_capacity(10, 12), 0);
        assert!(capacity_exceeded(10, 12, 1));
    }

    #[test]
    fn bulk_unit_validation_trims_codes_and_defaults_blank_specs() {
        let units = validate_bulk_units(&[BulkUnitInput {
            unit_code: "  PC-01  ".into(),
            specs: Some("   ".into()),
        }])
        .unwrap();

        assert_eq!(
            units,
            [NormalizedBulkUnit {
                unit_code: "PC-01".into(),
                specs: "Desktop Workstation".into(),
            }]
        );
        assert!(validate_bulk_units(&[]).is_err());
        assert!(validate_bulk_units(&[BulkUnitInput {
            unit_code: "x".repeat(41),
            specs: None,
        }])
        .is_err());
        assert!(validate_bulk_units(&[BulkUnitInput {
            unit_code: "PC-01".into(),
            specs: Some("x".repeat(201)),
        }])
        .is_err());
        let too_many: Vec<BulkUnitInput> = (0..=500)
            .map(|index| BulkUnitInput {
                unit_code: format!("PC-{index}"),
                specs: None,
            })
            .collect();
        assert!(validate_bulk_units(&too_many).is_err());
    }
}
