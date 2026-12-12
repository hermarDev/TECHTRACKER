# API Changes — Management UX

Compatibility rule: additions only. Existing paths, request fields, status values,
and response fields remain unchanged. Role checks continue to enforce preserved
product scope.

## Implemented: `GET /api/attendance/current-duty`

Student-only endpoint. Uses the authenticated student's current database role and
batch. `serverTime` is an RFC 3339 UTC timestamp; `shiftDate` is the current date
in Asia/Manila (`YYYY-MM-DD`), calculated by the server.

```json
{
  "serverTime": "2026-11-29T03:00:00Z",
  "shiftDate": "2026-11-29",
  "openSession": {
    "id": "attendance-id",
    "scheduleId": "schedule-id",
    "timeIn": "2026-11-29T02:00:00Z",
    "shiftDate": "2026-11-29"
  },
  "schedules": [
    {
      "id": "schedule-id",
      "label": "Morning",
      "startTime": "08:00",
      "endTime": "16:00",
      "graceMinutes": 15,
      "batchId": "batch-id"
    }
  ],
  "creditedHours": 45.5,
  "pendingHours": 3.25,
  "allTasksAccepted": false,
  "canTimeIn": false,
  "canTimeOut": true,
  "warning": null
}
```

- `openSession` is the most recent unclosed attendance record for the student,
  including a record from an earlier Manila date. It is `null` when none exists.
- `schedules` contains active schedules for the student's assigned batch. The
  current schema has no weekday or date-range fields, so “valid” means active and
  batch-matched.
- `creditedHours` totals approved credited hours; `pendingHours` totals recorded
  hours in pending or escalated attendance records. `allTasksAccepted` is true
  when every assigned task is accepted.
- `canTimeIn` is false when an open session exists, no batch is assigned, or no
  active batch schedule exists. It remains true outside the schedule window;
  Time-In is allowed there and recorded as irregular under current policy.
- `canTimeOut` is true only when `openSession` exists.
- `warning` is nullable text for a missing schedule or an out-of-window punch;
  clients display it without replacing server-side validation.
- Missing/invalid session returns `401`; a non-student role returns `403`.
- Duplicate open Time-In submissions return `409` and create no second record.
  Repeated Time-Out remains `409`, protected by the existing row lock.

The backend serializes Time-In requests per student inside a database transaction
and checks for any unclosed session before inserting a new attendance record.

## Implemented: `GET /api/attendance/{id}`

Reads one Duty Shift by its original attendance ID. Returns
`{"attendance":{"id":"attendance-id","status":"PENDING","timeOut":null}}`.
`status` is `PENDING`, `APPROVED`, `REJECTED`, or `ESCALATED`.
`timeOut` is the saved RFC 3339 UTC timestamp or null. Responses are private
and non-cacheable.

The Student who owns the record, the Technical Staff currently assigned to the
record's Batch, and the Technical Head can read it. A missing or out-of-scope
record returns `404`. Missing or invalid authentication returns `401`.

After an uncertain Time-Out submission, confirm the receipt only if this read
returns the original ID, a stored `timeOut`, and status `PENDING` or
`APPROVED`.

## Already supported; no addition planned

- `GET /api/tasks?status=...` filters by assignment status. Accepted values:
  `ASSIGNED`, `IN_PROGRESS`, `SUBMITTED`, `RETURNED`, and `ACCEPTED`.
- `GET /api/notifications` includes `unread`, a caller-scoped unread total that
  does not depend on the current page or `unreadOnly` filter.

Both fields already exist in the Rust API and remain backward compatible.

## Added: `previewOnly` for `POST /api/admin/students/import`

The multipart form may include `previewOnly=true` to parse the uploaded roster
and return `{ "rows": [...] }` without importing or changing any student
records. Omitting the field keeps the existing import behavior unchanged.

## Implemented: `GET /api/messages?conversationId=...`

Optional thread history pagination. Requests without `conversationId` keep the
existing paginated conversation-list response unchanged. With a conversation
ID, `pageSize` defaults to `25` and is capped at `50`; `before` accepts the
opaque cursor returned by the previous history page.

