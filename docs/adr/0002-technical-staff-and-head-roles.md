# ADR 0002: Technical Staff (`ADMIN`) and Technical Head (`SUPERADMIN`) Role Nomenclature

## Status
Accepted (2026-12-09)

## Context
During Capstone 1 defense review, the panel noted that ACLC College of Mandaue's campus computer laboratory Pre-OJT structure consists of **Technical Staff** supervised by a **Technical Head**, rather than external "Coordinators". Previously, the domain glossary, UI labels, diagrams, and database schema used `Coordinator` / `System Owner` and `Batch.coordinatorId`.

## Decision
1. **Canonical Role Labels**:
   - `ADMIN` is presented as **Technical Staff** (replacing `Coordinator`).
   - `SUPERADMIN` is presented as **Technical Head** (replacing `System Owner`).
   - `Coordinator Scope` is renamed to **Technical Staff Scope**.
2. **Database & API Field Naming**:
   - In `prisma/schema.prisma`, `Batch.coordinatorId` is renamed to `technicalStaffId` (`String? @map("technical_staff_id")`) with relation `technicalStaff` (`"BatchTechnicalStaff"`).
   - PostgreSQL column `"Batch"."coordinatorId"` is renamed to `technical_staff_id` via the idempotent script `prisma/sql/rename_coordinator_to_technical_staff.sql`.
   - JSON API payloads expose `"technicalStaffId"` and `"technicalStaff"`.
   - Underlying enum values (`SUPERADMIN`, `ADMIN`, `STUDENT`) remain unchanged in PostgreSQL and route prefixes (`/superadmin`, `/admin`).

## Consequences
- Documentation, ERDs, Data Dictionary, Prisma schema, PostgreSQL columns, Rust backend, and Next.js UI share consistent domain terminology.
- Existing databases upgrade cleanly by running `prisma/sql/rename_coordinator_to_technical_staff.sql` alongside `prisma/sql/rename_pk_columns.sql`.
