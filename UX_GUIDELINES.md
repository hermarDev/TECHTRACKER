# TechTracker UX Guidelines

Mandatory UX and interaction rules for all TechTracker routes, roles, and future frontend/fullstack changes.

## 1. Core Principles

- **Fewer clicks, safe defaults:** Pre-select the active/next valid shift and server `Asia/Manila` date. Never force repetitive inputs when the server already knows the context.
- **Server-confirmed feedback:** Never display optimistic success before the server returns a confirmed receipt or updated record. Keep persistent inline errors (`role="alert"`) visible until resolved.
- **Role-specific layouts:**
  - **Student (`/student`, `/attendance`, `/tasks`, `/inspections`, `/messages`, `/notifications`, `/profile`):** Smart Duty Clock on both Home and Attendance; mobile primary bottom nav includes Home, Duty, Tasks, Chat, and More.
  - **Technical Staff / Admin (`/admin/*`):** Review queues prioritized by pending/flagged work; mandatory remarks on rejection/return; mandatory justification + before/after preview on time corrections.
  - **SuperAdmin (`/superadmin`, `/messages`):** Modular panels (`AdminsPanel`, `BatchesPanel`, `RoomsPanel`, `AlertsPanel`, `EscalationsPanel`, `ConfigPanel`, `AuditLogView`) plus full direct and batch messaging access.
  - **Pending (`/dashboard`):** Clear pending-verification state; never fire authenticated student API calls that produce 401 console noise.

## 2. Attendance & Evidence Rules (Non-Negotiable)

- **Target 2–3 interactions:**
  1. Tap primary contextual action (`Time In` or `Time Out`) -> camera capture sheet opens immediately.
  2. Tap `Capture & Time In` / `Capture & Time Out` (or choose ≤5 MB JPEG/PNG/WebP fallback).
- **Privacy & Integrity:**
  - Photo evidence is mandatory on both Time-In and Time-Out.
  - Client re-encodes file-picker images via offscreen canvas to strip EXIF/GPS metadata before upload.
  - **No GPS, no geofencing, no facial recognition, no auto-capture.**
  - Synchronous in-flight submission lock (`submitLockRef`) prevents duplicate clicks during `canvas.toBlob` and `fetch`.
  - Server enforces `FOR UPDATE` serialization and returns `409` on duplicate punches; client reconciles state from `/api/attendance/current-duty`.

## 3. Responsive, Touch Targets & Accessibility

- **Zero horizontal overflow:** Every route must pass `document.documentElement.scrollWidth <= window.innerWidth` from `320px` to `1920px`.
- **44×44px mobile touch target floor:** All interactive controls (`Button`, `Input`, `SelectTrigger`, `DropdownMenuItem`, tabs, pagination, icon buttons) must be at least `44px` (`min-h-11` / `min-w-11`) below `lg` (`1024px`).
- **Tables on mobile:** Use `ResponsiveTable` so desktop renders a `<table>` and `< md` renders stacked cards without horizontal clipping.
- **Safe areas:** Respect `env(safe-area-inset-bottom)` on mobile bottom navigation and `StickyActionBar`.
- **Accessibility:** Keyboard-accessible controls, visible focus rings, `aria-pressed` on toggle button groups, descriptive `aria-label` on icon-only buttons, and `prefers-reduced-motion` support.

## 4. Shared Primitives & Canon Restraint

- Always compose from `src/components/shell/` (`PageHeader`, `SectionCard`, `StatusBadge`, `EmptyState`, `KeyValue`, `ResponsiveTable`, `DataTableToolbar`, `DataTablePagination`, `StickyActionBar`, `ConfirmDialog`) and `src/components/attendance/SmartDutyClock.tsx`.
- Follow `DESIGN.md`: no decorative gradients, no `backdrop-blur` glassmorphism, no redundant headings or competing CTAs.

## 5. Pre-Merge Verification Checklist

1. `npm run lint` — 0 errors
2. `npm run typecheck` — 0 errors
3. `npm test` — all Vitest unit + integration tests pass
4. `npm run build` — production Next.js build succeeds
5. `(cd backend && cargo fmt --check && cargo clippy -- -D warnings && cargo test)` — all Rust checks pass
6. `npx playwright test --workers=1` — desktop + mobile E2E pass
