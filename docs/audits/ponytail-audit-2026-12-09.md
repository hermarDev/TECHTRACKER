# Ponytail Audit — TechTracker — 2026-12-09

Scope: working tree (uncommitted changes included), audited 2026-12-09.
Checks run: `npm test` 40 passed; `cargo test` 95 passed, 7 DB tests failed only
with PoolTimedOut because local Postgres was down. Integration/E2E not run
(no servers/DB running).

What this repo does: TechTracker records students' 100-hour Pre-OJT duty.
Students punch in/out with photos, submit tasks, and inspect lab rooms.
Coordinators (ADMIN) review records; a SUPERADMIN owns policy. Next.js serves
the UI, a Rust/Axum backend owns the API, Postgres (via Prisma schema) stores
data, and evidence files live on local disk. Load assumed: one college, a few
hundred students, one backend process, campus workstations and phones, one
academic year of data (tens of thousands of attendance rows).

## Must fix

1. **Mail is abandoned after a short SMTP outage** (`backend/src/mail.rs:L79-98,L100-146`)
   - **What this is:** The outbox is a holding table for mail to send. The worker claims 20 rows every 5 seconds and adds 1 to `attempts` before sending.
   - **Problem:** If SMTP refuses connections, each 5-second cycle burns one attempt. After 5 tries (about 25 seconds) the row is never claimed again, and no screen shows or retries it.
   - **Fix:** Count an attempt only after a failed send, or add a next-try time with backoff. Do not raise the claim count the same way.
   - **If we skip it:** Verification and password-reset mail sent during a brief SMTP outage is lost forever. Those students stay `PENDING_VERIFICATION` and cannot sign in.

2. **Five valid attachments cannot be sent together** (`backend/src/main.rs:L128-130`, `backend/src/routes/tasks.rs:L50-59`, `backend/src/storage.rs:L6`)
   - **What this is:** Task rules allow 5 files, each up to 5 MB. The whole request is capped at 12 MB.
   - **Problem:** A student logs a self-task with 5 files of 3 MB each. The UI allows 5 MB per file, so the files pass, but the 15 MB request is rejected before the handler runs.
   - **Fix:** Give only the task submit/self-task routes a larger body limit (about 27 MB). Keep the 12 MB limit elsewhere.
   - **If we skip it:** Valid evidence uploads fail with a generic error, mainly on the self-task form which has no file-count limit.

3. **Password reset does not activate a pending imported student** (`backend/src/import.rs:L40-42`, `backend/src/routes/auth.rs:L445-447,L702-704`)
   - **What this is:** Imported students get one email with two links: verify account, and set password within 24 hours.
   - **Problem:** A student who clicks the password link first sets a password, but the account stays `PENDING_VERIFICATION`. Sign-in is then refused until they also find and click the verify link.
   - **Fix:** In the reset transaction, set pending-verification accounts to `ACTIVE` and clear the verify token.
   - **If we skip it:** Imported students who follow the password link cannot sign in and need staff to rescue the account.

4. **Removed students keep batch-chat access; new students never get it** (`backend/src/routes/messages.rs:L453-454`, `backend/src/routes/admin.rs:L756-771`)
   - **What this is:** A batch conversation copies the batch member list once, at creation. No code ever removes a conversation member.
   - **Problem:** A student moved out of a batch stays a member and can still read and send in that batch's chat. A student moved in is not a member and misses announcements.
   - **Fix:** When a student's `batchId` changes, sync batch-conversation membership; or check current batch membership on read/send for BATCH chats.
   - **If we skip it:** Ex-batch students keep seeing batch messages, and new students silently miss them.

5. **Dashboard "students completed" ignores unaccepted tasks** (`backend/src/routes/admin.rs:L188-213`, `backend/src/duty.rs:L262-278`)
   - **What this is:** Batch progress counts a student complete when approved hours reach the target. The real completion rule also requires all tasks accepted.
   - **Problem:** A student with 100 approved hours and one task still `SUBMITTED` is counted complete on the admin dashboard, but the certificate and PDF stay blocked.
   - **Fix:** Add the same "no task with status other than ACCEPTED" check to the `completedCount` filter.
   - **If we skip it:** Coordinators are told a batch is complete when accreditation is still legally blocked.

## Should fix

