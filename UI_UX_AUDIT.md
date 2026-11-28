# TechTracker System-Wide UI/UX Audit

Date: 2026-11-29
Baseline Commit: `ded9d9b` (branch `main`)
Evidence: `docs/ux/screenshots/before/metrics.json` (80 screenshots across `public`, `student`, `pending`, `admin`, `superadmin` at 390px and 1440px, light and dark), `docs/STUDENT_UI_AUDIT.md`, `TechTracker_Attendance_UI_UX_Redesign.pdf`, `TechTracker UI_UX Redesign Layout Specification.pdf`, and static inspection of `src/app/**`, `src/components/**`, and `backend/src/**`.

Note: `graphify` CLI was checked (`graphify --help`), and no pre-built `graphify-out/graph.json` exists in the repository; static inspection and Playwright runtime capture were used instead.

---

## 1. Baseline Runtime Metrics (`before/metrics.json`)

| Metric | Baseline Value | Notes |
| --- | --- | --- |
| Total baseline screenshots | 80 | 390px & 1440px light (all roles/routes) + 390px dark (4 key routes) |
| Horizontal overflow (`scrollWidth > clientWidth`) | 0 at 390px/1440px | 320px/360px not yet tested at baseline |
| Mobile pages with `< 44px` touch targets | **42 / 42** mobile captures | Every mobile route fails 44×44px target check |
| Console errors | 4 | `pending/pending-home` fires 2× `401 Unauthorized` at 390px and 1440px |
| Student Time-In estimated interactions | **9** | Target: **2–3** interactions |
| `eslint` baseline | 2 errors | `AppShell.tsx` (`react-hooks/set-state-in-effect`) |

---

## 2. Module / Role / Route Matrix

| Module | Route(s) | `PUBLIC` | `PENDING` | `STUDENT` | `ADMIN` | `SUPERADMIN` |
| --- | --- | --- | --- | --- | --- | --- |
| Landing & Auth | `/`, `/login`, `/register`, `/forgot-password`, `/reset-password` | Yes | Yes | Redirect | Redirect | Redirect |
| Role Router | `/dashboard` | Redirect | Pending view | `/student` | `/admin` | `/superadmin` |
| Student Home | `/student` | No | 401 errors | Yes | No | No |
| Student Attendance | `/attendance` | No | No | Yes | No | No |
| Student Tasks | `/tasks`, `/tasks/[id]` | No | No | Yes | No | No |
| Lab Audit (Inspections) | `/inspections`, `/inspections/[roomId]` | No | No | Yes | Yes | Yes |
| Chat / Messages | `/messages` | No | No | Yes | Yes | **Blocked (RBAC)** |
| Notifications / Alerts | `/notifications` | No | No | Yes | Yes | Yes |
| Account Settings | `/profile` | No | No | Yes | Yes | Yes |
| Admin Dashboard | `/admin` | No | No | No | Yes | Redirect/Admin |
| Admin Attendance Review | `/admin/attendance` | No | No | No | Yes | Yes |
| Admin Tasks | `/admin/tasks`, `/admin/tasks/[id]` | No | No | No | Yes | Yes |
| Batches & Schedules | `/admin/batches` | No | No | No | Yes | Yes |
| Student Directory & Import | `/admin/students` | No | No | No | Yes | Yes |
| Reports & Exports | `/admin/reports` | No | No | No | Yes | Yes |
| Activity Logs | `/admin/logs` | No | No | No | Yes | Yes |
| SuperAdmin Console | `/superadmin` | No | No | No | No | Yes |

---

## 3. System-Wide Findings & Severity

### P0 — Critical Functional & UX Blockers
1. **Student Attendance Friction (9 taps vs 2–3 target)** (`src/app/attendance/page.tsx`):
   - Shift and date selectors begin empty; students repeatedly pick the same shift and today's date.
   - Competing evidence actions ("Open Camera" vs "Choose File") plus a separate "Confirm Time-In" button.
   - Time-Out action sits inside history rows rather than the active-session card, and requires a photo selected in the top card without clear proximity or per-row busy feedback.
   - Active duty indicator depends on paginated history items rather than an authoritative server `current-duty` state.
   - No quick attendance widget on `/student` Home.
