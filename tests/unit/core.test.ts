import { describe, expect, it } from "vitest";
import { roleDashboardPath } from "@/lib/types";
import { computeHoursProgress, formatMinutesHm } from "@/lib/hours";
import { formatSafeDate, formatSafeDateTime, normalizeTaskAttachments } from "@/lib/task-format";
import { formatMandaueDateTime, formatShiftRange, formatTime24To12, stripShiftTimeFromLabel } from "@/lib/time";
import { generateCsv } from "@/lib/reports-export";

describe("RBAC & Charter Delimitations (04S, 09S, 11W)", () => {
  it("maps roles to dedicated dashboards", () => {
    expect(roleDashboardPath("SUPERADMIN")).toBe("/superadmin");
    expect(roleDashboardPath("ADMIN")).toBe("/admin");
    expect(roleDashboardPath("STUDENT")).toBe("/student");
  });
});

describe("Duty Hours Calculation & Schedule Validation (05S, 06S)", () => {
  it("distinguishes pending recorded hours from credited hours and requires 100h + tasks for completion", () => {
    const progress = computeHoursProgress({
      logs: [
        { status: "APPROVED", recordedHours: 96, creditedHours: 96 },
        { status: "PENDING", recordedHours: 4, creditedHours: 0 },
      ],
      requiredHours: 100,
      allAssignedTasksAccepted: true,
    });
    expect(progress.creditedHours).toBe(96);
    expect(progress.pendingHours).toBe(4);
    expect(progress.preOjtEligibleForCompletion).toBe(false);

    const completed = computeHoursProgress({
      logs: [{ status: "APPROVED", recordedHours: 100, creditedHours: 100 }],
      requiredHours: 100,
      allAssignedTasksAccepted: true,
    });
    expect(completed.preOjtEligibleForCompletion).toBe(true);
  });

  it("sums exact integer minutes without cent-hour drift at the 100-hour boundary", () => {
    const threeTwentyMin = computeHoursProgress({
      logs: [
        { status: "APPROVED", recordedHours: 0.33, creditedHours: 0.33, recordedMinutes: 20, creditedMinutes: 20 },
        { status: "APPROVED", recordedHours: 0.33, creditedHours: 0.33, recordedMinutes: 20, creditedMinutes: 20 },
        { status: "APPROVED", recordedHours: 0.33, creditedHours: 0.33, recordedMinutes: 20, creditedMinutes: 20 },
      ],
      requiredHours: 1,
      allAssignedTasksAccepted: true,
    });
    expect(threeTwentyMin.creditedMinutes).toBe(60);
    expect(threeTwentyMin.creditedHours).toBe(1);
    expect(threeTwentyMin.remainingMinutes).toBe(0);
    expect(threeTwentyMin.preOjtEligibleForCompletion).toBe(true);
    expect(formatMinutesHm(threeTwentyMin.creditedMinutes)).toBe("1h 00m");
    expect(formatMinutesHm(20)).toBe("0h 20m");
  });
});

describe("Task Attachment Normalization & Safe Date Formatting", () => {
  it("normalizes both string keys and object attachment records without crashing", () => {
    const normalized = normalizeTaskAttachments([
      "tasks/abc.png",
      { key: "tasks/seed-cabling.png", name: "rack-b-test.png", mime: "image/png", size: 96 },
      { key: "tasks/report.pdf", name: "Summary.pdf", mime: "application/pdf" },
      { invalid: true },
      null,
    ]);
    expect(normalized).toEqual([
      { key: "tasks/abc.png", name: "abc.png", isImage: true },
      { key: "tasks/seed-cabling.png", name: "rack-b-test.png", isImage: true },
      { key: "tasks/report.pdf", name: "Summary.pdf", isImage: false },
    ]);
  });

  it("formats valid timestamps and falls back cleanly on empty or invalid dates", () => {
    expect(formatSafeDate("")).toBe("Not set");
    expect(formatSafeDate(null)).toBe("Not set");
    expect(formatSafeDate("not-a-date")).toBe("Not set");
    expect(formatSafeDate("2026-11-22T17:00:00.000Z")).not.toBe("Invalid Date");
    expect(formatSafeDateTime("")).toBe("—");
    expect(formatSafeDateTime("bad-date")).toBe("—");
    expect(formatSafeDateTime("2026-11-22T17:00:00.000Z")).not.toBe("Invalid Date");
  });
});

describe("12-hour schedule formatting", () => {
  it("formats canonical 24-hour values, including midnight and noon", () => {
    expect(formatTime24To12("08:00")).toBe("8:00 AM");
    expect(formatTime24To12("00:00")).toBe("12:00 AM");
    expect(formatTime24To12("12:00")).toBe("12:00 PM");
    expect(formatTime24To12("13:00")).toBe("1:00 PM");
  });

  it("formats a shift range with an en dash", () => {
    expect(formatShiftRange("08:00", "17:00")).toBe("8:00 AM – 5:00 PM");
    expect(formatShiftRange("00:00", "13:00")).toBe("12:00 AM – 1:00 PM");
  });

  it("strips trailing 24-hour range from shift labels", () => {
    expect(stripShiftTimeFromLabel("Morning Technical Duty (08:00–12:00)")).toBe("Morning Technical Duty");
    expect(stripShiftTimeFromLabel("Afternoon Lab Shift (13:00-17:00)")).toBe("Afternoon Lab Shift");
    expect(stripShiftTimeFromLabel("Morning Technical Duty")).toBe("Morning Technical Duty");
    expect(stripShiftTimeFromLabel("(08:00–12:00)")).toBe("(08:00–12:00)");
  });

  it("formats Mandaue date-time and falls back cleanly on null or invalid values", () => {
    expect(formatMandaueDateTime(null)).toBe("—");
    expect(formatMandaueDateTime(undefined)).toBe("—");
    expect(formatMandaueDateTime("")).toBe("—");
    expect(formatMandaueDateTime("bad-date")).toBe("—");
    expect(formatMandaueDateTime("2026-11-22T17:00:00.000Z")).not.toBe("—");
  });
});

describe("CSV export", () => {
  it("sanitizes formulas after a leading newline", () => {
    expect(generateCsv([{ formula: "\n=1+1" }])).toBe("formula\r\n\"'\n=1+1\"");
  });

  it("sanitizes formula prefixes and applies RFC-4180 escaping", () => {
    expect(
      generateCsv([
        {
          formula: "=1+1",
          plus: "+1",
          minus: "-1",
          at: "@SUM(A1:A2)",
          comma: "first,second",
          quote: 'say "hello"',
          newline: "first\nsecond",
        },
      ])
    ).toBe(
      'formula,plus,minus,at,comma,quote,newline\r\n\'=1+1,\'+1,\'-1,\'@SUM(A1:A2),"first,second","say ""hello""","first\nsecond"'
    );
  });

  it("returns an empty string for empty input", () => {
    expect(generateCsv([])).toBe("");
  });
});
