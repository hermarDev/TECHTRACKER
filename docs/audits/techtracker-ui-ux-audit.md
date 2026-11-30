# TechTracker UI/UX and Workflow Efficiency Audit

**Audit date:** 30 November 2026 (Asia/Manila)<br>
**Scope:** Current TechTracker worktree, public/authenticated routes, Student, Admin, and SuperAdmin workflows. Audit only; no application source changes were made.

## Executive summary

TechTracker has a coherent role-based structure and several strong operational safeguards: grouped navigation, useful dashboard shortcuts, status labels paired with icons, server-confirmed attendance receipts, required evidence, scoped administration, and a one-action path for approving clean attendance rows.

The audit confirmed five user-facing issues: inactive tab text falls below WCAG contrast, long attachment names can create mobile horizontal overflow, two “All” filters miss the project’s 44×44 px target, notification filters reset on reload, and the student directory exposes two regions with the same accessible name. Two documentation mismatches also need alignment. There are **no P0 findings**.

An existing end-to-end test completes Time-In with one server-selected eligible shift in two interactions. At the live audit time, all available shifts were outside their windows, so the student needed three interactions just to open the evidence sheet. That extra choice is appropriate until the server can establish which shift is valid; auto-selecting an arbitrary schedule would risk inaccurate attendance.

**Overall expert-audit score: 3.4/5 (68/100).** This is a transparent heuristic score, not a WCAG certification or user-study result. Wall-clock task times were not measured.

## Scope and method

- Inspected the current repository and running application using source review, Playwright, screenshots, axe-core 4.14, and the required project checks.
- Tested **40 rendered route-role combinations**: 5 public, 9 Student, 13 Admin, and 13 SuperAdmin views. Also checked the /dashboard router for all three roles and for an unauthenticated visitor, plus the pending-verification sign-in state.
- Sampled viewport widths of 320, 360, 430, 768, 1023, 1024, 1440, and 1920 px. This is a discrete sweep, not proof for every possible width or data value.
- Ran axe-core against 38 route-role combinations, using WCAG 2.0/2.1/2.2 AA and best-practice tags. Manually checked the reported contrast and landmark findings. A separate label-in-name result needs screen-reader/voice-control confirmation and is not counted as a confirmed failure.
- Used only a separate local PostgreSQL audit database, synthetic display names/IDs, and temporary file storage. No production account or production data was used.
- The worktree already contained local edits to profile code and two test files before the audit. They were preserved. No application source, tests, production data, or repository history was changed by this audit.

### Verification results

| Check | Result |
|---|---|
| npm run lint | Pass — ESLint reported no issues. |
| npm run typecheck | Pass. |
| npm test | Pass — 127 tests across 7 files. Run against the isolated test database with the repository’s post-push SQL applied. |
| npm run build | Pass — Next.js 16.4.6 production build completed. |
| cargo fmt --check | Pass. |
| cargo clippy -- -D warnings | Pass — no issues. |
| cargo test | Pass — 48 tests. |
| npx playwright test --workers=1 | 81 of 84 passed on the first full run. Two Student-flow failures expected a phone value that the audit had intentionally cleared while anonymizing the fixture; after restoring the synthetic value in the isolated database, the focused desktop and mobile Student-flow tests passed 2/2. One mobile SuperAdmin test still timed out because it clicked the panel selector before Escape had finished closing it. The Playwright call log shows the open popup intercepting the click. Repeating the mobile panel flow with a close-state wait switched all six non-overview module panels successfully. No test or application code was changed to hide this result. |

## Role and route inventory

The repository defines three roles: Student, Admin, and SuperAdmin. The seeded “techstaff” account is an Admin account, not a separate role.

