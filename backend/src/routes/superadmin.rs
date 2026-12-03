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
use sqlx::postgres::PgPoolCopyExt;
use sqlx::{QueryBuilder, Row};
use uuid::Uuid;

#[derive(Deserialize, Default)]
struct PageQ {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    status: Option<String>,
    #[serde(rename = "sourceType")]
    source_type: Option<String>,
}

#[derive(Deserialize, Default)]
struct AdminsQ {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    status: Option<String>,
}

#[derive(Deserialize, Default)]
struct RoomsQ {
    page: Option<i64>,
    #[serde(rename = "pageSize")]
    page_size: Option<i64>,
    search: Option<String>,
    building: Option<String>,
    status: Option<String>,
}

#[derive(Deserialize, Default)]
struct NextIdsQ {
    quantity: Option<usize>,
    prefix: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulkUnitsRequest {
    units: Vec<BulkUnitInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulkUnitInput {
    unit_code: String,
    specs: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
struct NormalizedBulkUnit {
    unit_code: String,
    specs: String,
}

struct NumberingPlan {
    suggested_prefix: String,
    start_number: u64,
    pad_width: usize,
    unit_codes: Vec<String>,
    conflicts: Vec<String>,
}

#[derive(Default)]
struct PrefixGroup {
    count: usize,
    highest_number: u64,
    pad_width: usize,
    variants: std::collections::BTreeMap<String, usize>,
}

#[derive(Deserialize, Default)]
struct AuditExportQ {
    search: Option<String>,
    #[serde(rename = "entityType")]
    entity_type: Option<String>,
    action: Option<String>,
}

fn require_sa(auth: &AuthUser) -> Result<()> {
    if auth.0.role != "SUPERADMIN" {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

fn escalation_notification_link(role: &str) -> &'static str {
    match role {
        "SUPERADMIN" => "/superadmin?tab=escalations",
        "ADMIN" => "/admin/attendance",
        _ => "/notifications",
    }
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/superadmin/overview", get(overview))
        .route(
            "/api/superadmin/users/:id/reset-password",
            post(reset_user_password),
        )
        .route("/api/superadmin/audit", get(audit))
        .route("/api/superadmin/audit/export", get(audit_export))
        .route(
            "/api/superadmin/rooms",
            get(rooms_list).post(rooms_create).patch(rooms_patch),
        )
        .route(
            "/api/superadmin/rooms/:room_id/next-ids",
            get(rooms_next_ids),
        )
        .route(
            "/api/superadmin/rooms/:room_id/units/bulk",
            post(rooms_bulk_create),
        )
        .route(
            "/api/superadmin/escalations",
            get(esc_list).patch(esc_patch),
        )
        .route(
            "/api/superadmin/config",
            get(config_get).patch(config_patch),
        )
        .route(
            "/api/superadmin/admins",
            get(admins_list).post(admins_create).patch(admins_patch),
        )
}

async fn overview(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let users = sqlx::query("SELECT role::text AS role, COUNT(id)::bigint AS count FROM \"User\" GROUP BY role ORDER BY role")
        .fetch_all(&state.db).await?;
    let users_by_role: Vec<serde_json::Value> = users.into_iter().map(|r| json!({"role": r.try_get::<String,_>("role").unwrap_or_default(), "_count": {"id": r.try_get::<i64,_>("count").unwrap_or(0)}})).collect();
    let escalations = sqlx::query("SELECT status::text AS status, COUNT(id)::bigint AS count FROM \"EscalationCase\" GROUP BY status ORDER BY status")
        .fetch_all(&state.db).await?;
    let escalations_by_status: Vec<serde_json::Value> = escalations.into_iter().map(|r| json!({"status": r.try_get::<String,_>("status").unwrap_or_default(), "_count": {"id": r.try_get::<i64,_>("count").unwrap_or(0)}})).collect();
    let batch_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM \"Batch\"")
        .fetch_one(&state.db)
        .await?;
    let inspection_count: i64 = sqlx::query_scalar("SELECT COUNT(*)::bigint FROM \"Inspection\"")
        .fetch_one(&state.db)
        .await?;
    let unread_notifications: i64 =
        sqlx::query_scalar("SELECT COUNT(*)::bigint FROM \"Notification\" WHERE \"isRead\"=false")
            .fetch_one(&state.db)
            .await?;
    let personal_unread_notifications: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM \"Notification\" WHERE \"userId\"=$1 AND \"isRead\"=false",
    )
    .bind(&auth.0.sub)
    .fetch_one(&state.db)
    .await?;
    let prior_day_open_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM \"AttendanceLog\" WHERE \"timeOut\" IS NULL AND \"shiftDate\"::date < (NOW() AT TIME ZONE 'Asia/Manila')::date",
    )
    .fetch_one(&state.db)
    .await?;
    let daily_activity = sqlx::query(
        "WITH days AS (SELECT d::date AS day FROM generate_series((NOW() AT TIME ZONE 'Asia/Manila')::date - 6, (NOW() AT TIME ZONE 'Asia/Manila')::date, interval '1 day') d) SELECT to_char(days.day, 'YYYY-MM-DD') AS date, COUNT(a.id) FILTER (WHERE a.status::text='APPROVED')::bigint AS completed, COUNT(a.id) FILTER (WHERE a.\"timeOut\" IS NULL)::bigint AS open, COALESCE(SUM(a.\"creditedHours\") FILTER (WHERE a.status::text='APPROVED'),0)::float8 AS hours FROM days LEFT JOIN \"AttendanceLog\" a ON a.\"shiftDate\"::date=days.day GROUP BY days.day ORDER BY days.day",
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|r| json!({"date": r.try_get::<String,_>("date").unwrap_or_default(), "completed": r.try_get::<i64,_>("completed").unwrap_or(0), "open": r.try_get::<i64,_>("open").unwrap_or(0), "hours": r.try_get::<f64,_>("hours").unwrap_or(0.0)}))
    .collect::<Vec<_>>();
    let inspection_outcomes = sqlx::query(
        "SELECT COUNT(*) FILTER (WHERE condition::text='FUNCTIONING')::bigint AS functioning, COUNT(*) FILTER (WHERE condition::text='NEEDS_MAINTENANCE')::bigint AS maintenance, COUNT(*) FILTER (WHERE condition::text='NEEDS_REPAIR')::bigint AS repair FROM (SELECT DISTINCT ON (ii.\"unitId\") ii.condition FROM \"InspectionItem\" ii JOIN \"Inspection\" i ON i.id=ii.\"inspectionId\" ORDER BY ii.\"unitId\",i.\"createdAt\" DESC) latest",
    )
    .fetch_one(&state.db)
    .await?;
    let task_completion = sqlx::query(
        "SELECT COUNT(*) FILTER (WHERE status::text IN ('ACCEPTED','SUBMITTED'))::bigint AS done, COUNT(*) FILTER (WHERE status::text='IN_PROGRESS')::bigint AS \"inProgress\", COUNT(*) FILTER (WHERE status::text IN ('ASSIGNED','RETURNED'))::bigint AS pending FROM \"TaskAssignment\"",
    )
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({
        "usersByRole": users_by_role,
        "batchCount": batch_count,
        "escalationsByStatus": escalations_by_status,
        "inspectionCount": inspection_count,
        "systemUnreadNotifications": unread_notifications,
        "unreadNotifications": unread_notifications,
        "personalUnreadNotifications": personal_unread_notifications,
        "priorDayOpenCount": prior_day_open_count,
        "dailyActivity": daily_activity,
        "inspectionOutcomes": {"functioning": inspection_outcomes.try_get::<i64,_>("functioning").unwrap_or(0), "maintenance": inspection_outcomes.try_get::<i64,_>("maintenance").unwrap_or(0), "repair": inspection_outcomes.try_get::<i64,_>("repair").unwrap_or(0)},
        "taskCompletion": {"done": task_completion.try_get::<i64,_>("done").unwrap_or(0), "inProgress": task_completion.try_get::<i64,_>("inProgress").unwrap_or(0), "pending": task_completion.try_get::<i64,_>("pending").unwrap_or(0)},
    })))
}

async fn audit(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<super::AuditQuery>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    Ok(Json(super::query_audit_logs(&state.db, &q, None).await?))
}

