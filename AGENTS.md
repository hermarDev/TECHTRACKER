<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## TechTracker UI/UX & Architecture Rules

Before modifying any frontend route, shared component, or backend contract:

1. Read [DESIGN.md](./DESIGN.md) for Canon tokens, shapes, typography, and no-gradient/no-blur rules.
2. Read [UX_GUIDELINES.md](./UX_GUIDELINES.md) for mandatory attendance/evidence rules (no GPS, no facial recognition, EXIF stripping, 2–3 interactions), 44×44px mobile touch targets, 320–1920px zero-overflow requirements, and role layouts.
3. Reuse shared primitives documented in [docs/ux/contracts/SHARED_COMPONENTS.md](./docs/ux/contracts/SHARED_COMPONENTS.md) (`PageHeader`, `SectionCard`, `StatusBadge`, `EmptyState`, `KeyValue`, `ResponsiveTable`, `DataTableToolbar`, `DataTablePagination`, `StickyActionBar`, `ConfirmDialog`, `SmartDutyClock`) instead of hand-rolling headers, tables, or empty states.
4. Preserve additive API contracts in [docs/ux/contracts/API_CHANGES.md](./docs/ux/contracts/API_CHANGES.md) and RBAC rules (coordinator batch/room isolation; `INTERNAL_STAFF_ONLY` remarks hidden from students).
5. Run the full verification checklist in `UX_GUIDELINES.md` (`lint`, `typecheck`, `npm test`, `npm run build`, `cargo test`, `cargo clippy`, `npx playwright test --workers=1`) before completing work.

## Second Brain

- Before major work: run `big-brain search techtracker`.
- After major work: publish a handoff via `big-brain handoff techtracker <file.json>`.
