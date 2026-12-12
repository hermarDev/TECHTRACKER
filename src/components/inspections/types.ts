export const CONDITIONS = ["FUNCTIONING", "NEEDS_MAINTENANCE", "NEEDS_REPAIR"] as const;
export type Condition = (typeof CONDITIONS)[number];

export type RoomUnit = {
  id: string;
  unitCode: string;
  condition: string;
};

export type Room = {
  id: string;
  name: string;
  building: string;
  units: RoomUnit[];
};

/**
 * Draft item for a single workstation.
 * `condition` stays null until the inspector explicitly chooses a condition
 * so historic unit status is never mistaken for current-session confirmation.
 */
export type DraftItem = {
  condition: Condition | null;
  remarks: string;
  reviewed: boolean;
  photoKey?: string;
  photoName?: string;
  updatedAt?: number;
};

export type InspectionDraft = {
  sessionId: string;
  summaryNote: string;
  items: Record<string, DraftItem>;
  updatedAt?: number;
};

export type RosterChange = {
  unitId: string;
  unitCode: string | null;
  kind: "missing" | "extra" | "duplicate";
};

export function getBulkFunctioningCandidates(units: RoomUnit[], items: InspectionDraft["items"]) {
  return units.filter((unit) => unit.condition === "FUNCTIONING" && !items[unit.id]?.reviewed);
}

export type UnitFilter = "ALL" | "UNREVIEWED" | "FLAGGED" | "INCOMPLETE";

export type UndoEntry = {
  unitId: string;
  previousItem: DraftItem | undefined;
  previousSelectedUnitId: string | null;
};

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const ACCEPTED_UPLOAD_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export const COMMON_DEFECT_REMARKS = [
  "Keyboard not responding",
  "Mouse defective",
  "Monitor no display",
  "No network / LAN",
  "Slow boot / OS issue",
  "Power / cable issue",
] as const;

export const CONDITION_LABELS: Record<Condition, string> = {
  FUNCTIONING: "Functioning",
  NEEDS_MAINTENANCE: "Maintenance",
  NEEDS_REPAIR: "Needs repair",
};

export function createDraftSessionId(): string {
  return typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
        byte.toString(16).padStart(2, "0")
      ).join("");
}

export function createEmptyDraftItem(): DraftItem {
  return {
    condition: null,
    remarks: "",
    reviewed: false,
  };
}

export function getDraftStorageKey(userId: string, roomId: string): string {
  return `techtracker-inspection-v2:${userId}:${roomId}`;
}

export function isUnitFlagged(item: DraftItem): boolean {
  return item.reviewed && item.condition !== null && item.condition !== "FUNCTIONING";
}

export function isUnitIncomplete(item: DraftItem): boolean {
  if (!item.reviewed || item.condition === null) return true;
  return item.condition !== "FUNCTIONING" && item.remarks.trim().length === 0;
}

export function isUnitMissingRemarks(item: DraftItem): boolean {
  return (
    item.reviewed &&
    item.condition !== null &&
    item.condition !== "FUNCTIONING" &&
    item.remarks.trim().length === 0
  );
}

export function getUnitStatusLabel(item: DraftItem): string {
  if (!item.reviewed || item.condition === null) return "Not reviewed";
  if (isUnitMissingRemarks(item)) return "Needs remarks";
  return CONDITION_LABELS[item.condition];
}

export function formatPreviousCondition(condition: string): string {
  if (condition === "FUNCTIONING") return "Functioning";
  if (condition === "NEEDS_MAINTENANCE") return "Maintenance";
  if (condition === "NEEDS_REPAIR") return "Needs repair";
  return condition.replaceAll("_", " ");
}

export function matchesUnitFilter(item: DraftItem, filter: UnitFilter): boolean {
  switch (filter) {
    case "ALL":
      return true;
    case "UNREVIEWED":
      return !item.reviewed || item.condition === null;
    case "FLAGGED":
      return isUnitFlagged(item);
    case "INCOMPLETE":
      return isUnitIncomplete(item);
  }
}

