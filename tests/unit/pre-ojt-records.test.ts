import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";
import { describe, expect, it } from "vitest";
import { DashboardDisclosure } from "@/components/shell/DashboardDisclosure";
import { DashboardOverview } from "@/components/shell/DashboardOverview";
import { formatRecordDate, preOjtRecordHref } from "@/lib/pre-ojt-records";

describe("Pre-OJT records", () => {
  it("preserves date-only fields as Manila calendar dates", () => {
    expect(formatRecordDate("2026-12-09")).toMatch(/Wednesday, 9 December 2026|Wednesday, December 9, 2026/);
    expect(formatRecordDate("missing")).toBe("—");
  });

  it("encodes staff student selections without changing the record kind", () => {
    const studentId = "one&kind=certificate";
    const url = new URL(preOjtRecordHref("ojt-log", studentId), "https://example.test");
    expect(url.searchParams.get("studentId")).toBe(studentId);
    expect(url.searchParams.get("kind")).toBe("ojt-log");
    expect(preOjtRecordHref("daily-time-record")).toBe("/records?kind=daily-time-record");
  });
});

describe("dashboard initial accessibility state", () => {
  it("renders only the selected chart with separate controls and navigation links", () => {
    const markup = renderToStaticMarkup(createElement(DashboardOverview, {
      label: "Overview",
      metrics: [
        { label: "Students", href: "/admin/students", value: 0, chartTitle: "Attendance activity", chart: "First chart contents" },
        { label: "Batches", href: "/admin/batches", value: 12, chartTitle: "Batch status", chart: "Second chart contents" },
      ],
    }));
    expect(markup).toContain('href="/admin/students"');
    expect(markup).toContain('href="/admin/batches"');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('aria-pressed="false"');
    expect(markup).toContain("First chart contents");
    expect(markup).not.toContain("Second chart contents");
  });

  it("server-renders a collapsed disclosure with a 44px control", () => {
    const markup = renderToStaticMarkup(jsx(DashboardDisclosure, { title: "Recent activity", children: "Audit details" }));
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-controls="');
    expect(markup).toContain("min-h-11 min-w-11");
    expect(markup).toContain('hidden=""');
  });
});
