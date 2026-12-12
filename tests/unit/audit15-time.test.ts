import { describe, expect, it } from "vitest";
import { preserveUnchangedManilaTimestamp, toManilaDateTimeInput } from "@/lib/time";

describe("audit15 preserved correction timestamps (#69)", () => {
  const timeIn = "2026-11-30T00:00:59.123456789Z"; // 08:00:59 Manila
  const timeOut = "2026-11-30T01:00:00.000Z"; // 09:00:00 Manila

  it("displays seconds-bearing timestamps at minute resolution in Manila", () => {
    expect(toManilaDateTimeInput(timeIn)).toBe("2026-11-30T08:00");
    expect(toManilaDateTimeInput(timeOut)).toBe("2026-11-30T09:00");
  });

  it("returns unchanged endpoints verbatim, keeping 59 whole minutes", () => {
    const resolvedIn = preserveUnchangedManilaTimestamp(toManilaDateTimeInput(timeIn), timeIn);
    const resolvedOut = preserveUnchangedManilaTimestamp(toManilaDateTimeInput(timeOut), timeOut);
    expect(resolvedIn).toBe(timeIn);
    expect(resolvedOut).toBe(timeOut);
    const wholeMinutes = Math.floor(
      (Date.parse(resolvedOut as string) - Date.parse(resolvedIn as string)) / 60_000,
    );
    expect(wholeMinutes).toBe(59);
  });

  it("parses an edited endpoint while preserving the other exactly", () => {
    expect(preserveUnchangedManilaTimestamp("2026-11-30T09:15", timeOut)).toBe(
      "2026-11-30T01:15:00.000Z",
    );
    expect(preserveUnchangedManilaTimestamp(toManilaDateTimeInput(timeIn), timeIn)).toBe(timeIn);
  });

  it("rejects empty and invalid inputs", () => {
    expect(preserveUnchangedManilaTimestamp("", timeIn)).toBeNull();
    expect(preserveUnchangedManilaTimestamp("not-a-date", timeIn)).toBeNull();
    expect(preserveUnchangedManilaTimestamp("2026-11-30T08:00", null)).toBe(
      "2026-11-30T00:00:00.000Z",
    );
  });
});
