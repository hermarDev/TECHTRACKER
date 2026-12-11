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
pub(super) struct InspQuery {
    pub(super) page: Option<i64>,
    #[serde(rename = "pageSize")]
    pub(super) page_size: Option<i64>,
    #[serde(rename = "roomId")]
    pub(super) room_id: Option<String>,
    pub(super) status: Option<String>,
    pub(super) flagged: Option<bool>,
    pub(super) search: Option<String>,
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

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/inspections", get(list).post(create))
        .route("/api/inspections/rooms", get(rooms))
        .route("/api/inspections/rooms/:roomId", get(room_detail))
        .route("/api/inspections/:id", get(detail))
        .route("/api/inspections/:id/export", get(export))
        .route("/api/inspections/:id/review", post(review))
}

pub(super) async fn list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<InspQuery>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size);
    let allow_open = if scope.role == crate::scope::Role::Student {
        crate::policy::SystemPolicy::load(&state.db)
            .await?
            .allow_open_lab_inspections
    } else {
        true
    };
    let mut count_query = QueryBuilder::new(
        "SELECT COUNT(*) as c FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.lab_room_id = i.\"roomId\" JOIN \"User\" inspector ON inspector.user_id=i.\"inspectorId\" WHERE TRUE",
    );
    let mut data_query = QueryBuilder::new(
        "SELECT i.inspection_id AS id,i.\"roomId\",i.\"inspectorId\",i.status::text,i.\"summaryNote\",i.\"reviewedById\",i.\"reviewedAt\"::timestamptz,i.\"createdAt\"::timestamptz FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.lab_room_id = i.\"roomId\" JOIN \"User\" inspector ON inspector.user_id=i.\"inspectorId\" WHERE TRUE",
    );
    scope.push_inspection_list_scope(&mut count_query, "i", "r", allow_open);
    scope.push_inspection_list_scope(&mut data_query, "i", "r", allow_open);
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
        let clause = " AND EXISTS (SELECT 1 FROM \"InspectionItem\" ii WHERE ii.\"inspectionId\"=i.inspection_id AND ii.condition::text<>'FUNCTIONING')";
        count_query.push(clause);
        data_query.push(clause);
    }
    if let Some(search) = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let pattern = super::like_pattern(search);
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
        .try_get("c")?;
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
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let room_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("roomId"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let inspector_ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get::<String, _>("inspectorId"))
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let mut counts_by_inspection: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for it in sqlx::query(
        "SELECT \"inspectionId\",COUNT(*)::bigint AS total,COUNT(*) FILTER (WHERE condition::text='FUNCTIONING')::bigint AS functioning,COUNT(*) FILTER (WHERE condition::text='NEEDS_MAINTENANCE')::bigint AS maintenance,COUNT(*) FILTER (WHERE condition::text='NEEDS_REPAIR')::bigint AS repair,COUNT(*) FILTER (WHERE \"photoKey\" IS NOT NULL AND \"photoKey\"<>'')::bigint AS photos FROM \"InspectionItem\" WHERE \"inspectionId\" = ANY($1) GROUP BY \"inspectionId\"",
    )
    .bind(&inspection_ids)
    .fetch_all(&state.db)
    .await?
    {
        let inspection_id: String = it.try_get("inspectionId")?;
        counts_by_inspection.insert(
            inspection_id,
            json!({
                "total": it.try_get::<i64, _>("total")?,
                "functioning": it.try_get::<i64, _>("functioning")?,
                "maintenance": it.try_get::<i64, _>("maintenance")?,
                "repair": it.try_get::<i64, _>("repair")?,
                "photos": it.try_get::<i64, _>("photos")?,
            }),
        );
    }
    let mut rooms_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for rm in sqlx::query("SELECT lab_room_id AS id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE lab_room_id = ANY($1)")
        .bind(&room_ids).fetch_all(&state.db).await?
    {
        let id: String = rm.try_get("id")?;
        rooms_by_id.insert(
            id.clone(),
            json!({
                "id": id,
                "name": rm.try_get::<String, _>("name")?,
                "building": rm.try_get::<String, _>("building")?,
                "capacity": rm.try_get::<i32, _>("capacity")?,
                "isActive": rm.try_get::<bool, _>("isActive")?,
                "assignedAdminId": rm.try_get::<Option<String>, _>("assignedAdminId")?,
                "assignedStudentId": rm.try_get::<Option<String>, _>("assignedStudentId")?,
                "createdAt": rm.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            }),
        );
    }
    let mut inspectors_by_id: std::collections::HashMap<String, serde_json::Value> =
        std::collections::HashMap::new();
    for u in
        sqlx::query("SELECT user_id AS id,\"fullName\",email FROM \"User\" WHERE user_id = ANY($1)")
            .bind(&inspector_ids)
            .fetch_all(&state.db)
            .await?
    {
        let id: String = u.try_get("id")?;
        inspectors_by_id.insert(
            id.clone(),
            json!({
                "id": id,
                "fullName": u.try_get::<String, _>("fullName")?,
                "email": u.try_get::<String, _>("email")?,
            }),
        );
    }

    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let iid: String = r.try_get("id")?;
        let room_id: String = r.try_get("roomId")?;
        let inspector_id: String = r.try_get("inspectorId")?;
        let item_counts = counts_by_inspection.get(&iid).cloned().unwrap_or_else(|| {
            json!({
                "total": 0,
                "functioning": 0,
                "maintenance": 0,
                "repair": 0,
                "photos": 0,
            })
        });
        let room_json = rooms_by_id.get(&room_id).cloned();
        let inspector_json = inspectors_by_id.get(&inspector_id).cloned();
        items.push(json!({
            "id": iid,
            "roomId": room_id,
            "room": room_json,
            "inspectorId": inspector_id,
            "inspector": inspector_json,
            "status": r.try_get::<String, _>("status")?,
            "summaryNote": r.try_get::<Option<String>, _>("summaryNote")?,
            "reviewedById": r.try_get::<Option<String>, _>("reviewedById")?,
            "reviewedAt": r.try_get::<Option<chrono::DateTime<Utc>>, _>("reviewedAt")?.map(|d| d.to_rfc3339()),
            "createdAt": r.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
            "itemCounts": item_counts,
        }));
    }
    Ok(Json(
        json!({"data": items, "page": page, "pageSize": ps, "total": total, "totalPages": super::total_pages(total, ps)}),
    ))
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
        "SELECT lab_room_id AS id,\"assignedAdminId\",\"assignedStudentId\",\"isActive\" FROM \"LabRoom\" WHERE lab_room_id=$1",
    )
    .bind(&input.room_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound)?;
    let scope = auth.scope()?;
    let assigned_admin: Option<String> = room.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = room.try_get("assignedStudentId")?;
    let is_active: bool = room.try_get("isActive")?;
    let allow_open = if scope.role == crate::scope::Role::Student {
        crate::policy::SystemPolicy::load(&state.db)
            .await?
            .allow_open_lab_inspections
    } else {
        true
    };
    if !scope.can_inspect_room(
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
        is_active,
        allow_open,
    ) {
        return Err(AppError::Forbidden);
    }
    // Every unit must belong to the room being inspected.
    let unit_ids: Vec<String> = input.items.iter().map(|it| it.unit_id.clone()).collect();
    let matched_units =
        sqlx::query("SELECT computer_unit_id AS id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND computer_unit_id = ANY($2)")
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
            if !crate::storage::EvidenceStorage::owns_user_upload(&auth.0.sub, key) {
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
    sqlx::query("INSERT INTO \"Inspection\" (inspection_id,\"roomId\",\"inspectorId\",status,\"summaryNote\",\"createdAt\") VALUES ($1,$2,$3,'SUBMITTED',$4,NOW())")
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
    let updated_units = sqlx::query(
        "UPDATE \"ComputerUnit\" AS u SET condition=unit_updates.condition::\"UnitCondition\", \"lastInspectedAt\"=NOW() \
         FROM UNNEST($1::text[],$2::text[]) AS unit_updates(id,condition) \
         WHERE u.computer_unit_id=unit_updates.id AND u.\"roomId\"=$3",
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
    ).await?;
    tx.commit().await?;
    // fetch created
    let insp = sqlx::query("SELECT inspection_id AS id,\"roomId\",\"inspectorId\",status::text,\"summaryNote\",\"createdAt\"::timestamptz FROM \"Inspection\" WHERE inspection_id=$1").bind(&iid).fetch_one(&state.db).await?;
    let items = sqlx::query("SELECT inspection_item_id AS id,\"inspectionId\",\"unitId\",condition::text,remarks,\"photoKey\" FROM \"InspectionItem\" WHERE \"inspectionId\"=$1 ORDER BY inspection_item_id ASC").bind(&iid).fetch_all(&state.db).await?;
    let items_json = items
        .iter()
        .map(inspection_item_json)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok((StatusCode::CREATED, Json(json!({"inspection": {
        "id": insp.try_get::<String, _>("id")?,
        "roomId": insp.try_get::<String, _>("roomId")?,
        "inspectorId": insp.try_get::<String, _>("inspectorId")?,
        "status": insp.try_get::<String, _>("status")?,
        "summaryNote": insp.try_get::<Option<String>, _>("summaryNote")?,
        "createdAt": insp.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
        "items": items_json,
    }}))).into_response())
}

