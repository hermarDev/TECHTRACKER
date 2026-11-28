# TechTracker UI Showcase

Visual reference of every modernized TechTracker interface across **Public/Auth**, **Student**, **Coordinator/Admin**, and **SuperAdmin** roles (desktop `1440px` and mobile `390px` / `320px`).

## Updating Screenshots

To regenerate all screenshots after future UI changes, start the Rust backend and Next.js production server, then run:

```bash
node docs/ux/scripts/capture.mjs \
  --out docs/ux/screenshots/after \
  --base http://127.0.0.1:3223 \
  --widths 320,390,768,1440,1920 \
  --themes light \
  --dark-routes student-home,attendance,admin-attendance,superadmin
```

---

## 1. Public & Authentication

### Landing Page (`/`)
![Landing Desktop](ux/screenshots/after/public/landing-1440-light.png)
- **What this is for:** Institutional entry point introducing TechTracker's duty monitoring, lab audit, and accreditation workflow with a single `Sign in` CTA and `ThemeToggle` in `PublicHeader`.

### Sign In (`/login`)
![Login Mobile](ux/screenshots/after/public/login-390-light.png)
- **What this is for:** Account authentication with full-width primary CTA, inline field-level validation (`#email-error`), lockout protection, and password recovery link.

---

## 2. Student Workspace

### Student Home (`/student`)
![Student Home Desktop](ux/screenshots/after/student/student-home-1440-light.png)
![Student Home Mobile](ux/screenshots/after/student/student-home-390-light.png)
- **What this is for:** Primary student landing screen featuring the **Smart Duty Clock** for 2-tap quick Time-In/Out, credited vs. pending duty hours progress, and upcoming assigned tasks. Mobile includes `Home`, `Duty`, `Tasks`, `Chat`, and `More` in the bottom bar.

### Student Attendance (`/attendance`)
![Attendance Desktop](ux/screenshots/after/student/attendance-1440-light.png)
![Attendance Dark Mobile](ux/screenshots/codex1/attendance-390-dark.png)
- **What this is for:** Dedicated attendance workspace with automatic validated shift/date defaults, camera-first photo evidence capture (with EXIF/GPS stripping on upload fallback), server-confirmed punch receipts, and compact attendance history.

### Student Tasks (`/tasks`) & Task Detail (`/tasks/[id]`)
![Tasks Mobile](ux/screenshots/after/student/tasks-390-light.png)
![Task Detail Desktop](ux/screenshots/after/student/task-detail-1440-light.png)
- **What this is for:** Responsive task list (`ResponsiveTable`: desktop table, mobile stacked cards) with server-backed status filtering, plus task detail view showing coordinator-returned remarks (`STUDENT_VISIBLE` only) and completion report submission.

### Lab Audit / Inspections (`/inspections` & `/inspections/[roomId]`)
![Inspections Desktop](ux/screenshots/after/student/inspections-1440-light.png)
- **What this is for:** Laboratory room directory and per-PC unit checklist for logging hardware condition (`Functioning`, `Maintenance`, `For Repair`) and audit remarks.

### Chat / Messages (`/messages`), Notifications (`/notifications`), & Profile (`/profile`)
![Messages Mobile](ux/screenshots/after/student/messages-390-light.png)
![Notifications Desktop](ux/screenshots/after/student/notifications-1440-light.png)
![Profile Desktop](ux/screenshots/after/student/profile-1440-light.png)
- **What this is for:** Direct coordinator-student messaging with cursor-based history pagination (`Load older messages`), server-total unread notification feed with individual/bulk mark-read, and account profile/password management.

---

## 3. Coordinator / Admin Management

### Admin Dashboard (`/admin`)
![Admin Dashboard Desktop](ux/screenshots/after/admin/admin-dashboard-1440-light.png)
- **What this is for:** Operational command center prioritizing pending attendance approvals, pending verifications, flagged/open tasks, and batch-scoped coordinator metrics.

### Admin Attendance Queue (`/admin/attendance`)
![Admin Attendance Desktop](ux/screenshots/after/admin/admin-attendance-1440-light.png)
![Admin Attendance Mobile](ux/screenshots/after/admin/admin-attendance-320-light.png)
- **What this is for:** High-speed attendance review queue with `EvidencePreview`, mandatory remarks on rejection, audited time-correction modal with before/after preview, SuperAdmin escalation, and Accreditation PDF export.

### Admin Tasks (`/admin/tasks`), Batches (`/admin/batches`), & Students (`/admin/students`)
![Admin Tasks Desktop](ux/screenshots/after/admin/admin-tasks-1440-light.png)
![Admin Batches Desktop](ux/screenshots/after/admin/admin-batches-1440-light.png)
![Admin Students Desktop](ux/screenshots/after/admin/admin-students-1440-light.png)
- **What this is for:** Task assignment and review (with separate student-visible return remarks vs. `INTERNAL_STAFF_ONLY` staff notes), 3-step batch/schedule wizard, and 4-step student directory/CSV import with coordinator batch scoping.

### Reports (`/admin/reports`) & Activity Logs (`/admin/logs`)
![Admin Reports Desktop](ux/screenshots/after/admin/admin-reports-1440-light.png)
![Admin Logs Desktop](ux/screenshots/after/admin/admin-logs-1440-light.png)
- **What this is for:** Filterable duty/accreditation reports with stale-snapshot export lock protection and immutable activity audit logs.

---

## 4. SuperAdmin Governance

### SuperAdmin Console (`/superadmin`)
![SuperAdmin Desktop](ux/screenshots/after/superadmin/superadmin-console-1440-light.png)
![SuperAdmin Mobile](ux/screenshots/after/superadmin/superadmin-console-320-light.png)
- **What this is for:** Modular 7-panel governance console (`AdminsPanel`, `BatchesPanel`, `RoomsPanel`, `AlertsPanel`, `EscalationsPanel`, `ConfigPanel`, `AuditPanel`) for system-wide oversight, complete CSV audit export with error guards, and RBAC-enforced isolation (SuperAdmin blocked from `/messages`).