| Area | Routes and states inspected |
|---|---|
| Public and authentication | /, /login, /register, /forgot-password, /reset-password. The reset route loaded in its no-token state. |
| Student | /student, /attendance, /tasks, /tasks/[id], /inspections, /inspections/[roomId], /messages, /notifications, /profile. |
| Admin | /admin, /admin/attendance, /admin/tasks, /admin/tasks/[id], /admin/students, /admin/batches, /admin/reports, /admin/logs, /inspections, /inspections/[roomId], /messages, /notifications, /profile. |
| SuperAdmin | /superadmin, /admin/attendance, /admin/tasks, /admin/tasks/[id], /admin/students, /admin/batches, /admin/reports, /admin/logs, /inspections, /inspections/[roomId], /notifications, /profile. /messages remains intentionally blocked by RBAC. |
| Entry and account states | /dashboard redirects each authenticated role to its role dashboard; an unauthenticated visit redirects to /login?session=inactive. A pending-verification account stays on /login and receives a clear verification message. |

The SuperAdmin /messages page displays an access explanation and makes no /api/messages request. This is a correct RBAC outcome, not a defect. The three role dashboards and shared operational routes loaded without a 5xx response during the route sweep.

## Prioritized findings

| ID | Priority | Finding | Affected roles |
|---|---|---|---|
| F-01 | P1 | Inactive Admin and SuperAdmin tab labels measure 4.17:1 contrast, below WCAG AA’s 4.5:1 for normal text. | Admin, SuperAdmin |
| F-02 | P2 | A long attachment filename can expand the Admin task-detail page to 448 px at mobile widths. | Admin, SuperAdmin |
| F-03 | P2 | “All” filter buttons measure 39×44 px, below the project’s 44×44 px mobile target. | Student, Admin, SuperAdmin |
| F-04 | P2 | Notification filter state is lost on reload and is not reflected in the URL. | Student, Admin, SuperAdmin |
| F-05 | P2 | The student directory has two landmarks named “Student directory.” | Admin, SuperAdmin |
| F-06 | P3 | PRODUCT.md and DESIGN.md give conflicting corner-radius direction. | Product/design documentation |
| F-07 | P3 | The pending-verification dashboard guideline conflicts with the implemented sign-in gate. | Product/UX documentation |

No P0 finding was verified. Severity reflects user impact and frequency as well as standards impact; confidence is noted per finding.

### F-01 — Inactive tab labels miss WCAG AA contrast

**Confidence: high.** On /admin, the inactive “Prior-day unclosed” tab in Live Duty measured 4.17:1. On /superadmin, six inactive module tabs measured the same ratio. axe-core identified foreground #6f7683 over #f1f5f9 at 14 px regular text; WCAG 1.4.3 requires 4.5:1 for this text size. The common tab style uses text-foreground/60 in [tabs.tsx](../../src/components/ui/tabs.tsx:60), including [LiveDutyPanel.tsx](../../src/components/attendance/LiveDutyPanel.tsx:386) and [superadmin/page.tsx](../../src/app/superadmin/page.tsx:247).

**Impact:** Users with low vision may have difficulty reading inactive choices. The selected tab is darker; the issue concerns inactive labels.

**Recommendation:** Use a token or explicit color that measures at least 4.5:1 in light mode and remains readable in dark mode. Keep the current tab layout and active-state treatment.

**Acceptance:** Recheck all Admin and SuperAdmin tab states in light and dark themes; verify at least 4.5:1 for normal text and a visible keyboard focus state; axe reports no contrast violation on these pages.

Evidence: [Admin dashboard](evidence/admin-admin-desktop.png) · [SuperAdmin overview](evidence/superadmin-superadmin-desktop.png).

### F-02 — Long task attachment names cause mobile overflow

**Confidence: high for the tested content case; conditional on long filenames.** On /admin/tasks/[id], a UUID-like image filename made the attachment button 395 px wide and the document/body width 448 px at 430 px viewport width. The same overflow occurred at 320 and 360 px. Seeded task examples with ordinary attachment names fit. The attachment button renders the full att.name without a width constraint in [admin/tasks/[id]/page.tsx](../../src/app/admin/tasks/%5Bid%5D/page.tsx:286). The screenshot uses an isolated, synthetic stress fixture generated by tests; it is not a real student record.

