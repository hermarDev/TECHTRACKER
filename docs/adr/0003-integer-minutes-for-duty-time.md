# ADR 0003: Integer Minutes as Canonical Duty-Time Storage

## Status
Accepted (2026-12-09)

## Context
Previously, `AttendanceLog.recordedHours` and `AttendanceLog.creditedHours` were stored as `Float` (double precision) values rounded to 2 decimal places of an hour (`0.01 h = 36s`) at Time-Out and again at approval—even under `EXACT_MINUTES`. Three 20-minute **Duty Shift**s credited `0.33 + 0.33 + 0.33 = 0.99 h` for 60 minutes worked, allowing summed cent-hour credits to fall short of the 100-hour **Accredited Hours** boundary and block certificate issuance.

## Decision
1. **Canonical Storage**: Replace `AttendanceLog.recordedHours` and `AttendanceLog.creditedHours` in PostgreSQL/Prisma with integer columns `recordedMinutes` and `creditedMinutes` (`Int @default(0)`). Existing rows are backfilled via `ROUND(hours * 60)` in the idempotent script `prisma/sql/migrate_duty_hours_to_minutes.sql` so historical approved credits do not silently shift.
2. **Exact Minute & Quarter-Hour Math**:
   - `EXACT_MINUTES` floors `(timeOut - timeIn)` (after schedule-window capping) to whole completed minutes (`effective_ms / 60_000`).
   - `ROUND_DOWN_15`, `ROUND_UP_15`, and `NEAREST_QUARTER` operate in exact integer 15-minute increments.
   - A `< 60s` shift (`recordedMinutes == 0`) always credits `0` minutes (including under `ROUND_UP_15`) and is ineligible for auto-approval.
3. **Completion Boundary**: `User.requiredHours` and `SystemConfig.requiredPreOjtHours` remain `Float`; completion and certificate eligibility compare `SUM(creditedMinutes) >= ROUND(requiredHours * 60)`.
4. **Additive API & Display**: API responses keep derived `*Hours` fields (`minutes / 60.0`) and add integer `*Minutes` fields (`recordedMinutes`, `creditedMinutes`, `pendingMinutes`, `requiredMinutes`). UI and PDF outputs format durations as `Xh Ym` (e.g. `0h 20m`, `100h 00m`) so visible row sums match totals.

## Considered Options
- **Full-precision `DOUBLE PRECISION` or `NUMERIC` hours with display-only rounding**: Rejected because `DOUBLE PRECISION` still accumulates float noise across shifts and requires epsilon comparisons at the 100-hour boundary, while `NUMERIC` adds decimal conversion overhead without matching the natural 1-minute / 15-minute domain granularity.

## Consequences
- Zero rounding drift at the 100-hour boundary (e.g. `3 × 20m = 60m`, `300 × 20m = 6000m = 100h 00m`).
- Existing databases upgrade cleanly by running `prisma/sql/migrate_duty_hours_to_minutes.sql` before deploying the updated backend.