6. **Audit failures are silently swallowed** (`backend/src/duty.rs:L463,L601,L687`, `backend/src/routes/tasks.rs:L1169,L1323`)
   - **What this is:** Audit rows are the proof trail for punches and reviews. About 15 call sites end with `.ok()`, which drops any error.
   - **Problem:** If the audit insert fails (for example a DB hiccup right after the punch commits), the action stands with no audit row and no log line. Inside a transaction (all-or-nothing DB changes) the same pattern loses the audit proof while keeping the change.
   - **Fix:** Inside transactions, propagate the error (`?`). After commit, at least log `tracing::error!` so the gap is visible.
   - **If we skip it:** The records this system exists to prove can lack proof exactly when the database is sick.

7. **Staff can list unassigned students but cannot assign them to an existing batch** (`backend/src/routes/admin.rs:L590-597,L694-704,L718-728`)
   - **What this is:** The Students page shows unassigned students to any ADMIN and offers a batch picker. The patch endpoint rejects an ADMIN when the student's current batch is none.
   - **Problem:** An ADMIN picks an unassigned student, chooses their own batch, and gets 403. The same move works through "create new batch" (`L1167-1172`) and the target-batch check (`L726`) already proves the batch is theirs.
   - **Fix:** Allow the patch when the current batch is none and the target batch belongs to the ADMIN.
   - **If we skip it:** The normal assign-to-existing-batch flow fails for coordinators; only SUPERADMIN or new-batch creation works.

8. **One bad import row rolls back the whole import** (`backend/src/import.rs:L234-244,L326,L437-451`)
   - **What this is:** Imports run in one transaction (all-or-nothing). Existing users are checked before the transaction starts; SUPERADMIN batch IDs are not checked at all.
   - **Problem:** A student registers with the same email between the check and the insert, or a SUPERADMIN imports with a wrong batch ID. One row hits a database error and the entire file (hundreds of students) rolls back with a generic 500.
   - **Fix:** Validate the batch exists before the transaction, and handle duplicate-key errors per row (savepoint per row, or re-check inside the transaction).
   - **If we skip it:** One bad or unlucky row loses the whole import and gives the admin no per-row reason.

9. **Import has no row cap and hashes passwords one by one** (`backend/src/import.rs:L47,L246,L286-318`)
   - **What this is:** The 5 MB file cap is the only size limit. Valid passwords are hashed (bcrypt cost 12, roughly 0.3 s each) in a single sequential loop.
   - **Problem:** A file with a password column and 200 new students needs over a minute of hashing before anything is saved. A 5 MB file can also expand to a very large row list held in memory.
   - **Fix:** Cap rows (for example 1,000) with a clear error, in the parser for both CSV and XLSX.
   - **If we skip it:** Large imports hang until client/proxy timeouts, then repeat all the work on retry.

10. **Approve-clean locks every pending record at once** (`backend/src/duty.rs:L692-756`)
    - **What this is:** One click approves all clean pending shifts in scope. It reads them all with `FOR UPDATE` (row lock) into memory, then updates in one transaction.
    - **Problem:** After a neglected backlog of thousands, the click holds locks on all rows until commit. Reviews and corrections on those records stall behind it.
    - **Fix:** Approve in bounded chunks (for example 500 rows per transaction) inside the same request.
    - **If we skip it:** The bigger the backlog, the more the approve-clean button freezes other staff work.

11. **Screen says "In schedule" when the backend flags the punch irregular** (`backend/src/duty.rs:L91-131`, `src/components/attendance/useSmartDutyClock.ts:L104-109,L284`)
    - **What this is:** The backend marks time-in irregular at start + grace. The frontend window ends at end + grace and uses it for auto-select and the "In schedule" label.
    - **Problem:** Schedule 08:00, grace 15. A punch at 08:15 Manila shows "In schedule" on screen but is stored irregular and loses auto-approval.
    - **Fix:** Use the backend cutoff (start + grace) for the late label, or show the backend's warning text instead of recomputing the window.
    - **If we skip it:** Students are told they are on time while the record says late.

12. **Hours are rounded to cent-hours, so the 100-hour boundary can miss** (`backend/src/duty.rs:L162-173,L209-240`)
    - **What this is:** `EXACT_MINUTES` rounding actually rounds to 2 decimal places of an hour, and hours are stored as floats.
    - **Problem:** Three 20-minute shifts credit 0.33 + 0.33 + 0.33 = 0.99 h for 60 minutes worked. Summed cent-hour credits can sit just below the required hours even when total minutes qualify, blocking the certificate.
    - **Fix:** Store credited minutes as an integer and derive hours for display; or keep full precision and round only for display.
    - **If we skip it:** A student at the 100-hour boundary can be refused accreditation over rounding drift, with no visible reason.

