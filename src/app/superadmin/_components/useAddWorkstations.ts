import * as React from "react";
import { toast } from "sonner";
import type { Room } from "./types";

export const MAX_WORKSTATIONS_PER_ADD = 500;

export const MAX_SPEC_LENGTH = 200;

const PROFILE_STORAGE_KEY = "techtracker:superadmin-workstation-profiles:v1";

type HardwareFields = {
  cpu: string;
  ram: string;
  storage: string;
  monitor: string;
  keyboard: string;
  mouse: string;
};

type WorkstationProfile = {
  id: string;
  name: string;
  hardware: HardwareFields;
};

type PlannedWorkstation = {
  unitCode: string;
  specs: string;
};

type NextIdsResponse = {
  roomId: string;
  capacity: number;
  registeredCount: number;
  remainingCapacity: number;
  suggestedPrefix: string;
  startNumber: number;
  padWidth: number;
  unitCodes: string[];
  conflicts: unknown[];
  capacityExceeded: boolean;
  error?: string;
};

type BulkResponse = {
  createdCount?: number;
  code?: "DUPLICATE_UNIT_CODES" | "CAPACITY_EXCEEDED" | string;
  error?: string;
  duplicates?: unknown[];
  remainingCapacity?: number;
  requested?: number;
};

type SubmissionError =
  | { kind: "duplicate"; message: string; duplicates: string[] }
  | { kind: "capacity"; message: string; remainingCapacity: number }
  | { kind: "failure"; message: string };

export type Props = {
  open: boolean;
  room: Room;
  rooms: Room[];
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
};

const EMPTY_HARDWARE: HardwareFields = {
  cpu: "",
  ram: "",
  storage: "",
  monitor: "",
  keyboard: "",
  mouse: "",
};

const STANDARD_HARDWARE: HardwareFields = {
  cpu: "Core i5",
  ram: "16 GB",
  storage: "512 GB SSD",
  monitor: "",
  keyboard: "",
  mouse: "",
};

const PROGRAMMING_HARDWARE: HardwareFields = {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeHardware(value: unknown): HardwareFields | null {
  if (!isRecord(value)) return null;
  const hardware = { ...EMPTY_HARDWARE };
  for (const field of HARDWARE_FIELDS) {
    const rawValue = value[field.key];
    if (typeof rawValue === "string") hardware[field.key] = rawValue.slice(0, MAX_SPEC_LENGTH);
  }
  return hardware;
}

export function loadProfiles(): WorkstationProfile[] {
  try {
    const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter(isRecord)
      .flatMap((item) => {
        const hardware = sanitizeHardware(item.hardware);
        if (typeof item.id !== "string" || typeof item.name !== "string" || !hardware) return [];
        return [{ id: item.id.slice(0, 80), name: item.name.trim().slice(0, 40), hardware }];
      })
      .filter((profile) => profile.id.length > 0 && profile.name.length > 0)
      .slice(0, 30);
  } catch {
    return [];
  }
}

function saveProfiles(profiles: WorkstationProfile[]): boolean {
  try {
    const minimalProfiles = profiles.map(({ id, name, hardware }) => ({ id, name, hardware }));
    window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(minimalProfiles));
    return true;
  } catch {
    return false;
  }
}

function serializeHardware(hardware: HardwareFields): string {
  return HARDWARE_FIELDS.flatMap(({ key, label }) => {
    const value = hardware[key].trim();
    return value ? [label + ": " + value] : [];
  }).join(" · ");
}

