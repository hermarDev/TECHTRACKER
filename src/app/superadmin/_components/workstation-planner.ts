import type { Room } from "./types";

export const MAX_WORKSTATIONS_PER_ADD = 500;
export const MAX_SPEC_LENGTH = 200;

export type HardwareFields = {
  cpu: string;
  ram: string;
  storage: string;
  monitor: string;
  keyboard: string;
  mouse: string;
};

export type WorkstationProfile = {
  id: string;
  name: string;
  hardware: HardwareFields;
};

export type PlannedWorkstation = {
  unitCode: string;
  specs: string;
};

export type SubmissionError =
  | { kind: "duplicate"; message: string; duplicates: string[] }
  | { kind: "capacity"; message: string; remainingCapacity: number }
  | { kind: "failure"; message: string };

export const EMPTY_HARDWARE: HardwareFields = {
  cpu: "",
  ram: "",
  storage: "",
  monitor: "",
  keyboard: "",
  mouse: "",
};

export const STANDARD_HARDWARE: HardwareFields = {
  cpu: "Core i5",
  ram: "16 GB",
  storage: "512 GB SSD",
  monitor: "",
  keyboard: "",
  mouse: "",
};

export const PROGRAMMING_HARDWARE: HardwareFields = {
  cpu: "Core i7",
  ram: "32 GB",
  storage: "1 TB SSD",
  monitor: "",
  keyboard: "",
  mouse: "",
};

export const HARDWARE_FIELDS: { key: keyof HardwareFields; label: string }[] = [
  { key: "cpu", label: "CPU" },
  { key: "ram", label: "RAM" },
  { key: "storage", label: "Storage" },
  { key: "monitor", label: "Monitor" },
  { key: "keyboard", label: "Keyboard" },
  { key: "mouse", label: "Mouse" },
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeHardware(value: unknown): HardwareFields | null {
  if (!isRecord(value)) return null;
  const hardware = { ...EMPTY_HARDWARE };
  for (const field of HARDWARE_FIELDS) {
    const rawValue = value[field.key];
    if (typeof rawValue === "string") hardware[field.key] = rawValue.slice(0, MAX_SPEC_LENGTH);
  }
  return hardware;
}

export function serializeHardware(hardware: HardwareFields): string {
  return HARDWARE_FIELDS.flatMap(({ key, label }) => {
    const value = hardware[key].trim();
    return value ? [label + ": " + value] : [];
  }).join(" · ");
}

export function parseHardwareSpec(specs: string): HardwareFields {
  const fields = { ...EMPTY_HARDWARE };
  const parts = specs.split(/\s*[·,]\s*/).map((part) => part.trim()).filter(Boolean);
  const labels = new Map<string, keyof HardwareFields>([
    ["cpu", "cpu"],
    ["ram", "ram"],
    ["storage", "storage"],
    ["monitor", "monitor"],
    ["keyboard", "keyboard"],
    ["mouse", "mouse"],
  ]);
  const unlabelled: string[] = [];

  for (const part of parts) {
    const separator = part.indexOf(":");
    if (separator > 0) {
      const field = labels.get(part.slice(0, separator).trim().toLocaleLowerCase());
      if (field) {
        fields[field] = part.slice(separator + 1).trim().slice(0, MAX_SPEC_LENGTH);
        continue;
      }
    }
    unlabelled.push(part);
  }

  if (unlabelled.length > 0) {
    for (const [index, field] of HARDWARE_FIELDS.entries()) {
      if (!fields[field.key] && unlabelled[index]) fields[field.key] = unlabelled[index].slice(0, MAX_SPEC_LENGTH);
    }
  }
  if (!serializeHardware(fields) && specs.trim()) fields.cpu = specs.trim().slice(0, MAX_SPEC_LENGTH);
  return fields;
}

export function localNaming(room: Room, prefix: string): { startNumber: number; padWidth: number } {
  const normalizedPrefix = prefix.trim().toLocaleLowerCase();
  let largestNumber = 0;
  let padWidth = 2;

  for (const unit of room.units) {
    const code = unit.unitCode.trim();
    if (!code.toLocaleLowerCase().startsWith(normalizedPrefix)) continue;
    const suffix = code.slice(prefix.trim().length);
    if (!/^\d+$/.test(suffix)) continue;
    const number = Number(suffix);
    if (Number.isSafeInteger(number) && number > largestNumber) largestNumber = number;
    padWidth = Math.max(padWidth, suffix.length);
  }

  return { startNumber: largestNumber + 1, padWidth };
}

export function makeCodes(prefix: string, startNumber: number, padWidth: number, quantity: number): string[] {
  const cleanedPrefix = prefix.trim();
  if (!cleanedPrefix || !Number.isSafeInteger(startNumber) || startNumber < 0 || !Number.isInteger(padWidth) || padWidth < 1) {
    return [];
  }
  return Array.from({ length: quantity }, (_, index) => cleanedPrefix + String(startNumber + index).padStart(padWidth, "0"));
}

export function nextAfterDraft(
  units: PlannedWorkstation[],
  prefix: string,
  room: Room,
): { startNumber: number; padWidth: number } {
  const lastCode = units.at(-1)?.unitCode.trim() ?? "";
  const cleanedPrefix = prefix.trim();
  const suffix = lastCode.toLocaleLowerCase().startsWith(cleanedPrefix.toLocaleLowerCase())
    ? lastCode.slice(cleanedPrefix.length)
    : "";
  if (/^\d+$/.test(suffix)) {
    return { startNumber: Number(suffix) + 1, padWidth: Math.max(2, suffix.length) };
  }
  return localNaming(room, cleanedPrefix);
}

export function duplicateCodes(units: PlannedWorkstation[], room: Room): string[] {
  const existing = new Set(room.units.map((unit) => unit.unitCode.trim().toLocaleLowerCase()));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const unit of units) {
    const code = unit.unitCode.trim();
    const normalized = code.toLocaleLowerCase();
    if (!code) continue;
    if (existing.has(normalized) || seen.has(normalized)) duplicates.add(code);
    seen.add(normalized);
  }
  return [...duplicates];
}