**Impact:** The attachment label runs off the right edge, introducing horizontal page scroll and making adjacent content harder to reach on small screens.

**Recommendation:** Constrain the attachment action to its card width. Wrap or visually truncate long filenames while preserving the full filename as the accessible name and keeping the preview action available.

**Acceptance:** At 320, 360, and 430 px, a filename containing a UUID and extension must not make root/body scroll width exceed the viewport. The full filename remains available to assistive technology, and the preview button remains keyboard and touch accessible.

Evidence: [Task detail with synthetic long-filename fixture](evidence/admin-task-overflow-mobile.png).

### F-03 — Two “All” controls miss the 44×44 px project target

**Confidence: high.** The “All” filter measured 39×44 px on /notifications and /inspections/[roomId] for each of the three roles. The button has min-h-11 and horizontal padding but no minimum width in [notifications/page.tsx](../../src/app/notifications/page.tsx:330) and [inspections/[roomId]/page.tsx](../../src/app/inspections/%5BroomId%5D/page.tsx:484).

**Impact:** The controls are narrower than TechTracker’s required mobile floor. At 39 px wide they exceed WCAG 2.2 SC 2.5.8’s 24 px minimum size, so this is a project-rule issue rather than a confirmed SC 2.5.8 failure.

**Recommendation:** Apply min-w-11 to the two small controls, allowing adjacent tabs to wrap as they already do.

**Acceptance:** Measure every visible filter control below 1024 px; all must be at least 44×44 px with no horizontal overflow.

Evidence: [Notification filters on mobile](evidence/student-notifications-unread-mobile.png) · [Inspection checklist on mobile](evidence/student-inspection-room-mobile.png).

### F-04 — Notification filter does not persist across reloads

**Confidence: high.** Selecting “Unread” leaves the URL as /notifications; reloading selects “All.” The component initializes the filter to ALL in [notifications/page.tsx](../../src/app/notifications/page.tsx:97) and does not serialize the selection to the URL.

**Impact:** Users triaging a large inbox must reselect the same filter after a reload or return visit. A filtered view cannot be bookmarked or restored through browser history.

**Recommendation:** Store the category filter in a query parameter such as filter=unread. Keep existing account scoping and read-state behavior. Consider preserving page number only where that page still exists after filter changes.

**Acceptance:** Selecting a filter updates the URL; reload and Back/Forward restore the visible filter and aria-pressed state; results remain scoped to the signed-in user; changing filters resets pagination to page 1.

Evidence: [Unread notification view](evidence/student-notifications-unread-mobile.png) · [Notification inbox desktop](evidence/student-notifications-desktop.png).

### F-05 — Duplicate “Student directory” landmarks

**Confidence: high.** On /admin/students, axe-core’s landmark-unique rule found two regions both named “Student directory”: the SectionCard and the nested desktop ResponsiveTable region. The page passes that same structure to both Admin and SuperAdmin. The outer card is titled in [admin/students/page.tsx](../../src/app/admin/students/page.tsx:496); the shared table region uses its caption as its accessible name in [ResponsiveTable.tsx](../../src/components/shell/ResponsiveTable.tsx:39).

**Impact:** Landmark navigation presents two identically named destinations to screen-reader users.

**Recommendation:** Give the nested region a distinct name such as “Student directory results,” or remove the redundant region label if the table caption and outer card already provide enough context.

**Acceptance:** The landmark list has unique names; the table caption, keyboard scrolling, sort/filter behavior, and mobile card view remain accessible.

### F-06 — Canon shape guidance conflicts across product documents

**Confidence: high.** [DESIGN.md](../../DESIGN.md:62) specifies 12 px cards and 8 px controls; [PRODUCT.md](../../PRODUCT.md:49) describes 4 px corners. This does not make current pages visibly inconsistent, but it leaves future implementation without one token contract.

**Recommendation:** Pick the canonical radius scale and use it consistently in both documents. Keep the existing implementation unless a separately measured usability issue supports changing it.

### F-07 — Pending-account guidance describes a dashboard the product does not render

