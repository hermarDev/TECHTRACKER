# TechTracker — 100-Hour Pre-OJT Monitoring System

TechTracker is a web application that monitors and documents a student's **100 hours of Pre-OJT (On-the-Job Training)** duty. It replaces paper-based duty logs with a photo-assisted, auditable digital record: students punch time-in/time-out with evidence photos, complete assigned technical tasks, and run lab unit inspections, while coordinators review, approve, and escalate records. It also tracks a student's readiness for the 100-hour accreditation PDF.

- **Repository:** `hermarDev/TECHTRACKER` (branch `main`)
- **Live frontend:** Next.js 16 (port `3219`)
- **Live API:** Rust (Axum) on port `8080`, fronted by Next.js rewrites
- **UI Showcase & Screenshots:** [docs/UI_SHOWCASE.md](./docs/UI_SHOWCASE.md) · [DESIGN.md](./DESIGN.md) · [UX_GUIDELINES.md](./UX_GUIDELINES.md)

---

## Architecture

```
┌──────────────────────┐         ┌──────────────────────┐
│  Browser (Next.js 16)│ ──────► │  Rust Axum backend   │
│  127.0.0.1:3219      │  /api/* │  127.0.0.1:8080     │
└──────────────────────┘         └──────────┬───────────┘
                                            │ sqlx
                                            ▼
                                  ┌──────────────────────┐
                                  │  PostgreSQL 19        │
                                  │  127.0.0.1:5444      │
                                  └──────────────────────┘
```

- **Next.js** serves the UI only. `src/app/api/**` has been removed; `next.config.ts` rewrites every `/api/*` request to `RUST_BACKEND_URL`, and `RUST_BACKEND_URL` is required in production.
- **Rust Axum** (`backend/`) is the canonical API: auth, profile, attendance, tasks, inspections, messages, notifications, admin, superadmin, uploads, files.
- **Prisma** owns the schema/migrations (`prisma/schema.prisma`); Rust uses sqlx against the same Postgres DB.
- **Storage:** local filesystem under `.storage/` (configurable via `STORAGE_ROOT`).

---

## Roles

TechTracker has **3 account roles** (`SUPERADMIN`, `ADMIN`, `STUDENT`):

| Role | Capabilities |
|---|---|
| **STUDENT** | Punch duty time-in/time-out with evidence photos; view & submit assigned tasks or log unassigned solo/group tasks (with 1-tap teammate confirmation and on-duty check); run open or assigned lab unit inspections; read/write messages and notifications; view attendance history; download accreditation PDF once Pre-OJT is complete |
| **ADMIN** (Pre-OJT Coordinator / Tech Staff) | Assign & review tasks (including unassigned student tasks); manage task categories & presets; review & correct attendance; inspect & review lab rooms; manage batches & students; run reports; view scoped activity logs; message students; escalate records |
| **SUPERADMIN** | System config & policy toggles, admin management, full audit log, rooms/units master configuration, escalations oversight, and system alerts (**no chat access** per charter rule) |

---

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js 16.4.6 (App Router), React 19, Tailwind CSS 4, Base UI (`@base-ui/react`), lucide-react, sonner |
| API | Rust — Axum 0.7, sqlx 0.8, tokio, serde, jsonwebtoken, bcrypt, printpdf, calamine |
| Database | PostgreSQL 19 |
| ORM / migrations | Prisma 6 (schema owner) |
| Testing | Vitest (unit/integration), Playwright (E2E, incl. 430 px mobile), cargo test |
| Tooling | TypeScript 5, ESLint 9, Prettier-equivalent via `cargo fmt` |

---

## Prerequisites

- Node.js 20+ and npm
- Rust toolchain (cargo 1.x) — `rustup`
- PostgreSQL 19 running on `127.0.0.1:5444` (or set `DATABASE_URL`)
- (Optional) `psql`/`pg_isready` for manual DB inspection

---

## Quick start

### 1. Clone & install

```bash
git clone https://github.com/hermarDev/TECHTRACKER.git
cd TECHTRACKER
npm install
```

### 2. Environment

Create `.env` at the repo root (`.env.example` is the template):

