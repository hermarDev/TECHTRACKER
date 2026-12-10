# Coding Standards

Read during code review. Tooling (`eslint`, `tsc`, `cargo clippy`, `cargo test`, `.githooks/pre-commit`) enforces formatting, types, lints, opacity tokens, sibling route imports, and raw `auth.0.role` checks; this file covers judgement calls and cross-file conventions.

## Backend (Rust)

- **Authorization via `ActorScope`**: Route all role, **Batch**, **LabRoom**, **Task**, **Lab Inspection**, **Duty Shift**, and **Evidence** access predicates through `ActorScope` (`backend/src/scope.rs`). Do not add inline `b."coordinatorId"` or role-string SQL filters in route handlers.
- **Typed `Role` enum**: Parse role strings into `scope::Role` at trust boundaries rather than matching raw `"STUDENT"` / `"ADMIN"` / `"SUPERADMIN"` strings.
- **Thin route adapters**: Keep HTTP/multipart parsing and response serialization in `backend/src/routes/`, and domain state transitions + database transactions in dedicated domain modules (`duty.rs`, `lab_inventory.rs`, `scope.rs`). Do not import functions across sibling route modules.
- **Atomic `Evidence` writes**: Commit the database transaction before committing staged `Evidence` objects, and roll back staged objects on transaction failure.

## Frontend (Next.js / TypeScript)

- **Server vs. Client module boundaries**: Keep pure helpers (such as `roleDashboardPath` in `src/lib/types.ts` and `formatMandaueDateTime` in `src/lib/time.ts`) out of `"use client"` modules (`src/lib/workspace-session.tsx`) so Server Components can import them directly.
- **`DESIGN.md` tokens on touched files**: Use opaque semantic tokens (`bg-selected text-selected-foreground`, `bg-destructive-fill`) instead of opacity modifiers (`bg-primary/10`, `bg-destructive/10`), `backdrop-blur`, or `bg-gradient-*`.
- **Worktree subagents**: Place temporary git worktrees under `.worktrees/` (gitignored) rather than `/tmp/` so Turbopack builds and `backend/.env` work without cross-directory symlinks.
