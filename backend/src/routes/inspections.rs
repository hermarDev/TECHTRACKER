use crate::audit::write_audit_log;
use crate::error::{AppError, Result};
use crate::middleware::AuthUser;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use sqlx::{QueryBuilder, Row};
use uuid::Uuid;

#[derive(Deserialize, Default)]
struct InspQuery {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    #[serde(rename = "roomId")]
    room_id: Option<String>,
    status: Option<String>,
    flagged: Option<bool>,
    search: Option<String>,
}

#[derive(Deserialize, Default)]
struct ExportQuery {
    format: Option<String>,
}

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
struct InspCreateInput {
    #[serde(rename = "roomId")]
    room_id: String,
    #[serde(rename = "summaryNote")]
    summary_note: Option<String>,
    items: Vec<ItemInput>,
}

fn owns_inspection_photo_key(user_id: &str, key: &str) -> bool {
    crate::storage::is_safe_key(key) && key.starts_with(&format!("uploads/{user_id}/"))
}

fn can_view_inspection(
    role: &str,
    user_id: &str,
    inspector_id: &str,
    assigned_admin: Option<&str>,
    assigned_student: Option<&str>,
) -> bool {
    match role {
        "SUPERADMIN" => true,
        "ADMIN" => assigned_admin == Some(user_id),
        "STUDENT" => inspector_id == user_id || assigned_student == Some(user_id),
        _ => false,
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/inspections", get(list).post(create))
        .route("/api/inspections/rooms", get(rooms))
        .route("/api/inspections/rooms/:roomId", get(room_detail))
        .route("/api/inspections/:id", get(detail))
        .route("/api/inspections/:id/export", get(export))
        .route("/api/inspections/:id/review", post(review))
}

async fn allow_open_lab_inspections(state: &AppState) -> Result<bool> {
    Ok(sqlx::query_scalar("SELECT COALESCE((SELECT \"allowOpenLabInspections\" FROM \"SystemConfig\" WHERE id='singleton'),TRUE)")
        .fetch_one(&state.db)
        .await?)
}

async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<InspQuery>,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let page = q.page.unwrap_or(1).max(1);
    let mut ps = q.page_size.unwrap_or(15);
    if ![15, 25, 50].contains(&ps) {
        ps = 15;
    }
    let skip = (page - 1) * ps;
    let allow_open = if auth.0.role == "STUDENT" {
        allow_open_lab_inspections(&state).await?
    } else {
        true
    };
    let mut count_query = QueryBuilder::new(
        "SELECT COUNT(*) as c FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.id = i.\"roomId\" JOIN \"User\" inspector ON inspector.id=i.\"inspectorId\" WHERE TRUE",
    );
    let mut data_query = QueryBuilder::new(
        "SELECT i.id,i.\"roomId\",i.\"inspectorId\",i.status::text,i.\"summaryNote\",i.\"reviewedById\",i.\"reviewedAt\"::timestamptz,i.\"createdAt\"::timestamptz FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.id = i.\"roomId\" JOIN \"User\" inspector ON inspector.id=i.\"inspectorId\" WHERE TRUE",
    );
    match auth.0.role.as_str() {
        "STUDENT" => {
            if allow_open {
                for query in [&mut count_query, &mut data_query] {
                    query
                        .push(" AND (i.\"inspectorId\"=")
                        .push_bind(&auth.0.sub)
                        .push(" OR r.\"assignedStudentId\"=")
                        .push_bind(&auth.0.sub)
                        .push(")");
                }
            } else {
                count_query
                    .push(" AND r.\"assignedStudentId\"=")
                    .push_bind(&auth.0.sub);
                data_query
                    .push(" AND r.\"assignedStudentId\"=")
                    .push_bind(&auth.0.sub);
            }
        }
        "ADMIN" => {
            count_query
                .push(" AND r.\"assignedAdminId\"=")
                .push_bind(&auth.0.sub);
            data_query
                .push(" AND r.\"assignedAdminId\"=")
                .push_bind(&auth.0.sub);
        }
        _ => {}
    }
    if let Some(rid) = &q.room_id {
        count_query.push(" AND i.\"roomId\"=").push_bind(rid);
        data_query.push(" AND i.\"roomId\"=").push_bind(rid);
    }
    if let Some(s) = &q.status {
        if s == "SUBMITTED" || s == "REVIEWED" {
            count_query.push(" AND i.status::text=").push_bind(s);
            data_query.push(" AND i.status::text=").push_bind(s);
        }
    }
    if q.flagged == Some(true) {
        let clause = " AND EXISTS (SELECT 1 FROM \"InspectionItem\" ii WHERE ii.\"inspectionId\"=i.id AND ii.condition::text<>'FUNCTIONING')";
        count_query.push(clause);
        data_query.push(clause);
    }
    if let Some(search) = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let pattern = inspection_search_pattern(search);
        for query in [&mut count_query, &mut data_query] {
            query
                .push(" AND (r.name ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR r.building ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR inspector.\"fullName\" ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!')");
        }
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let rows = data_query
        .push(" ORDER BY i.\"createdAt\" DESC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let inspection_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("id").unwrap_or_default())
        .collect();
    let room_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("roomId").unwrap_or_default())
        .collect();
    let inspector_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("inspectorId").unwrap_or_default())
        .collect();

    let mut items_by_inspection: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    for it in sqlx::query("SELECT id,\"inspectionId\",\"unitId\",condition::text,remarks,\"photoKey\" FROM \"InspectionItem\" WHERE \"inspectionId\" = ANY($1) ORDER BY id ASC")
        .bind(&inspection_ids).fetch_all(&state.db).await?
    {
        let inspection_id: String = it.try_get("inspectionId").unwrap_or_default();
        items_by_inspection.entry(inspection_id).or_default().push(json!({
            "id": it.try_get::<String,_>("id").unwrap_or_default(),
            "inspectionId": it.try_get::<String,_>("inspectionId").unwrap_or_default(),
            "unitId": it.try_get::<String,_>("unitId").unwrap_or_default(),
            "condition": it.try_get::<String,_>("condition").unwrap_or_default(),
            "remarks": it.try_get::<Option<String>,_>("remarks").unwrap_or(None),
            "photoKey": it.try_get::<Option<String>,_>("photoKey").unwrap_or(None),
        }));
    }
    let mut rooms_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for rm in sqlx::query("SELECT id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE id = ANY($1)")
        .bind(&room_ids).fetch_all(&state.db).await?
    {
        let id: String = rm.try_get("id").unwrap_or_default();
        rooms_by_id.insert(id.clone(), json!({
            "id": id,
            "name": rm.try_get::<String,_>("name").unwrap_or_default(),
            "building": rm.try_get::<String,_>("building").unwrap_or_default(),
            "capacity": rm.try_get::<i32,_>("capacity").unwrap_or(40),
            "isActive": rm.try_get::<bool,_>("isActive").unwrap_or(true),
            "assignedAdminId": rm.try_get::<Option<String>,_>("assignedAdminId").unwrap_or(None),
            "assignedStudentId": rm.try_get::<Option<String>,_>("assignedStudentId").unwrap_or(None),
            "createdAt": rm.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        }));
    }
    let mut inspectors_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for u in sqlx::query("SELECT id,\"fullName\",email FROM \"User\" WHERE id = ANY($1)")
        .bind(&inspector_ids)
        .fetch_all(&state.db)
        .await?
    {
        let id: String = u.try_get("id").unwrap_or_default();
        inspectors_by_id.insert(
            id.clone(),
            json!({
                "id": id,
                "fullName": u.try_get::<String,_>("fullName").unwrap_or_default(),
                "email": u.try_get::<String,_>("email").unwrap_or_default(),
            }),
        );
    }

    let mut items = Vec::new();
    for r in rows {
        let iid: String = r.try_get("id")?;
        let room_id: String = r.try_get("roomId").unwrap_or_default();
        let inspector_id: String = r.try_get("inspectorId").unwrap_or_default();
        let items_json = items_by_inspection.get(&iid).cloned().unwrap_or_default();
        let room_json = rooms_by_id.get(&room_id).cloned();
        let inspector_json = inspectors_by_id.get(&inspector_id).cloned();
        items.push(json!({
            "id": iid,
            "roomId": r.try_get::<String,_>("roomId").unwrap_or_default(),
            "room": room_json,
            "inspectorId": r.try_get::<String,_>("inspectorId").unwrap_or_default(),
            "inspector": inspector_json,
            "status": r.try_get::<String,_>("status").unwrap_or_default(),
            "summaryNote": r.try_get::<Option<String>,_>("summaryNote").unwrap_or(None),
            "reviewedById": r.try_get::<Option<String>,_>("reviewedById").unwrap_or(None),
            "reviewedAt": r.try_get::<Option<chrono::DateTime<Utc>>,_>("reviewedAt").ok().flatten().map(|d| d.to_rfc3339()),
            "createdAt": r.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
            "items": items_json,
        }));
    }
    Ok(Json(
        json!({"data": items, "page": page, "pageSize": ps, "total": total, "totalPages": (total as f64 / ps as f64).ceil() as i64}),
    ))
}

