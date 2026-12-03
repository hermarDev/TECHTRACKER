import { describe, expect, it, vi } from "vitest";
import { manilaDateKey } from "@/lib/time";

describe("manilaDateKey", () => {
  it("rolls over to the next Manila day at 16:00 UTC", () => {
    expect(manilaDateKey("2026-12-31T15:59:59.999Z")).toBe("2026-12-31");
    expect(manilaDateKey("2026-12-31T16:00:00.000Z")).toBe("2027-01-01");
  });

  it("accepts Date objects, ISO timestamps, and date-only strings", () => {
    const timestamp = "2026-12-01T00:30:00+08:00";
    expect(manilaDateKey(timestamp)).toBe("2026-12-01");
    expect(manilaDateKey(new Date(timestamp))).toBe("2026-12-01");
    expect(manilaDateKey("2026-12-01")).toBe("2026-12-01");
  });

  it("uses the current Manila date when the input is omitted", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-01T16:00:00Z"));
      expect(manilaDateKey()).toBe("2026-12-02");
    } finally {
      vi.useRealTimers();
    }
  });
});