```json
{
  "conversationId": "conversation-id",
  "items": [
    {
      "id": "message-id",
      "conversationId": "conversation-id",
      "senderId": "user-id",
      "body": "Message text",
      "attachmentKey": null,
      "attachmentName": null,
      "attachmentMime": null,
      "attachmentSize": null,
      "createdAt": "2026-11-29T03:00:00Z",
      "sender": { "id": "user-id", "fullName": "Student Name", "email": "student@example.test" }
    }
  ],
  "hasMore": true,
  "nextCursor": "2026-11-29T03:00:00.123456Z~message-id"
}
```

History pages are ordered newest first and use a timestamp plus message ID
cursor so messages with identical timestamps do not get skipped. `nextCursor`
is `null` when no older page remains. The caller must be an `ADMIN`,
`STUDENT`, or `SUPERADMIN` and a member of the requested conversation; non-members receive
`403`, missing conversations return `404`, and invalid page sizes/cursors
return `400`.

## Implemented: `POST /api/admin/attendance/approve-clean`

Admin and SuperAdmin endpoint for one-action review of clean completed shifts.
It approves only `PENDING` records with a Time-Out and `isIrregular = false`.
Admins are scoped to batches they coordinate; SuperAdmins can review all
batches. Credited hours use `SystemConfig.creditRoundingRule`. Each row records
the caller as reviewer, the batch approval remark, and its review time. The
operation writes an `APPROVE_CLEAN_BATCH` audit entry.

```json
{ "approvedCount": 3 }
```

`GET /api/attendance` adds `cleanPendingCount` for Admin and SuperAdmin callers.
It counts all clean pending completed rows within the caller's scope, regardless
of the current page or filters, and supports the review queue's batch action.
`GET` and `PATCH /api/superadmin/config` add `autoApproveCleanAttendance`, a
boolean that defaults to `false`.

## Implemented: `POST /api/admin/attendance/approve-selected`

Admin and SuperAdmin endpoint for atomic all-or-nothing bulk approval of
selected Duty Shift IDs (`{ "ids": string[], "remarks"?: Record<string, string> }`).
Only `PENDING`, closed (`timeOut != null`), non-Irregular (`isIrregular = false`)
Duty Shifts within the caller's scope qualify. If any requested shift is
non-qualifying, no shifts are approved and the endpoint returns `409 Conflict`
with `{ "error": string, "nonQualifying": [{ "id", "studentName", "reason" }] }`.
On success, it credits hours using `SystemConfig.creditRoundingRule`, writes an
`APPROVE_SELECTED_BATCH` audit entry, and returns `{ "approvedCount": number, "ids": string[] }`.

`GET /api/attendance` also includes `creditedMinutes`, `requiredMinutes`, and
`accreditationEligible` on each item's `student` object. The PDF requires an
active Student in the caller's current scope, accepted Tasks, and sufficient
credit from closed, approved Duty Shifts within the caller's scope.

## Implemented: `GET /api/admin/live-duty`

Returns currently open attendance shifts for Admin and SuperAdmin users.
Admins see batches they coordinate; SuperAdmins see active batches. Students
receive `403 Forbidden`. `serverTime` is RFC 3339 UTC, and `shiftDate` and each
item's `shiftDate` use the server's Asia/Manila date.

Optional query parameters:

- `scheduleLabel` matches the schedule label, or `Unscheduled` when an open
  shift has no matching schedule.
- `idleOnly=true` returns only shifts without an active task.

The summary is derived from the same filtered set as `items`; `expectedActiveStudents` remains the full scoped student count.
Open shifts are ordered by `timeIn` descending. Active work is the latest
`IN_PROGRESS` assignment for each student or an `UNASSIGNED` task the student
created today in Asia/Manila.

