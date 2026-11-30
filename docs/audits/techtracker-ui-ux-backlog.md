# TechTracker UI/UX Improvement Backlog

**Companion audit:** [TechTracker UI/UX and Workflow Efficiency Audit](techtracker-ui-ux-audit.md)<br>
**Audit date:** 30 November 2026<br>
**Status:** Recommendations only. No application code has been changed.

## Priorities

- **P0 — Critical:** Accessibility or workflow blocker, or serious error-prevention risk. None verified.
- **P1 — High:** Standards failure or frequent, significant productivity/accessibility impact.
- **P2 — Medium:** Responsive, interaction, clarity, or screen-reader improvement with measurable acceptance criteria.
- **P3 — Low:** Documentation and lower-impact consistency work.

## Work items

### F-01 — Raise inactive tab contrast

**Priority:** P1<br>
**Roles/routes:** Admin /admin and SuperAdmin /superadmin<br>
**Evidence:** axe-core measured 4.17:1 on 7 inactive tab labels at 14 px regular text; WCAG 1.4.3 requires 4.5:1. Shared style: [tabs.tsx](../../src/components/ui/tabs.tsx:60).

**Work:**
- Replace the translucent foreground token with a text token that meets 4.5:1 in light and dark themes.
- Keep selected, hover, disabled, and focus states distinct.

**Acceptance:**
- All inactive tab labels on both routes meet 4.5:1.
- Focus remains visible and selected state is not communicated by color alone.
- axe reports no contrast failure for these tab groups.

**Complexity:** XS. **Regression risk:** Low; shared component affects all tab groups.

### F-02 — Constrain long attachment names on mobile

**Priority:** P2<br>
**Roles/routes:** Admin and SuperAdmin /admin/tasks/[id]<br>
**Evidence:** A synthetic UUID-like filename caused root/body width 448 px at 320, 360, and 430 px viewports. Ordinary seeded task examples fit. Renderer: [admin/tasks/[id]/page.tsx](../../src/app/admin/tasks/%5Bid%5D/page.tsx:286). Screenshot: [synthetic long-filename case](evidence/admin-task-overflow-mobile.png).

**Work:**
- Give attachment actions a maximum width and a shrinkable content region.
- Wrap or truncate the displayed filename inside the card.
- Preserve the full filename in the accessible name/title and keep preview available.

**Acceptance:**
- Root and body scroll width do not exceed viewport width at 320, 360, 430, and 768 px for a UUID-length filename.
- The original filename remains available to screen readers.
- The preview opens with keyboard and touch; the action target remains at least 44 px high.

**Complexity:** S. **Regression risk:** Low–medium; verify long names, short names, multiple attachments, and both image/PDF previews.

### F-03 — Meet the mobile 44×44 px touch target rule

**Priority:** P2<br>
**Roles/routes:** Student, Admin, SuperAdmin on /notifications and /inspections/[roomId]<br>
**Evidence:** The “All” filter measured 39×44 px. Source: [notifications/page.tsx](../../src/app/notifications/page.tsx:330) and [inspections/[roomId]/page.tsx](../../src/app/inspections/%5BroomId%5D/page.tsx:484).

**Work:**
- Add a 44 px minimum width to the two “All” controls.
- Allow the filter row to wrap naturally at narrow widths.

**Acceptance:**
- All visible controls on these groups measure at least 44×44 px below 1024 px.
- No filter label is clipped, and the page has no horizontal overflow at 320–430 px.
- aria-pressed state, keyboard focus, and selected styling remain intact.

**Complexity:** XS. **Regression risk:** Low.

### F-04 — Preserve notification filter context

**Priority:** P2<br>
**Roles/routes:** Student, Admin, SuperAdmin /notifications<br>
**Evidence:** Clicking “Unread” leaves the URL at /notifications; reload selects “All.” Filter defaults to ALL in [notifications/page.tsx](../../src/app/notifications/page.tsx:97).

**Work:**
- Synchronize category selection with a query parameter such as filter=unread.
- Restore filter selection on reload and browser Back/Forward.
- Reset pagination when the category changes; preserve existing user-scoped results and read behavior.

