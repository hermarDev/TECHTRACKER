# TechTracker System-Wide UI/UX Modernization — Implementation Plan

Status: **In Progress** (Phase 1 Audit complete; Phase 2 Delegation starting)

## 1. Worktrees, Branches & Isolation

| Role | Branch | Worktree | Next.js Port | Rust Port | Database |
| --- | --- | --- | --- | --- | --- |
| Orchestrator / Integrator (AGY) | `ux/integration` | `../TT-wt/integration` | 3223 | 8083 | `techtracker_integration` |
| Worker 1 (`codex1` — Luna 6 Max Fast) | `ux/codex1-student` | `../TT-wt/codex1` | 3221 | 8081 | `techtracker_codex1` |
| Worker 2 (`codex2` — Luna 6 Max Fast) | `ux/codex2-mgmt` | `../TT-wt/codex2` | 3222 | 8082 | `techtracker_codex2` |

## 2. File Ownership Matrix

- **`codex1` (`ux/codex1-student`)**:
  - `src/components/**`, `src/hooks/**`
  - `src/app/{globals.css,layout.tsx,loading.tsx,page.tsx,dashboard,student,attendance,tasks/**,inspections/**,messages,notifications,profile,(auth)/**}`
  - New files under `src/lib/ux/**`
  - New unit tests `tests/unit/ux-*.test.ts(x)`
  - `docs/ux/contracts/SHARED_COMPONENTS.md`
- **`codex2` (`ux/codex2-mgmt`)**:
  - `src/app/{admin/**,superadmin/**}`, existing `src/lib/*.ts`
  - `backend/**`, `prisma/**`, `scripts/**`
  - `tests/integration/**`, `tests/e2e/**`, `playwright.config.ts`, `vitest.config.ts`
  - `docs/ux/contracts/API_CHANGES.md`
- **AGY (Orchestrator)**:
  - Root `*.md` docs (`DESIGN.md`, `UX_GUIDELINES.md`, `AGENTS.md`, `UI_UX_AUDIT.md`, `IMPLEMENTATION_PLAN.md`)
  - `docs/ux/**` (except the two contract files), `capture.mjs`, PDF report
- **Shared rules**: No new `npm` or `cargo` dependencies without AGY approval. Cross-owner edits are requested via `hc send t1gq` and relayed by AGY.

## 3. Milestones

| Owner | Milestone | Deliverable | Status |
| --- | --- | --- | --- |
| AGY | Setup & Baseline | Worktrees, DBs, 80 before-screenshots, `UI_UX_AUDIT.md`, `IMPLEMENTATION_PLAN.md` | Done |
| `codex1` | M0: Shared Contract | `PageHeader`, `EmptyState`, `FilterBar`/`DataTableToolbar`, `ResponsiveTable`, `StickyActionBar`, `SectionCard`, `KeyValue`, `StatusBadge`, `ConfirmDialog`, safe-area CSS, `SHARED_COMPONENTS.md` | Pending |
| `codex2` | M0: Mgmt & API Audit | Audit admin/superadmin/backend, `playwright.config.ts` env `baseURL`, `API_CHANGES.md` | Pending |
| `codex1` | M1: Navigation | Desktop sidebar/topbar cleanup, mobile bottom nav (≤5 + More), unread badges, 320px/44px fixes | Pending |
| `codex2` | M1: Backend Duty Clock | Additive current-duty/open-session endpoint, idempotent/duplicate protection, Rust tests | Pending |
| `codex1` | M2: Smart Duty Clock | `SmartDutyClock.tsx` on `/student` & `/attendance`, camera-first 2–3 taps, upload fallback, receipt reconciliation | Pending |
| `codex2` | M2: Mgmt Modernization | Consume shared components; modernize Admin & SuperAdmin consoles, queues, filters, tables, exports | Pending |
| `codex1` | M3–M4: Student Modules & QA | Tasks, Lab Audit, Messages, Notifications, Profile, Auth; `ux-*` unit tests; 320–1920px screenshots | Pending |
| `codex2` | M3: Integration & E2E QA | Vitest integration (incl. `RUST_BACKEND_URL` fix), Playwright E2E (2–3 tap attendance, dupes, RBAC, 320/430px), `cargo test`, `clippy` | Pending |
| AGY | Phase 3–4: Integration & Docs | Cross-review, merge to `ux/integration`, full QA + after-screenshots, `DESIGN.md`, `UX_GUIDELINES.md`, `AGENTS.md`, PDF report | Pending |
