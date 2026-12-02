# Security Audit — TechTracker (whole repo)

Date: 2026-12-01
Scope: Next.js 16 (frontend) + Rust Axum (backend), Postgres via SQLx. Read-only review; no code changed.
Auditor: opencode security-and-hardening skill + 5 parallel reviewers.

## Summary
- Critical: 0 (one `npm audit` critical is dev-only, Windows-only, not shipped)
- High: 4
- Medium: 15
- Low: 6
- Confirmed controls: SQL injection, auth/session core, RBAC scoping, file serving, uploads caps, CORS, error handling, secrets hygiene.

## High

### H1. Session cookie `Secure` gated off in shipped compose stack
- `backend/src/routes/auth.rs:457-458`, `backend/src/config.rs:17-22`, `compose.yaml:24-28`
- `is_prod()` requires `APP_ENV`/`NODE_ENV == "production"`; backend service sets neither (only `web` does, line 45). `Set-Cookie` omits `Secure`; session JWT travels over HTTP.
- Fix: emit `Secure` unconditionally, or set `APP_ENV=production` for backend.

### H2. TIME_OUT resurrects REJECTED/ESCALATED attendance into APPROVED
- `backend/src/routes/attendance.rs:1065-1073,1139,1249-1259,961-971`
- `handle_time_out` selects by `id`+`studentId` with no status predicate; auto-approve overwrites status; open-session detection ignores status. Coordinator rejection reversible by student; credits awarded.
- Fix: require existing `PENDING` before update/auto-approve; exclude terminal statuses from open-session lookup.

### H3. Missing security headers (CSP/HSTS/X-Frame-Options/X-Content-Type-Options/Referrer-Policy)
- `next.config.ts` (no `headers()`), `backend/src/main.rs:70-75`
- Clickjacking, no XSS containment, SSL-strip. (Only `files.rs` sets nosniff on file responses.)
- Fix: add headers in Next or one Axum middleware; CSP `default-src 'self'`.

### H4. No TLS terminator in repo
- `compose.yaml:48-49` (plain HTTP on all interfaces), `backend/src/main.rs:81-88`
- Prod `Secure` cookie has no HTTPS to ride on.
- Fix: terminate TLS upstream; set `APP_URL`/`NEXT_PUBLIC_APP_URL` to https origin.

## Medium

### M1. Fail-open hardcoded JWT secret when env detection misses
- `backend/src/config.rs:3,36-46,73-77`
- Default env = "development"; deployed without `APP_ENV`/`NODE_ENV` uses public constant `techtracker-local-dev-secret-change-me` and skips prod validation.
- Fix: fail startup unless secret explicitly provided; dev fallback opt-in only.

### M2. Login timing user enumeration
- `backend/src/routes/auth.rs:306-327,356`
- Unknown email returns immediately; known runs bcrypt.
- Fix: dummy `verify_password` on not-found path.

### M3. Forgot-password timing enumeration
- `backend/src/routes/auth.rs:520-555`
- Same class.
- Fix: equalize work.

### M4. No IP-wide throttling on login (credential stuffing)
- `backend/src/routes/auth.rs:299,309-313,343-354`
- Limiter keyed only on email (20/60s) + per-account lockout.
- Fix: add per-source-IP bucket.

### M5. Escalation has no status-machine guard
- `backend/src/routes/attendance.rs:1536-1544`
- Escalates any record (incl. APPROVED); duplicate OPEN cases.
- Fix: require PENDING + 409; `FOR UPDATE`.

### M6. Duplicate-photo check scoped per student → cross-account evidence replay
- `backend/src/routes/attendance.rs:498-513`
- Hash lookup filtered by `studentId`; another student can reuse identical photo bytes.
- Fix: global hash lookup or per-punch nonce.

### M7. Admin correction bypasses schedule/credit cap
- `backend/src/routes/attendance.rs:1495-1505`
- `correct` recomputes credited from client times, ignoring `resolve_credited_hours` cap and schedule window.
- Fix: route through `resolve_credited_hours(..., recorded, false)`.

### M8. EXIF stripping enforced only client-side
- `backend/src/routes/attendance.rs:854-868`, `backend/src/storage.rs:52-58`
- Server writes raw bytes; no image crate in `Cargo.toml`. Client `SmartDutyClock.tsx:133-162` re-encodes via canvas (bypassable).
- Fix: strip APP1/eXIf server-side before `save_bytes`.

### M9. Unbounded text multipart fields (DoS)
- `backend/src/routes/attendance.rs:822-852`
- `field.text()` no cap for action/scheduleId/attendanceId/shiftDate (photo is capped).
- Fix: use `read_field_capped` + length caps.

### M10. Batch coordinator reassignment not validated
- `backend/src/routes/admin.rs:1146-1155`
- `coordinator_id` accepted without verifying target is active ADMIN/coordinator.
- Fix: validate role == ADMIN/ACTIVE.

### M11. Proxy trust / XFF rotation of rate-limit buckets (hypothesis)
- `backend/src/routes/auth.rs:40-60`
- Trusts XFF for any private/loopback peer; in compose Next peer always trusted. If Next forwards client XFF unchanged, attacker rotates registration IP bucket.
- Fix: trust XFF only from explicit proxy IP allowlist. Verify actual header Next sends.