```json
{
  "serverTime": "2026-11-29T03:00:00Z",
  "shiftDate": "2026-11-29",
  "summary": {
    "onDutyTotal": 2,
    "expectedActiveStudents": 28,
    "priorDayOpenCount": 1,
    "idleCount": 1,
    "bySchedule": [{ "label": "Morning", "count": 2 }]
  },
  "items": [
    {
      "attendanceId": "attendance-id",
      "student": { "id": "student-id", "fullName": "Student Name", "studentIdNo": "STU-001" },
      "batch": { "id": "batch-id", "name": "BSIT Batch 2026-1", "section": "BSIT-4A" },
      "schedule": { "id": "schedule-id", "label": "Morning", "startTime": "08:00", "endTime": "16:00", "graceMinutes": 15 },
      "shiftDate": "2026-11-29",
      "timeIn": "2026-11-29T01:00:00Z",
      "isIrregular": false,
      "isPriorDay": false,
      "isOverdueTimeOut": false,
      "activeTask": { "id": "task-id", "title": "Inspect workstation", "status": "IN_PROGRESS", "origin": "ASSIGNED", "targetLab": "Lab 1" }
    }
  ]
}
```

## Added: `GET /api/messages/contacts` and one-to-one DIRECT reuse

Returns `{ "contacts": [{ "id", "fullName", "email", "role" }] }` for active
message recipients, excluding the caller. Contacts are ordered by role priority
(`SUPERADMIN`, `ADMIN`, `STUDENT`) and then `fullName` ascending. The caller must
be a `STUDENT`, `ADMIN`, or `SUPERADMIN`.

- `STUDENT`: the coordinator of the caller's batch, active batchmates in the
  same batch, and all active `SUPERADMIN` users. Students outside the caller's
  batch are not listed.
- `ADMIN`: active students in batches coordinated by the caller, all other
  active `ADMIN` users, and all active `SUPERADMIN` users.
- `SUPERADMIN`: all active `ADMIN`, `STUDENT`, and other `SUPERADMIN` users.

`POST /api/messages` still returns `201` for a new direct conversation request.
When `type` is `DIRECT` and `recipientIds` has one distinct ID other than the
caller, the API reuses an existing `DIRECT` conversation whose only members are
the caller and that recipient, adds the message, and updates `updatedAt`. Other
requests keep the existing conversation-creation behavior.

## Admin dashboard overview (`GET /api/admin/overview`)

Returns aggregated dashboard metrics for `ADMIN` and `SUPERADMIN`. Technical Staff
results use their coordinated batches, tasks they created or self-logged tasks
in their batches, and rooms assigned to them. SuperAdmins see system-wide totals.

- Student and batch counts are `studentsTotal`, `studentsPending`, and `batchesTotal`.
- Attendance counts are `attendancePending` and `attendanceEscalated`. Hour totals
  are `dutyHours` (recorded), `creditedHours` (approved), and `pendingHours`
  (recorded on pending or escalated attendance).
- Task counts are `tasksTotal`, `tasksPendingReview` (distinct tasks with a
  submitted assignment), and `assignmentsTotal`.
- Inspection and defect counts are `inspectionsTotal`, `inspectionsPendingReview`,
  `defectRooms`, and `flaggedUnits`.
- `dailyActivity` covers the last seven Asia/Manila calendar days, oldest first.
  Each entry has `date` (`YYYY-MM-DD`), `completed` (approved records), `open`
  (records without Time-Out), and `hours` (approved credited hours).
- `batchDutyProgress` contains `batchId`, `batchName`, `totalStudents`,
  `completedCount`, `avgHours`, and `targetHours` for each batch. Completion uses
  each student's required hours, and `targetHours` is the configured default.

## Unassigned student filter (`GET /api/admin/students?unassigned=true`)

The optional `unassigned=true` filter returns students whose `batchId` is `null`.
Technical Staff can use it to find students eligible for placement into a batch.
The filter applies to the `data` page and pagination totals alongside existing
filters such as `status=ACTIVE`. Omitting it or passing `false` uses the default
directory scope, which limits coordinators to batches they coordinate.

## Active task filter (`GET /api/tasks?activeOnly=true`)

The optional `activeOnly=true` filter returns tasks with a matching `ASSIGNED`,
`IN_PROGRESS`, or `RETURNED` assignment. For a student, the matching assignment
must belong to that student. Existing role scope and pagination still apply.
An explicit `status` parameter takes precedence. Omitting `activeOnly` or
passing `false` keeps the default task listing behavior.