```env
DATABASE_URL="postgresql://techtracker:techtracker_dev@127.0.0.1:5444/techtracker?schema=public"
JWT_SECRET="change-me-to-a-32+-char-secret"
RUST_BACKEND_URL="http://127.0.0.1:8080"
NEXT_PUBLIC_APP_URL="http://127.0.0.1:3219"
```

Copy the same file into the Rust backend:

```bash
cp .env backend/.env
```

### 3. Database

```bash
npm run db:push          # apply Prisma schema
npm run db:seed          # seed demo accounts, batches, schedules, tasks
```

### 4. Run the Rust backend (canonical API)

```bash
cd backend
cargo run                # listens on 0.0.0.0:8080
```

### 5. Run the Next.js frontend

```bash
# in another terminal, from the repo root
npm run dev              # http://127.0.0.1:3219
```

### Daily dev: one command

```bash
npm run dev:all    # Postgres (Docker) :5444, Rust :8080, Next :3219
npm run dev:stop   # stop Postgres (keeps data)
```

`dev:all` starts Postgres in Docker, then runs the Rust backend and Next.js natively. `Ctrl+C` stops backend and web; Postgres keeps running until `npm run dev:stop`. On a fresh DB run `npm run db:setup && npm run db:seed` once.

**Access Postgres in Docker**

```bash
npx prisma studio                                         # browser GUI
docker compose exec db psql -U techtracker -d techtracker # SQL shell
# or any GUI client: host 127.0.0.1, port 5444, credentials from .env
```

### Full-Docker smoke test (deployment check only)

```bash
docker compose up --build   # Postgres :5444, Rust :8080, Next :3219
docker compose down         # stop. Never add -v unless you want to wipe pgdata
```

Do not run `--build` in dev/test loops: it is the main cause of Docker disk bloat.

### Docker disk cleanup

```bash
docker builder prune --keep-storage=5GB && docker image prune -f
```

To cap build cache automatically, add `{"builder":{"gc":{"enabled":true,"defaultKeepStorage":"10GB"}}}` to `/etc/docker/daemon.json` and restart Docker.

Open `http://127.0.0.1:3219` and sign in with a demo account (password `TechTrack@2026` for all):

| Role | Email |
|---|---|
| `SUPERADMIN` | `superadmin@aclc-mandaue.edu.ph` |
| `ADMIN` (Coordinator) | `coordinator@aclc-mandaue.edu.ph` |
| `ADMIN` (Tech staff) | `techstaff@aclc-mandaue.edu.ph` |
| `STUDENT` (active) | `edrich.bardilas@student.aclc.edu.ph` |
| `STUDENT` (completed, PDF unlocked) | `joan.inting@student.aclc.edu.ph` |
| `STUDENT` (pending verification) | `pending.applicant@student.aclc.edu.ph` |

---

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Next.js dev server on port 3219 |
| `npm run dev:all` | Start Docker Postgres + Rust backend + Next.js dev server |
| `npm run dev:stop` | Stop the Docker Postgres container (keeps `pgdata` volume) |
| `npm run build` | Production build |
| `npm run start` | Production server on port 3219 |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest unit/integration tests |
| `npm run test:e2e` | Playwright E2E suite (desktop + 430 px mobile) |
| `npm run db:push` | Apply Prisma schema to the DB |
| `npm run db:post-push` | Apply raw SQL that Prisma cannot express (open-shift unique index) |
| `npm run db:setup` | `db:push` then `db:post-push`; use this on a fresh DB |
| `npm run db:seed` | Seed demo data |
| `cd backend && cargo run` | Run the Rust API |
| `cd backend && cargo test` | Rust unit tests |
| `cd backend && cargo clippy --all-targets` | Rust lint |
| `cd backend && cargo fmt --check` | Rust format check |

---

## Testing

- **Vitest** (`tests/**/*.test.ts`) — 97 tests. Integration suites call the Rust API at `RUST_BACKEND_URL` (default `http://127.0.0.1:8080`) and read `EmailOutbox` directly from Postgres. Both must be running.
- **Playwright** (`tests/e2e/*.spec.ts`) — 66 tests (desktop + 430 px mobile). Requires the Next server on `:3219`, the Rust backend on `:8080`, and `DATABASE_URL` in `.env`.
- **Rust** (`backend/`) — 24 unit tests (config, storage keys, MIME, PDF pagination, rate limiter helpers).