**Confidence: high.** [UX_GUIDELINES.md](../../UX_GUIDELINES.md:13) describes a pending-verification view at /dashboard. In practice, /dashboard redirects authenticated roles to their role home, while a pending account is denied at login with “Verify your email address first. Check your inbox for the verification link.” The behavior is implemented in [dashboard/page.tsx](../../src/app/dashboard/page.tsx:9) and [auth.rs](../../backend/src/routes/auth.rs:331).

**Impact:** This is primarily an acceptance/documentation mismatch: developers may build against different expectations for where a pending user should land.

**Recommendation:** Align the guideline to the observed sign-in gate, or explicitly define and implement a pending screen if pending users are meant to enter the application. Preserve the verification gate until that product decision changes.

## Workflow efficiency

No participant timing study or reliable wall-clock timing was collected. Interaction counts below are from observed browser actions or existing Playwright flows; they are not completion-time estimates. Camera permission, reading evidence, typing, and network wait are excluded unless stated.

| Workflow | Current journey and measured interactions | Friction | Safer/clearer optimized journey |
|---|---|---|---|
| Student Time-In with one eligible shift | Existing E2E flow supplies a photo and submits in 2 interactions. The live audit state was different: 2 active schedules were outside their windows. The observed path was Choose shift → select schedule → Time In (3 actions to open the capture sheet). Actual camera capture/submit was not possible in headless Chromium; completion time was not measured. | Manual schedule selection is needed because there is no single eligible shift. The server warns that an off-window punch will be irregular. | Preserve the manual prompt when the schedule is ambiguous. When the server can establish exactly one valid current schedule, preselect it and keep the 2-interaction path. Do not auto-punch or infer shift applicability from the client clock. |
| Admin attendance review | Clean pending rows can be approved with the existing one-action “Approve All Clean” operation. An exceptional row requires a review remark, Approve, and confirmation (3 actions after the row is identified). An invalid first attempt adds one error interaction. | High-risk decisions deliberately require context and confirmation. Removing that check would reduce accountability. | Keep the clean-row bulk action and retain remarks/confirmation for exceptional or irregular rows. Continue showing the reason and student identity at the point of approval. |
| Student room inspection | The E2E path reviewed a 10-unit room: 10 unit selections + 10 condition choices, then an invalid submit, 3 returns to flagged units, 3 remark entries, and a resubmit = 28 Playwright interactions. If the 3 required defect remarks are entered while each unit is selected, the same data can be completed in 24 actions. | The test path demonstrates the error/recovery path; it is not a timed user baseline. Users must make an explicit condition choice for each unit and provide required defect remarks. | Keep explicit unit review and mandatory remarks. Make the selected-unit editor and required remark field clear immediately after a defect is selected; preserve draft values and provide a direct next-unreviewed-unit action if user testing confirms it helps. |
| Notification triage | Selecting “Unread” is 1 action. The URL remains unchanged and reload restores “All.” | Filter context is lost; repeated triage requires reselecting it. | Keep the same 1-action filter control but encode the selection in the URL so reload/history preserve it. |
| SuperAdmin mobile panel selection | Open the panel selector and choose one of six non-overview modules = 2 actions. A device-emulated browser check successfully opened each module when the selector was allowed to close between selections. | The serial Playwright test has an Escape/next-click race; this is a test synchronization issue, not an observed panel-selection failure. | Keep the compact selector. Update the test to wait for the closed state after Escape before clicking the trigger again. |

The Admin dashboard already prioritizes work requiring attention and offers direct quick actions. Clean attendance bulk approval is a strong example of reducing repetitive work without weakening review safeguards. The Student dashboard distinguishes credited, pending, and remaining hours instead of collapsing them into a single progress number.

## Visual design and component audit