function parseHardwareSpec(specs: string): HardwareFields {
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

function localNaming(room: Room, prefix: string): { startNumber: number; padWidth: number } {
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

function makeCodes(prefix: string, startNumber: number, padWidth: number, quantity: number): string[] {
  const cleanedPrefix = prefix.trim();
  if (!cleanedPrefix || !Number.isSafeInteger(startNumber) || startNumber < 0 || !Number.isInteger(padWidth) || padWidth < 1) {
    return [];
  }
  return Array.from({ length: quantity }, (_, index) => cleanedPrefix + String(startNumber + index).padStart(padWidth, "0"));
}

function nextAfterDraft(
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

function duplicateCodes(units: PlannedWorkstation[], room: Room): string[] {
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

function duplicateLabels(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string") return [item];
    if (isRecord(item) && typeof item.unitCode === "string") return [item.unitCode];
    return [];
  });
}

function getInitialDraft(room: Room): PlannedWorkstation[] {
  const remaining = Math.max(0, room.capacity - room.units.length);
  const quantity = Math.min(30, remaining, MAX_WORKSTATIONS_PER_ADD);
  const naming = localNaming(room, "PC-");
  const codes = makeCodes("PC-", naming.startNumber, naming.padWidth, quantity);
  const standardSpecs = "Core i5 · 16 GB · 512 GB SSD";
  return codes.map((unitCode) => ({ unitCode, specs: standardSpecs }));
}

export function useAddWorkstations({ open, room, rooms, onOpenChange, onCreated }: Props) {
  const [plannedUnits, setPlannedUnits] = React.useState<PlannedWorkstation[]>(() => getInitialDraft(room));
  const [selectedUnits, setSelectedUnits] = React.useState<Set<number>>(() => new Set());
  const [prefix, setPrefix] = React.useState("PC-");
  const [startNumber, setStartNumber] = React.useState(() => String(localNaming(room, "PC-").startNumber));
  const [padWidth, setPadWidth] = React.useState(() => String(localNaming(room, "PC-").padWidth));
  const [showAdvancedNaming, setShowAdvancedNaming] = React.useState(false);
  const [namingError, setNamingError] = React.useState("");
  const [idsStatus, setIdsStatus] = React.useState("");
  const [capacitySnapshot, setCapacitySnapshot] = React.useState<Pick<NextIdsResponse, "capacity" | "registeredCount" | "remainingCapacity"> | null>(null);
  const [selectedProfileId, setSelectedProfileId] = React.useState("standard");
  const [hardwareFields, setHardwareFields] = React.useState<HardwareFields>({ ...STANDARD_HARDWARE });
  const [localProfiles, setLocalProfiles] = React.useState<WorkstationProfile[]>([]);
  const [customizeHardwareOpen, setCustomizeHardwareOpen] = React.useState(false);
  const [profileCreationOpen, setProfileCreationOpen] = React.useState(false);
  const [profileName, setProfileName] = React.useState("");
  const [profileSaveError, setProfileSaveError] = React.useState("");
  const [copyRoomId, setCopyRoomId] = React.useState("");
  const [copyPattern, setCopyPattern] = React.useState<string[]>([]);
  const [submissionError, setSubmissionError] = React.useState<SubmissionError | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [suggestingIds, setSuggestingIds] = React.useState(false);
  const prefixTouchedRef = React.useRef(false);
  const namingTouchedRef = React.useRef(false);

  const quantity = plannedUnits.length;
  const registeredCount = capacitySnapshot?.registeredCount ?? room.units.length;
  const capacity = capacitySnapshot?.capacity ?? room.capacity;
  const remainingCapacity = Math.max(0, capacitySnapshot?.remainingCapacity ?? capacity - registeredCount);
  const maxQuantity = Math.min(remainingCapacity, MAX_WORKSTATIONS_PER_ADD);
  const projectedCount = registeredCount + quantity;
  const projectedRemaining = Math.max(0, remainingCapacity - quantity);
  const profileSpecs = React.useMemo(() => {
    if (selectedProfileId === "none") return "";
    if (selectedProfileId === "standard") return "Core i5 · 16 GB · 512 GB SSD";
    if (selectedProfileId === "programming") return "Core i7 · 32 GB · 1 TB SSD";
    if (selectedProfileId === "copy-room") return copyPattern[0] ?? "";
    if (selectedProfileId.startsWith("saved:")) {
      const profileId = selectedProfileId.slice("saved:".length);
      const profile = localProfiles.find((item) => item.id === profileId);
      return profile ? serializeHardware(profile.hardware) : "";
    }
    return serializeHardware(hardwareFields);
  }, [copyPattern, hardwareFields, localProfiles, selectedProfileId]);
  const activeProfileDescription = React.useMemo(() => {
    if (selectedProfileId === "standard") return "Core i5 · 16 GB · 512 GB SSD";
    if (selectedProfileId === "programming") return "Core i7 · 32 GB · 1 TB SSD";
    if (selectedProfileId === "none") return "No specifications will be attached.";
    if (selectedProfileId === "copy-room") {
      const copiedRoom = rooms.find((item) => item.id === copyRoomId);
      return copiedRoom ? "Hardware pattern copied from " + copiedRoom.name + "." : "Choose a room with registered workstations.";
    }
    if (selectedProfileId.startsWith("saved:")) {
      const profile = localProfiles.find((item) => item.id === selectedProfileId.slice("saved:".length));
      return profile ? serializeHardware(profile.hardware) || "No specifications saved." : "Saved hardware profile.";
    }
    return serializeHardware(hardwareFields) || "Add details in Customize hardware.";
  }, [copyRoomId, hardwareFields, localProfiles, rooms, selectedProfileId]);
  const specsLength = profileSpecs.length;
  const tooLongCodes = plannedUnits.some((unit) => unit.unitCode.length > 40);
  const missingCopySource = selectedProfileId === "copy-room" && copyPattern.length === 0;
  const allSelected = quantity > 0 && selectedUnits.size === quantity;
  const selectedSummary = quantity === 0
    ? "Set a quantity to preview workstations."
    : quantity === 1
      ? plannedUnits[0]?.unitCode ?? "Workstation IDs are being prepared."
      : (plannedUnits[0]?.unitCode ?? "—") + " — " + (plannedUnits.at(-1)?.unitCode ?? "—");
  const progressValue = capacity > 0 ? Math.min(100, (projectedCount / capacity) * 100) : 0;

  React.useEffect(() => {
    if (!open || quantity < 1 || !prefix.trim()) {
      return;
    }
    const controller = new AbortController();
    const requestedPrefix = prefix.trim();
    const requestedQuantity = quantity;
    const params = new URLSearchParams({
      quantity: String(requestedQuantity),
      prefix: requestedPrefix,
    });
    const timer = window.setTimeout(() => {
      fetch("/api/superadmin/rooms/" + encodeURIComponent(room.id) + "/next-ids?" + params.toString(), {
        signal: controller.signal,
      })
        .then(async (response) => {
          const body = (await response.json().catch(() => ({}))) as NextIdsResponse;
          if (controller.signal.aborted) return;
          if (!response.ok) {
            setIdsStatus(body.error || "Showing a local ID preview. The server will check availability when you add workstations.");
            return;
          }
          setIdsStatus("");
          setCapacitySnapshot({
            capacity: body.capacity,
            registeredCount: body.registeredCount,
            remainingCapacity: body.remainingCapacity,
          });
          if (!prefixTouchedRef.current && body.suggestedPrefix && body.suggestedPrefix !== requestedPrefix) {
            setPrefix(body.suggestedPrefix);
            return;
          }
          if (!namingTouchedRef.current && Number.isSafeInteger(body.startNumber) && Number.isInteger(body.padWidth)) {
            setStartNumber(String(body.startNumber));
            setPadWidth(String(body.padWidth));
          }
          if (Array.isArray(body.unitCodes) && body.unitCodes.length === requestedQuantity) {
            if (!showAdvancedNaming) {
              setPlannedUnits((current) => {
                if (current.length !== requestedQuantity) return current;
                return current.map((unit, index) => ({ ...unit, unitCode: body.unitCodes[index] }));
              });
            } else if (!namingTouchedRef.current) {
              const codes = makeCodes(requestedPrefix, body.startNumber, body.padWidth, requestedQuantity);
              setPlannedUnits((current) => current.length === requestedQuantity
                ? current.map((unit, index) => ({ ...unit, unitCode: codes[index] ?? unit.unitCode }))
                : current);
            }
          }
          if (body.capacityExceeded) {
            setSubmissionError({
              kind: "capacity",
              message: "This room has fewer available spaces than the current quantity.",
              remainingCapacity: Math.max(0, body.remainingCapacity),
            });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setIdsStatus("Showing a local ID preview. The server will check availability when you add workstations.");
          }
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, prefix, quantity, room.id, showAdvancedNaming]);

  const setQuantity = (requested: number) => {
    const nextQuantity = Math.max(0, Math.min(maxQuantity, Math.floor(requested)));
    if (submissionError?.kind === "capacity" && nextQuantity <= submissionError.remainingCapacity) {
      setSubmissionError(null);
    }
    setSelectedUnits(new Set());
    setPlannedUnits((current) => {
      if (nextQuantity <= current.length) return current.slice(0, nextQuantity);
      const naming = showAdvancedNaming && current.length === 0
        ? { startNumber: Number(startNumber), padWidth: Number(padWidth) }
        : nextAfterDraft(current, prefix, room);
      const codes = makeCodes(prefix, naming.startNumber, naming.padWidth, nextQuantity - current.length);
      const additions = codes.map((unitCode) => ({ unitCode, specs: profileSpecs }));
      return [...current, ...additions];
    });
  };

  const applyCodes = (codes: string[]) => {
    setPlannedUnits((current) => {
      const updated = current.map((unit, index) => ({
        ...unit,
        unitCode: codes[index] ?? unit.unitCode,
      }));
      return updated;
    });
  };

  const handlePrefixChange = (value: string) => {
    prefixTouchedRef.current = true;
    setPrefix(value);
    if (!value.trim()) {
      setNamingError("Enter a prefix for workstation IDs.");
      return;
    }
    setNamingError("");
    const naming = showAdvancedNaming
      ? { startNumber: Number(startNumber), padWidth: Number(padWidth) }
      : localNaming(room, value);
    const codes = makeCodes(value, naming.startNumber, naming.padWidth, quantity);
    if (codes.some((code) => code.length > 40)) {
      setNamingError("Generated workstation IDs must be 40 characters or fewer.");
      return;
    }
    if (codes.length === quantity) {
      setNamingError("");
      applyCodes(codes);
    }
  };

  const handleStartNumberChange = (value: string) => {
    setStartNumber(value);
    namingTouchedRef.current = true;
    if (!prefix.trim()) {
      setNamingError("Enter a prefix for workstation IDs.");
      return;
    }
    const start = Number(value);
    const padding = Number(padWidth);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(start) || !Number.isInteger(padding) || padding < 1) {
      setNamingError("Enter a whole-number start and a padding width of at least 1.");
      return;
    }
    const codes = makeCodes(prefix, start, padding, quantity);
    if (codes.some((code) => code.length > 40)) {
      setNamingError("Generated workstation IDs must be 40 characters or fewer.");
      return;
    }
    setNamingError("");
    applyCodes(codes);
  };

  const handlePaddingChange = (value: string) => {
    setPadWidth(value);
    namingTouchedRef.current = true;
    if (!prefix.trim()) {
      setNamingError("Enter a prefix for workstation IDs.");
      return;
    }
    const padding = Number(value);
    const start = Number(startNumber);
    if (!/^\d+$/.test(value) || !Number.isInteger(padding) || padding < 1 || padding > 12 || !Number.isSafeInteger(start)) {
      setNamingError("Padding must be a whole number from 1 to 12.");
      return;
    }
    const codes = makeCodes(prefix, start, padding, quantity);
    if (codes.some((code) => code.length > 40)) {
      setNamingError("Generated workstation IDs must be 40 characters or fewer.");
      return;
    }
    setNamingError("");
    applyCodes(codes);
  };

  const selectProfile = (value: string) => {
    const refreshedProfiles = loadProfiles();
    setLocalProfiles(refreshedProfiles);
    setSelectedProfileId(value);
    setProfileCreationOpen(false);
    setProfileSaveError("");

    if (value === "standard") {
      setHardwareFields({ ...STANDARD_HARDWARE });
      setCopyRoomId("");
      setCopyPattern([]);
    } else if (value === "programming") {
      setHardwareFields({ ...PROGRAMMING_HARDWARE });
      setCopyRoomId("");
      setCopyPattern([]);
    } else if (value === "none") {
      setHardwareFields({ ...EMPTY_HARDWARE });
      setCopyRoomId("");
      setCopyPattern([]);
    } else if (value.startsWith("saved:")) {
      const profile = refreshedProfiles.find((item) => item.id === value.slice("saved:".length));
      if (profile) setHardwareFields({ ...profile.hardware });
      setCopyRoomId("");
      setCopyPattern([]);
    } else if (value === "copy-room") {
      setCopyRoomId("");
      setCopyPattern([]);
    }
  };

  const copyFromRoom = (roomId: string) => {
    setCopyRoomId(roomId);
    const sourceRoom = rooms.find((item) => item.id === roomId);
    if (!sourceRoom) return;
    const pattern = sourceRoom.units.map((unit) => unit.specs.slice(0, MAX_SPEC_LENGTH));
    if (pattern.length === 0) return;
    setCopyPattern(pattern);
    setHardwareFields(parseHardwareSpec(pattern[0]));
    setSelectedUnits(new Set());
    setPlannedUnits((current) => current.map((unit, index) => ({
      ...unit,
      specs: pattern[index % pattern.length],
    })));
  };

  const updateHardwareField = (field: keyof HardwareFields, value: string) => {
    setHardwareFields((current) => ({ ...current, [field]: value }));
    setSelectedProfileId("custom");
    setProfileSaveError("");
  };

  const saveProfile = () => {
    const name = profileName.trim();
    if (!name) {
      setProfileSaveError("Enter a profile name.");
      return;
    }
    if (name.length > 40) {
      setProfileSaveError("Profile names must be 40 characters or fewer.");
      return;
    }
    if (serializeHardware(hardwareFields).length > MAX_SPEC_LENGTH) {
      setProfileSaveError("Keep the combined hardware specifications within 200 characters.");
      return;
    }
    const currentProfiles = loadProfiles();
    if (currentProfiles.some((profile) => profile.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      setProfileSaveError("A profile with that name already exists.");
      return;
    }
    const id = "profile-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    const nextProfiles = [...currentProfiles, { id, name, hardware: { ...hardwareFields } }];
    if (!saveProfiles(nextProfiles)) {
      setProfileSaveError("This browser could not save the profile. Your workstation draft is unchanged.");
      return;
    }
    setLocalProfiles(nextProfiles);
    setSelectedProfileId("saved:" + id);
    setProfileCreationOpen(false);
    setProfileName("");
    setProfileSaveError("");
  };

  const applyProfileToSelected = () => {
    if (selectedUnits.size === 0 || specsLength > MAX_SPEC_LENGTH) return;
    setPlannedUnits((current) => current.map((unit, index) => (
      selectedUnits.has(index) ? { ...unit, specs: profileSpecs } : unit
    )));
    setSelectedUnits(new Set());
  };

  const removeSelected = () => {
    if (selectedUnits.size === 0) return;
    setPlannedUnits((current) => current.filter((_, index) => !selectedUnits.has(index)));
    setSelectedUnits(new Set());
    setSubmissionError(null);
  };

  const toggleWorkstation = (index: number) => {
    setSelectedUnits((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const suggestNextAvailableIds = async () => {
    setSuggestingIds(true);
    setIdsStatus("");
    const requestedQuantity = plannedUnits.length;
    const requestedPrefix = prefix.trim();
    const params = new URLSearchParams({
      quantity: String(requestedQuantity),
      prefix: requestedPrefix || "PC-",
    });
    try {
      const response = await fetch("/api/superadmin/rooms/" + encodeURIComponent(room.id) + "/next-ids?" + params.toString());
      const body = (await response.json().catch(() => ({}))) as NextIdsResponse;
      if (!response.ok) {
        setIdsStatus(body.error || "Available workstation IDs could not be loaded. Your draft is unchanged.");
        return;
      }
      setCapacitySnapshot({
        capacity: body.capacity,
        registeredCount: body.registeredCount,
        remainingCapacity: body.remainingCapacity,
      });
      if (body.capacityExceeded) {
        setSubmissionError({
          kind: "capacity",
          message: "This room has fewer available spaces than the current quantity.",
          remainingCapacity: Math.max(0, body.remainingCapacity),
        });
        return;
      }
      const suggestedPrefix = body.suggestedPrefix || requestedPrefix || "PC-";
      prefixTouchedRef.current = false;
      namingTouchedRef.current = false;
      setPrefix(suggestedPrefix);
      setStartNumber(String(body.startNumber));
      setPadWidth(String(body.padWidth));
      setShowAdvancedNaming(false);
      const codes = Array.isArray(body.unitCodes) && body.unitCodes.length === requestedQuantity
        ? body.unitCodes
        : makeCodes(suggestedPrefix, body.startNumber, body.padWidth, requestedQuantity);
      applyCodes(codes);
      setSubmissionError(null);
    } catch {
      setIdsStatus("Available workstation IDs could not be loaded. Your draft is unchanged.");
    } finally {
      setSuggestingIds(false);
    }
  };

  const adjustToCapacity = () => {
    if (submissionError?.kind !== "capacity") return;
    setQuantity(submissionError.remainingCapacity);
    setSubmissionError(null);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || quantity < 1) return;
    const cleanedPrefix = prefix.trim();
    if (!cleanedPrefix) {
      setNamingError("Enter a prefix for workstation IDs.");
      return;
    }
    if (namingError) return;
    if (tooLongCodes) {
      setNamingError("Generated workstation IDs must be 40 characters or fewer.");
      return;
    }
    if (specsLength > MAX_SPEC_LENGTH) {
      setProfileSaveError("Keep the combined hardware specifications within 200 characters.");
      return;
    }
    const localDuplicates = duplicateCodes(plannedUnits, room);
    if (localDuplicates.length > 0) {
      setSubmissionError({
        kind: "duplicate",
        message: "These workstation IDs are already in use: " + localDuplicates.join(", ") + ".",
        duplicates: localDuplicates,
      });
      return;
    }
    if (quantity > remainingCapacity) {
      setSubmissionError({
        kind: "capacity",
        message: "Only " + remainingCapacity + " spaces remain in this room.",
        remainingCapacity,
      });
      return;
    }

    setBusy(true);
    setSubmissionError(null);
    try {
      const response = await fetch("/api/superadmin/rooms/" + encodeURIComponent(room.id) + "/units/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          units: plannedUnits.map((unit) => ({
            unitCode: unit.unitCode.trim(),
            ...(unit.specs.trim() ? { specs: unit.specs.trim() } : {}),
          })),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as BulkResponse;
      if (response.status === 409 && body.code === "DUPLICATE_UNIT_CODES") {
        const duplicates = duplicateLabels(body.duplicates);
        setSubmissionError({
          kind: "duplicate",
          message: duplicates.length > 0
            ? "These workstation IDs are already in use: " + duplicates.join(", ") + "."
            : "One or more workstation IDs are already in use.",
          duplicates,
        });
        return;
      }
      if (response.status === 409 && body.code === "CAPACITY_EXCEEDED") {
        const remaining = Number.isInteger(body.remainingCapacity)
          ? Math.max(0, body.remainingCapacity as number)
          : remainingCapacity;
        setCapacitySnapshot((current) => ({
          capacity: current?.capacity ?? room.capacity,
          registeredCount: current?.registeredCount ?? room.units.length,
          remainingCapacity: remaining,
        }));
        setSubmissionError({
          kind: "capacity",
          message: "The room capacity changed. Adjust the quantity and submit again.",
          remainingCapacity: remaining,
        });
        return;
      }
      if (!response.ok) {
        setSubmissionError({
          kind: "failure",
          message: (body.error && body.error !== body.code ? body.error + " " : "") +
            "Workstations could not be added. Your draft is still here; retry when ready.",
        });
        return;
      }
      const createdCount = body.createdCount ?? quantity;
      toast.success(createdCount + (createdCount === 1 ? " workstation added." : " workstations added."));
      onCreated();
      onOpenChange(false);
    } catch {
      setSubmissionError({
        kind: "failure",
        message: "Workstations could not be added. Your draft is still here; check your connection and retry.",
      });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (busy || suggestingIds) return;
    onOpenChange(nextOpen);
  };

  const displayRemaining = projectedRemaining === 1
    ? "1 space remaining"
    : projectedRemaining + " spaces remaining";
  const copyableRooms = rooms.filter((item) => item.id !== room.id && item.units.length > 0);

  return {
    activeProfileDescription,
    adjustToCapacity,
    allSelected,
    applyProfileToSelected,
    busy,
    capacity,
    copyFromRoom,
    copyPattern,
    copyRoomId,
    copyableRooms,
    customizeHardwareOpen,
    displayRemaining,
    handleOpenChange,
    handlePaddingChange,
    handlePrefixChange,
    handleStartNumberChange,
    hardwareFields,
    idsStatus,
    localProfiles,
    maxQuantity,
    missingCopySource,
    namingError,
    open,
    padWidth,
    plannedUnits,
    prefix,
    profileCreationOpen,
    profileName,
    profileSaveError,
    progressValue,
    projectedCount,
    quantity,
    remainingCapacity,
    removeSelected,
    room,
    saveProfile,
    selectProfile,
    selectedProfileId,
    selectedSummary,
    selectedUnits,
    setCustomizeHardwareOpen,
    setLocalProfiles,
    setProfileCreationOpen,
    setProfileName,
    setProfileSaveError,
    setQuantity,
    setSelectedUnits,
    setShowAdvancedNaming,
    showAdvancedNaming,
    specsLength,
    startNumber,
    submissionError,
    submit,
    suggestNextAvailableIds,
    suggestingIds,
    toggleWorkstation,
    tooLongCodes,
    updateHardwareField,
  };
}