Run everything:

```bash
npm test && npm run test:e2e
```

---

## Key features

- **Duty attendance** — photo-assisted time-in/time-out with shift scheduling, irregularity flagging, and a safe (receipt-id) success toast. No GPS is ever requested.
- **Technical tasks** — assigned tasks (`ASSIGNED → IN_PROGRESS → SUBMITTED → RETURNED → ACCEPTED`), resubmission, threaded remarks, and attachments (≤ 5 MB), plus student-logged unassigned solo/group tasks with 1-tap teammate confirmation, on-duty shift anti-cheat, 60-minute duplicate cooldown, and dynamic categories/presets.
- **Lab inspections** — per-unit condition checklist (`FUNCTIONING / NEEDS_MAINTENANCE / NEEDS_REPAIR`) with mandatory defect remarks, photo evidence, reload-safe drafts, configurable open lab inspections (`Assigned` vs `Open Lab` badges), room search/scope filters, and collapsible room grid.
- **Messages** — direct & batch conversations with coordinators, pagination, bounded-height thread scroll, and draft preservation.
- **Notifications & Account** — topbar notification dropdown (mark-read / mark-all-read + `/notifications` archive) and account menu (`/profile`).
- **Activity logs & Governance** — scoped coordinator Activity Logs (`/admin/logs`, CSV export), SuperAdmin global audit log, and configurable system policy toggles.
- **Confirmation safety** — reusable `ConfirmDialog` (`role="alertdialog"`) with action-specific CTAs for destructive and record-locking actions (logout, deactivate admin/batch, decline group task, reset checklist, approve attendance, review inspection, verify student).
- **Accreditation PDF** — downloadable once 100 credited hours and all assigned tasks are accepted.

---

## Project layout

```
Tech_Tracker/
├── src/                    # Next.js frontend only (no API routes)
│   ├── app/                # App Router pages
│   ├── components/         # UI primitives + shell (AppShell, DataTablePagination, …)
│   ├── hooks/              # useDraftForm (draft persistence)
│   └── lib/                # live UI helpers (rbac-policies, hours, task-format)
├── backend/                # Rust Axum API (canonical runtime)
│   └── src/routes/         # auth, attendance, tasks, inspections, messages, …
├── prisma/                 # schema.prisma + seed.ts
├── tests/
│   ├── e2e/                # Playwright suites
│   └── integration/        # Vitest suites
├── docs/                   # STUDENT_UI_AUDIT.md, archive/
├── MIGRATION_TO_RUST.md    # Migration status & run instructions
├── next.config.ts          # rewrites /api/* → Rust backend
└── playwright.config.ts
```

---

## Security posture

- JWT auth with signature + status verification (suspended/deleted users rejected immediately).
- Inputs validated at trust boundaries (zod on Next, validator on Rust); parameterized SQL everywhere.
- File uploads validated for MIME and 5 MB size; storage keys canonicalized inside `STORAGE_ROOT`.
- `/api/files/*` requires auth, rejects path traversal, sets `X-Content-Type-Options: nosniff`.
- Secrets live in `.env` (gitignored); `.env.example` is the only committed template.
- See `docs/STUDENT_UI_AUDIT.md` for the full audit and remediation log.

---

## Notes for contributors

- Rust is the only API implementation. Frontend pages call it through `/api/*` rewrites.
- The frontend and backend must both be running for the E2E suite and for normal development. `docker compose up --build` starts Next, Rust and Postgres together.
- `DB_MAX_CONNECTIONS` controls the Rust pool (default 25). `RUST_BACKEND_URL` is required in production; `APP_URL` or `NEXT_PUBLIC_APP_URL` is required too.
- `backend/target/`, `.next/`, `.storage/`, and `.env*` (except `.env.example`) are gitignored.
- See `MIGRATION_TO_RUST.md` for the completed migration.
