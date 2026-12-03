import { describe, expect, it } from "vitest";
import {
  MAX_SPEC_LENGTH,
  MAX_WORKSTATIONS_PER_ADD,
  duplicateCodes,
  getInitialDraft,
  localNaming,
  makeCodes,
  nextAfterDraft,
  parseHardwareSpec,
  serializeHardware,
  validateNamingSequence,
  validateWorkstationSubmission,
} from "@/app/superadmin/_components/workstation-planner";
import type { Room } from "@/app/superadmin/_components/types";

function makeRoom(overrides: Partial<Room> = {}): Room {
  return {
    id: "room-1",
    name: "Lab 1",
    building: "Main",
    capacity: 40,
    isActive: true,
    units: [],
    ...overrides,
  };
}

describe("workstation-planner", () => {
  it("computes local naming continuation and padded codes", () => {
    const room = makeRoom({
      units: [
        { id: "u1", unitCode: "PC-01", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
        { id: "u2", unitCode: "PC-09", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
        { id: "u3", unitCode: "MON-12", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
      ],
    });

    expect(localNaming(room, "pc-")).toEqual({ startNumber: 10, padWidth: 2 });
    expect(makeCodes("PC-", 10, 2, 3)).toEqual(["PC-10", "PC-11", "PC-12"]);
    expect(makeCodes("  ", 1, 2, 3)).toEqual([]);
    expect(
      nextAfterDraft(
        [{ unitCode: "PC-099", specs: "Core i5" }],
        "PC-",
        room,
      ),
    ).toEqual({ startNumber: 100, padWidth: 3 });
  });

  it("detects case-insensitive duplicates against room and draft", () => {
    const room = makeRoom({
      units: [
        { id: "u1", unitCode: "PC-01", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
      ],
    });
    const duplicates = duplicateCodes(
      [
        { unitCode: "pc-01", specs: "" },
        { unitCode: "PC-02", specs: "" },
        { unitCode: "pc-02", specs: "" },
      ],
      room,
    );

    expect(duplicates).toEqual(["pc-01", "pc-02"]);
  });

  it("validates naming sequences and rejects >40 char unit codes", () => {
    expect(
      validateNamingSequence({ prefix: "   ", startNumber: "1", padWidth: "2", quantity: 2 }),
    ).toEqual({ ok: false, error: "Enter a prefix for workstation IDs." });

    expect(
      validateNamingSequence({ prefix: "PC-", startNumber: "abc", padWidth: "2", quantity: 2 }),
    ).toEqual({ ok: false, error: "Enter a whole-number start and a padding width of at least 1." });

    expect(
      validateNamingSequence({ prefix: "PC-", startNumber: "1", padWidth: "13", quantity: 2 }),
    ).toEqual({ ok: false, error: "Padding must be a whole number from 1 to 12." });

    expect(
      validateNamingSequence({ prefix: "X".repeat(38), startNumber: "1", padWidth: "3", quantity: 1 }),
    ).toEqual({ ok: false, error: "Generated workstation IDs must be 40 characters or fewer." });

    expect(
      validateNamingSequence({ prefix: "PC-", startNumber: "5", padWidth: "3", quantity: 2 }),
    ).toEqual({ ok: true, codes: ["PC-005", "PC-006"] });
  });

  it("validates capacity, specs length, and duplicates before submission", () => {
    const room = makeRoom({
      capacity: 2,
      units: [
        { id: "u1", unitCode: "PC-01", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
      ],
    });

    expect(
      validateWorkstationSubmission({
        prefix: "PC-",
        namingError: "",
        plannedUnits: [
          { unitCode: "PC-02", specs: "Core i5" },
          { unitCode: "PC-03", specs: "Core i5" },
        ],
        room,
        remainingCapacity: 1,
        specsLength: 7,
      }),
    ).toEqual({
      ok: false,
      kind: "capacity",
      message: "Only 1 spaces remain in this room.",
      remainingCapacity: 1,
    });

    expect(
      validateWorkstationSubmission({
        prefix: "PC-",
        namingError: "",
        plannedUnits: [{ unitCode: "pc-01", specs: "Core i5" }],
        room,
        remainingCapacity: 1,
        specsLength: 7,
      }),
    ).toEqual({
      ok: false,
      kind: "duplicate",
      message: "These workstation IDs are already in use: pc-01.",
      duplicates: ["pc-01"],
    });

    expect(
      validateWorkstationSubmission({
        prefix: "PC-",
        namingError: "",
        plannedUnits: [{ unitCode: "PC-02", specs: "x".repeat(MAX_SPEC_LENGTH + 1) }],
        room,
        remainingCapacity: 1,
        specsLength: MAX_SPEC_LENGTH + 1,
      }),
    ).toEqual({
      ok: false,
      kind: "specs",
      message: "Keep the combined hardware specifications within 200 characters.",
    });

    expect(
      validateWorkstationSubmission({
        prefix: "PC-",
        namingError: "",
        plannedUnits: [{ unitCode: "PC-02", specs: "Core i5" }],
        room,
        remainingCapacity: 1,
        specsLength: 7,
      }),
    ).toEqual({ ok: true });
  });

  it("builds initial draft capped by remaining room capacity and parses hardware specs", () => {
    const room = makeRoom({ capacity: 5, units: [
      { id: "u1", unitCode: "PC-01", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
      { id: "u2", unitCode: "PC-02", specs: "", condition: "FUNCTIONING", lastInspectedAt: null },
    ] });
    const draft = getInitialDraft(room);
    expect(draft).toHaveLength(3);
    expect(draft.map((u) => u.unitCode)).toEqual(["PC-03", "PC-04", "PC-05"]);
    expect(MAX_WORKSTATIONS_PER_ADD).toBe(500);

    const serialized = serializeHardware({
      cpu: "Core i5",
      ram: "16 GB",
      storage: "512 GB SSD",
      monitor: "",
      keyboard: "",
      mouse: "",
    });
    expect(serialized).toBe("CPU: Core i5 · RAM: 16 GB · Storage: 512 GB SSD");
    expect(parseHardwareSpec(serialized)).toEqual({
      cpu: "Core i5",
      ram: "16 GB",
      storage: "512 GB SSD",
      monitor: "",
      keyboard: "",
      mouse: "",
    });
  });
});