13. **Registration details persist on shared PCs** (`src/app/(auth)/register/page.tsx:L24-32`)
    - **What this is:** The form saves name, email, student ID, program, and section to `localStorage` (browser storage that survives closing). Passwords are excluded — good.
    - **Problem:** A student abandons registration on a shared lab PC. The next person opening the form sees the previous applicant's details prefilled.
    - **Fix:** Do not draft email/student ID, or clear the draft when the page is left after a failed/abandoned attempt.
    - **If we skip it:** Personal details leak between users of shared campus workstations.

14. **Missing indexes on the hottest scope queries** (`prisma/schema.prisma` User/TaskAssignment models, `backend/src/duty.rs:L268-294`)
    - **What this is:** Completion checks filter `TaskAssignment` by student and status; batchmate/contact/live-duty queries filter `User` by batch, role, and status.
    - **Problem:** Neither table has an index on those columns, so Postgres scans the full table on dashboard, login-adjacent, and punch-adjacent paths. Fine now; slow after several years of rows.
    - **Fix:** Add `@@index([batchId])` on User and `@@index([studentId, status])` on TaskAssignment (2 lines).
    - **If we skip it:** Every student-facing completion check gets slower as history grows.

15. **Column read errors return blank/zero instead of failing** (`backend/src/routes/tasks.rs:L760`, and ~70 similar `unwrap_or_default` uses in routes)
    - **What this is:** JSON builders read DB columns with a fallback of empty string or 0.
    - **Problem:** After a schema change (rename/retype a column during `db push`), endpoints silently return wrong values — for example task `origin` falls back to `"ASSIGNED"` — instead of erroring where the mismatch is obvious.
    - **Fix:** Propagate read errors in list/detail mappers (`?` is already the pattern in `pre_ojt_records.rs`).
    - **If we skip it:** Schema drift turns into silent data corruption in API responses instead of a loud 500.

## Nice to have

16. **PDF generation runs on the request thread** (`backend/src/routes/attendance.rs:L961-970`, `backend/src/routes/admin.rs:L482-497`)
    - **What this is:** PDF reports are built by synchronous CPU-heavy code inside async handlers.
    - **Problem:** A 10,000-row export blocks one worker while building, stalling concurrent requests on it.
    - **Fix:** Run PDF generation with `tokio::task::spawn_blocking` (already the pattern for password hashing).
    - **If we skip it:** Large exports make the whole app sluggish for everyone else.

17. **Dead completion columns** (`prisma/schema.prisma:L99-100`, `backend/src/routes/admin.rs:L553,L795-801`)
    - **What this is:** `User.preOjtCompleted` and `preOjtCompletedAt` are never written by the Rust backend; reads select them, then overwrite with the live-derived value.
    - **Problem:** Two sources of truth for one fact. A test even sets the column `true` and expects the API to ignore it.
    - **Fix:** Drop both columns and their selects (this repo applies schema with `db push`, so no migration folder stands in the way).
    - **If we skip it:** Future readers keep trusting a column that means nothing.

18. **Password-change cookie drops the Secure flag rule** (`backend/src/routes/profile.rs:L231-235` vs `backend/src/routes/auth.rs:L41-43`)
    - **What this is:** Login sets `Secure` when production **or** the app URL is HTTPS. Password change checks production only.
    - **Problem:** Behind an HTTPS tunnel in development, the refreshed cookie after password change lacks `Secure` while the login cookie had it.
    - **Fix:** Reuse the one `secure_cookie` helper in both places.
    - **If we skip it:** Minor inconsistency; the session cookie is weaker on exactly the response that rotates credentials.

Verdict: Fix 1 and 2 first (mail loss, upload limit), then 3, 4, and 5.
Lean: -14 lines, -0 dependencies possible.
Not checked: Integration/E2E not run (servers/DB down). Not read in full:
most of `admin.rs` report branches, `superadmin.rs` panels beyond
escalation/reset outline, `pdf.rs` internals, `prisma/seed.ts`, most frontend
pages (sampled attendance, tasks, messages, inspections, students, batches,
register), DESIGN/UX docs, and `.worktrees/`.