fn inspection_search_pattern(search: &str) -> String {
    super::like_pattern(search)
}

async fn create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    let input: InspCreateInput =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid input".into()))?;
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
    }
    // room
    let room = sqlx::query(
        "SELECT id,\"assignedAdminId\",\"assignedStudentId\",\"isActive\" FROM \"LabRoom\" WHERE id=$1",
    )
    .bind(&input.room_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound)?;
    let assigned_admin: Option<String> = room.try_get("assignedAdminId").ok();
    let assigned_student: Option<String> = room.try_get("assignedStudentId").ok();
    let is_active: bool = room.try_get("isActive").unwrap_or(false);
    let allow_open = if auth.0.role == "STUDENT" {
        allow_open_lab_inspections(&state).await?
    } else {
        true
    };
    // canInspectRoom logic
    let can = match auth.0.role.as_str() {
        "SUPERADMIN" => true,
        "ADMIN" => assigned_admin.as_deref() == Some(&auth.0.sub),
        "STUDENT" => (allow_open && is_active) || assigned_student.as_deref() == Some(&auth.0.sub),
        _ => false,
    };
    if !can {
        return Err(AppError::Forbidden);
    }
    // Every unit must belong to the room being inspected.
    let unit_ids: Vec<String> = input.items.iter().map(|it| it.unit_id.clone()).collect();
    let matched_units =
        sqlx::query("SELECT id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND id = ANY($2)")
            .bind(&input.room_id)
            .bind(&unit_ids)
            .fetch_all(&state.db)
            .await?;
    if matched_units.len() != unit_ids.len() {
        return Err(AppError::BadRequest(
            "Unit does not belong to this room".into(),
        ));
    }
    // A photo key must be an upload owned by the caller, not another user's file.
    for it in &input.items {
        if let Some(key) = &it.photo_key {
            if !owns_inspection_photo_key(&auth.0.sub, key) {
                return Err(AppError::BadRequest("Photo key is not yours.".into()));
            }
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
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO \"Inspection\" (id,\"roomId\",\"inspectorId\",status,\"summaryNote\",\"createdAt\") VALUES ($1,$2,$3,'SUBMITTED',$4,NOW())")
        .bind(&iid).bind(&input.room_id).bind(&auth.0.sub).bind(input.summary_note.as_deref()).execute(&mut *tx).await?;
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
        "INSERT INTO \"InspectionItem\" (id,\"inspectionId\",\"unitId\",condition,remarks,\"photoKey\") \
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
    let updated_units = sqlx::query(
        "UPDATE \"ComputerUnit\" AS u SET condition=unit_updates.condition::\"UnitCondition\", \"lastInspectedAt\"=NOW() \
         FROM UNNEST($1::text[],$2::text[]) AS unit_updates(id,condition) \
         WHERE u.id=unit_updates.id AND u.\"roomId\"=$3",
    )
    .bind(&unit_ids)
    .bind(&conditions)
    .bind(&input.room_id)
    .execute(&mut *tx)
    .await?;
    if updated_units.rows_affected() != unit_ids.len() as u64 {
        return Err(AppError::Conflict(
            "Room units changed while submitting the inspection.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "INSPECTION_SUBMITTED",
        "Inspection",
        &iid,
        json!({"roomId": input.room_id, "itemCount": input.items.len()}),
    )
    .await
    .ok();
    tx.commit().await?;
    // fetch created
    let insp = sqlx::query("SELECT id,\"roomId\",\"inspectorId\",status::text,\"summaryNote\",\"createdAt\"::timestamptz FROM \"Inspection\" WHERE id=$1").bind(&iid).fetch_one(&state.db).await?;
    let items = sqlx::query("SELECT id,\"inspectionId\",\"unitId\",condition::text,remarks,\"photoKey\" FROM \"InspectionItem\" WHERE \"inspectionId\"=$1 ORDER BY id ASC").bind(&iid).fetch_all(&state.db).await?;
    let items_json: Vec<serde_json::Value> = items
        .into_iter()
        .map(|it| {
            json!({
                "id": it.try_get::<String,_>("id").unwrap_or_default(),
                "inspectionId": it.try_get::<String,_>("inspectionId").unwrap_or_default(),
                "unitId": it.try_get::<String,_>("unitId").unwrap_or_default(),
                "condition": it.try_get::<String,_>("condition").unwrap_or_default(),
                "remarks": it.try_get::<Option<String>,_>("remarks").unwrap_or(None),
                "photoKey": it.try_get::<Option<String>,_>("photoKey").unwrap_or(None),
            })
        })
        .collect();
    Ok((StatusCode::CREATED, Json(json!({"inspection": {
        "id": insp.try_get::<String,_>("id").unwrap_or_default(),
        "roomId": insp.try_get::<String,_>("roomId").unwrap_or_default(),
        "inspectorId": insp.try_get::<String,_>("inspectorId").unwrap_or_default(),
        "status": insp.try_get::<String,_>("status").unwrap_or_default(),
        "summaryNote": insp.try_get::<Option<String>,_>("summaryNote").unwrap_or(None),
        "createdAt": insp.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "items": items_json,
    }}))).into_response())
}

async fn rooms(State(state): State<AppState>, auth: AuthUser) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let allow_open = allow_open_lab_inspections(&state).await?;
    let rooms = sqlx::query(
        "SELECT id,name,building,\"assignedAdminId\",\"assignedStudentId\" FROM \"LabRoom\" WHERE \"isActive\"=true ORDER BY name ASC",
    )
    .fetch_all(&state.db)
    .await?;
    let accessible_rooms: Vec<_> = rooms
        .into_iter()
        .filter(|r| {
            let assigned_admin: Option<String> = r.try_get("assignedAdminId").ok().flatten();
            let assigned_student: Option<String> = r.try_get("assignedStudentId").ok().flatten();
            match auth.0.role.as_str() {
                "SUPERADMIN" => true,
                "ADMIN" => assigned_admin.as_deref() == Some(&auth.0.sub),
                "STUDENT" => allow_open || assigned_student.as_deref() == Some(&auth.0.sub),
                _ => false,
            }
        })
        .collect();
    let room_ids: Vec<String> = accessible_rooms
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect();
    let mut units_by_room: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !room_ids.is_empty() {
        for u in sqlx::query("SELECT id,\"roomId\",\"unitCode\",condition::text FROM \"ComputerUnit\" WHERE \"roomId\" = ANY($1) ORDER BY \"unitCode\" ASC")
            .bind(&room_ids)
            .fetch_all(&state.db)
            .await?
        {
            let room_id: String = u.try_get("roomId").unwrap_or_default();
            units_by_room.entry(room_id).or_default().push(json!({
                "id": u.try_get::<String,_>("id").unwrap_or_default(),
                "unitCode": u.try_get::<String,_>("unitCode").unwrap_or_default(),
                "condition": u.try_get::<String,_>("condition").unwrap_or_default(),
            }));
        }
    }
    let out: Vec<serde_json::Value> = accessible_rooms
        .into_iter()
        .map(|r| {
            let rid: String = r.try_get("id").unwrap_or_default();
            let assigned_admin: Option<String> = r.try_get("assignedAdminId").ok().flatten();
            let assigned_student: Option<String> = r.try_get("assignedStudentId").ok().flatten();
            let is_assigned = match auth.0.role.as_str() {
                "STUDENT" => assigned_student.as_deref() == Some(&auth.0.sub),
                "ADMIN" => assigned_admin.as_deref() == Some(&auth.0.sub),
                "SUPERADMIN" => true,
                _ => false,
            };
            let units_json = units_by_room.remove(&rid).unwrap_or_default();
            json!({
                "id": rid,
                "name": r.try_get::<String,_>("name").unwrap_or_default(),
                "building": r.try_get::<String,_>("building").unwrap_or_default(),
                "isAssigned": is_assigned,
                "units": units_json,
            })
        })
        .collect();
    Ok(Json(
        json!({"rooms": out, "allowOpenLabInspections": allow_open}),
    ))
}

async fn room_detail(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    if !["STUDENT", "ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let allow_open = allow_open_lab_inspections(&state).await?;
    let room = sqlx::query(
        "SELECT id,name,building,\"assignedAdminId\",\"assignedStudentId\" \
         FROM \"LabRoom\" WHERE id=$1 AND \"isActive\"=true",
    )
    .bind(&room_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let assigned_admin: Option<String> = room.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = room.try_get("assignedStudentId")?;
    let allowed = match auth.0.role.as_str() {
        "SUPERADMIN" => true,
        "ADMIN" => assigned_admin.as_deref() == Some(&auth.0.sub),
        "STUDENT" => allow_open || assigned_student.as_deref() == Some(&auth.0.sub),
        _ => false,
    };
    if !allowed {
        return Err(AppError::Forbidden);
    }
    let units = sqlx::query(
        "SELECT id,\"unitCode\",condition::text FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\" ASC",
    )
    .bind(&room_id)
    .fetch_all(&state.db)
    .await?;
    let is_assigned = match auth.0.role.as_str() {
        "SUPERADMIN" => true,
        "ADMIN" => assigned_admin.as_deref() == Some(&auth.0.sub),
        "STUDENT" => assigned_student.as_deref() == Some(&auth.0.sub),
        _ => false,
    };
    Ok(Json(json!({
        "room": {
            "id": room.try_get::<String,_>("id")?,
            "name": room.try_get::<String,_>("name")?,
            "building": room.try_get::<String,_>("building")?,
            "isAssigned": is_assigned,
            "units": units.into_iter().map(|unit| json!({
                "id": unit.try_get::<String,_>("id").unwrap_or_default(),
                "unitCode": unit.try_get::<String,_>("unitCode").unwrap_or_default(),
                "condition": unit.try_get::<String,_>("condition").unwrap_or_default(),
            })).collect::<Vec<_>>(),
        },
        "allowOpenLabInspections": allow_open,
    })))
}

async fn export(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Query(params): Query<ExportQuery>,
) -> Result<Response> {
    let format = if params
        .format
        .as_deref()
        .is_some_and(|value| value.eq_ignore_ascii_case("pdf"))
    {
        "pdf"
    } else {
        "csv"
    };

    let meta = sqlx::query(
        "SELECT i.\"inspectorId\", r.\"assignedAdminId\", r.\"assignedStudentId\"          FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.id = i.\"roomId\" WHERE i.id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    let meta = meta.ok_or(AppError::NotFound)?;
    let inspector_id: String = meta.try_get("inspectorId")?;
    let assigned_admin: Option<String> = meta.try_get("assignedAdminId").ok();
    let assigned_student: Option<String> = meta.try_get("assignedStudentId").ok();
    let allowed = can_view_inspection(
        &auth.0.role,
        &auth.0.sub,
        &inspector_id,
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
    );
    if !allowed {
        return Err(AppError::Forbidden);
    }

    let rows = sqlx::query(
        "SELECT r.name AS room, u.\"unitCode\" AS \"unitCode\", ii.condition::text AS condition, \
         ii.remarks AS remarks, ii.\"photoKey\" AS \"photoKey\", i.\"createdAt\"::timestamptz AS \"inspectedAt\", \
         us.\"fullName\" AS inspector \
         FROM \"InspectionItem\" ii \
         JOIN \"Inspection\" i ON i.id = ii.\"inspectionId\" \
         JOIN \"LabRoom\" r ON r.id = i.\"roomId\" \
         JOIN \"ComputerUnit\" u ON u.id = ii.\"unitId\" \
         JOIN \"User\" us ON us.id = i.\"inspectorId\" \
         WHERE ii.\"inspectionId\" = $1 \
         ORDER BY ii.id ASC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;

    // Match Next.js: an empty result set yields an empty body.
    let item_count = rows.len();

    if format == "pdf" {
        let pdf_rows: Vec<crate::pdf::InspectionSummaryRow> = rows
            .iter()
            .map(|row| crate::pdf::InspectionSummaryRow {
                room: row.try_get("room").unwrap_or_default(),
                unit_code: row.try_get("unitCode").unwrap_or_default(),
                condition: row.try_get("condition").unwrap_or_default(),
                remarks: row
                    .try_get::<Option<String>, _>("remarks")
                    .unwrap_or(None)
                    .unwrap_or_default(),
                photo_key: row.try_get::<Option<String>, _>("photoKey").unwrap_or(None),
                inspected_at: row
                    .try_get::<chrono::DateTime<Utc>, _>("inspectedAt")
                    .map(|d| d.to_rfc3339())
                    .unwrap_or_default(),
                inspector: row.try_get("inspector").unwrap_or_default(),
            })
            .collect();
        let _ = write_audit_log(
            &state,
            Some(&auth.0.sub),
            "INSPECTION_EXPORTED",
            "Inspection",
            &id,
            json!({"format": "pdf", "itemCount": item_count}),
        )
        .await;
        let pdf_bytes = crate::pdf::generate_inspection_pdf(&pdf_rows);
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/pdf")
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"room-condition-summary-{id}.pdf\""),
            )
            .body(Body::from(pdf_bytes))
            .map_err(|e| AppError::Internal(e.to_string()));
    }

    let mut csv = String::new();
    if !rows.is_empty() {
        csv.push_str("room,unitCode,condition,remarks,photoKey,inspectedAt,inspector\n");
        for row in &rows {
            let room: String = row.try_get("room").unwrap_or_default();
            let unit_code: String = row.try_get("unitCode").unwrap_or_default();
            let condition: String = row.try_get("condition").unwrap_or_default();
            let remarks: String = row
                .try_get::<Option<String>, _>("remarks")
                .unwrap_or(None)
                .unwrap_or_default();
            let photo_key: String = row
                .try_get::<Option<String>, _>("photoKey")
                .unwrap_or(None)
                .unwrap_or_default();
            let inspected_at: chrono::DateTime<Utc> =
                row.try_get("inspectedAt").unwrap_or_else(|_| Utc::now());
            let inspector: String = row.try_get("inspector").unwrap_or_default();
            csv.push_str(&format!(
                "{},{},{},{},{},{},{}\n",
                super::csv_cell(&room),
                super::csv_cell(&unit_code),
                super::csv_cell(&condition),
                super::csv_cell(&remarks),
                super::csv_cell(&photo_key),
                super::csv_cell(&inspected_at.to_rfc3339()),
                super::csv_cell(&inspector),
            ));
        }
    }

    let _ = write_audit_log(
        &state,
        Some(&auth.0.sub),
        "INSPECTION_EXPORTED",
        "Inspection",
        &id,
        json!({"format": "csv", "itemCount": item_count}),
    )
    .await;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"room-condition-summary-{id}.csv\""),
        )
        .body(Body::from(csv))
        .map_err(|e| AppError::Internal(e.to_string()))
}

async fn detail(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    let row = sqlx::query(
        "SELECT i.id, i.\"roomId\", i.\"inspectorId\", i.status::text AS status, i.\"summaryNote\", \
         i.\"reviewedById\", i.\"reviewedAt\"::timestamptz AS \"reviewedAt\", i.\"createdAt\"::timestamptz AS \"createdAt\", \
         r.name AS \"roomName\", r.building AS \"roomBuilding\", r.\"assignedAdminId\", r.\"assignedStudentId\", \
         ins.\"fullName\" AS \"inspectorName\", ins.email AS \"inspectorEmail\", \
         rev.\"fullName\" AS \"reviewerName\" \
         FROM \"Inspection\" i \
         JOIN \"LabRoom\" r ON r.id = i.\"roomId\" \
         JOIN \"User\" ins ON ins.id = i.\"inspectorId\" \
         LEFT JOIN \"User\" rev ON rev.id = i.\"reviewedById\" \
         WHERE i.id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let inspector_id: String = row.try_get("inspectorId")?;
    let assigned_admin: Option<String> = row.try_get("assignedAdminId").ok();
    let assigned_student: Option<String> = row.try_get("assignedStudentId").ok();

    if !can_view_inspection(
        &auth.0.role,
        &auth.0.sub,
        &inspector_id,
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
    ) {
        return Err(AppError::Forbidden);
    }

    let can_review = auth.0.role == "SUPERADMIN"
        || (auth.0.role == "ADMIN" && assigned_admin.as_deref() == Some(&auth.0.sub));

    let items = sqlx::query(
        "SELECT ii.id, ii.\"unitId\", COALESCE(u.\"unitCode\", ii.\"unitId\") AS \"unitCode\", \
         ii.condition::text AS condition, ii.remarks, ii.\"photoKey\" \
         FROM \"InspectionItem\" ii \
         LEFT JOIN \"ComputerUnit\" u ON u.id = ii.\"unitId\" \
         WHERE ii.\"inspectionId\" = $1 \
         ORDER BY CASE ii.condition::text WHEN 'NEEDS_REPAIR' THEN 0 WHEN 'NEEDS_MAINTENANCE' THEN 1 ELSE 2 END, \
         COALESCE(u.\"unitCode\", ii.\"unitId\") ASC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;

    let items_json: Vec<serde_json::Value> = items
        .into_iter()
        .map(|it| {
            let photo_key: Option<String> = it.try_get("photoKey").unwrap_or(None);
            let photo_url = photo_key.as_ref().map(|k| format!("/api/files/{k}"));
            json!({
                "id": it.try_get::<String, _>("id").unwrap_or_default(),
                "unitId": it.try_get::<String, _>("unitId").unwrap_or_default(),
                "unitCode": it.try_get::<String, _>("unitCode").unwrap_or_default(),
                "condition": it.try_get::<String, _>("condition").unwrap_or_default(),
                "remarks": it.try_get::<Option<String>, _>("remarks").unwrap_or(None),
                "photoKey": photo_key,
                "photoUrl": photo_url,
            })
        })
        .collect();

    let reviewed_by_id: Option<String> = row.try_get("reviewedById").unwrap_or(None);
    let reviewer_name: Option<String> = row.try_get("reviewerName").unwrap_or(None);
    let reviewed_by = reviewed_by_id.as_ref().map(|rid| {
        json!({
            "id": rid,
            "fullName": reviewer_name.unwrap_or_else(|| "Admin".to_string()),
        })
    });

    Ok(Json(json!({
        "inspection": {
            "id": row.try_get::<String, _>("id")?,
            "roomId": row.try_get::<String, _>("roomId")?,
            "inspectorId": inspector_id,
            "status": row.try_get::<String, _>("status")?,
            "summaryNote": row.try_get::<Option<String>, _>("summaryNote").unwrap_or(None),
            "reviewedById": reviewed_by_id,
            "reviewedAt": row.try_get::<Option<chrono::DateTime<Utc>>, _>("reviewedAt").ok().flatten().map(|d| d.to_rfc3339()),
            "createdAt": row.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            "canReview": can_review,
            "room": {
                "id": row.try_get::<String, _>("roomId")?,
                "name": row.try_get::<String, _>("roomName")?,
                "building": row.try_get::<String, _>("roomBuilding")?,
            },
            "inspector": {
                "id": inspector_id,
                "fullName": row.try_get::<String, _>("inspectorName")?,
                "email": row.try_get::<String, _>("inspectorEmail")?,
            },
            "reviewedBy": reviewed_by,
            "items": items_json,
        }
    })))
}

async fn review(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    if !["ADMIN", "SUPERADMIN"].contains(&auth.0.role.as_str()) {
        return Err(AppError::Forbidden);
    }
    let insp = sqlx::query(
        "SELECT i.status::text, r.\"assignedAdminId\" FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.id=i.\"roomId\" WHERE i.id=$1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let status: String = insp.try_get("status")?;
    let assigned_admin: Option<String> = insp.try_get("assignedAdminId").ok();
    if auth.0.role == "ADMIN" && assigned_admin.as_deref() != Some(&auth.0.sub) {
        return Err(AppError::Forbidden);
    }
    if status != "SUBMITTED" {
        return Err(AppError::Conflict(
            "This inspection has already been reviewed.".into(),
        ));
    }
    let updated_rows = sqlx::query("UPDATE \"Inspection\" SET status='REVIEWED',\"reviewedById\"=$1,\"reviewedAt\"=NOW() WHERE id=$2 AND status='SUBMITTED'")
        .bind(&auth.0.sub).bind(&id).execute(&state.db).await?;
    if updated_rows.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This inspection has already been reviewed.".into(),
        ));
    }
    write_audit_log(
        &state,
        Some(&auth.0.sub),
        "INSPECTION_REVIEWED",
        "Inspection",
        &id,
        json!({"status": "REVIEWED", "reviewedBy": auth.0.sub}),
    )
    .await
    .ok();
    let updated = sqlx::query("SELECT id,\"roomId\",\"inspectorId\",status::text,\"summaryNote\",\"reviewedById\",\"reviewedAt\"::timestamptz,\"createdAt\"::timestamptz FROM \"Inspection\" WHERE id=$1").bind(&id).fetch_one(&state.db).await?;
    let items = sqlx::query("SELECT id,\"inspectionId\",\"unitId\",condition::text,remarks,\"photoKey\" FROM \"InspectionItem\" WHERE \"inspectionId\"=$1 ORDER BY id ASC").bind(&id).fetch_all(&state.db).await?;
    let items_json: Vec<serde_json::Value> = items
        .into_iter()
        .map(|it| {
            json!({
                "id": it.try_get::<String,_>("id").unwrap_or_default(),
                "inspectionId": it.try_get::<String,_>("inspectionId").unwrap_or_default(),
                "unitId": it.try_get::<String,_>("unitId").unwrap_or_default(),
                "condition": it.try_get::<String,_>("condition").unwrap_or_default(),
                "remarks": it.try_get::<Option<String>,_>("remarks").unwrap_or(None),
                "photoKey": it.try_get::<Option<String>,_>("photoKey").unwrap_or(None),
            })
        })
        .collect();
    let room_id: String = updated.try_get("roomId")?;
    let room = sqlx::query("SELECT id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE id=$1")
        .bind(&room_id).fetch_one(&state.db).await?;
    Ok(Json(json!({"inspection": {
        "id": updated.try_get::<String,_>("id").unwrap_or_default(),
        "roomId": updated.try_get::<String,_>("roomId").unwrap_or_default(),
        "inspectorId": updated.try_get::<String,_>("inspectorId").unwrap_or_default(),
        "status": updated.try_get::<String,_>("status").unwrap_or_default(),
        "summaryNote": updated.try_get::<Option<String>,_>("summaryNote").unwrap_or(None),
        "reviewedById": updated.try_get::<Option<String>,_>("reviewedById").unwrap_or(None),
        "reviewedAt": updated.try_get::<Option<chrono::DateTime<Utc>>,_>("reviewedAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": updated.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "items": items_json,
        "room": {
            "id": room.try_get::<String,_>("id")?,
            "name": room.try_get::<String,_>("name")?,
            "building": room.try_get::<String,_>("building")?,
            "capacity": room.try_get::<i32,_>("capacity")?,
            "isActive": room.try_get::<bool,_>("isActive")?,
            "assignedAdminId": room.try_get::<Option<String>,_>("assignedAdminId")?,
            "assignedStudentId": room.try_get::<Option<String>,_>("assignedStudentId")?,
            "createdAt": room.try_get::<chrono::DateTime<Utc>,_>("createdAt")?.to_rfc3339(),
        },
    }})))
}

#[cfg(test)]
mod tests {
    use super::{can_view_inspection, inspection_search_pattern, owns_inspection_photo_key};

    #[test]
    fn inspection_search_escapes_like_wildcards() {
        assert_eq!(inspection_search_pattern("lab_%!"), "%lab!_!%!!%");
    }

    #[test]
    fn inspection_photo_key_must_be_safe_and_owned_by_the_user() {
        assert!(!owns_inspection_photo_key(
            "user-1",
            "uploads/user-1/../other/file.jpg"
        ));
        assert!(owns_inspection_photo_key("user-1", "uploads/user-1/ok.jpg"));
    }

    #[test]
    fn can_view_inspection_enforces_room_and_role_scope() {
        assert!(can_view_inspection(
            "SUPERADMIN",
            "sa-1",
            "stu-1",
            None,
            None
        ));
        assert!(can_view_inspection(
            "ADMIN",
            "adm-1",
            "stu-1",
            Some("adm-1"),
            None
        ));
        assert!(!can_view_inspection(
            "ADMIN",
            "adm-2",
            "stu-1",
            Some("adm-1"),
            None
        ));
        assert!(can_view_inspection("STUDENT", "stu-1", "stu-1", None, None));
        assert!(can_view_inspection(
            "STUDENT",
            "stu-2",
            "stu-1",
            None,
            Some("stu-2")
        ));
        assert!(!can_view_inspection(
            "STUDENT",
            "stu-3",
            "stu-1",
            None,
            Some("stu-2")
        ));
    }
}