fn inspection_item_json(
    it: &impl super::RowGet,
) -> std::result::Result<serde_json::Value, sqlx::Error> {
    Ok(json!({
        "id": it.get_str("id")?,
        "inspectionId": it.get_str("inspectionId")?,
        "unitId": it.get_str("unitId")?,
        "condition": it.get_str("condition")?,
        "remarks": it.get_opt_str("remarks")?,
        "photoKey": it.get_opt_str("photoKey")?,
    }))
}

async fn rooms(State(state): State<AppState>, auth: AuthUser) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    let allow_open = crate::policy::SystemPolicy::load(&state.db)
        .await?
        .allow_open_lab_inspections;
    let rooms = sqlx::query(
        "SELECT lab_room_id AS id,name,building,\"assignedAdminId\",\"assignedStudentId\" FROM \"LabRoom\" WHERE \"isActive\"=true ORDER BY name ASC",
    )
    .fetch_all(&state.db)
    .await?;
    let mut accessible_rooms = Vec::new();
    for r in rooms {
        let assigned_admin: Option<String> = r.try_get("assignedAdminId")?;
        let assigned_student: Option<String> = r.try_get("assignedStudentId")?;
        if scope.can_inspect_room(
            assigned_admin.as_deref(),
            assigned_student.as_deref(),
            true,
            allow_open,
        ) {
            accessible_rooms.push(r);
        }
    }
    let room_ids: Vec<String> = accessible_rooms
        .iter()
        .map(|r| r.try_get::<String, _>("id"))
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut units_by_room: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !room_ids.is_empty() {
        for u in sqlx::query("SELECT computer_unit_id AS id,\"roomId\",\"unitCode\",condition::text FROM \"ComputerUnit\" WHERE \"roomId\" = ANY($1) ORDER BY \"unitCode\" ASC")
            .bind(&room_ids)
            .fetch_all(&state.db)
            .await?
        {
            let room_id: String = u.try_get("roomId")?;
            units_by_room.entry(room_id).or_default().push(json!({
                "id": u.try_get::<String, _>("id")?,
                "unitCode": u.try_get::<String, _>("unitCode")?,
                "condition": u.try_get::<String, _>("condition")?,
            }));
        }
    }
    let out = accessible_rooms
        .into_iter()
        .map(|r| {
            let rid: String = r.try_get("id")?;
            let assigned_admin: Option<String> = r.try_get("assignedAdminId")?;
            let assigned_student: Option<String> = r.try_get("assignedStudentId")?;
            let is_assigned = scope.is_assigned_to_room(
                assigned_admin.as_deref(),
                assigned_student.as_deref(),
            );
            let units_json = units_by_room.remove(&rid).unwrap_or_default();
            Ok::<_, sqlx::Error>(json!({
                "id": rid,
                "name": r.try_get::<String, _>("name")?,
                "building": r.try_get::<String, _>("building")?,
                "isAssigned": is_assigned,
                "units": units_json,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(Json(
        json!({"rooms": out, "allowOpenLabInspections": allow_open}),
    ))
}

async fn room_detail(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
) -> Result<Json<serde_json::Value>> {
    let scope = auth.scope()?;
    let allow_open = crate::policy::SystemPolicy::load(&state.db)
        .await?
        .allow_open_lab_inspections;
    let room = sqlx::query(
        "SELECT lab_room_id AS id,name,building,\"assignedAdminId\",\"assignedStudentId\" \
         FROM \"LabRoom\" WHERE lab_room_id=$1 AND \"isActive\"=true",
    )
    .bind(&room_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let assigned_admin: Option<String> = room.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = room.try_get("assignedStudentId")?;
    if !scope.can_inspect_room(
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
        true,
        allow_open,
    ) {
        return Err(AppError::Forbidden);
    }
    let units = sqlx::query(
        "SELECT computer_unit_id AS id,\"unitCode\",condition::text FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\" ASC",
    )
    .bind(&room_id)
    .fetch_all(&state.db)
    .await?;
    let is_assigned =
        scope.is_assigned_to_room(assigned_admin.as_deref(), assigned_student.as_deref());
    Ok(Json(json!({
        "room": {
            "id": room.try_get::<String,_>("id")?,
            "name": room.try_get::<String,_>("name")?,
            "building": room.try_get::<String,_>("building")?,
            "isAssigned": is_assigned,
            "units": units.into_iter().map(|unit| Ok::<_, sqlx::Error>(json!({
                "id": unit.try_get::<String, _>("id")?,
                "unitCode": unit.try_get::<String, _>("unitCode")?,
                "condition": unit.try_get::<String, _>("condition")?,
            }))).collect::<std::result::Result<Vec<_>, _>>()?,
        },
        "allowOpenLabInspections": allow_open,
    })))
}

async fn generate_inspection_pdf_async(
    rows: Vec<crate::pdf::InspectionSummaryRow>,
) -> Result<Vec<u8>> {
    tokio::task::spawn_blocking(move || crate::pdf::generate_inspection_pdf(&rows))
        .await
        .map_err(|error| AppError::Internal(error.to_string()))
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
        "SELECT i.\"inspectorId\", r.\"assignedAdminId\", r.\"assignedStudentId\"          FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.lab_room_id = i.\"roomId\" WHERE i.inspection_id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?;
    let meta = meta.ok_or(AppError::NotFound)?;
    let inspector_id: String = meta.try_get("inspectorId")?;
    let assigned_admin: Option<String> = meta.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = meta.try_get("assignedStudentId")?;
    let scope = auth.scope()?;
    let allowed = scope.can_view_inspection(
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
         JOIN \"Inspection\" i ON i.inspection_id = ii.\"inspectionId\" \
         JOIN \"LabRoom\" r ON r.lab_room_id = i.\"roomId\" \
         JOIN \"ComputerUnit\" u ON u.computer_unit_id = ii.\"unitId\" \
         JOIN \"User\" us ON us.user_id = i.\"inspectorId\" \
         WHERE ii.\"inspectionId\" = $1 \
         ORDER BY ii.inspection_item_id ASC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;

    // Match Next.js: an empty result set yields an empty body.
    let item_count = rows.len();

    if format == "pdf" {
        let pdf_rows = rows
            .iter()
            .map(|row| {
                Ok::<_, sqlx::Error>(crate::pdf::InspectionSummaryRow {
                    room: row.try_get("room")?,
                    unit_code: row.try_get("unitCode")?,
                    condition: row.try_get("condition")?,
                    remarks: row
                        .try_get::<Option<String>, _>("remarks")?
                        .unwrap_or_default(),
                    photo_key: row.try_get::<Option<String>, _>("photoKey")?,
                    inspected_at: row
                        .try_get::<chrono::DateTime<Utc>, _>("inspectedAt")?
                        .to_rfc3339(),
                    inspector: row.try_get("inspector")?,
                })
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        crate::audit::log_audit_failure(
            write_audit_log(
                &state,
                Some(&auth.0.sub),
                "INSPECTION_EXPORTED",
                "Inspection",
                &id,
                json!({"format": "pdf", "itemCount": item_count}),
            )
            .await,
            "export inspection PDF",
        );
        let pdf_bytes = generate_inspection_pdf_async(pdf_rows).await?;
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
            let room: String = row.try_get("room")?;
            let unit_code: String = row.try_get("unitCode")?;
            let condition: String = row.try_get("condition")?;
            let remarks: String = row
                .try_get::<Option<String>, _>("remarks")?
                .unwrap_or_default();
            let photo_key: String = row
                .try_get::<Option<String>, _>("photoKey")?
                .unwrap_or_default();
            let inspected_at: chrono::DateTime<Utc> = row.try_get("inspectedAt")?;
            let inspector: String = row.try_get("inspector")?;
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

    crate::audit::log_audit_failure(
        write_audit_log(
            &state,
            Some(&auth.0.sub),
            "INSPECTION_EXPORTED",
            "Inspection",
            &id,
            json!({"format": "csv", "itemCount": item_count}),
        )
        .await,
        "export inspection CSV",
    );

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
        "SELECT i.inspection_id AS id, i.\"roomId\", i.\"inspectorId\", i.status::text AS status, i.\"summaryNote\", \
         i.\"reviewedById\", i.\"reviewedAt\"::timestamptz AS \"reviewedAt\", i.\"createdAt\"::timestamptz AS \"createdAt\", \
         r.name AS \"roomName\", r.building AS \"roomBuilding\", r.\"assignedAdminId\", r.\"assignedStudentId\", \
         ins.\"fullName\" AS \"inspectorName\", ins.email AS \"inspectorEmail\", \
         rev.\"fullName\" AS \"reviewerName\" \
         FROM \"Inspection\" i \
         JOIN \"LabRoom\" r ON r.lab_room_id = i.\"roomId\" \
         JOIN \"User\" ins ON ins.user_id = i.\"inspectorId\" \
         LEFT JOIN \"User\" rev ON rev.user_id = i.\"reviewedById\" \
         WHERE i.inspection_id = $1",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;

    let inspector_id: String = row.try_get("inspectorId")?;
    let assigned_admin: Option<String> = row.try_get("assignedAdminId")?;
    let assigned_student: Option<String> = row.try_get("assignedStudentId")?;

    let scope = auth.scope()?;
    if !scope.can_view_inspection(
        &inspector_id,
        assigned_admin.as_deref(),
        assigned_student.as_deref(),
    ) {
        return Err(AppError::Forbidden);
    }

    let can_review = scope.can_review_inspection(assigned_admin.as_deref());

    let items = sqlx::query(
        "SELECT ii.inspection_item_id AS id, ii.\"unitId\", COALESCE(u.\"unitCode\", ii.\"unitId\") AS \"unitCode\", \
         ii.condition::text AS condition, ii.remarks, ii.\"photoKey\" \
         FROM \"InspectionItem\" ii \
         LEFT JOIN \"ComputerUnit\" u ON u.computer_unit_id = ii.\"unitId\" \
         WHERE ii.\"inspectionId\" = $1 \
         ORDER BY CASE ii.condition::text WHEN 'NEEDS_REPAIR' THEN 0 WHEN 'NEEDS_MAINTENANCE' THEN 1 ELSE 2 END, \
         COALESCE(u.\"unitCode\", ii.\"unitId\") ASC",
    )
    .bind(&id)
    .fetch_all(&state.db)
    .await?;

    let items_json = items
        .into_iter()
        .map(|it| {
            let photo_key: Option<String> = it.try_get("photoKey")?;
            let photo_url = photo_key.as_ref().map(|k| format!("/api/files/{k}"));
            Ok::<_, sqlx::Error>(json!({
                "id": it.try_get::<String, _>("id")?,
                "unitId": it.try_get::<String, _>("unitId")?,
                "unitCode": it.try_get::<String, _>("unitCode")?,
                "condition": it.try_get::<String, _>("condition")?,
                "remarks": it.try_get::<Option<String>, _>("remarks")?,
                "photoKey": photo_key,
                "photoUrl": photo_url,
            }))
        })
        .collect::<std::result::Result<Vec<_>, _>>()?;

    let reviewed_by_id: Option<String> = row.try_get("reviewedById")?;
    let reviewer_name: Option<String> = row.try_get("reviewerName")?;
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
            "summaryNote": row.try_get::<Option<String>, _>("summaryNote")?,
            "reviewedById": reviewed_by_id,
            "reviewedAt": row.try_get::<Option<chrono::DateTime<Utc>>, _>("reviewedAt")?.map(|d| d.to_rfc3339()),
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
    let scope = auth.scope()?;
    scope.require_staff()?;
    let mut tx = state.db.begin().await?;
    let insp = sqlx::query(
        "SELECT i.status::text, r.\"assignedAdminId\" FROM \"Inspection\" i JOIN \"LabRoom\" r ON r.lab_room_id=i.\"roomId\" WHERE i.inspection_id=$1 FOR UPDATE OF i FOR SHARE OF r",
    )
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::NotFound)?;
    let status: String = insp.try_get("status")?;
    let assigned_admin: Option<String> = insp.try_get("assignedAdminId")?;
    if !scope.can_review_inspection(assigned_admin.as_deref()) {
        return Err(AppError::Forbidden);
    }
    if status != "SUBMITTED" {
        return Err(AppError::Conflict(
            "This inspection has already been reviewed.".into(),
        ));
    }
    let updated_rows = sqlx::query("UPDATE \"Inspection\" SET status='REVIEWED',\"reviewedById\"=$1,\"reviewedAt\"=NOW() WHERE inspection_id=$2 AND status='SUBMITTED'")
        .bind(&auth.0.sub).bind(&id).execute(&mut *tx).await?;
    if updated_rows.rows_affected() == 0 {
        return Err(AppError::Conflict(
            "This inspection has already been reviewed.".into(),
        ));
    }
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "INSPECTION_REVIEWED",
        "Inspection",
        &id,
        json!({"status": "REVIEWED", "reviewedBy": auth.0.sub}),
    )
    .await?;
    let updated = sqlx::query("SELECT inspection_id AS id,\"roomId\",\"inspectorId\",status::text,\"summaryNote\",\"reviewedById\",\"reviewedAt\"::timestamptz,\"createdAt\"::timestamptz FROM \"Inspection\" WHERE inspection_id=$1").bind(&id).fetch_one(&mut *tx).await?;
    let items = sqlx::query("SELECT inspection_item_id AS id,\"inspectionId\",\"unitId\",condition::text,remarks,\"photoKey\" FROM \"InspectionItem\" WHERE \"inspectionId\"=$1 ORDER BY inspection_item_id ASC").bind(&id).fetch_all(&mut *tx).await?;
    let items_json = items
        .iter()
        .map(inspection_item_json)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let room_id: String = updated.try_get("roomId")?;
    let room = sqlx::query("SELECT lab_room_id AS id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE lab_room_id=$1")
        .bind(&room_id).fetch_one(&mut *tx).await?;
    let receipt = json!({"inspection": {
        "id": updated.try_get::<String, _>("id")?,
        "roomId": updated.try_get::<String, _>("roomId")?,
        "inspectorId": updated.try_get::<String, _>("inspectorId")?,
        "status": updated.try_get::<String, _>("status")?,
        "summaryNote": updated.try_get::<Option<String>, _>("summaryNote")?,
        "reviewedById": updated.try_get::<Option<String>, _>("reviewedById")?,
        "reviewedAt": updated.try_get::<Option<chrono::DateTime<Utc>>, _>("reviewedAt")?.map(|d| d.to_rfc3339()),
        "createdAt": updated.try_get::<chrono::DateTime<Utc>, _>("createdAt")?.to_rfc3339(),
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
    }});
    tx.commit().await?;
    Ok(Json(receipt))
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn inspection_review_rolls_back_when_audit_insert_fails() {
        let db = crate::duty::tests::test_pool(1).await;
        sqlx::raw_sql(
            r#"CREATE TEMP TABLE "User" (LIKE "User" INCLUDING DEFAULTS);
               CREATE TEMP TABLE "LabRoom" (LIKE "LabRoom" INCLUDING DEFAULTS);
               CREATE TEMP TABLE "Inspection" (LIKE "Inspection" INCLUDING DEFAULTS);
               CREATE TEMP TABLE "AuditLog" (LIKE "AuditLog" INCLUDING DEFAULTS, CHECK (false));

               INSERT INTO "User" (user_id, email, "passwordHash", "fullName", role, status, "updatedAt")
               VALUES ('staff', 'staff@test.local', 'hash', 'Staff', 'ADMIN', 'ACTIVE', NOW());
               INSERT INTO "LabRoom" (lab_room_id, name, building, "assignedAdminId")
               VALUES ('room', 'Lab Room', 'Building', 'staff');
               INSERT INTO "Inspection" (inspection_id, "roomId", "inspectorId")
               VALUES ('inspection', 'room', 'student');"#,
        )
        .execute(&db)
        .await
        .unwrap();

        let (state, auth) = crate::duty::tests::test_actor(db.clone(), "staff", "ADMIN").await;
        let result = super::review(state, auth, axum::extract::Path("inspection".into())).await;
        let unchanged: (bool, i64) = sqlx::query_as(
            r#"SELECT (SELECT status = 'SUBMITTED' AND "reviewedById" IS NULL AND "reviewedAt" IS NULL
                       FROM "Inspection"), (SELECT COUNT(*) FROM "AuditLog")"#,
        )
        .fetch_one(&db)
        .await
        .unwrap();

        assert!(matches!(
            result,
            Err(crate::error::AppError::Db(sqlx::Error::Database(error)))
                if error.code().as_deref() == Some("23514")
        ));
        assert_eq!(unchanged, (true, 0));
    }

    #[tokio::test]
    async fn inspection_pdf_rendered_on_blocking_pool_has_pdf_header() {
        let pdf = super::generate_inspection_pdf_async(Vec::new())
            .await
            .expect("inspection PDF should render");
        assert!(pdf.starts_with(b"%PDF-"));
    }
}