async fn audit_export(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AuditExportQ>,
) -> Result<Response> {
    require_sa(&auth)?;
    let mut query = format!(
        "COPY (SELECT {} AS id,{} AS \"actorId\",{} AS \"actorName\",{} AS \"actorEmail\",{} AS action,{} AS \"entityType\",{} AS \"entityId\",{} AS details,{} AS \"createdAt\" FROM \"AuditLog\" a LEFT JOIN \"User\" u ON u.id=a.\"actorId\" WHERE TRUE",
        csv_sql_cell("a.id"),
        csv_sql_cell("a.\"actorId\""),
        csv_sql_cell("u.\"fullName\""),
        csv_sql_cell("u.email"),
        csv_sql_cell("a.action"),
        csv_sql_cell("a.\"entityType\""),
        csv_sql_cell("a.\"entityId\""),
        csv_sql_cell("a.details"),
        csv_sql_cell("to_char(a.\"createdAt\"::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')"),
    );
    if let Some(search) = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if search.contains('\0') {
            return Err(AppError::BadRequest("Invalid audit search".into()));
        }
        let pattern = pg_text_expr(&super::like_pattern(search));
        query.push_str(&format!(
            " AND (a.action ILIKE {pattern} ESCAPE '!' OR a.\"entityType\" ILIKE {pattern} ESCAPE '!' OR a.\"entityId\" ILIKE {pattern} ESCAPE '!' OR u.\"fullName\" ILIKE {pattern} ESCAPE '!' OR u.email ILIKE {pattern} ESCAPE '!' OR u.section ILIKE {pattern} ESCAPE '!')"
        ));
    }
    if let Some(entity_type) = q
        .entity_type
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if entity_type.contains('\0') {
            return Err(AppError::BadRequest("Invalid audit entity type".into()));
        }
        query.push_str(&format!(
            " AND a.\"entityType\"={}",
            pg_text_expr(entity_type)
        ));
    }
    if let Some(action) = q
        .action
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        if action.contains('\0') {
            return Err(AppError::BadRequest("Invalid audit action".into()));
        }
        query.push_str(&format!(" AND a.action={}", pg_text_expr(action)));
    }
    query.push_str(
        " ORDER BY a.\"createdAt\" DESC,a.id ASC) TO STDOUT WITH (FORMAT CSV, HEADER TRUE)",
    );
    let stream = state.db.copy_out_raw(&query).await?;
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/csv; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"audit.csv\"",
        )
        .body(Body::from_stream(stream))
        .map_err(|error| AppError::Internal(error.to_string()))
}

fn pg_text_expr(value: &str) -> String {
    // COPY accepts raw SQL only; hex encoding keeps filter values outside SQL syntax.
    format!(
        "convert_from(decode('{}','hex'),'UTF8')",
        hex::encode(value)
    )
}

fn csv_sql_cell(value: &str) -> String {
    let value = format!("COALESCE(({value})::text, '')");
    format!(
        "CASE WHEN LEFT({value},1) IN ('=', '+', '-', '@', CHR(9), CHR(13)) THEN '''' || {value} ELSE {value} END"
    )
}

async fn rooms_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<RoomsQ>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let paginated = q.page.is_some() || q.page_size.is_some();
    let page = q.page.unwrap_or(1);
    let page_size = q.page_size.unwrap_or(15);
    if page < 1 || page_size < 1 {
        return Err(AppError::BadRequest("Invalid pagination params".into()));
    }
    let page_size = page_size.min(100);
    let skip = page.saturating_sub(1).saturating_mul(page_size);
    let mut count_query =
        QueryBuilder::<sqlx::Postgres>::new("SELECT COUNT(*)::bigint FROM \"LabRoom\" WHERE TRUE");
    let mut data_query = QueryBuilder::<sqlx::Postgres>::new(
        "SELECT id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE TRUE",
    );
    if let Some(search) = q
        .search
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let pattern = super::like_pattern(search);
        for query in [&mut count_query, &mut data_query] {
            query
                .push(" AND (name ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!' OR building ILIKE ")
                .push_bind(pattern.clone())
                .push(" ESCAPE '!')");
        }
    }
    if let Some(building) = q
        .building
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let pattern = super::like_pattern(building);
        count_query
            .push(" AND building ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' ");
        data_query
            .push(" AND building ILIKE ")
            .push_bind(pattern)
            .push(" ESCAPE '!' ");
    }
    if let Some(status) = q.status.as_deref() {
        let active = match status.to_ascii_uppercase().as_str() {
            "ACTIVE" => true,
            "INACTIVE" => false,
            _ => return Err(AppError::BadRequest("Invalid room status".into())),
        };
        count_query.push(" AND \"isActive\"=").push_bind(active);
        data_query.push(" AND \"isActive\"=").push_bind(active);
    }
    let total = if paginated {
        Some(
            count_query
                .build_query_scalar::<i64>()
                .fetch_one(&state.db)
                .await?,
        )
    } else {
        None
    };
    let rows = if paginated {
        data_query
            .push(" ORDER BY name ASC LIMIT ")
            .push_bind(page_size)
            .push(" OFFSET ")
            .push_bind(skip)
            .build()
            .fetch_all(&state.db)
            .await?
    } else {
        data_query
            .push(" ORDER BY name ASC")
            .build()
            .fetch_all(&state.db)
            .await?
    };
    let room_ids: Vec<String> = rows
        .iter()
        .filter_map(|r| r.try_get::<String, _>("id").ok())
        .collect();
    let mut units_by_room: std::collections::HashMap<String, Vec<serde_json::Value>> =
        std::collections::HashMap::new();
    if !room_ids.is_empty() {
        for u in sqlx::query("SELECT id,\"roomId\",\"unitCode\",specs,condition::text,\"lastInspectedAt\"::timestamptz FROM \"ComputerUnit\" WHERE \"roomId\" = ANY($1) ORDER BY \"unitCode\" ASC")
            .bind(&room_ids)
            .fetch_all(&state.db)
            .await?
        {
            let room_id: String = u.try_get("roomId").unwrap_or_default();
            units_by_room.entry(room_id).or_default().push(unit_json(&u));
        }
    }
    let mut rooms = Vec::with_capacity(rows.len());
    for row in rows {
        let room_id: String = row.try_get("id")?;
        let units = units_by_room.remove(&room_id).unwrap_or_default();
        rooms.push(room_json(&row, units));
    }
    Ok(Json(if let Some(total) = total {
        json!({
            "rooms": rooms,
            "page": page,
            "pageSize": page_size,
            "total": total,
            "totalPages": (total as f64 / page_size as f64).ceil() as i64,
        })
    } else {
        json!({"rooms": rooms})
    }))
}

async fn rooms_next_ids(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    Query(q): Query<NextIdsQ>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let quantity = q.quantity.unwrap_or(1);
    if !(1..=500).contains(&quantity) {
        return Err(AppError::BadRequest(
            "Quantity must be between 1 and 500".into(),
        ));
    }

    let room = sqlx::query("SELECT capacity FROM \"LabRoom\" WHERE id=$1")
        .bind(&room_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    let capacity = i64::from(room.try_get::<i32, _>("capacity")?);
    let rows = sqlx::query(
        "SELECT \"unitCode\" FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\"",
    )
    .bind(&room_id)
    .fetch_all(&state.db)
    .await?;
    let existing_codes: Vec<String> = rows
        .iter()
        .map(|row| row.try_get("unitCode"))
        .collect::<std::result::Result<_, _>>()?;
    let registered_count = existing_codes.len() as i64;
    let plan = next_unit_code_plan(&existing_codes, q.prefix.as_deref(), quantity)?;
    let remaining_capacity = remaining_capacity(capacity, registered_count);

    Ok(Json(json!({
        "roomId": room_id,
        "capacity": capacity,
        "registeredCount": registered_count,
        "remainingCapacity": remaining_capacity,
        "suggestedPrefix": plan.suggested_prefix,
        "startNumber": plan.start_number,
        "padWidth": plan.pad_width,
        "unitCodes": plan.unit_codes,
        "conflicts": plan.conflicts,
        "capacityExceeded": capacity_exceeded(capacity, registered_count, quantity),
    })))
}

async fn rooms_bulk_create(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(room_id): Path<String>,
    Json(body): Json<BulkUnitsRequest>,
) -> Result<Response> {
    require_sa(&auth)?;
    let units = validate_bulk_units(&body.units)?;

    let mut tx = state.db.begin().await?;
    let room = sqlx::query("SELECT id, capacity FROM \"LabRoom\" WHERE id=$1 FOR UPDATE")
        .bind(&room_id)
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
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": "Unit codes already exist in this room",
                "code": "DUPLICATE_UNIT_CODES",
                "duplicates": duplicates,
            })),
        )
            .into_response());
    }

    let registered_count = existing_codes.len() as i64;
    let remaining = remaining_capacity(capacity, registered_count);
    if capacity_exceeded(capacity, registered_count, units.len()) {
        return Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": "Room capacity exceeded",
                "code": "CAPACITY_EXCEEDED",
                "remainingCapacity": remaining,
                "requested": units.len(),
            })),
        )
            .into_response());
    }

    let unit_ids: Vec<String> = (0..units.len())
        .map(|_| Uuid::new_v4().to_string())
        .collect();
    let unit_codes: Vec<String> = units.iter().map(|unit| unit.unit_code.clone()).collect();
    let specs: Vec<String> = units.iter().map(|unit| unit.specs.clone()).collect();
    let inserted = sqlx::query(
        "INSERT INTO \"ComputerUnit\" (id,\"roomId\",\"unitCode\",specs,condition) \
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
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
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
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "createdCount": created_count,
            "units": created_units,
            "capacity": capacity,
            "registeredCount": registered_count.saturating_add(created_count as i64),
        })),
    )
        .into_response())
}