**Acceptance:**
- Selecting a category updates the URL and aria-pressed state.
- Reload and Back/Forward restore the selected category.
- A category change returns to page 1 if the prior page is out of range.
- No notification read state changes merely from selecting a filter.

**Complexity:** S. **Regression risk:** Medium; verify filters alongside pagination and mark-read actions.

### F-05 — Give directory landmarks unique names

**Priority:** P2<br>
**Roles/routes:** Admin and SuperAdmin /admin/students<br>
**Evidence:** axe-core and DOM inspection found a SectionCard region and a nested ResponsiveTable region both named “Student directory.” Source: [admin/students/page.tsx](../../src/app/admin/students/page.tsx:496) and [ResponsiveTable.tsx](../../src/components/shell/ResponsiveTable.tsx:39).

**Work:**
- Rename the nested table region to “Student directory results,” or remove only the redundant region label when the outer region and caption already provide context.

**Acceptance:**
- Landmark navigation exposes unique, descriptive names.
- Table caption, keyboard scroll access, filters, and mobile stacked cards still work.
- axe reports no landmark-unique violation on both roles.

**Complexity:** XS. **Regression risk:** Low.

### F-06 — Resolve Canon corner-radius documentation conflict

**Priority:** P3<br>
**Scope:** Documentation<br>
**Evidence:** [DESIGN.md](../../DESIGN.md:62) specifies 12 px cards and 8 px controls; [PRODUCT.md](../../PRODUCT.md:49) describes 4 px corners.

**Work:**
- Choose one radius system and update both documents to match.
- Do not change current UI styling unless a separate usability case supports it.

**Acceptance:** DESIGN.md and PRODUCT.md describe the same card, control, and pill radii.

**Complexity:** XS. **Regression risk:** None in runtime.

### F-07 — Align pending-verification guidance with the sign-in flow

**Priority:** P3<br>
**Scope:** Product/UX documentation<br>
**Evidence:** [UX_GUIDELINES.md](../../UX_GUIDELINES.md:13) describes a pending dashboard at /dashboard. Actual behavior blocks pending accounts at login with an explicit verification message; /dashboard redirects authenticated roles. Sources: [dashboard/page.tsx](../../src/app/dashboard/page.tsx:9) and [auth.rs](../../backend/src/routes/auth.rs:331).

**Work:**
- Confirm whether pending users should remain on the sign-in gate or receive a dedicated pending screen.
- Update the guideline to match the decision. If a pending screen is explicitly required, write that flow’s actions, verification rules, and post-verification destination before implementation.

**Acceptance:** Documentation and observed behavior agree; email verification remains mandatory until an approved product decision changes it.

**Complexity:** XS for documentation; M if a pending screen is separately approved. **Regression risk:** Low for documentation; higher for auth changes.

## Validation item — confirm axe label-in-name findings

axe-core reported label-content-name-mismatch on 33 of 38 route-role checks, including notification count and inspection-unit controls. The accessible names contain the count or semantic state but may reorder or expand visible words. The report classifies this as **UNVERIFIED**, not a confirmed WCAG failure.

Before changing labels:
- Check the accessible names with a screen reader and speech-input test.
- Confirm whether visible text can be spoken to activate the matching control.
- If a mismatch is confirmed, include visible words in the accessible name in their displayed order without removing useful context.

## Suggested delivery order

1. Ship F-01 and F-03 together; both are small accessibility improvements.
2. Fix and test F-02 with long filenames at 320–430 px.
3. Implement F-04 with pagination and browser-history regression coverage.
4. Resolve F-05 and run axe on Admin/SuperAdmin directory views.
5. Close F-06 and F-07 in product documentation.
6. Validate the label-in-name candidate before deciding whether it becomes a backlog item.

## Cross-cutting safeguards

- Keep photo evidence mandatory for both attendance punches; no GPS, geofencing, facial recognition, or auto-capture.
- Keep client-side image metadata stripping, server duplicate-punch protection, and server-confirmed success.
- Keep mandatory remarks/confirmations for exceptional attendance and return/reject decisions.
- Preserve coordinator batch/room isolation and keep internal-only remarks hidden from students.
- Re-run lint, typecheck, Vitest, build, Rust checks, and serial desktop/mobile Playwright after implementation.