- **Hierarchy:** Page title/subtitle, grouped navigation, action-first queue cards, and summary panels are easy to scan. Student, Admin, and SuperAdmin dashboards show role-appropriate work.
- **Density:** Admin attendance is information-dense but ordered around search, filters, bulk actions, then review rows. The mobile version changes the row into a card rather than forcing a wide table.
- **Navigation:** Desktop uses the persistent grouped sidebar; mobile exposes the main role tasks in a bottom bar and moves the rest to “More.” SuperAdmin’s Overview and six module panels become a labeled selector on mobile.
- **Components:** The audited screens reuse PageHeader, SectionCard, StatusBadge, ResponsiveTable, StickyActionBar, and SmartDutyClock patterns. Keep using these primitives rather than creating route-specific replacements.
- **Semantic color:** Statuses generally include text and icons, so color is not the only signal. The verified tab contrast issue is the exception.
- **Forms and feedback:** Labels, field validation, password visibility controls, loading/error states, and server-confirmed outcomes are present. Error messages are generally actionable; destructive/high-risk operations preserve confirmation and remarks.
- **Visual restraint:** The pages follow the restrained Canon direction: white/off-white surfaces, cobalt actions, slate navigation, restrained borders, and no decorative gradients or glass effects. No redesign is warranted solely for appearance.
- **Responsive exception:** The tested route set fit sampled widths, but the long attachment filename demonstrates that realistic dynamic content still needs a mobile constraint.

Screenshots: [Student dashboard](evidence/student-home-desktop.png) · [Duty shift choice](evidence/student-duty-shift-choice-mobile.png) · [Photo capture fallback](evidence/student-duty-capture-mobile.png) · [Task list](evidence/student-tasks-desktop.png) · [Admin attendance desktop](evidence/admin-admin-attendance-desktop.png) · [Admin attendance mobile](evidence/admin-attendance-mobile.png) · [Admin reports](evidence/admin-admin-reports-desktop.png) · [SuperAdmin mobile selector](evidence/superadmin-dashboard-mobile.png) · [SuperAdmin messages access state](evidence/superadmin-messages-mobile.png).

## Proposed layouts and interaction details

### Task attachment action

**Current mobile behavior:** A filename can set the button’s intrinsic width and extend beyond the card.

**Proposed mobile structure:**

~~~text
[Image icon]  very-long-attachment-name…
              Open preview
[Review remark field spans card width]
[Private staff note spans card width]
[Accept] [Return]
~~~

**Proposed desktop structure:** Keep the existing evidence block, but constrain the attachment action to the card and allow a long filename to wrap or truncate. Preserve the full filename in the accessible name/title and keep the preview action as a separate button.

**States:** Keep the existing empty submission state, loading state, and preview dialog. If preview loading fails, keep the error/retry behavior in EvidencePreview. Do not hide the filename or remove its preview action.

### Notification filter persistence

~~~text
Current:   /notifications  → click Unread → reload → All
Proposed:  /notifications?filter=unread → reload/back → Unread remains selected
~~~

Keep the existing visible filter group and aria-pressed feedback. Use the same page header and inbox layout; no new panel or extra confirmation is needed.

### Directory landmarks

Keep the same desktop table and mobile cards. Make the outer SectionCard and inner table region distinguishable in a screen-reader landmark list; do not remove the table caption or keyboard scroll access.

## UX laws