2. **Broken Student Flows** (from `docs/STUDENT_UI_AUDIT.md` + inspection):
   - `useDraftForm.clearDraft()` wipes `localStorage` but does not reset React `values`, leaving submitted text in composers/forms.
   - Task `status` filter sends `?status=` that is ignored by backends; `tasks/[id]` "Start task" does not check `response.ok`; completion form stays enabled regardless of status.
   - Messages list is capped at 5 newest messages with no load-older/polling; empty state tells students to "Use New Conversation" when students cannot create conversations.
   - Notification unread badge counts only the first page/50 items instead of server total unread.
   - Pending user visiting `/student` triggers 2× `401 Unauthorized` console errors.

### P1 — Navigation, Touch Targets, Accessibility & Consistency
3. **Mobile Touch Targets < 44×44px on All 42 Mobile Captures** (`metrics.json`):
   - `ThemeToggle` buttons measure `32×44px` on mobile.
   - `AppShell` notification bell button measures `40×40px` (and compresses to `18–33×40px` when breadcrumbs/actions crowd the topbar).
   - `student/tasks` links (`304×18px`), `messages` textarea (`206×40px`), `admin/students` filter input (`199×36px`), `admin/reports` trigger (`316×40px`), `superadmin` tabs (`104×37px`).
4. **Mobile Navigation & Terminology**:
   - Student mobile bottom nav places `Chat` (core daily feature) in the "More" overflow sheet instead of the primary 5-item bar.
   - `Attendance` vs `Duty` terminology differs between sidebar and mobile shortLabel.
5. **Inconsistent Page Headers, Empty States, Filters & Tables**:
   - Pages hand-roll `<h1>` headers, filter bars, empty states, and tables inconsistently; empty states mask fetch errors or active filters.
   - `AppShell.tsx` has 2 `eslint` `react-hooks/set-state-in-effect` errors.
6. **Dense & Monolithic Management Views**:
   - `src/app/superadmin/page.tsx` is 2,110 lines in a single file with 7 subsystems, causing maintenance risk and dense mobile layouts.
   - `src/app/admin/attendance/page.tsx` (605 lines) requires multi-step modals/row-by-row actions without streamlined inline remarks or fast keyboard-friendly review.
   - `tests/integration/domain-c.test.ts` hardcodes `127.0.0.1:8080` instead of `RUST_BACKEND_URL`.

### P2 — Visual & Polish Gaps
7. **Landing & Auth Polish** (`TechTracker UI_UX Redesign Layout Specification.pdf`):
   - Standardize auth primary CTAs to full-width, wire `emailError` field-level feedback, add password requirements hint on `/register`, and keep `PublicHeader` to a single `Sign in` CTA + `ThemeToggle`.
8. **Timestamps & Numeric Alignment**:
   - Unify `en-PH` date/time formatting and apply `JetBrains Mono` (`tabular-nums`) consistently to duty clocks, hours, IDs, and ledger tables.

---

## 4. Preserved Business Rules (Non-Negotiable)

- **Mandatory Photo Evidence**: Required on both Time-In and Time-Out (camera-first + ≤5MB upload fallback). **No GPS, no geofencing, no facial recognition, no auto-capture.**
- **Authoritative Server State**: Server timestamps (`Asia/Manila`), schedule window validation, irregularity flagging, duplicate-punch protection, and receipt confirmation. Never show success before server confirms.
- **RBAC & Isolation**: `SUPERADMIN` blocked from `/messages`; `ADMIN` scoped to assigned batches/rooms; `PENDING` blocked from active student routes; `INTERNAL_STAFF_ONLY` remarks never exposed to students.
- **Approvals & Audit**: Mandatory remarks on attendance reject/approve and task return; mandatory justification + before/after preview on attendance correction; escalation to SuperAdmin; immutable audit logs; credited vs pending hours separation; accreditation PDF lock rules.