## Derived overdue queue (`GET /api/tasks?status=OVERDUE`)

`status=OVERDUE` is a derived filter: the task deadline is in the past and at
least one assignment is `ASSIGNED`, `IN_PROGRESS`, or `RETURNED`. For a student,
the matching assignment must belong to that student. Scope, `origin`, `search`,
and pagination apply to the filtered result; deep links and page changes use
the same queue.

## Technical Staff audit CSV export (`GET /api/admin/audit/export`)

Streams a formula-neutralized CSV export (`attachment; filename="audit.csv"`) of
audit log entries matching `search`, `entityType`, and `action` filters. Available
to `ADMIN` and `SUPERADMIN`; `ADMIN` callers are scoped to their own entries and
students in their coordinated batches, matching `GET /api/admin/audit`.

## Executive overview batch status (`GET /api/superadmin/overview`)

Adds `activeBatchCount` alongside `batchCount`. Access remains limited to the Technical Head.

## Printable Pre-OJT records (`GET /api/pre-ojt-records/:kind`)

Supported kinds are `daily-time-record`, `ojt-log`, and `certificate`. Responses
contain `{ student, generatedOn, document }` and use `Cache-Control: private, no-store`.
The `student` fields are `fullName`, `studentIdNo`, `program`, `section`, and
`batchName`. `generatedOn` is an Asia/Manila date (`YYYY-MM-DD`).

- **Daily Time Record.** `document.entries` contains `id`, `shiftDate`, `timeIn`,
  nullable `timeOut`, `status`, `recordedMinutes`, `creditedMinutes`, `recordedHours`,
  and `creditedHours` for each Duty Shift. Credited time is zero until approval.
  Shift dates are plain dates and timestamps are RFC 3339.
- **OJT Log.** `document.entries` contains `id`, `activityAt`, `title`, `category`,
  nullable `summary` from the latest submission, and `status` for each started
  or submitted Task assignment. The response has no review remarks or Evidence.
- **Certificate of Completion.** `document` contains `creditedMinutes`,
  `requiredMinutes`, `creditedHours`, `requiredHours`, `firstShiftDate`, and
  `lastShiftDate`. A certificate requires an active Student, enough approved credit
  (in integer minutes) from closed shifts in the caller's scope, and acceptance of
  all the Student's assigned Tasks. Ineligible requests return `409`.

Every `document` includes its `kind`. Students default to their own record and cannot
request another Student's record. Staff must supply `studentId`. Technical Staff can
select Students in their current batches only, and historical attendance and Tasks
remain scoped. The Technical Head can select any Student. Missing or out-of-scope
Students return `404`, a missing staff selection returns `400`, and unauthenticated
requests return `401`. The browser view prints the selected document or saves it as PDF.

## Integer-minute duty time fields (ADR 0003)

To eliminate cent-hour float drift at the 100-hour boundary, `AttendanceLog` stores
canonical integer minutes (`recordedMinutes`, `creditedMinutes`). Existing `*Hours`
fields remain in all responses as derived 2-decimal values (`minutes / 60`), alongside
additive integer `*Minutes` fields:

- Attendance records (`GET /api/attendance`, `POST /api/attendance/*`, `PATCH /api/attendance/*`):
  add `recordedMinutes` and `creditedMinutes`.
- Current duty summary (`GET /api/attendance/current-duty`):
  add `creditedMinutes` and `pendingMinutes`.
- Technical Staff dashboard (`GET /api/admin/overview`):
  add `dutyMinutes`, `creditedMinutes`, and `pendingMinutes`.
- Pre-OJT records (`GET /api/pre-ojt-records/daily-time-record`, `/certificate`):
  add `recordedMinutes`, `creditedMinutes`, and `requiredMinutes`.

## Escalation Case rulings and Lab Inspection reviews