export function computeChecklistCounts(
  units: RoomUnit[],
  itemFor: (unit: RoomUnit) => DraftItem,
  hasPhoto?: (unitId: string) => boolean,
) {
  let reviewed = 0;
  let unreviewed = 0;
  let flagged = 0;
  let missingRemarks = 0;
  let incomplete = 0;
  let withPhoto = 0;

  for (const unit of units) {
    const item = itemFor(unit);
    if (item.reviewed && item.condition !== null) reviewed += 1;
    else unreviewed += 1;
    if (isUnitFlagged(item)) flagged += 1;
    if (isUnitMissingRemarks(item)) missingRemarks += 1;
    if (isUnitIncomplete(item)) incomplete += 1;
    if (hasPhoto?.(unit.id) ?? Boolean(item.photoKey)) withPhoto += 1;
  }

  return {
    total: units.length,
    reviewed,
    unreviewed,
    flagged,
    missingRemarks,
    incomplete,
    withPhoto,
  };
}

export type FindingsSummary = {
  total: number;
  functioning: number;
  maintenance: number;
  repair: number;
  flagged: number;
  photos: number;
  headline: string;
  breakdown: string | null;
};

export type InspectionItemCounts = {
  total: number;
  functioning: number;
  maintenance: number;
  repair: number;
  photos: number;
};

export function summarizeInspectionFindings(
  input: ReadonlyArray<{ condition: string; photoKey?: string | null }> | InspectionItemCounts,
): FindingsSummary {
  let total = 0;
  let functioning = 0;
  let maintenance = 0;
  let repair = 0;
  let photos = 0;

  if (Array.isArray(input)) {
    for (const item of input) {
      if (item.condition === "NEEDS_REPAIR") repair += 1;
      else if (item.condition === "NEEDS_MAINTENANCE") maintenance += 1;
      else functioning += 1;
      if (item.photoKey) photos += 1;
    }
    total = input.length;
  } else {
    const counts = input as InspectionItemCounts;
    total = counts.total;
    functioning = counts.functioning;
    maintenance = counts.maintenance;
    repair = counts.repair;
    photos = counts.photos;
  }

  const flagged = maintenance + repair;
  const headline =
    total === 0
      ? "No unit records"
      : flagged === 0
        ? `All OK · ${total} checked`
        : `${flagged} of ${total} flagged`;

  const parts: string[] = [];
  if (repair > 0) parts.push(`${repair} repair`);
  if (maintenance > 0) parts.push(`${maintenance} maint`);
  const breakdown = parts.length > 0 ? parts.join(" · ") : null;

  return { total, functioning, maintenance, repair, flagged, photos, headline, breakdown };
}

export type InspectionSubmissionItem = {
  unitId: string;
  condition: Condition;
  remarks: string | null;
  photoKey: string | null;
};

export type InspectionSubmissionPayload = {
  roomId: string;
  summaryNote: string | null;
  items: InspectionSubmissionItem[];
};

export type InspectionReceipt = {
  id: string;
  roomId?: string;
  summaryNote?: string | null;
  items?: Array<{
    unitId: string;
    condition: string;
    remarks?: string | null;
    photoKey?: string | null;
  }>;
};

function normalizeOptionalString(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Compares a server inspection receipt against the current submission payload
 * by unit ID so unit ordering and whitespace do not cause false conflicts.
 */
export function inspectionReceiptMatchesSubmission(
  receipt: InspectionReceipt,
  submission: InspectionSubmissionPayload,
): boolean {
  if (receipt.roomId !== undefined && receipt.roomId !== submission.roomId) {
    return false;
  }
  if (
    normalizeOptionalString(receipt.summaryNote) !==
    normalizeOptionalString(submission.summaryNote)
  ) {
    return false;
  }
  if (!Array.isArray(receipt.items) || receipt.items.length !== submission.items.length) {
    return false;
  }

  const receiptByUnit = new Map<
    string,
    { condition: string; remarks: string | null; photoKey: string | null }
  >();
  for (const item of receipt.items) {
    if (receiptByUnit.has(item.unitId)) return false;
    receiptByUnit.set(item.unitId, {
      condition: item.condition,
      remarks: normalizeOptionalString(item.remarks),
      photoKey: normalizeOptionalString(item.photoKey),
    });
  }

  for (const item of submission.items) {
    const saved = receiptByUnit.get(item.unitId);
    if (!saved) return false;
    if (saved.condition !== item.condition) return false;
    if (saved.remarks !== normalizeOptionalString(item.remarks)) return false;
    if (saved.photoKey !== normalizeOptionalString(item.photoKey)) return false;
  }

  return true;
}
