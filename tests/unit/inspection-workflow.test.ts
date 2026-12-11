import { describe, expect, it } from "vitest";
import {
  type DraftItem,
  type RoomUnit,
  computeChecklistCounts,
  createEmptyDraftItem,
  getBulkFunctioningCandidates,
  getDraftStorageKey,
  getUnitStatusLabel,
  isUnitFlagged,
  isUnitIncomplete,
  isUnitMissingRemarks,
  matchesUnitFilter,
  summarizeInspectionFindings,
} from "@/components/inspections/types";

describe("Lab Inspection workflow helpers", () => {
  const units: RoomUnit[] = [
    { id: "u1", unitCode: "LAB1-WS-01", condition: "FUNCTIONING" },
    { id: "u2", unitCode: "LAB1-WS-02", condition: "NEEDS_MAINTENANCE" },
    { id: "u3", unitCode: "LAB1-WS-03", condition: "FUNCTIONING" },
    { id: "u4", unitCode: "LAB1-WS-04", condition: "NEEDS_REPAIR" },
  ];

  it("previews only unreviewed units whose current condition is Functioning", () => {
    const reviewed = { condition: "NEEDS_REPAIR", remarks: "Dead monitor", reviewed: true } as const;
    expect(getBulkFunctioningCandidates(units, { u1: reviewed }).map((unit) => unit.id))
      .toEqual(["u3"]);
  });

  it("never treats unreviewed units as confirmed functioning", () => {
    const empty = createEmptyDraftItem();
    expect(empty.condition).toBeNull();
    expect(empty.reviewed).toBe(false);
    expect(getUnitStatusLabel(empty)).toBe("Not reviewed");
    expect(isUnitIncomplete(empty)).toBe(true);
    expect(isUnitFlagged(empty)).toBe(false);
    expect(matchesUnitFilter(empty, "UNREVIEWED")).toBe(true);
    expect(matchesUnitFilter(empty, "INCOMPLETE")).toBe(true);
    expect(matchesUnitFilter(empty, "FLAGGED")).toBe(false);
  });

  it("computes counts and blockers accurately across reviewed, flagged, and missing remarks", () => {
    const draftItems: Record<string, DraftItem> = {
      u1: { condition: "FUNCTIONING", remarks: "", reviewed: true },
      u2: { condition: "NEEDS_MAINTENANCE", remarks: "", reviewed: true },
      u4: { condition: "NEEDS_REPAIR", remarks: "Power supply dead", reviewed: true },
    };
    const itemFor = (unit: RoomUnit) => draftItems[unit.id] ?? createEmptyDraftItem();

    const counts = computeChecklistCounts(units, itemFor);
    expect(counts.total).toBe(4);
    expect(counts.reviewed).toBe(3);
    expect(counts.unreviewed).toBe(1);
    expect(counts.flagged).toBe(2);
    expect(counts.missingRemarks).toBe(1);
    expect(counts.incomplete).toBe(2); // u3 unreviewed + u2 missing remarks

    expect(isUnitMissingRemarks(draftItems.u2)).toBe(true);
    expect(isUnitMissingRemarks(draftItems.u4)).toBe(false);
    expect(getUnitStatusLabel(draftItems.u2)).toBe("Needs remarks");
    expect(getUnitStatusLabel(draftItems.u4)).toBe("Needs repair");
  });

  it("isolates draft storage keys by userId and roomId", () => {
    const k1 = getDraftStorageKey("student-1", "room-a");
    const k2 = getDraftStorageKey("student-2", "room-a");
    const k3 = getDraftStorageKey("student-1", "room-b");
    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k2).not.toBe(k3);
  });

  it("summarizes inspection findings distinctly for empty, clean, and flagged submissions", () => {
    const empty = summarizeInspectionFindings([]);
    expect(empty.headline).toBe("No unit records");
    expect(empty.breakdown).toBeNull();

    const clean = summarizeInspectionFindings([
      { condition: "FUNCTIONING", photoKey: null },
      { condition: "FUNCTIONING", photoKey: "uploads/u1/ok.jpg" },
    ]);
    expect(clean.headline).toBe("All OK · 2 checked");
    expect(clean.breakdown).toBeNull();
    expect(clean.photos).toBe(1);

    const flagged = summarizeInspectionFindings([
      { condition: "FUNCTIONING", photoKey: null },
      { condition: "NEEDS_MAINTENANCE", photoKey: null },
      { condition: "NEEDS_REPAIR", photoKey: "uploads/u1/bad.jpg" },
    ]);
    expect(flagged.headline).toBe("2 of 3 flagged");
    expect(flagged.breakdown).toBe("1 repair · 1 maint");
    expect(flagged.flagged).toBe(2);
    expect(flagged.photos).toBe(1);
  });
});
