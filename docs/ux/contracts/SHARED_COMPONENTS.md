# Shared Frontend Component Contract

Canon uses the existing cobalt, slate, neutral, success, warning, and destructive tokens in `src/app/globals.css`, with Plus Jakarta Sans for interface text and JetBrains Mono plus tabular numerals for aligned values. Keep the layout quiet and operational: one page title, clear status text, thin borders, no decorative gradients or blur.

## Components

| Component | Props and behavior | Responsive and accessibility contract | Stable selectors |
|---|---|---|---|
| `PageHeader` | `title: string`; optional `description`, one `action`, and `className`. Renders the page's single `<h1>`. | Title wraps at narrow widths; action wraps beside or below it. Do not place another primary action in the header. | `page-header`, `page-header-title`, `page-header-action` (when supplied) |
| `EmptyState` | `kind: "loading" \| "error" \| "filtered" \| "empty"`; optional `title`, `description`, `action`, `className`, and `testId`. `empty` represents no data. | Loading uses a polite status; errors use an alert. Filtered and no-data states use distinct copy and can offer a recovery action. | Default `empty-state`; `data-state` is the kind. |
| `DataTableToolbar` (FilterBar) | Controlled `search` and `onSearchChange`; optional `searchPlaceholder`, accessible `searchLabel`, `filters`, `actions`, and `className`. | Search and filter controls wrap. Search target is at least 44px on mobile and 36px on desktop. Filters remain native or use the existing shared field controls. | `filter-bar`, `filter-search` |
| `ResponsiveTable<Row>` | `caption`, `columns: { key, header, render, mobileLabel?, rowHeader? }[]`, `rows`, `getRowKey`, optional `emptyState` and `className`. First column is the row header by default. | Semantic table with caption, column headers, and row headers at `md` and wider. On smaller screens, the same values render as labeled cards. Only the table region may scroll horizontally; it is keyboard-focusable and named. | `responsive-table`, `responsive-table-desktop`, `responsive-table-mobile`, `responsive-table-row` |
| `StickyActionBar` | Required `children`; optional `className` and `contentClassName`. | Fixed to the mobile bottom edge with safe-area padding; returns to normal flow at `lg`. Keep page content padded so controls are not obscured. | `sticky-action-bar` |
| `SectionCard` | Required `title` and `children`; optional `description`, one `action`, `className`, and `contentClassName`. Renders a labeled `<section>` with an `<h2>`. | Uses card and border tokens; content may shrink and wrap. Keep nested-card depth low. | `section-card` |
| `KeyValue` | Required `label` and `value`; optional `className` and `valueClassName`. Use inside a `<dl>`. | Labels remain visible; values wrap without widening the page. Use `.tabular-ledger` for hours, IDs, and timestamps when alignment helps. | `key-value` |
| `StatusBadge` | `status` is the domain value; optional `label` is for a deliberate context-specific override. | Status always includes a text label and a non-color icon. Defaults use the charter vocabulary, including “Approved / Credited”, “Returned for Revision”, and “Irregular / Off-Schedule”. | `status-badge`; `data-status` carries the domain value. |
| `ConfirmDialog` | `open`, `onOpenChange`, `title`, `description`, `confirmLabel`, optional `cancelLabel`, `variant`, `busy`, and `onConfirm`. | Keep it for actions that need interruption or protected focus. Both actions meet 44px minimum height; prevent dismissal while `busy`. | `confirm-dialog`, `confirm-dialog-cancel`, `confirm-dialog-confirm` |
| `AuditLogView` | `endpoint`, `exportEndpoint`, `caption`, `exportFilename`; optional `heading` and `exportLabel`. Manages 300ms debounced filters, server-side CSV export, and `KeyValue` event detail dialog. | Toolbar controls and action buttons meet 44px minimum height; decorative icons use `aria-hidden="true"`; errors render with `role="alert"`. | — |
| `DashboardOverview` | Named overview section with a nonempty list of linked metrics. Each metric provides a label, destination, count, chart title, and chart content. | Counts are right-aligned and tabular. Hover or focus previews a chart. Pressed buttons offer keyboard and touch selection without navigation. | Named overview section and `Choose overview chart` group. |
| `DashboardDisclosure` | Accepts `SectionCard` props and adds a disclosure button. `SectionCard` also accepts a controlled `disclosure` with `open` and `onToggle`. | Opens by default at `lg` and wider. A manual toggle preserves the viewer's choice when resizing. The heading button has a 44px minimum target and exposes its expanded state and controlled region. | `section-card` and its heading button. |

## Usage

```tsx
<PageHeader title="Attendance" description="Record duty and review recent punches." />

<DataTableToolbar
  search={search}
  onSearchChange={setSearch}
  searchLabel="Search attendance records"
  filters={<StatusFilter />}
/>

<ResponsiveTable
  caption="Recent attendance records"
  columns={columns}
  rows={records}
  getRowKey={(record) => record.id}
  emptyState={<EmptyState kind="filtered" />}
/>
```

For a request with no data, use `kind="empty"`; for a failed request, use `kind="error"` with a retry action; while a request is pending, use `kind="loading"`. Never report success until the server confirms it. Keep server-owned statuses, timestamps, attendance shifts, and privacy boundaries authoritative.

## Shell navigation

`AppShell` keeps four primary links and a `More` sheet on mobile. Student Chat stays in the primary bar; remaining role-specific routes stay in the sheet. Links use `aria-current="page"`, and unread notification counts appear in the desktop rail and mobile sheet. The primary selectors are `mobile-navigation` and `mobile-more-trigger`. The notification bell and both `ThemeToggle` controls have 44px targets below `lg` and 36px targets at `lg` and wider.

## Safe-area utilities

`safe-area-x` pads fixed elements away from left/right device insets. `safe-area-pb` pads fixed bottom controls above the bottom inset. Mobile documents reserve scroll padding for the fixed bottom navigation. Use these utilities on edge-anchored UI; do not clip page overflow to hide a width problem.
