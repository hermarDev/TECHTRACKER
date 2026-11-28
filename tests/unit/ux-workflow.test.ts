import { describe, expect, it } from "vitest";
import {
  canSubmitTaskStatus,
  isActiveAccountStatus,
  mergePageById,
  mergeThreadMessages,
} from "@/lib/ux/workflow";

describe("student workflow guards", () => {
  it("only allows active accounts into protected student workflows", () => {
    expect(isActiveAccountStatus("ACTIVE")).toBe(true);
    expect(isActiveAccountStatus("PENDING")).toBe(false);
    expect(isActiveAccountStatus("SUSPENDED")).toBe(false);
    expect(isActiveAccountStatus(undefined)).toBe(false);
  });

  it("only allows in-progress and returned tasks to be resubmitted", () => {
    expect(canSubmitTaskStatus("IN_PROGRESS")).toBe(true);
    expect(canSubmitTaskStatus("RETURNED")).toBe(true);
    expect(canSubmitTaskStatus("ASSIGNED")).toBe(false);
    expect(canSubmitTaskStatus("COMPLETED")).toBe(false);
  });
});

describe("paged collection merging", () => {
  it("replaces page one and merges later pages by id", () => {
    const initial = [{ id: "a", value: 1 }, { id: "b", value: 2 }];
    expect(mergePageById(initial, [{ id: "a", value: 3 }], 1)).toEqual([
      { id: "a", value: 3 },
    ]);
    expect(mergePageById(initial, [{ id: "b", value: 4 }, { id: "c", value: 5 }], 2)).toEqual([
      { id: "a", value: 1 },
      { id: "b", value: 4 },
      { id: "c", value: 5 },
    ]);
  });

  it("deduplicates cursor pages, applies updated records, and sorts messages oldest first", () => {
    const current = [
      { id: "m2", createdAt: "2026-11-29T10:02:00.000Z", body: "old version" },
      { id: "m3", createdAt: "2026-11-29T10:03:00.000Z", body: "newest" },
    ];
    const olderPage = [
      { id: "m1", createdAt: "2026-11-29T10:01:00.000Z", body: "oldest" },
      { id: "m2", createdAt: "2026-11-29T10:02:00.000Z", body: "updated" },
    ];

    expect(mergeThreadMessages(current, olderPage)).toEqual([
      olderPage[0],
      olderPage[1],
      current[1],
    ]);
  });
});
