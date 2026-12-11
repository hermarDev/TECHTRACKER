import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DutyProgressPanel } from "@/components/attendance/DutyProgressPanel";

describe("shared UX components", () => {
  it("distinguishes loading, request errors, filtered results, and no data", () => {
    const loading = renderToStaticMarkup(createElement(EmptyState, { kind: "loading" }));
    const error = renderToStaticMarkup(createElement(EmptyState, { kind: "error" }));
    const filtered = renderToStaticMarkup(createElement(EmptyState, { kind: "filtered" }));
    const empty = renderToStaticMarkup(createElement(EmptyState, { kind: "empty" }));

    expect(loading).toContain('role="status"');
    expect(loading).toContain('data-state="loading"');
    expect(error).toContain('role="alert"');
    expect(filtered).toContain("No matching results");
    expect(empty).toContain("Nothing here yet");
  });

  it("renders semantic desktop columns and labeled mobile cards", () => {
    type AttendanceRecord = { id: string; date: string; status: string };
    const html = renderToStaticMarkup(createElement(ResponsiveTable<AttendanceRecord>, {
      caption: "Recent attendance records",
      columns: [
        { key: "date", header: "Date", render: (row) => row.date },
        { key: "status", header: "Status", render: (row) => row.status },
      ],
      rows: [{ id: "record-1", date: "Nov 29", status: "Pending Review" }],
      getRowKey: (row) => row.id,
    }));

    expect(html).toContain('data-testid="responsive-table-desktop"');
    expect(html).toContain('<caption class="sr-only">Recent attendance records</caption>');
    expect(html).toContain('<th scope="col"');
    expect(html).toContain('<th scope="row"');
    expect(html).toContain('data-testid="responsive-table-mobile"');
    expect(html).toContain('<dt class="text-muted-foreground">Status</dt>');
    expect(html).toContain("Pending Review");
  });

  it("uses charter status labels with a non-color icon", () => {
    const html = renderToStaticMarkup(createElement(StatusBadge, { status: "RETURNED" }));

    expect(html).toContain("Returned for Revision");
    expect(html).toContain('data-testid="status-badge"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("displays configured requiredHours in DutyProgressPanel when unlocked", () => {
    const html = renderToStaticMarkup(createElement(DutyProgressPanel, {
      clock: {
        allAssignedTasksAccepted: true,
        isAccreditationUnlocked: true,
        isLoading: false,
        lockReasons: [],
        progress: {
          pendingMinutes: 0,
          creditedMinutes: 7200,
          remainingMinutes: 0,
          requiredMinutes: 7200,
          pendingHours: 0,
          creditedHours: 120,
          remainingHours: 0,
          requiredHours: 120,
          percentCredited: 100,
          preOjtEligibleForCompletion: true,
        },
        progressError: null,
        progressReady: true,
        records: [],
        sessionCount: undefined,
        showRecentAttendance: false,
        showViewAll: false,
        studentId: "student-1",
        variant: "default",
      },
    }));

    expect(html).toContain("120 credited hours reached and assigned tasks accepted.");
    expect(html).not.toContain("100 credited hours");
  });
});
