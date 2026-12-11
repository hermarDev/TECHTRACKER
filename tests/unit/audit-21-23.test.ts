import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { isWithinSchedule } from "@/components/attendance/useSmartDutyClock";
import * as draftFormModule from "@/hooks/useDraftForm";
import RegisterPage from "@/app/(auth)/register/page";

const MORNING_SCHEDULE = {
  id: "sched-morning",
  label: "Morning Technical Duty (08:00–12:00)",
  startTime: "08:00",
  endTime: "12:00",
  graceMinutes: 15,
  batchId: "batch-1",
};

describe("Issue #21: isWithinSchedule matches backend start + grace cutoff", () => {
  it("accepts Duty Shifts inside early grace and before start + grace", () => {
    expect(isWithinSchedule("2026-12-09T07:45:00+08:00", MORNING_SCHEDULE)).toBe(true);
    expect(isWithinSchedule("2026-12-09T08:00:00+08:00", MORNING_SCHEDULE)).toBe(true);
    expect(isWithinSchedule("2026-12-09T08:14:00+08:00", MORNING_SCHEDULE)).toBe(true);
  });

  it("rejects Duty Shifts at or after start + grace and before start - grace", () => {
    expect(isWithinSchedule("2026-12-09T07:44:00+08:00", MORNING_SCHEDULE)).toBe(false);
    expect(isWithinSchedule("2026-12-09T08:15:00+08:00", MORNING_SCHEDULE)).toBe(false);
    expect(isWithinSchedule("2026-12-09T10:00:00+08:00", MORNING_SCHEDULE)).toBe(false);
  });

  it("uses start + 1 cutoff when graceMinutes is 0", () => {
    const zeroGrace = { ...MORNING_SCHEDULE, graceMinutes: 0 };
    expect(isWithinSchedule("2026-12-09T08:00:00+08:00", zeroGrace)).toBe(true);
    expect(isWithinSchedule("2026-12-09T08:01:00+08:00", zeroGrace)).toBe(false);
  });
});

describe("Issue #23: RegisterPage does not persist registration PII to localStorage", () => {
  it("renders empty form fields without invoking useDraftForm", () => {
    const spy = vi.spyOn(draftFormModule, "useDraftForm");
    try {
      const html = renderToStaticMarkup(createElement(RegisterPage));
      expect(spy).not.toHaveBeenCalled();
      expect(html).toContain('id="email"');
      expect(html).toContain('id="studentIdNo"');
      expect(html).toContain('id="fullName"');
    } finally {
      spy.mockRestore();
    }
  });
});