async fn rooms_create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<axum::response::Response> {
    require_sa(&auth)?;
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
    let existing = sqlx::query("SELECT id FROM \"LabRoom\" WHERE name=$1")
        .bind(name)
        .fetch_optional(&state.db)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict(
            "A lab room with this name already exists".into(),
        ));
    }
    let id = Uuid::new_v4().to_string();
    let mut tx = state.db.begin().await?;
    validate_room_assignees(&mut tx, admin_id, student_id).await?;
    sqlx::query("INSERT INTO \"LabRoom\" (id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\") VALUES ($1,$2,$3,$4,true,$5,$6,NOW())")
        .bind(&id).bind(name).bind(building).bind(capacity as i32).bind(admin_id).bind(student_id).execute(&mut *tx).await?;
    for unit in &units {
        insert_unit(&mut tx, &id, unit).await?;
    }
    tx.commit().await?;
    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "LABROOM_CREATED",
        "LabRoom",
        &id,
        json!({"name": name, "building": building, "unitCount": units.len()}),
    )
    .await?;
    let room = load_room(&state, &id).await?;
    Ok((StatusCode::CREATED, Json(json!({"room": room}))).into_response())
}

async fn rooms_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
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
            sqlx::query("SELECT id,\"roomId\",\"unitCode\" FROM \"ComputerUnit\" WHERE id=$1")
                .bind(unit_id)
                .fetch_optional(&state.db)
                .await?
                .ok_or(AppError::NotFound)?;
        let room_ref: String = unit.try_get("roomId")?;
        let mut tx = state.db.begin().await?;
        if let Some(code) = body.get("unitCode").and_then(serde_json::Value::as_str) {
            let code = code.trim();
            if code.is_empty() || code.chars().count() > 40 {
                return Err(AppError::BadRequest("Invalid unit code".into()));
            }
            let taken = sqlx::query("SELECT id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND \"unitCode\"=$2 AND id<>$3").bind(&room_ref).bind(code).bind(unit_id).fetch_optional(&mut *tx).await?;
            if taken.is_some() {
                return Err(AppError::Conflict(
                    "Another unit in this room already uses that unit code".into(),
                ));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET \"unitCode\"=$1 WHERE id=$2")
                .bind(code)
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(specs) = body.get("specs").and_then(serde_json::Value::as_str) {
            if specs.chars().count() > 200 {
                return Err(AppError::BadRequest("Invalid specs".into()));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET specs=$1 WHERE id=$2")
                .bind(specs.trim())
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(condition) = body.get("condition").and_then(serde_json::Value::as_str) {
            if !["FUNCTIONING", "NEEDS_MAINTENANCE", "NEEDS_REPAIR"].contains(&condition) {
                return Err(AppError::BadRequest("Invalid condition".into()));
            }
            sqlx::query("UPDATE \"ComputerUnit\" SET condition=$1::\"UnitCondition\" WHERE id=$2")
                .bind(condition)
                .bind(unit_id)
                .execute(&mut *tx)
                .await?;
        }
        tx.commit().await?;
        crate::audit::write_audit_log(
            &state,
            Some(&auth.0.sub),
            "UNIT_UPDATED",
            "ComputerUnit",
            unit_id,
            json!({"roomId": room_ref, "changes": body}),
        )
        .await?;
        let updated = sqlx::query("SELECT id,\"roomId\",\"unitCode\",specs,condition::text,\"lastInspectedAt\"::timestamptz FROM \"ComputerUnit\" WHERE id=$1").bind(unit_id).fetch_one(&state.db).await?;
        return Ok(Json(json!({"unit": unit_json(&updated)})));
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
    let mut tx = state.db.begin().await?;
    let current = sqlx::query("SELECT name,capacity FROM \"LabRoom\" WHERE id=$1 FOR UPDATE")
        .bind(room_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(AppError::NotFound)?;
    validate_room_assignees(
        &mut tx,
        admin_id.and_then(serde_json::Value::as_str),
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
        let taken = sqlx::query("SELECT id FROM \"LabRoom\" WHERE name=$1 AND id<>$2")
            .bind(name)
            .bind(room_id)
            .fetch_optional(&mut *tx)
            .await?;
        if taken.is_some() {
            return Err(AppError::Conflict(
                "A lab room with this name already exists".into(),
            ));
        }
        sqlx::query("UPDATE \"LabRoom\" SET name=$1 WHERE id=$2")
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
        sqlx::query("UPDATE \"LabRoom\" SET building=$1 WHERE id=$2")
            .bind(building)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(capacity) = capacity {
        sqlx::query("UPDATE \"LabRoom\" SET capacity=$1 WHERE id=$2")
            .bind(capacity as i32)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(active) = body.get("isActive").and_then(serde_json::Value::as_bool) {
        sqlx::query("UPDATE \"LabRoom\" SET \"isActive\"=$1 WHERE id=$2")
            .bind(active)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(value) = admin_id {
        let id = value.as_str();
        sqlx::query("UPDATE \"LabRoom\" SET \"assignedAdminId\"=$1 WHERE id=$2")
            .bind(id)
            .bind(room_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(value) = student_id {
        let id = value.as_str();
        sqlx::query("UPDATE \"LabRoom\" SET \"assignedStudentId\"=$1 WHERE id=$2")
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
                "SELECT id FROM \"ComputerUnit\" WHERE \"roomId\"=$1 AND \"unitCode\"=$2",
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
    tx.commit().await?;
    let action = if new_units.is_some_and(|units| !units.is_empty()) {
        "UNITS_ADDED"
    } else {
        "LABROOM_UPDATED"
    };
    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        action,
        "LabRoom",
        room_id,
        json!({"room": current.try_get::<String,_>("name").unwrap_or_default(), "changes": body}),
    )
    .await?;
    Ok(Json(json!({"room": load_room(&state, room_id).await?})))
}

fn unit_json(row: &sqlx::postgres::PgRow) -> serde_json::Value {
    json!({"id": row.try_get::<String,_>("id").unwrap_or_default(), "roomId": row.try_get::<String,_>("roomId").unwrap_or_default(), "unitCode": row.try_get::<String,_>("unitCode").unwrap_or_default(), "specs": row.try_get::<String,_>("specs").unwrap_or_default(), "condition": row.try_get::<String,_>("condition").unwrap_or_default(), "lastInspectedAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("lastInspectedAt").ok().flatten().map(|d| d.to_rfc3339())})
}

fn room_json(row: &sqlx::postgres::PgRow, units: Vec<serde_json::Value>) -> serde_json::Value {
    json!({"id": row.try_get::<String,_>("id").unwrap_or_default(), "name": row.try_get::<String,_>("name").unwrap_or_default(), "building": row.try_get::<String,_>("building").unwrap_or_default(), "capacity": row.try_get::<i32,_>("capacity").unwrap_or(40), "isActive": row.try_get::<bool,_>("isActive").unwrap_or(true), "assignedAdminId": row.try_get::<Option<String>,_>("assignedAdminId").unwrap_or(None), "assignedStudentId": row.try_get::<Option<String>,_>("assignedStudentId").unwrap_or(None), "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(), "units": units})
}

async fn load_room(state: &AppState, room_id: &str) -> Result<serde_json::Value> {
    let row = sqlx::query("SELECT id,name,building,capacity,\"isActive\",\"assignedAdminId\",\"assignedStudentId\",\"createdAt\"::timestamptz FROM \"LabRoom\" WHERE id=$1").bind(room_id).fetch_optional(&state.db).await?.ok_or(AppError::NotFound)?;
    let units = sqlx::query("SELECT id,\"roomId\",\"unitCode\",specs,condition::text,\"lastInspectedAt\"::timestamptz FROM \"ComputerUnit\" WHERE \"roomId\"=$1 ORDER BY \"unitCode\" ASC").bind(room_id).fetch_all(&state.db).await?;
    Ok(room_json(&row, units.iter().map(unit_json).collect()))
}

async fn validate_room_assignees(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    admin_id: Option<&str>,
    student_id: Option<&str>,
) -> Result<()> {
    if let Some(id) = admin_id {
        let role: Option<String> = sqlx::query_scalar(
            "SELECT role::text FROM \"User\" WHERE id=$1 AND status='ACTIVE' FOR SHARE",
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
            "SELECT role::text FROM \"User\" WHERE id=$1 AND status='ACTIVE' FOR SHARE",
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
    let mut codes = std::collections::HashSet::new();
    for unit in units {
        let code = unit
            .get("unitCode")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .trim();
        if code.is_empty() || code.chars().count() > 40 || !codes.insert(code.to_string()) {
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

fn validate_bulk_units(units: &[BulkUnitInput]) -> Result<Vec<NormalizedBulkUnit>> {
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

fn duplicate_unit_codes(units: &[NormalizedBulkUnit], existing_codes: &[String]) -> Vec<String> {
    let existing: std::collections::HashSet<String> = existing_codes
        .iter()
        .map(|code| code.to_lowercase())
        .collect();
    let mut seen = std::collections::HashSet::new();
    let mut reported = std::collections::HashSet::new();
    let mut duplicates = Vec::new();

    for unit in units {
        let key = unit.unit_code.to_lowercase();
        if (existing.contains(&key) || !seen.insert(key.clone())) && reported.insert(key) {
            duplicates.push(unit.unit_code.clone());
        }
    }
    duplicates
}

fn remaining_capacity(capacity: i64, registered_count: i64) -> i64 {
    capacity.saturating_sub(registered_count).max(0)
}

fn capacity_exceeded(capacity: i64, registered_count: i64, requested: usize) -> bool {
    usize::try_from(remaining_capacity(capacity, registered_count))
        .map_or(true, |remaining| requested > remaining)
}

fn next_unit_code_plan(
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
            let mut groups: std::collections::BTreeMap<String, PrefixGroup> =
                std::collections::BTreeMap::new();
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
    let existing: std::collections::HashSet<String> = existing_codes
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

async fn insert_unit(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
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
    sqlx::query("INSERT INTO \"ComputerUnit\" (id,\"roomId\",\"unitCode\",specs,condition) VALUES ($1,$2,$3,$4,'FUNCTIONING')")
        .bind(Uuid::new_v4().to_string()).bind(room_id).bind(code).bind(specs).execute(&mut **tx).await?;
    Ok(())
}

async fn esc_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<PageQ>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size);
    let mut count_query =
        QueryBuilder::new("SELECT COUNT(*) AS c FROM \"EscalationCase\" WHERE TRUE");
    let mut data_query = QueryBuilder::new("SELECT e.id,e.\"sourceType\"::text,e.\"sourceId\",e.\"raisedById\",e.\"studentId\",e.summary,e.\"policyDetails\",e.status::text,e.\"rulingNote\",e.\"ruledById\",e.\"ruledAt\"::timestamptz,e.\"createdAt\"::timestamptz,s.\"fullName\" AS \"studentName\",s.email AS \"studentEmail\",s.\"studentIdNo\",rb.\"fullName\" AS \"raisedName\",rb.role::text AS \"raisedRole\",ub.\"fullName\" AS \"ruledName\",ub.role::text AS \"ruledRole\",att.\"timeIn\"::timestamptz AS \"timeIn\",att.\"timeOut\"::timestamptz AS \"timeOut\",att.\"photoInKey\" AS \"photoInKey\",att.\"photoOutKey\" AS \"photoOutKey\",COALESCE(att.\"reviewerRemarks\",task_remark.body) AS \"coordinatorRemarks\",task.title AS \"taskTitle\" FROM \"EscalationCase\" e JOIN \"User\" s ON s.id=e.\"studentId\" JOIN \"User\" rb ON rb.id=e.\"raisedById\" LEFT JOIN \"User\" ub ON ub.id=e.\"ruledById\" LEFT JOIN \"AttendanceLog\" att ON e.\"sourceType\"::text='ATTENDANCE' AND att.id=e.\"sourceId\" LEFT JOIN \"TaskAssignment\" ta ON e.\"sourceType\"::text='TASK_REVIEW' AND ta.id=e.\"sourceId\" LEFT JOIN \"Task\" task ON task.id=ta.\"taskId\" LEFT JOIN LATERAL (SELECT tr.body FROM \"TaskRemark\" tr WHERE tr.\"assignmentId\"=ta.id AND tr.visibility::text='STUDENT_VISIBLE' ORDER BY tr.\"createdAt\" DESC LIMIT 1) task_remark ON TRUE WHERE TRUE");
    if let Some(status) = q
        .status
        .as_deref()
        .filter(|s| ["OPEN", "APPROVED", "UPHELD", "DISMISSED"].contains(s))
    {
        count_query.push(" AND status::text=").push_bind(status);
        data_query.push(" AND e.status::text=").push_bind(status);
    }
    if let Some(source_type) = q
        .source_type
        .as_deref()
        .filter(|s| ["ATTENDANCE", "TASK_REVIEW"].contains(s))
    {
        count_query
            .push(" AND \"sourceType\"::text=")
            .push_bind(source_type);
        data_query
            .push(" AND e.\"sourceType\"::text=")
            .push_bind(source_type);
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let rows = data_query
        .push(" ORDER BY e.\"createdAt\" DESC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let items: Vec<serde_json::Value> = rows.into_iter().map(|r| escalation_json(&r)).collect();
    Ok(Json(
        json!({"data": items, "total": total, "page": page, "pageSize": ps, "totalPages": (total as f64 / ps as f64).ceil() as i64}),
    ))
}

async fn esc_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let escalation_id = body
        .get("escalationId")
        .or_else(|| body.get("id"))
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AppError::BadRequest("Invalid escalation.".into()))?;
    let status = body
        .get("status")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| AppError::BadRequest("Invalid escalation.".into()))?;
    let ruling_note = body
        .get("rulingNote")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|note| !note.is_empty() && note.chars().count() <= 2000)
        .ok_or_else(|| AppError::BadRequest("A written ruling note is required".into()))?;
    if !["APPROVED", "UPHELD", "DISMISSED"].contains(&status) {
        return Err(AppError::BadRequest("Invalid escalation status".into()));
    }
    let rule = crate::routes::attendance::credit_rounding_rule(&state).await;
    let mut tx = state.db.begin().await?;
    let escalation = sqlx::query("SELECT e.id,e.\"sourceType\"::text,e.\"sourceId\",e.\"raisedById\",e.\"studentId\",e.status::text,raised.role::text AS \"raisedByRole\" FROM \"EscalationCase\" e JOIN \"User\" raised ON raised.id=e.\"raisedById\" WHERE e.id=$1 FOR UPDATE OF e").bind(escalation_id).fetch_optional(&mut *tx).await?.ok_or(AppError::NotFound)?;
    let previous_status: String = escalation.try_get("status")?;
    if previous_status != "OPEN" {
        return Err(AppError::Conflict(format!(
            "This escalation case was already ruled ({previous_status})"
        )));
    }
    let source_type: String = escalation.try_get("sourceType")?;
    let source_id: String = escalation.try_get("sourceId")?;
    let student_id: String = escalation.try_get("studentId")?;
    let raised_by_id: String = escalation.try_get("raisedById")?;
    let raised_by_role: String = escalation.try_get("raisedByRole")?;
    let ruled_at = Utc::now();
    let in_students_favour = status == "APPROVED" || status == "UPHELD";
    if source_type == "ATTENDANCE" {
        let attendance = sqlx::query(
            "SELECT \"recordedHours\", \"timeOut\" FROM \"AttendanceLog\" WHERE id=$1 FOR UPDATE",
        )
        .bind(&source_id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(attendance) = attendance {
            let credited: f64 = if in_students_favour {
                if attendance
                    .try_get::<Option<chrono::NaiveDateTime>, _>("timeOut")?
                    .is_none()
                {
                    return Err(AppError::BadRequest(
                        "Cannot approve an open shift without Time-Out.".into(),
                    ));
                }
                let recorded_hours: f64 = attendance.try_get("recordedHours").unwrap_or(0.0);
                crate::routes::attendance::apply_credit_rounding(&rule, recorded_hours)
            } else {
                0.0
            };
            sqlx::query("UPDATE \"AttendanceLog\" SET status=$1::\"AttendanceStatus\",\"creditedHours\"=$2,\"reviewerId\"=$3,\"reviewedAt\"=$4,\"reviewerRemarks\"=$5,\"updatedAt\"=NOW() WHERE id=$6")
                .bind(if in_students_favour { "APPROVED" } else { "REJECTED" }).bind(credited).bind(&auth.0.sub).bind(ruled_at).bind(ruling_note).bind(&source_id).execute(&mut *tx).await?;
        }
    } else {
        let assignment = sqlx::query("SELECT id FROM \"TaskAssignment\" WHERE id=$1")
            .bind(&source_id)
            .fetch_optional(&mut *tx)
            .await?;
        if assignment.is_some() {
            if in_students_favour {
                sqlx::query("UPDATE \"TaskAssignment\" SET status='ACCEPTED'::\"TaskAssignmentStatus\",\"acceptedAt\"=COALESCE(\"acceptedAt\", NOW()),\"updatedAt\"=NOW() WHERE id=$1")
                    .bind(&source_id)
                    .execute(&mut *tx)
                    .await?;
            } else {
                sqlx::query("UPDATE \"TaskAssignment\" SET status='RETURNED'::\"TaskAssignmentStatus\",\"updatedAt\"=NOW() WHERE id=$1")
                    .bind(&source_id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
    }
    let esc_updated = sqlx::query("UPDATE \"EscalationCase\" SET status=$1::\"EscalationStatus\",\"rulingNote\"=$2,\"ruledById\"=$3,\"ruledAt\"=$4 WHERE id=$5 AND status='OPEN'")
        .bind(status).bind(ruling_note).bind(&auth.0.sub).bind(ruled_at).bind(escalation_id).execute(&mut *tx).await?;
    if esc_updated.rows_affected() == 0 {
        return Err(AppError::Conflict(format!(
            "This escalation case was already ruled ({previous_status})"
        )));
    }
    let student_name: String = sqlx::query_scalar("SELECT \"fullName\" FROM \"User\" WHERE id=$1")
        .bind(&student_id)
        .fetch_one(&mut *tx)
        .await?;
    let student_number: Option<String> =
        sqlx::query_scalar("SELECT \"studentIdNo\" FROM \"User\" WHERE id=$1")
            .bind(&student_id)
            .fetch_one(&mut *tx)
            .await?;
    let subject = format!("Escalation ruling: {status}");
    let student_body = format!(
        "Your escalated {} case was {}. Ruling: {}",
        if source_type == "ATTENDANCE" {
            "attendance"
        } else {
            "task"
        },
        status.to_lowercase(),
        ruling_note
    );
    sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'ESCALATION',$3,$4,$5,false,NOW())")
        .bind(Uuid::new_v4().to_string()).bind(&student_id).bind(&subject).bind(student_body).bind(escalation_notification_link("STUDENT")).execute(&mut *tx).await?;
    if raised_by_id != student_id {
        let raised_body = format!(
            "Escalation for {} ({}) was ruled {}.",
            student_name,
            student_number.as_deref().unwrap_or("student"),
            status.to_lowercase()
        );
        sqlx::query("INSERT INTO \"Notification\" (id,\"userId\",type,title,body,link,\"isRead\",\"createdAt\") VALUES ($1,$2,'ESCALATION',$3,$4,$5,false,NOW())")
            .bind(Uuid::new_v4().to_string()).bind(&raised_by_id).bind(&subject).bind(raised_body).bind(escalation_notification_link(&raised_by_role)).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    crate::audit::write_audit_log(&state, Some(&auth.0.sub), "ESCALATION_RULED", "EscalationCase", escalation_id, json!({"status": status, "rulingNote": ruling_note, "sourceType": source_type, "sourceId": source_id, "studentId": student_id})).await?;
    let updated = sqlx::query("SELECT e.id,e.\"sourceType\"::text,e.\"sourceId\",e.\"raisedById\",e.\"studentId\",e.summary,e.\"policyDetails\",e.status::text,e.\"rulingNote\",e.\"ruledById\",e.\"ruledAt\"::timestamptz,e.\"createdAt\"::timestamptz,s.\"fullName\" AS \"studentName\",s.email AS \"studentEmail\",s.\"studentIdNo\",rb.\"fullName\" AS \"raisedName\",rb.role::text AS \"raisedRole\",ub.\"fullName\" AS \"ruledName\",ub.role::text AS \"ruledRole\" FROM \"EscalationCase\" e JOIN \"User\" s ON s.id=e.\"studentId\" JOIN \"User\" rb ON rb.id=e.\"raisedById\" LEFT JOIN \"User\" ub ON ub.id=e.\"ruledById\" WHERE e.id=$1").bind(escalation_id).fetch_one(&state.db).await?;
    Ok(Json(json!({"escalation": escalation_json(&updated)})))
}

fn escalation_json(row: &sqlx::postgres::PgRow) -> serde_json::Value {
    let student_id: String = row.try_get("studentId").unwrap_or_default();
    let raised_id: String = row.try_get("raisedById").unwrap_or_default();
    let ruled_id: Option<String> = row.try_get("ruledById").unwrap_or(None);
    let ruled_by = ruled_id.as_ref().map(|id| json!({"id": id, "fullName": row.try_get::<Option<String>,_>("ruledName").unwrap_or(None), "role": row.try_get::<Option<String>,_>("ruledRole").unwrap_or(None)}));
    json!({
        "id": row.try_get::<String,_>("id").unwrap_or_default(),
        "sourceType": row.try_get::<String,_>("sourceType").unwrap_or_default(),
        "sourceId": row.try_get::<String,_>("sourceId").unwrap_or_default(),
        "raisedById": raised_id,
        "raisedBy": {"id": raised_id, "fullName": row.try_get::<Option<String>,_>("raisedName").unwrap_or(None), "role": row.try_get::<Option<String>,_>("raisedRole").unwrap_or(None)},
        "studentId": student_id,
        "student": {"id": student_id, "fullName": row.try_get::<String,_>("studentName").unwrap_or_default(), "email": row.try_get::<String,_>("studentEmail").unwrap_or_default(), "studentIdNo": row.try_get::<Option<String>,_>("studentIdNo").unwrap_or(None)},
        "summary": row.try_get::<String,_>("summary").unwrap_or_default(),
        "policyDetails": row.try_get::<String,_>("policyDetails").unwrap_or_default(),
        "status": row.try_get::<String,_>("status").unwrap_or_default(),
        "rulingNote": row.try_get::<Option<String>,_>("rulingNote").unwrap_or(None),
        "ruledById": ruled_id,
        "ruledBy": ruled_by,
        "ruledAt": row.try_get::<Option<chrono::DateTime<Utc>>,_>("ruledAt").ok().flatten().map(|d| d.to_rfc3339()),
        "createdAt": row.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "timeIn": row.try_get::<Option<chrono::DateTime<Utc>>,_>("timeIn").ok().flatten().map(|d| d.to_rfc3339()),
        "timeOut": row.try_get::<Option<chrono::DateTime<Utc>>,_>("timeOut").ok().flatten().map(|d| d.to_rfc3339()),
        "photoInKey": row.try_get::<Option<String>,_>("photoInKey").unwrap_or(None),
        "photoOutKey": row.try_get::<Option<String>,_>("photoOutKey").unwrap_or(None),
        "coordinatorRemarks": row.try_get::<Option<String>,_>("coordinatorRemarks").unwrap_or(None),
        "taskTitle": row.try_get::<Option<String>,_>("taskTitle").unwrap_or(None),
    })
}

#[cfg(test)]
mod tests {
    use super::{
        capacity_exceeded, csv_sql_cell, duplicate_unit_codes, escalation_notification_link,
        next_unit_code_plan, pg_text_expr, remaining_capacity, validate_bulk_units, BulkUnitInput,
        NormalizedBulkUnit,
    };

    #[test]
    fn escalation_notification_links_respect_recipient_roles() {
        assert_eq!(
            escalation_notification_link("SUPERADMIN"),
            "/superadmin?tab=escalations"
        );
        assert_eq!(escalation_notification_link("ADMIN"), "/admin/attendance");
        assert_eq!(escalation_notification_link("STUDENT"), "/notifications");
    }

    #[test]
    fn audit_export_filter_values_are_hex_encoded() {
        let value = "x' OR 1=1 --";
        assert_eq!(
            pg_text_expr(value),
            format!(
                "convert_from(decode('{}','hex'),'UTF8')",
                hex::encode(value)
            )
        );
    }

    #[test]
    fn audit_csv_cells_neutralize_spreadsheet_formulas() {
        let expression = csv_sql_cell("a.action");
        assert!(expression.contains("LEFT(COALESCE((a.action)::text, ''),1)"));
        assert!(expression.contains("THEN '''' ||"));
        assert!(expression.contains("CHR(9), CHR(13)"));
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

async fn config_get(
    State(state): State<AppState>,
    auth: AuthUser,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    sqlx::query(
        "INSERT INTO \"SystemConfig\" (id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (id) DO NOTHING",
    )
    .execute(&state.db)
    .await?;
    let row = sqlx::query("SELECT id,\"requiredPreOjtHours\",\"taskCategories\",\"taskTemplates\",\"creditRoundingRule\",\"allowSelfRegistration\",\"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\",\"allowOpenLabInspections\",\"autoApproveCleanAttendance\",\"updatedAt\"::timestamptz FROM \"SystemConfig\" WHERE id='singleton'").fetch_one(&state.db).await?;
    Ok(Json(json!({"config": {
        "requiredPreOjtHours": row.try_get::<f64,_>("requiredPreOjtHours").unwrap_or(100.0),
        "taskCategories": row.try_get::<serde_json::Value,_>("taskCategories").unwrap_or(json!([])),
        "taskTemplates": row.try_get::<serde_json::Value,_>("taskTemplates").unwrap_or(json!([])),
        "creditRoundingRule": row.try_get::<String,_>("creditRoundingRule").unwrap_or_default(),
        "allowSelfRegistration": row.try_get::<bool,_>("allowSelfRegistration").unwrap_or(true),
        "allowStudentSelfTasks": row.try_get::<bool,_>("allowStudentSelfTasks").unwrap_or(true),
        "autoAcceptSelfTasks": row.try_get::<bool,_>("autoAcceptSelfTasks").unwrap_or(true),
        "requireSelfTaskEvidence": row.try_get::<bool,_>("requireSelfTaskEvidence").unwrap_or(false),
        "requireActiveShiftForUnassigned": row.try_get::<bool,_>("requireActiveShiftForUnassigned").unwrap_or(true),
        "allowOpenLabInspections": row.try_get::<bool,_>("allowOpenLabInspections").unwrap_or(true),
        "autoApproveCleanAttendance": row.try_get::<bool,_>("autoApproveCleanAttendance").unwrap_or(false),
        "updatedAt": row.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    }})))
}

async fn config_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let allowed_rules = [
        "EXACT_MINUTES",
        "ROUND_DOWN_15",
        "ROUND_UP_15",
        "NEAREST_QUARTER",
    ];

    // validate inputs
    if let Some(v) = body.get("requiredPreOjtHours") {
        let n = v
            .as_f64()
            .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
        if !(n > 0.0 && n <= 1000.0) {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
    }
    if let Some(v) = body.get("allowSelfRegistration") {
        if v.as_bool().is_none() {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
    }
    for key in [
        "allowStudentSelfTasks",
        "autoAcceptSelfTasks",
        "requireSelfTaskEvidence",
        "requireActiveShiftForUnassigned",
        "allowOpenLabInspections",
        "autoApproveCleanAttendance",
    ] {
        if body.get(key).is_some_and(|value| value.as_bool().is_none()) {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
    }
    if let Some(v) = body.get("creditRoundingRule") {
        let s = v
            .as_str()
            .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
        if !allowed_rules.contains(&s) {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
    }
    if let Some(v) = body.get("taskCategories") {
        let arr = v
            .as_array()
            .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
        if arr.is_empty() || arr.len() > 20 {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
        for c in arr {
            let s = c
                .as_str()
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            if s.trim().is_empty() || s.chars().count() > 80 {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
        }
    }
    if let Some(v) = body.get("taskTemplates") {
        let templates: Vec<serde_json::Value> = serde_json::from_value(v.clone())
            .map_err(|_| AppError::BadRequest("Invalid config.".into()))?;
        if templates.len() > 50 {
            return Err(AppError::BadRequest("Invalid config.".into()));
        }
        for template in templates {
            let title = template
                .get("title")
                .and_then(|value| value.as_str())
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            let category = template
                .get("category")
                .and_then(|value| value.as_str())
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            let instructions = template
                .get("instructions")
                .and_then(|value| value.as_str())
                .ok_or_else(|| AppError::BadRequest("Invalid config.".into()))?;
            if title.trim().is_empty()
                || title.chars().count() > 160
                || category.trim().is_empty()
                || category.chars().count() > 80
                || instructions.trim().is_empty()
                || instructions.chars().count() > 2000
            {
                return Err(AppError::BadRequest("Invalid config.".into()));
            }
        }
    }

    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO \"SystemConfig\" (id, \"updatedAt\") VALUES ('singleton', NOW()) ON CONFLICT (id) DO NOTHING",
    )
    .execute(&mut *tx)
    .await?;
    let previous = sqlx::query("SELECT \"requiredPreOjtHours\",\"taskCategories\",\"taskTemplates\",\"creditRoundingRule\",\"allowSelfRegistration\",\"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\",\"allowOpenLabInspections\",\"autoApproveCleanAttendance\" FROM \"SystemConfig\" WHERE id='singleton'")
        .fetch_one(&mut *tx).await?;
    let mut any = false;
    if let Some(v) = body.get("requiredPreOjtHours").and_then(|x| x.as_f64()) {
        sqlx::query("UPDATE \"SystemConfig\" SET \"requiredPreOjtHours\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'").bind(v).execute(&mut *tx).await?;
        any = true;
    }
    if let Some(v) = body.get("allowSelfRegistration").and_then(|x| x.as_bool()) {
        sqlx::query("UPDATE \"SystemConfig\" SET \"allowSelfRegistration\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'").bind(v).execute(&mut *tx).await?;
        any = true;
    }
    if let Some(v) = body.get("creditRoundingRule").and_then(|x| x.as_str()) {
        sqlx::query("UPDATE \"SystemConfig\" SET \"creditRoundingRule\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'").bind(v).execute(&mut *tx).await?;
        any = true;
    }
    if let Some(v) = body.get("taskCategories") {
        sqlx::query("UPDATE \"SystemConfig\" SET \"taskCategories\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'").bind(v).execute(&mut *tx).await?;
        any = true;
    }
    for (key, column) in [
        ("allowStudentSelfTasks", "allowStudentSelfTasks"),
        ("autoAcceptSelfTasks", "autoAcceptSelfTasks"),
        ("requireSelfTaskEvidence", "requireSelfTaskEvidence"),
        (
            "requireActiveShiftForUnassigned",
            "requireActiveShiftForUnassigned",
        ),
        ("allowOpenLabInspections", "allowOpenLabInspections"),
        ("autoApproveCleanAttendance", "autoApproveCleanAttendance"),
    ] {
        if let Some(value) = body.get(key).and_then(|value| value.as_bool()) {
            let query = format!("UPDATE \"SystemConfig\" SET \"{column}\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'");
            sqlx::query(&query).bind(value).execute(&mut *tx).await?;
            any = true;
        }
    }
    if let Some(value) = body.get("taskTemplates") {
        sqlx::query("UPDATE \"SystemConfig\" SET \"taskTemplates\"=$1,\"updatedAt\"=NOW() WHERE id='singleton'")
            .bind(value).execute(&mut *tx).await?;
        any = true;
    }
    if !any {
        return Err(AppError::BadRequest("Invalid config.".into()));
    }
    tx.commit().await?;
    let updated = sqlx::query("SELECT \"requiredPreOjtHours\",\"taskCategories\",\"taskTemplates\",\"creditRoundingRule\",\"allowSelfRegistration\",\"allowStudentSelfTasks\",\"autoAcceptSelfTasks\",\"requireSelfTaskEvidence\",\"requireActiveShiftForUnassigned\",\"allowOpenLabInspections\",\"autoApproveCleanAttendance\",\"updatedAt\"::timestamptz FROM \"SystemConfig\" WHERE id='singleton'")
        .fetch_one(&state.db).await?;
    crate::audit::write_audit_log(&state, Some(&auth.0.sub), "SYSTEM_CONFIG_UPDATED", "SystemConfig", "singleton", json!({"changes": body, "previous": {"requiredPreOjtHours": previous.try_get::<f64,_>("requiredPreOjtHours")?, "taskCategories": previous.try_get::<serde_json::Value,_>("taskCategories")?, "creditRoundingRule": previous.try_get::<String,_>("creditRoundingRule")?, "allowSelfRegistration": previous.try_get::<bool,_>("allowSelfRegistration")?, "autoApproveCleanAttendance": previous.try_get::<bool,_>("autoApproveCleanAttendance")?}})).await?;
    Ok(Json(json!({"config": {
        "requiredPreOjtHours": updated.try_get::<f64,_>("requiredPreOjtHours").unwrap_or(100.0),
        "taskCategories": updated.try_get::<serde_json::Value,_>("taskCategories").unwrap_or(json!([])),
        "taskTemplates": updated.try_get::<serde_json::Value,_>("taskTemplates").unwrap_or(json!([])),
        "creditRoundingRule": updated.try_get::<String,_>("creditRoundingRule").unwrap_or_default(),
        "allowSelfRegistration": updated.try_get::<bool,_>("allowSelfRegistration").unwrap_or(true),
        "allowStudentSelfTasks": updated.try_get::<bool,_>("allowStudentSelfTasks").unwrap_or(true),
        "autoAcceptSelfTasks": updated.try_get::<bool,_>("autoAcceptSelfTasks").unwrap_or(true),
        "requireSelfTaskEvidence": updated.try_get::<bool,_>("requireSelfTaskEvidence").unwrap_or(false),
        "requireActiveShiftForUnassigned": updated.try_get::<bool,_>("requireActiveShiftForUnassigned").unwrap_or(true),
        "allowOpenLabInspections": updated.try_get::<bool,_>("allowOpenLabInspections").unwrap_or(true),
        "autoApproveCleanAttendance": updated.try_get::<bool,_>("autoApproveCleanAttendance").unwrap_or(false),
        "updatedAt": updated.try_get::<chrono::DateTime<Utc>,_>("updatedAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
    }})))
}

async fn admins_list(
    State(state): State<AppState>,
    auth: AuthUser,
    Query(q): Query<AdminsQ>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let (page, ps, skip) = super::normalize_pagination(q.page, q.page_size);
    let mut count_query =
        QueryBuilder::new("SELECT COUNT(*) AS c FROM \"User\" WHERE role::text='ADMIN'");
    let mut data_query = QueryBuilder::new("SELECT u.id,u.email,u.\"fullName\",u.phone,u.status::text,u.\"createdAt\"::timestamptz,(SELECT COUNT(*)::bigint FROM \"Batch\" b WHERE b.\"coordinatorId\"=u.id) AS \"coordinatedBatches\",(SELECT COUNT(*)::bigint FROM \"LabRoom\" r WHERE r.\"assignedAdminId\"=u.id) AS \"assignedRooms\" FROM \"User\" u WHERE u.role::text='ADMIN'");
    if let Some(search) = q.search.as_deref().filter(|s| !s.is_empty()) {
        let pattern = super::like_pattern(search);
        count_query
            .push(" AND (\"fullName\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' OR email ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!')");
        data_query
            .push(" AND (u.\"fullName\" ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!' OR u.email ILIKE ")
            .push_bind(pattern.clone())
            .push(" ESCAPE '!')");
    }
    if let Some(status) = q
        .status
        .as_deref()
        .filter(|s| ["PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "DEACTIVATED"].contains(s))
    {
        count_query.push(" AND status::text=").push_bind(status);
        data_query.push(" AND u.status::text=").push_bind(status);
    }
    let total: i64 = count_query
        .build()
        .fetch_one(&state.db)
        .await?
        .try_get("c")
        .unwrap_or(0);
    let rows = data_query
        .push(" ORDER BY u.\"fullName\" ASC LIMIT ")
        .push_bind(ps)
        .push(" OFFSET ")
        .push_bind(skip)
        .build()
        .fetch_all(&state.db)
        .await?;
    let data: Vec<serde_json::Value> = rows.into_iter().map(|r| json!({
        "id": r.try_get::<String,_>("id").unwrap_or_default(),
        "fullName": r.try_get::<String,_>("fullName").unwrap_or_default(),
        "email": r.try_get::<String,_>("email").unwrap_or_default(),
        "phone": r.try_get::<Option<String>,_>("phone").unwrap_or(None),
        "status": r.try_get::<String,_>("status").unwrap_or_default(),
        "createdAt": r.try_get::<chrono::DateTime<Utc>,_>("createdAt").map(|d| d.to_rfc3339()).unwrap_or_default(),
        "coordinatedBatches": r.try_get::<i64,_>("coordinatedBatches").unwrap_or(0),
        "assignedRooms": r.try_get::<i64,_>("assignedRooms").unwrap_or(0),
    })).collect();
    Ok(Json(
        json!({"data": data, "page": page, "pageSize": ps, "total": total, "totalPages": (total as f64 / ps as f64).ceil() as i64}),
    ))
}

async fn admins_create(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Response> {
    require_sa(&auth)?;
    #[derive(Deserialize)]
    struct B {
        email: String,
        #[serde(rename = "fullName")]
        full_name: String,
        password: String,
        phone: Option<String>,
        program: Option<String>,
        section: Option<String>,
    }
    let b: B =
        serde_json::from_value(body).map_err(|_| AppError::BadRequest("Invalid admin.".into()))?;
    if b.email.trim().is_empty()
        || !b.email.contains('@')
        || b.email.len() > 254
        || b.full_name.trim().chars().count() < 2
        || b.full_name.trim().chars().count() > 120
        || !crate::validation::is_valid_password_length(&b.password)
        || b.phone
            .as_deref()
            .is_some_and(|value| value.chars().count() > 40)
        || b.program
            .as_deref()
            .is_some_and(|value| value.chars().count() > 40)
        || b.section
            .as_deref()
            .is_some_and(|value| value.chars().count() > 40)
    {
        return Err(AppError::BadRequest("Invalid admin.".into()));
    }
    let email = b.email.trim().to_lowercase();
    let existing = sqlx::query("SELECT id FROM \"User\" WHERE email=$1")
        .bind(&email)
        .fetch_optional(&state.db)
        .await?;
    if existing.is_some() {
        return Err(AppError::Conflict("Email already exists.".into()));
    }
    let id = Uuid::new_v4().to_string();
    let hash = crate::auth::hash_password_async(b.password).await?;
    sqlx::query("INSERT INTO \"User\" (id,email,\"passwordHash\",\"fullName\",role,status,phone,program,section,\"createdAt\",\"updatedAt\",\"requiredHours\",\"preOjtCompleted\",\"failedLoginCount\",\"mustChangePassword\") VALUES ($1,$2,$3,$4,'ADMIN','ACTIVE',$5,$6,$7,NOW(),NOW(),100,false,0,true)")
        .bind(&id).bind(&email).bind(&hash).bind(b.full_name.trim()).bind(b.phone.as_deref()).bind(b.program.as_deref()).bind(b.section.as_deref()).execute(&state.db).await?;
    crate::audit::write_audit_log(
        &state,
        Some(&auth.0.sub),
        "ADMIN_CREATED",
        "User",
        &id,
        json!({"email": email, "fullName": b.full_name.trim()}),
    )
    .await?;
    let created = sqlx::query("SELECT id,\"fullName\",email,role::text,status::text,\"createdAt\"::timestamptz FROM \"User\" WHERE id=$1").bind(&id).fetch_one(&state.db).await?;
    Ok((StatusCode::CREATED, Json(json!({"admin": {"id": created.try_get::<String,_>("id")?, "fullName": created.try_get::<String,_>("fullName")?, "email": created.try_get::<String,_>("email")?, "role": created.try_get::<String,_>("role")?, "status": created.try_get::<String,_>("status")?, "createdAt": created.try_get::<chrono::DateTime<Utc>,_>("createdAt")?.to_rfc3339()}}))).into_response())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResetUserPasswordInput {
    temporary_password: String,
}

fn validate_temporary_password(password: &str) -> Result<()> {
    if !crate::validation::is_valid_password_length(password) {
        return Err(AppError::BadRequest(
            "Temporary password must be at least 8 characters and no more than 72 UTF-8 bytes"
                .into(),
        ));
    }
    Ok(())
}

fn require_resettable_role(role: &str) -> Result<()> {
    if !matches!(role, "ADMIN" | "STUDENT") {
        return Err(AppError::Forbidden);
    }
    Ok(())
}

async fn reset_user_password(
    State(state): State<AppState>,
    auth: AuthUser,
    Path(id): Path<String>,
    Json(input): Json<ResetUserPasswordInput>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    validate_temporary_password(&input.temporary_password)?;

    let role: String = sqlx::query_scalar(r#"SELECT role::text FROM "User" WHERE id=$1"#)
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(AppError::NotFound)?;
    require_resettable_role(&role)?;

    let hash = crate::auth::hash_password_async(input.temporary_password).await?;
    let mut tx = state.db.begin().await?;
    let target = sqlx::query(
        r#"UPDATE "User"
           SET "passwordHash"=$1, "mustChangePassword"=true, "tokenVersion"="tokenVersion"+1,
               "failedLoginCount"=0, "lockedUntil"=NULL, "updatedAt"=NOW()
           WHERE id=$2 AND role IN ('ADMIN', 'STUDENT')
           RETURNING email, role::text"#,
    )
    .bind(&hash)
    .bind(&id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(AppError::Conflict(
        "Target account changed. Refresh and try again.".into(),
    ))?;
    crate::audit::write_audit_log_tx(
        &mut tx,
        Some(&auth.0.sub),
        "AUTH_TEMPORARY_PASSWORD_SET",
        "User",
        &id,
        json!({
            "email": target.try_get::<String, _>("email")?,
            "role": target.try_get::<String, _>("role")?,
        }),
    )
    .await?;
    tx.commit().await?;

    Ok(Json(json!({
        "ok": true,
        "message": "Temporary password set. User must change it on next sign-in."
    })))
}

#[cfg(test)]
mod reset_user_password_tests {
    use super::*;

    #[test]
    fn only_coordinator_and_student_passwords_can_be_reset() {
        assert!(matches!(
            require_resettable_role("SUPERADMIN"),
            Err(AppError::Forbidden)
        ));
        assert!(require_resettable_role("ADMIN").is_ok());
        assert!(require_resettable_role("STUDENT").is_ok());
    }

    #[test]
    fn temporary_password_requires_eight_characters_and_at_most_seventy_two_bytes() {
        assert!(validate_temporary_password("1234567").is_err());
        assert!(validate_temporary_password("12345678").is_ok());
        assert!(validate_temporary_password(&"é".repeat(7)).is_err());
        assert!(validate_temporary_password(&"é".repeat(36)).is_ok());
        assert!(validate_temporary_password(&"é".repeat(37)).is_err());
    }
}

async fn admins_patch(
    State(state): State<AppState>,
    auth: AuthUser,
    Json(body): Json<serde_json::Value>,
) -> Result<Json<serde_json::Value>> {
    require_sa(&auth)?;
    let admin_id = body
        .get("adminId")
        .or_else(|| body.get("id"))
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AppError::BadRequest("Invalid admin id".into()))?;
    let full_name = body.get("fullName").and_then(serde_json::Value::as_str);
    let email = body
        .get("email")
        .and_then(serde_json::Value::as_str)
        .map(|value| value.trim().to_lowercase());
    let phone = body.get("phone");
    let status = body.get("status").and_then(serde_json::Value::as_str);
    if full_name.is_none() && email.is_none() && phone.is_none() && status.is_none() {
        return Err(AppError::BadRequest(
            "No fields to update were provided".into(),
        ));
    }
    if full_name
        .is_some_and(|name| name.trim().chars().count() < 2 || name.trim().chars().count() > 120)
    {
        return Err(AppError::BadRequest("Invalid full name".into()));
    }
    if email
        .as_deref()
        .is_some_and(|value| value.len() > 254 || !value.contains('@'))
    {
        return Err(AppError::BadRequest("Invalid email address".into()));
    }
    if phone
        .and_then(serde_json::Value::as_str)
        .is_some_and(|value| value.chars().count() > 40)
    {
        return Err(AppError::BadRequest("Invalid phone".into()));
    }
    if status.is_some_and(|value| !matches!(value, "ACTIVE" | "DEACTIVATED" | "SUSPENDED")) {
        return Err(AppError::BadRequest("Invalid admin status".into()));
    }
    let existing = sqlx::query(
        "SELECT id,email,status::text FROM \"User\" WHERE id=$1 AND role::text='ADMIN'",
    )
    .bind(admin_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(AppError::NotFound)?;
    let previous_email: String = existing.try_get("email")?;
    let previous_status: String = existing.try_get("status")?;
    if let Some(email) = email.as_deref().filter(|email| *email != previous_email) {
        if sqlx::query("SELECT id FROM \"User\" WHERE email=$1 AND id<>$2")
            .bind(email)
            .bind(admin_id)
            .fetch_optional(&state.db)
            .await?
            .is_some()
        {
            return Err(AppError::Conflict(
                "An account with this email already exists".into(),
            ));
        }
    }
    let mut tx = state.db.begin().await?;
    if let Some(full_name) = full_name {
        sqlx::query("UPDATE \"User\" SET \"fullName\"=$1,\"updatedAt\"=NOW() WHERE id=$2")
            .bind(full_name.trim())
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(email) = email.as_deref() {
        sqlx::query("UPDATE \"User\" SET email=$1,\"updatedAt\"=NOW() WHERE id=$2")
            .bind(email)
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(phone) = phone {
        sqlx::query("UPDATE \"User\" SET phone=$1,\"updatedAt\"=NOW() WHERE id=$2")
            .bind(phone.as_str())
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(status) = status {
        if matches!(status, "DEACTIVATED" | "SUSPENDED") {
            sqlx::query("UPDATE \"User\" SET status=$1::\"UserStatus\",\"tokenVersion\"=\"tokenVersion\"+CASE WHEN status::text<>$1 THEN 1 ELSE 0 END,\"lockedUntil\"=NULL,\"failedLoginCount\"=0,\"updatedAt\"=NOW() WHERE id=$2").bind(status).bind(admin_id).execute(&mut *tx).await?;
        } else {
            sqlx::query(
                "UPDATE \"User\" SET status=$1::\"UserStatus\",\"updatedAt\"=NOW() WHERE id=$2",
            )
            .bind(status)
            .bind(admin_id)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    let updated = sqlx::query(
        "SELECT id,\"fullName\",email,role::text,status::text FROM \"User\" WHERE id=$1",
    )
    .bind(admin_id)
    .fetch_one(&state.db)
    .await?;
    let action = if status.is_some_and(|status| status != previous_status) {
        "ADMIN_STATUS_CHANGED"
    } else {
        "ADMIN_UPDATED"
    };
    crate::audit::write_audit_log(&state, Some(&auth.0.sub), action, "User", admin_id, json!({"previousStatus": previous_status, "status": updated.try_get::<String,_>("status")?, "fields": body.as_object().map(|obj| obj.keys().cloned().collect::<Vec<_>>()).unwrap_or_default()})).await?;
    Ok(Json(
        json!({"admin": {"id": updated.try_get::<String,_>("id")?, "fullName": updated.try_get::<String,_>("fullName")?, "email": updated.try_get::<String,_>("email")?, "role": updated.try_get::<String,_>("role")?, "status": updated.try_get::<String,_>("status")?}}),
    ))
}