- `PATCH /api/superadmin/escalations` accepts `APPROVED` and `DISMISSED` with a non-empty ruling note. Historical `UPHELD` cases remain available through `GET /api/superadmin/escalations?status=UPHELD`.
- Approval of a case with a missing source Duty Shift returns `400` with `{"error":"Source record missing"}`. A documented rejection closes the case and notifies the Student.
- Escalation Case ruling and Lab Inspection review receipts confirm committed writes, including their respective audit entries.

## Lab Inspection submission (`POST /api/inspections`)

- Submit each current room unit exactly once. A mismatch returns `409` with
  `error`, `rosterChanges` (entries with `unitId`, nullable `unitCode`, and
  `kind` of `missing`, `extra`, or `duplicate`), and `roomUnits` (the current
  roster, with `id`, `unitCode`, and `condition`). Deleted, unknown, and
  out-of-scope unit IDs return a null code.
- The optional client-generated `retryId` is scoped to the inspector and room.
  Keep it stable for a draft. The initial committed submission returns `201`.
  A replay returns `200` with the existing `inspection` and performs no writes.
- A supplied `photoKey` must refer to existing JPEG, PNG, or WebP Evidence
  uploaded by the inspector. The API rejects missing or invalid Evidence with
  `400`. Image type is verified from the stored bytes.

## Performance & Bounded Payloads (Issue #51)

- `GET /api/notifications`: accepts `category` (`ALL`, `ATTENDANCE`, `TASKS`, `INSPECTIONS`, `ESCALATION`, `SYSTEM`) filtered in SQL, accepts `pageSize=5`, and returns exact integer `totalPages`.
- `GET /api/superadmin/escalations`: accepts `status=RESOLVED` (`APPROVED`, `UPHELD`, `DISMISSED`). `GET /api/superadmin/escalations/:id` returns `{ escalation, linkedRecord }` for the Technical Head.
- `GET /api/messages`: inbox list returns the latest message (`rn = 1`) per conversation; `GET /api/messages?studentId=...` returns `{ conversation }` for direct conversation lookup.
- `GET /api/inspections`: list rows return `itemCounts` (`{ total, functioning, maintenance, repair, photos }`) instead of full `items` arrays (`GET /api/inspections/:id` continues returning full `items`).
- `GET /api/files/*key`: streams Evidence via `ReaderStream` with `ETag`, `Cache-Control: private, max-age=300`, and `304 Not Modified` support for `If-None-Match`.

## Technical Staff deactivation

`PATCH /api/superadmin/admins` returns HTTP `409` when a deactivation would
leave active Batches or Lab Rooms assigned to the account. The response includes
`error`, `activeAssignedBatchCount`, and `activeAssignedLabRoomCount`. A rejected
request leaves the account and its credentials unchanged.

## Institutional notifications

`GET /api/notifications` now includes `ATTENDANCE` for approved, rejected, and
corrected Duty Shifts, and `INSPECTION` for every submitted Lab Inspection with
assigned Technical Staff. The inspection notification gives the flagged unit
count. `MESSAGE` is sent to each other conversation member if they have no
unread message notification for that conversation. `SYSTEM_ALERT` is sent to
each active Technical Head when an account reaches the sign-in lockout threshold.

## Duty Shift history when a Schedule changes

A Schedule keeps its ID when Technical Staff update its window. Each new Duty
Shift saves the evaluated Schedule start, end, and grace at Time-In. Time-Out,
open-shift warnings, and corrections use the saved window. Per-student,
per-Manila-date Schedule completion continues to use the stable Schedule ID.

A correction keeps the original Manila Duty Shift date. A Time-In on another
Manila date returns `400` without changing the record. Time-Out may fall on a
later date and remains subject to the saved Schedule window. Within the same
Student's records, duplicate Schedule completion or an overlapping Duty Shift
returns `409`. A correction that removes Time-Out from an approved record
returns `400`.

During a coordinated rollout, stop old backend writers, run `prisma db push`
against the intended database, apply `npm run db:post-push`, then start the
new backend. The backfill copies the currently available window for linked
legacy rows with no saved window and leaves stored minutes untouched. A repeat
run preserves existing snapshots. Schedule edits also backfill linked legacy
rows in their write transaction. Windows overwritten before the upgrade
cannot be reconstructed by the backfill.