| Law | Status | Evidence |
|---|---|---|
| Jakob’s Law | PASS | Role dashboards, side navigation, tabs/selectors, search, and filter patterns follow familiar enterprise conventions. |
| Fitts’s Law | PARTIAL | Most controls meet the 44 px height/width pattern; two “All” controls are 39×44 px. |
| Hick’s Law | PARTIAL | Seven notification filters and seven SuperAdmin sections (Overview plus six modules) are visible choices; the grouped categories and mobile selector help manage the choice set. |
| Miller’s Law | PARTIAL | Status, hours, and queue counts are grouped; no user study validates the amount shown at once. |
| Tesler’s Law | PARTIAL | Evidence and review steps add unavoidable work for attendance and defect records. Keep that complexity explicit and server-governed rather than removing safeguards. |
| Doherty Threshold | UNVERIFIED | Loading states exist, but no controlled latency or perceived-response timing study was run. |
| Postel’s Law | NOT APPLICABLE | API input tolerance is not a primary UI finding in this audit. |
| Occam’s Razor | PASS | Canon pages use restrained surfaces and direct task actions; no decorative dashboard redesign is needed. |
| Pareto Principle | PARTIAL | Admin dashboards prioritize queues and quick actions; actual daily task-frequency data was unavailable. |
| Aesthetic-Usability Effect | PASS | Consistent typography, contrast hierarchy, and restrained color make the system feel coherent; usability claims are not inferred from appearance alone. |
| Von Restorff Effect | PARTIAL | Primary actions and status labels stand out, with labels/icons alongside semantic color. Contrast still needs correction. |
| Goal-Gradient Effect | PASS | Student home presents credited, pending, and remaining hours against the required goal. |
| Peak-End Rule | PARTIAL | Success is server-confirmed and error states are visible; end-to-end participant sentiment was not measured. |
| Zeigarnik Effect | PASS | Pending queues, unfinished task states, and saved drafts keep incomplete work visible. |

## Nielsen’s usability heuristics

| Heuristic | Status | Evidence |
|---|---|---|
| Visibility of system status | PASS | Loading, empty/error states, pending/approved/irregular labels, unread counts, and server-confirmed receipts are present. |
| Match between system and real world | PASS | Shift dates use Manila time, and duty/inspection vocabulary fits the OJT workflow. |
| User control and freedom | PARTIAL | Reset/close paths and saved drafts exist; notification filter context is lost on reload. |
| Consistency and standards | PARTIAL | Shared components and Canon patterns are consistent; tab contrast and the documentation conflicts need correction. |
| Error prevention | PASS | Photo evidence, required remarks, server duplicate locks, and confirmations prevent common high-impact mistakes. |
| Recognition rather than recall | PASS | Task counts, status labels, direct links, and context-rich form labels reduce memory demands. |
| Flexibility and efficiency of use | PARTIAL | Bulk approval and quick actions help; filters are not consistently persistent/deep-linkable. |
| Aesthetic and minimalist design | PASS | The interface is restrained and task-oriented, without decorative metric overload. |
| Help users recognize, diagnose, and recover from errors | PASS | Field errors, retry actions, and clear account-state messages are present. |
| Help and documentation | PARTIAL | Contextual instructions are present, but there is no visible help center and product guidance contains two mismatches. |

## Additional frameworks

- **Gestalt principles — PASS:** Related metrics, actions, and review details are grouped with section headings, borders, and proximity.
- **Cognitive Load Theory — PARTIAL:** Role grouping and labeled summaries help; the inbox’s seven filters and high-density review screens should be validated with representative daily users.
- **Progressive Disclosure — PASS:** Mobile “More” and the SuperAdmin panel selector keep secondary navigation compact; dialogs reveal assignment/preview details when needed.
- **Shneiderman’s Eight Golden Rules — PARTIAL:** Consistency, feedback, error prevention, and reduced memory load are strong. Easy reversal is limited after server-confirmed attendance and review actions; preserve audit history and confirmation safeguards.
- **Responsive design — PARTIAL:** 38 initial route-role combinations and two standard task-detail examples passed the eight sampled widths. The long-filename stress case overflowed at 320–430 px.
- **Enterprise design consistency — PARTIAL:** Reusable primitives and RBAC patterns are strong; duplicate landmarks, contrast, and written design conflicts remain.

## Accessibility assessment

The automated scan found:

- **Contrast:** 7 inactive tabs with 4.17:1 contrast across /admin and /superadmin; confirmed WCAG 1.4.3 failure.
- **Landmarks:** Duplicate “Student directory” region names on Admin and SuperAdmin; confirmed by axe and DOM inspection.
- **Label-in-name candidate:** axe reported label-content-name-mismatch on 33 of 38 route-role checks, including the unread-count trigger and inspection unit controls. The unread trigger’s accessible name includes the count, while unit controls reorder and expand visible labels (for example, visible “Repair” and “Not reviewed” versus an aria-label containing “Not reviewed” and “NEEDS REPAIR”). This may affect speech/voice matching, but the rule output was not independently confirmed with a screen reader or speech-control tool. Mark it **UNVERIFIED** and validate before changing accessible names.
- **Touch targets:** The two 39×44 px buttons exceed WCAG 2.2 SC 2.5.8’s 24 px size threshold at the measured viewport, but fail TechTracker’s stronger 44×44 px rule.
- **Keyboard and focus:** Shared controls define visible focus styles; Escape was tested on the mobile panel selector. Full keyboard-only and screen-reader testing was not performed.
- **Images and forms:** The scan reported no missing-image-alt or unlabeled-form-control violation in the tested route set. This is automated evidence, not a complete manual WCAG audit.
- **Camera:** Headless Chromium had no real camera. The capture sheet and upload fallback were visible; actual device permissions/capture and metadata removal were not verified on physical hardware.

Overall WCAG 2.2 AA status is **PARTIAL**. The confirmed contrast failure, duplicate landmarks, unresolved label-in-name candidate, and lack of assistive-technology testing prevent an AA conformance claim.

## Prioritization and roadmap

1. **P1 — Correct inactive-tab contrast.** Update the shared tab token/style and verify all light/dark states.
2. **P2 — Protect mobile task detail from long filenames.** Constrain attachment actions without losing the full accessible filename.
3. **P2 — Meet the 44×44 px local target.** Widen the two “All” controls.
4. **P2 — Persist notification filters.** Use query state and preserve browser history.
5. **P2 — Uniquely name directory landmarks.** Keep table caption and keyboard scrolling.
6. **P3 — Align documentation.** Resolve corner-radius and pending-account expectations.
7. **Before implementation, validate the axe label-in-name candidate with screen-reader/voice-control tools.** Keep it outside the confirmed backlog until the behavior is established.

## Regression and acceptance checklist

- Re-run the project checklist in [UX_GUIDELINES.md](../../UX_GUIDELINES.md): lint, typecheck, Vitest, production build, Rust fmt/clippy/tests, and serial Playwright desktop/mobile.
- Add or extend Playwright coverage for: tab contrast states; 44×44 px filter dimensions below 1024 px; 320/360/430 px task detail with UUID-length filenames; notification URL/reload/Back/Forward state; and unique directory landmark names.
- Keep existing safety assertions: no GPS/geofence/facial recognition, mandatory photo evidence, client-side image re-encoding, no duplicate punches, server-confirmed receipts, required review remarks, coordinator batch/room scoping, and internal-only notes hidden from students.
- Recheck empty/loading/error/success states, keyboard focus, reduced motion, and form labels after changes.
- Use a real camera device and screen reader for the checks headless Chromium cannot verify.

## Transparent overall score

Each dimension has equal weight (20%). Scores are expert judgments tied to the evidence above; they are not an accessibility certification or task-time benchmark.

| Dimension | Weight | Score | Basis |
|---|---:|---:|---|
| Task efficiency | 20% | 3/5 | Strong shortcuts and clean bulk approval; filter persistence and repeated inspection work can improve. |
| Navigation and findability | 20% | 4/5 | Clear role hierarchy, quick actions, and compact mobile navigation. |
| Feedback and safety | 20% | 4/5 | Server-confirmed attendance, explicit warning/error states, remarks, and confirmations. |
| Accessibility | 20% | 2/5 | One confirmed contrast failure, local target-size misses, duplicate landmarks, and unresolved axe output. |
| Responsive design and consistency | 20% | 4/5 | Broad sampled-width success and consistent components, with one conditional mobile overflow and documentation mismatch. |
| **Total** | **100%** | **3.4/5 = 68/100** | Equal-weight average. |

### Limits and unverified areas

No participant study, task-time baseline, production dataset, actual camera, or physical mobile device was available. Route widths were sampled at eight discrete values. Axe results require manual assistive-technology follow-up. The Playwright suite result and its two test-fixture issues plus one test synchronization race are documented above; they were not hidden by changing application or test code.