export function duplicateLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item];
    if (isRecord(item) && typeof item.unitCode === "string") return [item.unitCode];
    return [];
  });
}

export function getInitialDraft(room: Room): PlannedWorkstation[] {
  const remaining = Math.max(0, room.capacity - room.units.length);
  const quantity = Math.min(30, remaining, MAX_WORKSTATIONS_PER_ADD);
  const naming = localNaming(room, "PC-");
  const codes = makeCodes("PC-", naming.startNumber, naming.padWidth, quantity);
  const standardSpecs = "Core i5 · 16 GB · 512 GB SSD";
  return codes.map((unitCode) => ({ unitCode, specs: standardSpecs }));
}

export function validateNamingSequence({
  prefix,
  startNumber,
  padWidth,
  quantity,
}: {
  prefix: string;
  startNumber: string;
  padWidth: string;
  quantity: number;
}): { ok: true; codes: string[] } | { ok: false; error: string } {
  if (!prefix.trim()) {
    return { ok: false, error: "Enter a prefix for workstation IDs." };
  }
  const start = Number(startNumber);
  const padding = Number(padWidth);
  if (!/^\d+$/.test(startNumber) || !Number.isSafeInteger(start) || !Number.isInteger(padding) || padding < 1) {
    return { ok: false, error: "Enter a whole-number start and a padding width of at least 1." };
  }
  if (!/^\d+$/.test(padWidth) || padding > 12) {
    return { ok: false, error: "Padding must be a whole number from 1 to 12." };
  }
  const codes = makeCodes(prefix, start, padding, quantity);
  if (codes.some((code) => code.length > 40)) {
    return { ok: false, error: "Generated workstation IDs must be 40 characters or fewer." };
  }
  return { ok: true, codes };
}

export function validateWorkstationSubmission({
  prefix,
  namingError,
  plannedUnits,
  room,
  remainingCapacity,
  specsLength,
}: {
  prefix: string;
  namingError: string;
  plannedUnits: PlannedWorkstation[];
  room: Room;
  remainingCapacity: number;
  specsLength: number;
}):
  | { ok: true }
  | { ok: false; kind: "naming" | "specs"; message: string }
  | { ok: false; kind: "duplicate"; message: string; duplicates: string[] }
  | { ok: false; kind: "capacity"; message: string; remainingCapacity: number } {
  if (!prefix.trim()) {
    return { ok: false, kind: "naming", message: "Enter a prefix for workstation IDs." };
  }
  if (namingError) {
    return { ok: false, kind: "naming", message: namingError };
  }
  if (plannedUnits.some((unit) => unit.unitCode.length > 40)) {
    return { ok: false, kind: "naming", message: "Generated workstation IDs must be 40 characters or fewer." };
  }
  if (specsLength > MAX_SPEC_LENGTH) {
    return { ok: false, kind: "specs", message: "Keep the combined hardware specifications within 200 characters." };
  }
  const localDuplicates = duplicateCodes(plannedUnits, room);
  if (localDuplicates.length > 0) {
    return {
      ok: false,
      kind: "duplicate",
      message: "These workstation IDs are already in use: " + localDuplicates.join(", ") + ".",
      duplicates: localDuplicates,
    };
  }
  if (plannedUnits.length > remainingCapacity) {
    return {
      ok: false,
      kind: "capacity",
      message: "Only " + remainingCapacity + " spaces remain in this room.",
      remainingCapacity,
    };
  }
  return { ok: true };
}
