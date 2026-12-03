# SuperAdmin & Admin Dashboard Redesign — Implementation Plan

## Goal
Separate **SuperAdmin (institutional oversight)** from **Admin / Coordinator (daily operations)** with actionable queues, zero-dependency operational visualizations, 100-hour batch progress, and bulk task assignment from Live Duty — while preserving `DESIGN.md` (solid fills, no gradients, no blur, WCAG AA), `UX_GUIDELINES.md` (`320px–1920px` zero overflow, `44×44px` mobile touch targets), and additive API contracts (`docs/ux/contracts/API_CHANGES.md`).

---

## Phase 1 — Backend Additive Metrics + Shared Chart Primitives

### 1.1 Backend Additive Fields
- **`backend/src/routes/superadmin.rs` (`overview` -> `GET /api/superadmin/overview`)**:
  - Keep all existing fields (`usersByRole`, `batchCount`, `inspectionCount`, `escalationsByStatus`, `priorDayOpenCount`, `personalUnreadNotifications`, `systemUnreadNotifications`, `unreadNotifications`).
  - Add:
    - `dailyActivity`: last 7 `Asia/Manila` days `{ date: string, completed: number, open: number, hours: number }[]`.
    - `inspectionOutcomes`: `{ functioning: number, maintenance: number, repair: number }` (aggregated from `lab_unit` or latest inspection items).
    - `taskCompletion`: `{ done: number, inProgress: number, pending: number }` (from `task` / `task_assignment` statuses).
- **`backend/src/routes/admin.rs` (`reports` -> `GET /api/admin/reports?type=duty-hours`)**:
  - Keep all existing fields (`items`, `sum`, `truncated`, `total`, `page`, `pageSize`).
  - Add:
    - `dailyActivity`: last 7 `Asia/Manila` days `{ date: string, completed: number, open: number, hours: number }[]` scoped to the coordinator's assigned batches (all batches for `SUPERADMIN`).
    - `batchDutyProgress`: `{ batchId: string, batchName: string, avgHours: number, targetHours: number, completedCount: number, totalStudents: number }[]` (targetHours = `100`, computed from server-verified approved hours).

### 1.2 Frontend Shared Primitives
- **Create `src/components/shell/DashboardCharts.tsx`**:
  - `MiniBarChart`: zero-dependency CSS/SVG 7-day vertical bar chart with solid fills (`bg-primary`, `bg-warning`), `tabular-ledger` axis/value labels, empty state when all zeros, and keyboard/screen-reader summary (`aria-label`). No gradients, no blur, no external chart library.
  - `OutcomeProgressBar`: horizontal segmented/progress bar with `tabular-ledger` counts, percentage/target readout, and clickable row/segment support.

---

## Phase 2 — SuperAdmin Overview (`src/app/superadmin/page.tsx`)

1. **Header & Export**:
   - Move `Export CSV` into `PageHeader` actions (keep existing CSV columns + additive metrics).
2. **4 Clickable KPI Cards** (separate `SectionCard` / card tiles in a `grid-cols-2 lg:grid-cols-4` layout; no fake `%` deltas):
   - `Students` -> `/superadmin?tab=students` (or `/admin/students`)
   - `Coordinators` -> `/superadmin?tab=admins`
   - `Batches` -> `/superadmin?tab=batches`
   - `Inspections` -> `/admin/inspections` (or inspections route)
3. **Action Center** (replaces passive "Requires attention"):
   - Clickable priority rows with counts:
     - `Prior-day unclosed sessions` (`priorDayOpenCount`) -> `/superadmin?tab=live-duty` (or `/admin/attendance`)
     - `Open escalations` (`openEscalationsCount`) -> `/superadmin?tab=escalations`
   - Remove passive unread notifications row (already owned by topbar bell).
4. **Operational Charts Row** (`grid gap-5 lg:grid-cols-2`):
   - `Attendance activity (7 days)` using `MiniBarChart` (`dailyActivity`).
   - `Lab inspection outcomes` + `Task completion` using `OutcomeProgressBar`.
5. **Recent System Activity**:
   - Fetch top 5 entries from `GET /api/superadmin/audit?page=1&pageSize=5`.
   - Render compact 5-row activity list + `View audit trail` link to `/superadmin?tab=audit`.

---

## Phase 3 — Admin / Coordinator Overview (`src/app/admin/page.tsx`)

1. **Pending Reviews Queue** (top priority):
   - Clickable rows with counts deep-linking to their filtered queues:
     - `Attendance reviews pending` -> `/admin/attendance`
     - `Lab inspections pending` -> `/admin/inspections` (or `/inspections`)
     - `Task submissions awaiting review` -> `/admin/tasks`
     - `Student verifications pending` -> `/admin/students`
   - Remove redundant Quick Action buttons that duplicate the sidebar.
2. **100-Hour Duty Progress by Batch**:
   - Render `batchDutyProgress` with `OutcomeProgressBar` (`avgHours / 100 hrs` + `completedCount / totalStudents completed`).
   - Clicking a batch navigates to `/admin/students?batchId=<id>`.
3. **Weekly Duty Hours Chart**:
   - `MiniBarChart` showing 7-day approved/logged duty hours (`dailyActivity`).
4. **Compact Live Duty Card**:
   - Summary counters (`Active today`, `Prior-day open`, `Idle`) + top 5 active/idle students from `/api/admin/live-duty` + `Open Live Duty` CTA link to `/admin/live-duty` (or `/admin/attendance` tab) instead of embedding the full table on Overview.

---

## Phase 4 — Bulk Task Assignment in Live Duty (`src/components/attendance/LiveDutyPanel.tsx`)

1. **Multi-Select Queue Controls**:
   - Add row selection checkboxes (`min-h-11 min-w-11` hit area on mobile) + `Select all visible` toggle.
   - Add sticky action bar (`StickyActionBar` or sticky bar) showing `N selected` + `Assign task` + `Clear`.
2. **Bulk Assign Dialog**:
   - Reuse existing task assignment form fields (title, description, priority, lab room, due date).
   - Submit via `Promise.allSettled` calling existing `POST /api/tasks` per selected student (preserving server eligibility & conflict checks).
   - Report exact success/failure summary (`Assigned to X of Y students`; list any failed student names + server reasons) without rolling back succeeded tasks.

---

## Verification Checklist
1. `cd backend && cargo fmt --check && cargo clippy -- -D warnings && cargo test`
2. `npm run typecheck && npm run lint && npm run build`
3. `npm test` (unit + integration)
4. `npx playwright test --workers=1` (desktop + `320px` mobile zero-overflow and `min-h-11` touch targets across `/superadmin`, `/admin`, and `LiveDutyPanel` bulk assign).
