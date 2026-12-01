"use client";

import * as React from "react";
import { Check, CircleAlert, ChevronDown, Minus, Pencil, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Room } from "./types";

const MAX_WORKSTATIONS_PER_ADD = 500;
const MAX_SPEC_LENGTH = 200;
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

type Props = {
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

const HARDWARE_FIELDS: { key: keyof HardwareFields; label: string }[] = [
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

function loadProfiles(): WorkstationProfile[] {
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

export function AddWorkstationsDialog({ open, room, rooms, onOpenChange, onCreated }: Props) {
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

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[92dvh] min-w-0 flex-col gap-0 overflow-hidden sm:max-w-4xl max-sm:fixed max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:p-0"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close add workstations dialog"
          className="absolute right-2 top-[calc(env(safe-area-inset-top)+0.5rem)] min-h-11 min-w-11 max-sm:right-[calc(env(safe-area-inset-right)+0.5rem)]"
          disabled={busy || suggestingIds}
          onClick={() => handleOpenChange(false)}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
        <DialogHeader className="shrink-0 border-b border-border px-4 py-4 pr-14 sm:px-6 max-sm:pl-[calc(env(safe-area-inset-left)+1rem)] max-sm:pr-[calc(env(safe-area-inset-right)+3.5rem)] max-sm:pt-[calc(env(safe-area-inset-top)+1rem)]">
          <DialogTitle className="text-lg">Add workstations</DialogTitle>
          <DialogDescription className="break-words">
            {room.name} · {room.building} · {room.units.length} of {room.capacity} registered
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-36 sm:px-6 sm:pb-6 max-sm:pl-[calc(env(safe-area-inset-left)+1rem)] max-sm:pr-[calc(env(safe-area-inset-right)+1rem)]">
            <section aria-labelledby="workstation-quantity-heading" className="grid min-w-0 gap-3">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 id="workstation-quantity-heading" className="font-medium">How many workstations?</h2>
                  <p className="text-sm text-muted-foreground">Choose a quantity before reviewing IDs or hardware.</p>
                </div>
                <div className="flex min-h-11 items-center gap-2 rounded-lg border border-border p-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="min-h-11 min-w-11"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 0 || busy}
                    onClick={() => setQuantity(quantity - 1)}
                  >
                    <Minus className="size-4" aria-hidden="true" />
                  </Button>
                  <Input
                    aria-label="Number of workstations"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={maxQuantity}
                    value={quantity}
                    disabled={busy}
                    onChange={(event) => setQuantity(Number(event.target.value || 0))}
                    className="h-11 w-16 border-0 px-1 text-center font-mono tabular-ledger shadow-none focus-visible:ring-0"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="min-h-11 min-w-11"
                    aria-label="Increase quantity"
                    disabled={quantity >= maxQuantity || busy}
                    onClick={() => setQuantity(quantity + 1)}
                  >
                    <Plus className="size-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Quick quantity presets">
                {[1, 10, 20, 30, 40].map((preset) => (
                  <Button
                    key={preset}
                    type="button"
                    variant={quantity === preset ? "secondary" : "outline"}
                    className="min-h-11 min-w-11 px-3"
                    aria-pressed={quantity === preset}
                    disabled={preset > maxQuantity || busy}
                    onClick={() => setQuantity(preset)}
                  >
                    {preset}
                  </Button>
                ))}
                {remainingCapacity > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={maxQuantity === 0 || quantity === maxQuantity || busy}
                    onClick={() => setQuantity(maxQuantity)}
                  >
                    Fill remaining
                  </Button>
                )}
              </div>

              <div className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium tabular-ledger">{projectedCount} / {capacity} workstations</span>
                  <span className="text-muted-foreground">{displayRemaining}</span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Projected room capacity"
                  aria-valuemin={0}
                  aria-valuemax={capacity}
                  aria-valuenow={Math.min(projectedCount, capacity)}
                  className="h-2 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{ width: progressValue + "%" }}
                  />
                </div>
                {remainingCapacity > MAX_WORKSTATIONS_PER_ADD && (
                  <p className="text-xs text-muted-foreground">Add up to {MAX_WORKSTATIONS_PER_ADD} workstations per batch.</p>
                )}
              </div>
            </section>

            <section aria-labelledby="workstation-ids-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <h2 id="workstation-ids-heading" className="font-medium">Automatic workstation IDs</h2>
                  <p className="mt-1 break-all font-mono text-sm tabular-ledger" aria-live="polite">
                    {selectedSummary}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0"
                  aria-expanded={showAdvancedNaming}
                  aria-controls="advanced-workstation-naming"
                  disabled={busy}
                  onClick={() => setShowAdvancedNaming((value) => !value)}
                >
                  <Pencil className="size-4" aria-hidden="true" />
                  {showAdvancedNaming ? "Done" : "Edit"}
                </Button>
              </div>
              {idsStatus && <p role="status" className="break-words text-xs text-muted-foreground">{idsStatus}</p>}
              {showAdvancedNaming && (
                <fieldset id="advanced-workstation-naming" className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
                  <legend className="px-1 text-sm font-medium">Advanced naming</legend>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-3">
                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor="workstation-prefix">Prefix</Label>
                      <Input
                        id="workstation-prefix"
                        value={prefix}
                        maxLength={36}
                        disabled={busy}
                        onChange={(event) => handlePrefixChange(event.target.value)}
                        className="min-h-11 min-w-0"
                        aria-invalid={Boolean(namingError)}
                        aria-describedby={namingError ? "workstation-naming-error" : undefined}
                      />
                    </div>
                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor="workstation-start">Start number</Label>
                      <Input
                        id="workstation-start"
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={999999999}
                        value={startNumber}
                        disabled={busy}
                        onChange={(event) => handleStartNumberChange(event.target.value)}
                        className="min-h-11 min-w-0 tabular-ledger"
                        aria-invalid={Boolean(namingError)}
                        aria-describedby={namingError ? "workstation-naming-error" : undefined}
                      />
                    </div>
                    <div className="grid min-w-0 gap-1.5">
                      <Label htmlFor="workstation-padding">Padding width</Label>
                      <Input
                        id="workstation-padding"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={12}
                        value={padWidth}
                        disabled={busy}
                        onChange={(event) => handlePaddingChange(event.target.value)}
                        className="min-h-11 min-w-0 tabular-ledger"
                        aria-invalid={Boolean(namingError)}
                        aria-describedby={namingError ? "workstation-naming-error" : undefined}
                      />
                    </div>
                  </div>
                </fieldset>
              )}
              {namingError && <p id="workstation-naming-error" role="alert" className="text-sm text-destructive">{namingError}</p>}
              {tooLongCodes && !namingError && <p role="alert" className="text-sm text-destructive">Generated workstation IDs must be 40 characters or fewer.</p>}
            </section>

            <section aria-labelledby="hardware-profile-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
              <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div className="grid min-w-0 gap-1.5">
                  <Label id="hardware-profile-heading" htmlFor="hardware-profile">Hardware profile</Label>
                  <Select value={selectedProfileId} onValueChange={(value) => value && selectProfile(value)}>
                  <SelectTrigger id="hardware-profile" className="min-h-11 w-full min-w-0" onFocus={() => setLocalProfiles(loadProfiles())}>
                      <SelectValue placeholder="Choose a profile" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard Lab PC · Core i5 · 16 GB · 512 GB SSD</SelectItem>
                      <SelectItem value="programming">Programming Lab PC · Core i7 · 32 GB · 1 TB SSD</SelectItem>
                      <SelectItem value="none">No specifications</SelectItem>
                      <SelectItem value="custom">Custom hardware</SelectItem>
                      {localProfiles.map((profile) => (
                        <SelectItem key={profile.id} value={"saved:" + profile.id}>{profile.name}</SelectItem>
                      ))}
                      <SelectItem value="copy-room" disabled={copyableRooms.length === 0}>Copy from existing room</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={busy}
                  onClick={() => {
                    setProfileCreationOpen((value) => !value);
                    setCustomizeHardwareOpen(true);
                    setProfileSaveError("");
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  Create profile
                </Button>
              </div>
              <p className="break-words text-sm text-muted-foreground">{activeProfileDescription}</p>

              {selectedProfileId === "copy-room" && (
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="copy-workstation-room">Room to copy from</Label>
                  {copyableRooms.length > 0 ? (
                    <Select value={copyRoomId} onValueChange={(value) => value && copyFromRoom(value)}>
                      <SelectTrigger id="copy-workstation-room" className="min-h-11 w-full min-w-0">
                        <SelectValue placeholder="Choose a room" />
                      </SelectTrigger>
                      <SelectContent>
                        {copyableRooms.map((copyRoom) => (
                          <SelectItem key={copyRoom.id} value={copyRoom.id}>
                            {copyRoom.name} · {copyRoom.units.length} workstations
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-sm text-muted-foreground">No other room has workstations to copy.</p>
                  )}
                </div>
              )}

              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 justify-start px-2"
                  aria-expanded={customizeHardwareOpen}
                  aria-controls="custom-hardware-fields"
                  disabled={busy}
                  onClick={() => setCustomizeHardwareOpen((value) => !value)}
                >
                  <ChevronDown className={"size-4 transition-transform " + (customizeHardwareOpen ? "rotate-180" : "")} aria-hidden="true" />
                  Customize hardware
                </Button>
                <span className={specsLength > MAX_SPEC_LENGTH ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {specsLength} / {MAX_SPEC_LENGTH} characters
                </span>
              </div>
              {specsLength > MAX_SPEC_LENGTH && (
                <p role="alert" className="text-sm text-destructive">Keep combined workstation specifications within 200 characters.</p>
              )}

              {customizeHardwareOpen && (
                <fieldset id="custom-hardware-fields" className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
                  <legend className="px-1 text-sm font-medium">Workstation specifications</legend>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {HARDWARE_FIELDS.map(({ key, label }) => (
                      <div key={key} className="grid min-w-0 gap-1.5">
                        <Label htmlFor={"hardware-" + key}>{label}</Label>
                        <Input
                          id={"hardware-" + key}
                          value={hardwareFields[key]}
                          maxLength={MAX_SPEC_LENGTH}
                          disabled={busy}
                          onChange={(event) => updateHardwareField(key, event.target.value)}
                          className="min-h-11 min-w-0"
                        />
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">Combined specifications apply to new workstations when this profile is applied.</p>
                </fieldset>
              )}

              {profileCreationOpen && (
                <div className="grid min-w-0 gap-3 rounded-xl border border-border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <div className="grid min-w-0 gap-1.5">
                    <Label htmlFor="new-workstation-profile-name">Profile name</Label>
                    <Input
                      id="new-workstation-profile-name"
                      value={profileName}
                      maxLength={40}
                      disabled={busy}
                      onChange={(event) => {
                        setProfileName(event.target.value);
                        setProfileSaveError("");
                      }}
                      className="min-h-11 min-w-0"
                    />
                    {profileSaveError && <p role="alert" className="text-sm text-destructive">{profileSaveError}</p>}
                  </div>
                  <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={busy} onClick={saveProfile}>Save profile</Button>
                </div>
              )}
            </section>

            <section aria-labelledby="workstation-preview-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="workstation-preview-heading" className="font-medium">Workstation preview</h2>
                  <p className="text-sm text-muted-foreground">
                    {quantity} {quantity === 1 ? "workstation" : "workstations"} · IDs only
                  </p>
                </div>
                <div className="flex min-w-0 flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={quantity === 0 || busy}
                    aria-pressed={allSelected}
                    onClick={() => setSelectedUnits(allSelected ? new Set() : new Set(plannedUnits.map((_, index) => index)))}
                  >
                    {allSelected ? "Clear selection" : "Select all"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={selectedUnits.size === 0 || busy || specsLength > MAX_SPEC_LENGTH || (selectedProfileId === "copy-room" && copyPattern.length === 0)}
                    onClick={applyProfileToSelected}
                  >
                    Apply profile{selectedUnits.size > 0 ? " to " + selectedUnits.size + " selected" : ""}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11"
                    disabled={selectedUnits.size === 0 || busy}
                    onClick={removeSelected}
                  >
                    Remove{selectedUnits.size > 0 ? " " + selectedUnits.size : ""}
                  </Button>
                </div>
              </div>
              {quantity > 0 ? (
                <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
                  {plannedUnits.map((unit, index) => {
                    const selected = selectedUnits.has(index);
                    return (
                      <button
                        key={index}
                        type="button"
                        aria-pressed={selected}
                        aria-label={(selected ? "Deselect " : "Select ") + unit.unitCode}
                        onClick={() => toggleWorkstation(index)}
                        className={
                          "flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left font-mono text-xs tabular-ledger outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 " +
                          (selected ? "border-primary bg-primary/10 text-foreground" : "border-border bg-card hover:bg-muted")
                        }
                      >
                        <span className="min-w-0 break-all">{unit.unitCode}</span>
                        {selected && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-sm text-muted-foreground">
                  No workstations selected. Increase the quantity to add a preview.
                </p>
              )}
            </section>

            {submissionError && (
              <Alert variant="destructive" role="alert" className="mt-5 min-w-0 border-destructive/40 bg-destructive/10">
                <CircleAlert aria-hidden="true" />
                <AlertTitle>
                  {submissionError.kind === "duplicate"
                    ? "Duplicate workstation ID"
                    : submissionError.kind === "capacity"
                      ? "Room capacity exceeded"
                      : "Submission failed"}
                </AlertTitle>
                <AlertDescription className="grid min-w-0 gap-3">
                  <span className="break-words">{submissionError.message}</span>
                  {submissionError.kind === "duplicate" && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-fit"
                      disabled={suggestingIds || busy || quantity < 1}
                      onClick={() => void suggestNextAvailableIds()}
                    >
                      {suggestingIds ? "Finding IDs…" : "Suggest next available IDs"}
                    </Button>
                  )}
                  {submissionError.kind === "capacity" && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-fit"
                      disabled={busy || quantity === Math.min(submissionError.remainingCapacity, MAX_WORKSTATIONS_PER_ADD)}
                      onClick={adjustToCapacity}
                    >
                      Adjust quantity to {Math.min(submissionError.remainingCapacity, MAX_WORKSTATIONS_PER_ADD)}
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <StickyActionBar
            className="!bottom-0 !z-[60] !bg-card"
            contentClassName="grid max-w-4xl grid-cols-2 gap-2 sm:flex sm:justify-end"
          >
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="min-h-11"
              disabled={busy || quantity < 1 || maxQuantity < 1 || tooLongCodes || specsLength > MAX_SPEC_LENGTH || Boolean(namingError) || missingCopySource}
            >
              {busy
                ? "Adding workstations…"
                : "Add " + quantity + (quantity === 1 ? " workstation" : " workstations")}
            </Button>
          </StickyActionBar>
        </form>
      </DialogContent>
    </Dialog>
  );
}