### M12. No `iss`/`aud` on JWT
- `backend/src/auth.rs:77-81`
- If secret shared with another service, cross-service token accepted.
- Fix: set iss/aud in validation + claims.

### M13. bcrypt cost 10 (below project standard 12)
- `backend/src/auth.rs:26-28`
- Fix: cost 12; rehash on next login.

### M14. npm audit: 12 findings, all dev-only
- 1 critical `cross-spawn` (Windows-only, via eslint/shadcn), 4 high Prisma chain, 7 moderate.
- Reachability: dev/test only. `@prisma/client` unused in `src/`.
- Action: defer with review date; do NOT `npm audit fix --force`.

### M15. (combined with H4) — no additional.

## Low

### L1. Reset/verification tokens in URLs + request-span logging
- `backend/src/routes/auth.rs:537-541,207-230`, `backend/src/main.rs:74`
- `TraceLayer::new_for_http()` records full URI in spans; with `RUST_LOG=debug`, tokens land in logs.
- Fix: `RUST_LOG=info` in prod and/or span maker recording method+path only; or token via POST body/fragment.

### L2. Internal error text returned on JWT signing failure
- `backend/src/routes/auth.rs:433-438` returns `e.to_string()`.
- Fix: generic 500, log details.

### L3. Hardcoded dev JWT secret and dev DB URL in source
- `backend/src/config.rs:3-4`
- Guarded by prod validation; not exploitable in prod.
- Optional: move to `.env.example`.

### L4. `health` endpoint unauthenticated
- `backend/src/routes/mod.rs:200-211`
- Only returns db ok/error; no secret leak. Acceptable.

### L5. Upload filename not capped (low)
- `backend/src/routes/uploads.rs:50`
- `field.file_name()` unconstrained string; low impact.

## Confirmed controls (no finding)
- SQL injection: all queries parameterized (`sqlx` binds/`QueryBuilder::push_bind`); only dynamic SQL is `superadmin.rs:1126` with a hardcoded column constant. `csv_cell` sanitizes formula injection on export.
- Auth: HS256 only (`Validation::default()`), exp enforced, signature verified every request (`middleware.rs:42`); middleware re-reads status/tokenVersion/role/batch from DB every request; logout & reset increment tokenVersion; reset tokens 24-byte CSPRNG, SHA-256 at rest, 1h expiry, atomic single-use claim; old tokens deleted on re-request.
- Mass assignment blocked: registration hardcodes STUDENT/PENDING_VERIFICATION; `RegisterInput` has no role field.
- Password length capped at 72 bytes before bcrypt.
- No token in localStorage/sessionStorage (only UI prefs/theme/camera-mirror); no `dangerouslySetInnerHTML` with user data (only static theme script in `layout.tsx:40-44`); all `target="_blank"` have rel; `EvidencePreview` URLs forced to same-origin `/api/files/*`.
- Cookie: HttpOnly, SameSite=Lax, Path=/, 12h Max-Age; CSRF state changes are POST-only.
- CORS single origin with credentials; prod rejects default app URL.
- Errors: `error.rs:24-47` keeps DB/internal errors server-side, generic body to client.
- File serving: `files.rs` canonicalizes path and checks `starts_with(root)`; `is_safe_key` rejects traversal/absolute/null; access is DB-ownership-checked per key prefix (uploads/attendance/tasks/inspections/messages). Upload keys server-generated with user id prefix; MIME allowlisted via magic bytes; 5 MB cap.
- Upload/import size caps (5 MB); import uses calamine/csv, no XXE.
- PDF uses printpdf (no external renderer/SSRF).
- `.env` untracked; `.gitignore` ignores `.env*` except `.env.example`; no secrets in git history.
- Dependency lockfiles tracked; no install lifecycle scripts.
- RBAC: coordinator batch/room isolation present in admin/attendance/tasks/inspections queries; STUDENT remarks filtered to STUDENT_VISIBLE; internal note insertion restricted to reviewers.

## Not checked / skipped
- Runtime reproduction of timing attacks and deployment logs (M2/M3/L1 code-path confirmed only).
- Full deep RBAC on every admin mutation and every task/inspection state transition beyond sampled handlers.
- Frontend accessibility/overflow/touch targets (UX, not security).
- Schema constraints, unique indexes, backups, retention/deletion end-to-end (not in repo).
- Cargo audit (`cargo audit` not run — tool availability unverified); Rust dependency CVEs not assessed.
- Live SSRF/XSS exploitation; no running app tested.

## Top fix order
1. Secure cookie / APP_ENV in compose (H1, H4, M1) — single config change unblocks prod sessions.
2. Attendance status machine (H2, M5, M6, M7) — prevents rejection→approval bypass.
3. Security headers (H3).
4. EXIF stripping server-side (M8) + unbounded multipart fields (M9).
5. Login IP throttling + timing hardening (M2, M3, M4).
6. JWT iss/aud + bcrypt cost (M12, M13) + dev-secret fail-closed (M1).

No files modified. Ask before applying any fix.
