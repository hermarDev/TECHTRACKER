"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CheckCircle2,
  CircleAlert,
  ClipboardCheck,
  RotateCcw,
} from "lucide-react";

import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  type Condition,
  type DraftItem,
  type InspectionReceipt,
  type Room,
  type RoomUnit,
  type RosterChange,
  type UndoEntry,
  type UnitFilter,
  computeChecklistCounts,
  createDraftSessionId,
  createEmptyDraftItem,
  getBulkFunctioningCandidates,
  getUnitStatusLabel,
  inspectionReceiptMatchesSubmission,
  matchesUnitFilter,
} from "@/components/inspections/types";
import { useInspectionDraft } from "@/components/inspections/useInspectionDraft";
import { WorkstationNav } from "@/components/inspections/WorkstationNav";
import { UnitInspectorPanel } from "@/components/inspections/UnitInspectorPanel";
import { InspectionReviewPanel } from "@/components/inspections/InspectionReviewPanel";
import { useWorkspaceSession } from "@/lib/workspace-session";

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export default function RoomChecklistPage() {
  const params = useParams<{ roomId: string }>();
  const roomId = params.roomId;

  const { user: sessionUser } = useWorkspaceSession();
  return (
    <RoomChecklist
      key={JSON.stringify([sessionUser?.id, roomId])}
      roomId={roomId}
      sessionUser={sessionUser}
    />
  );
}

function RoomChecklist({
  roomId,
  sessionUser,
}: {
  roomId: string;
  sessionUser: ReturnType<typeof useWorkspaceSession>["user"];
}) {
  const router = useRouter();
  const user = sessionUser && isActiveAccountStatus(sessionUser.status) ? sessionUser : null;
  const [isLoading, setIsLoading] = React.useState(true);
  const [room, setRoom] = React.useState<Room | null>(null);
  const [roomError, setRoomError] = React.useState<string | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [unitFilter, setUnitFilter] = React.useState<UnitFilter>("ALL");
  const [selectedUnitId, setSelectedUnitId] = React.useState<string | null>(null);
  const [reviewMode, setReviewMode] = React.useState(false);
  const [submitted, setSubmitted] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = React.useState(false);
  const [rosterChanges, setRosterChanges] = React.useState<RosterChange[]>([]);
  const [bulkPreview, setBulkPreview] = React.useState<RoomUnit[] | null>(null);
  const [loadingBulkPreview, setLoadingBulkPreview] = React.useState(false);
  const [undoStack, setUndoStack] = React.useState<UndoEntry[]>([]);
  const [savingPhotoUnits, setSavingPhotoUnits] = React.useState<Set<string>>(
    () => new Set()
  );

  const savingPhotoUnitsRef = React.useRef<Set<string>>(new Set());
  const submittingRef = React.useRef(false);
  const submittedPhotoKeys = React.useRef(new WeakMap<File, string>());
  const submitAbortRef = React.useRef<AbortController | null>(null);
  React.useLayoutEffect(() => () => submitAbortRef.current?.abort(), []);
  const remarksRefs = React.useRef<Record<string, HTMLTextAreaElement | null>>({});
  const conditionRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});

  const setUnitSavingPhoto = React.useCallback((unitId: string, saving: boolean) => {
    const next = new Set(savingPhotoUnitsRef.current);
    if (saving) next.add(unitId);
    else next.delete(unitId);
    savingPhotoUnitsRef.current = next;
    setSavingPhotoUnits(next);
  }, []);

  const {
    draft, updateDraft, clearDraft, saveStatus, photos, ready, savePhoto, removePhoto,
    photoStorageError, unsavedPhotoIds,
  } = useInspectionDraft(
    user?.id ?? null,
    roomId
  );

  const load = React.useCallback(async () => {
    if (!sessionUser) return;
    if (!isActiveAccountStatus(sessionUser.status)) {
      router.replace("/login?session=inactive");
      return;
    }
    setRoomError(null);
    setIsLoading(true);
    try {
      const roomRes = await fetch(`/api/inspections/rooms/${encodeURIComponent(roomId)}`);
      if (roomRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (roomRes.status === 404 || roomRes.status === 403) {
        setRoom(null);
        return;
      }
      if (!roomRes.ok) {
        setRoomError("Laboratory room could not be loaded. Please retry.");
        return;
      }
      const body = (await roomRes.json()) as { room?: Room | null };
      setRoom(body.room ?? null);
    } catch {
      setRoomError(
        "TechTracker could not reach the server. Check your connection and retry."
      );
    } finally {
      setIsLoading(false);
    }
  }, [roomId, router, sessionUser]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const itemFor = React.useCallback(
    (unit: RoomUnit): DraftItem => draft.items[unit.id] ?? createEmptyDraftItem(),
    [draft.items]
  );

  const updateItem = React.useCallback(
    (unitId: string, patch: Partial<DraftItem>, recordUndo = false) => {
      if (recordUndo) {
        setUndoStack((prev) => [
          ...prev.slice(-19),
          {
            unitId,
            previousItem: draft.items[unitId],
            previousSelectedUnitId: selectedUnitId,
          },
        ]);
      }
      updateDraft((prev) => {
        const existing = prev.items[unitId] ?? createEmptyDraftItem();
        return {
          ...prev,
          items: {
            ...prev.items,
            [unitId]: {
              ...existing,
              ...patch,
              updatedAt: Date.now(),
            },
          },
        };
      });
    },
    [draft.items, selectedUnitId, updateDraft]
  );

  const handleUndo = React.useCallback(() => {
    const last = undoStack.at(-1);
    if (!last) return;
    updateDraft((draft) => {
      const nextItems = { ...draft.items };
      const current = nextItems[last.unitId];
      if (last.previousItem || current?.photoName || current?.photoKey) {
        nextItems[last.unitId] = {
          ...(last.previousItem ?? createEmptyDraftItem()),
          photoKey: current?.photoKey,
          photoName: current?.photoName,
        };
      } else {
        delete nextItems[last.unitId];
      }
      return { ...draft, items: nextItems };
    });
    setSelectedUnitId(last.previousSelectedUnitId ?? last.unitId);
    setReviewMode(false);
    setUndoStack(undoStack.slice(0, -1));
  }, [undoStack, updateDraft]);

  const hasSavedPhoto = React.useCallback(
    (unitId: string) => Boolean(photos[unitId]) && !unsavedPhotoIds.has(unitId),
    [photos, unsavedPhotoIds],
  );
  const counts = React.useMemo(
    () => room ? computeChecklistCounts(room.units, itemFor, hasSavedPhoto) : null,
    [room, itemFor, hasSavedPhoto],
  );

  const missingPhotos = room?.units.filter(({ id }) => {
    const item = draft.items[id];
    return !photos[id] && Boolean(item?.photoKey || item?.photoName);
  }) ?? [];

  const visibleUnits = React.useMemo(
    () =>
      room
        ? room.units.filter((unit) => matchesUnitFilter(itemFor(unit), unitFilter))
        : [],
    [room, itemFor, unitFilter]
  );

  const selectedUnit = React.useMemo(() => {
    if (!room) return null;
    return (
      visibleUnits.find((u) => u.id === selectedUnitId) ??
      room.units.find((u) => u.id === selectedUnitId) ??
      visibleUnits[0] ??
      room.units[0] ??
      null
    );
  }, [room, visibleUnits, selectedUnitId]);

  const selectedUnitIndex = React.useMemo(
    () =>
      room && selectedUnit
        ? room.units.findIndex((u) => u.id === selectedUnit.id)
        : -1,
    [room, selectedUnit]
  );

  const jumpToUnit = React.useCallback((unitId: string, focusRemarks = false) => {
    setUnitFilter("ALL");
    setReviewMode(false);
    setSelectedUnitId(unitId);
    window.requestAnimationFrame(() => {
      if (focusRemarks) {
        remarksRefs.current[unitId]?.focus();
      } else {
        conditionRefs.current[unitId]?.focus();
      }
    });
  }, []);

  const advanceToNextUnit = React.useCallback(() => {
    if (!room || selectedUnitIndex < 0) return;
    const nextUnit = room.units[selectedUnitIndex + 1];
    if (nextUnit) {
      setSelectedUnitId(nextUnit.id);
    }
  }, [room, selectedUnitIndex]);

  const handleMarkFunctioningAndNext = React.useCallback(() => {
    if (!selectedUnit) return;
    setSubmitError(null);
    updateItem(
      selectedUnit.id,
      { condition: "FUNCTIONING", reviewed: true },
      true
    );
    advanceToNextUnit();
  }, [selectedUnit, updateItem, advanceToNextUnit]);

  const handleSaveAndNext = React.useCallback(() => {
    if (!selectedUnit) return;
    const item = itemFor(selectedUnit);
    if (item.condition !== "FUNCTIONING" && !item.remarks.trim()) {
      setSubmitError(
        `Add defect remarks for ${selectedUnit.unitCode} before moving to the next unit.`
      );
      remarksRefs.current[selectedUnit.id]?.focus();
      return;
    }
    setSubmitError(null);
    advanceToNextUnit();
  }, [selectedUnit, itemFor, advanceToNextUnit]);

  const openBulkPreview = async () => {
    if (!room || loadingBulkPreview || submittingRef.current) return;
    setLoadingBulkPreview(true);
    setSubmitError(null);
    try {
      const response = await fetch(`/api/inspections/rooms/${encodeURIComponent(room.id)}`);
      if (response.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!response.ok) throw new Error();
      const { room: currentRoom } = (await response.json()) as { room: Room };
      const checklistIds = new Set(room.units.map((unit) => unit.id));
      const candidates = getBulkFunctioningCandidates(currentRoom.units, draft.items)
        .filter((unit) => checklistIds.has(unit.id));
      if (candidates.length === 0) {
        setSubmitError("No unreviewed units currently qualify. Review the remaining units individually.");
        return;
      }
      setBulkPreview(candidates);
    } catch {
      setSubmitError("The current unit conditions could not be loaded. Try again.");
    } finally {
      setLoadingBulkPreview(false);
    }
  };

  const confirmBulkFunctioning = () => {
    if (!bulkPreview) return;
    updateDraft((draft) => {
      const items = { ...draft.items };
      const updatedAt = Date.now();
      for (const unit of getBulkFunctioningCandidates(bulkPreview, items)) {
        items[unit.id] = {
          ...(items[unit.id] ?? createEmptyDraftItem()),
          condition: "FUNCTIONING",
          reviewed: true,
          updatedAt,
        };
      }
      return { ...draft, items };
    });
    setBulkPreview(null);
    setUnitFilter("ALL");
    const next = room?.units.find((unit) =>
      !itemFor(unit).reviewed && !bulkPreview.some((candidate) => candidate.id === unit.id)
    );
    if (next) setSelectedUnitId(next.id);
  };

  // Optional keyboard shortcuts (disabled while typing in inputs/textareas/selects)
  React.useEffect(() => {
    if (!room || !selectedUnit || reviewMode || submitted || bulkPreview || loadingBulkPreview || resetConfirmOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (submittingRef.current) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingElement(e.target)) return;
      if (e.key === "1") {
        e.preventDefault();
        updateItem(selectedUnit.id, { condition: "FUNCTIONING", reviewed: true }, true);
      } else if (e.key === "2") {
        e.preventDefault();
        updateItem(
          selectedUnit.id,
          { condition: "NEEDS_MAINTENANCE", reviewed: true },
          true
        );
      } else if (e.key === "3") {
        e.preventDefault();
        updateItem(selectedUnit.id, { condition: "NEEDS_REPAIR", reviewed: true }, true);
      } else if (e.key === "[") {
        e.preventDefault();
        if (selectedUnitIndex > 0) {
          setSelectedUnitId(room.units[selectedUnitIndex - 1].id);
        }
      } else if (e.key === "]") {
        e.preventDefault();
        if (selectedUnitIndex < room.units.length - 1) {
          setSelectedUnitId(room.units[selectedUnitIndex + 1].id);
        }
      } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        handleMarkFunctioningAndNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    room,
    selectedUnit,
    selectedUnitIndex,
    reviewMode,
    submitted,
    bulkPreview,
    loadingBulkPreview,
    resetConfirmOpen,
    updateItem,
    handleMarkFunctioningAndNext,
  ]);

  const submit = async () => {
    if (!room) return;
    if (submittingRef.current || !ready) return;
    if (photoStorageError) {
      setSubmitError(photoStorageError);
      return;
    }
    if (savingPhotoUnitsRef.current.size > 0) {
      const message = "Wait for the draft photos to finish saving before submitting.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    setSubmitError(null);

    if (missingPhotos.length > 0) {
      setSubmitError(`Upload or remove the missing draft photos for ${missingPhotos.map((unit) => unit.unitCode).join(", ")} before submitting.`);
      return;
    }

    const items = room.units.map((unit) => {
      const item = itemFor(unit);
      return {
        unitId: unit.id,
        condition: item.condition ?? "FUNCTIONING",
        remarks: item.remarks.trim() || null,
        photoKey: null as string | null,
      };
    });

    const unreviewed = room.units.filter((unit) => {
      const it = itemFor(unit);
      return !it.reviewed || it.condition === null;
    });
    if (unreviewed.length > 0) {
      setSubmitError(
        `Review every unit before submitting. ${unreviewed.length} unit${
          unreviewed.length === 1 ? " is" : "s are"
        } still unreviewed.`
      );
      setReviewMode(true);
      return;
    }

    const missingRemarks = room.units.filter((unit) => {
      const it = itemFor(unit);
      return it.condition !== "FUNCTIONING" && !it.remarks.trim();
    });
    if (missingRemarks.length > 0) {
      const message = `Defect remarks are required for all flagged units (${missingRemarks
        .map((unit) => unit.unitCode)
        .join(", ")}).`;
      setSubmitError(message);
      toast.error(message);
      setReviewMode(true);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    const abort = new AbortController();
    submitAbortRef.current = abort;
    try {
      // Keep retry uploads within the same rate budget while verifying a cached key still exists.
      for (const item of items) {
        const photo = photos[item.unitId];
        if (!photo) continue;
        const unit = room.units.find(({ id }) => id === item.unitId);
        try {
          const cachedKey = submittedPhotoKeys.current.get(photo);
          if (cachedKey) {
            const stored = await fetch(`/api/files/${cachedKey}`, {
              method: "HEAD", cache: "no-store", signal: abort.signal,
            });
            if (stored.status === 401) {
              router.replace("/login?session=inactive");
              return;
            }
            if (stored.ok) {
              item.photoKey = cachedKey;
              continue;
            }
            if (stored.status !== 404) throw new Error("Could not verify the previous upload.");
          }

          const body = new FormData();
          body.set("file", photo);
          body.set("category", "inspections");
          const upload = await fetch("/api/uploads", { method: "POST", body, signal: abort.signal });
          if (upload.status === 401) {
            router.replace("/login?session=inactive");
            return;
          }
          if (upload.status === 429) {
            setSubmitError("Photo upload limit reached. Your draft photos are still available. Wait a few minutes and retry submission.");
            return;
          }
          const uploaded = (await upload.json()) as { file?: { key?: string } };
          if (!upload.ok || !uploaded.file?.key) throw new Error("Upload failed.");
          item.photoKey = uploaded.file.key;
          submittedPhotoKeys.current.set(photo, uploaded.file.key);
        } catch {
          if (!abort.signal.aborted) {
            setSubmitError(`Could not upload the photo for ${unit?.unitCode ?? item.unitId}. The photo is still in this draft. Check your connection and retry submission.`);
          }
          return;
        }
      }
      const submissionPayload = {
        roomId: room.id,
        summaryNote: draft.summaryNote.trim() || null,
        items,
      };
      const res = await fetch("/api/inspections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abort.signal,
        body: JSON.stringify({
          ...submissionPayload,
          retryId: draft.sessionId,
        }),
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const payload = (await res.json()) as {
        error?: string;
        inspection?: InspectionReceipt;
        rosterChanges?: RosterChange[];
        roomUnits?: RoomUnit[];
      };
      if (res.status === 409 && payload.rosterChanges && payload.roomUnits) {
        const formerCodes = new Map(room.units.map((unit) => [unit.id, unit.unitCode]));
        setRosterChanges(payload.rosterChanges.map((change) => ({
          ...change,
          unitCode: change.unitCode ?? formerCodes.get(change.unitId) ?? change.unitId,
        })));
        setRoom({ ...room, units: payload.roomUnits });
        setReviewMode(false);
        setUnitFilter("ALL");
        setSelectedUnitId(payload.rosterChanges.find((change) => change.kind === "missing")?.unitId ?? null);
        return;
      }
      if (!res.ok) {
        const message = payload.error ?? "The inspection could not be submitted.";
        setSubmitError(message);
        toast.error(message);
        return;
      }
      if (
        payload.inspection &&
        Array.isArray(payload.inspection.items) &&
        !inspectionReceiptMatchesSubmission(payload.inspection, submissionPayload)
      ) {
        updateDraft((prev) => ({
          ...prev,
          sessionId: createDraftSessionId(),
        }));
        const message =
          "An earlier Lab Inspection submission from this draft was already saved, so your newer edits were kept instead of discarding this draft. Review your changes and submit again to save a new Lab Inspection, or reset this draft.";
        setSubmitError(message);
        toast.error(message);
        return;
      }
      toast.success(
        "Inspection submitted — condition records kept for Technical Staff review."
      );
      await clearDraft();
      setRosterChanges([]);
      setUndoStack([]);
      setReviewMode(false);
      setSelectedUnitId(null);
      setUnitFilter("ALL");
      setSubmitted(true);
    } catch {
      if (abort.signal.aborted) return;
      const message =
        "The inspection could not be submitted. Check your connection and retry.";
      setSubmitError(message);
      toast.error(message);
    } finally {
      submitAbortRef.current = null;
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!user && roomError) {
    return (
      <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Checklist unavailable</AlertTitle>
          <AlertDescription>{roomError}</AlertDescription>
        </Alert>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>
          Retry loading checklist
        </Button>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground" role="status">
          {isLoading ? "Loading room checklist…" : "Room checklist unavailable."}
        </p>
      </main>
    );
  }

  if (roomError) {
    return (
      <AppShell user={user} title="Lab Inspection">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Checklist unavailable</AlertTitle>
          <AlertDescription>{roomError}</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  if (isLoading || !ready) {
    return (
      <AppShell user={user} title="Lab Inspection">
        <p role="status" className="text-sm text-muted-foreground">Loading room checklist…</p>
      </AppShell>
    );
  }

  if (!room || !counts) {
    return (
      <AppShell user={user} title="Lab Inspection">
        <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
          <p className="font-medium">Room not available</p>
          <p className="mt-1 text-sm text-muted-foreground">
            This laboratory room does not exist or is not assigned to your account.
          </p>
          <Link
            href="/inspections"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "mt-4 min-h-11",
            })}
          >
            Back to room selection
          </Link>
        </div>
      </AppShell>
    );
  }

  const progressPct =
    counts.total > 0 ? Math.round((counts.reviewed / counts.total) * 100) : 0;

  const blockerText =
    counts.unreviewed > 0 || counts.missingRemarks > 0
      ? [
          counts.unreviewed > 0
            ? `${counts.unreviewed} unreviewed`
            : null,
          counts.missingRemarks > 0
            ? `${counts.missingRemarks} missing remarks`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "Ready for final review";

  return (
    <AppShell
      user={user}
      title={room.name}
      subtitle={room.building}
      actions={
        <div className="flex flex-wrap items-center gap-3">
          {saveStatus !== "idle" && !submitted && !photoStorageError && unsavedPhotoIds.size === 0 && missingPhotos.length === 0 && (
            <span
              role="status"
              data-testid="autosave-status"
              className={`text-xs font-medium ${saveStatus === "screen-only" ? "text-warning" : "text-success"}`}
            >
              {saveStatus === "screen-only"
                ? "Draft saved on this screen only"
                : saveStatus === "restored" ? "Draft restored" : "Draft saved"}
            </span>
          )}
          <Link
            href="/inspections"
            className={`${buttonVariants({ variant: "outline", size: "sm" })} min-h-11 lg:min-h-9`}
          >
            Change room
          </Link>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 pb-32 lg:pb-6">
        {(photoStorageError || unsavedPhotoIds.size > 0 || (missingPhotos.length > 0 && !submitted)) && (
          <Alert variant="destructive" role="alert">
            <CircleAlert />
            <AlertTitle>Draft photos need attention</AlertTitle>
            <AlertDescription>
              {photoStorageError ?? (unsavedPhotoIds.size > 0
                ? "Some photos are only on this screen. Keep this tab open and retry saving them."
                : `Upload or remove the missing draft photos for ${missingPhotos.map((unit) => unit.unitCode).join(", ")}.`)}
            </AlertDescription>
          </Alert>
        )}
        {submitted ? (
          <div className="grid gap-4 rounded-xl border border-border bg-card p-6 shadow-xs">
            <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
              <CheckCircle2 />
              <AlertTitle>Inspection submitted</AlertTitle>
              <AlertDescription>
                The room condition record was logged and routed for Technical Staff review.
              </AlertDescription>
            </Alert>
            <div className="flex flex-wrap gap-2">
              <Link
                href="/inspections"
                className={buttonVariants({ size: "sm", className: "min-h-11" })}
              >
                Back to room selection
              </Link>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                onClick={async () => {
                  if (!photoStorageError || await clearDraft()) setSubmitted(false);
                }}
              >
                <RotateCcw className="size-4" aria-hidden="true" />
                Start another inspection
              </Button>
            </div>
          </div>
        ) : (
          <>
            {/* Actionable progress strip */}
            <section
              aria-label="Inspection progress"
              className="grid gap-2 rounded-xl border border-border bg-card px-4 py-3 shadow-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <p className="font-semibold text-foreground tabular-ledger">
                  {counts.reviewed} of {counts.total} reviewed
                </p>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  <button
                    type="button"
                    onClick={() => {
                      setReviewMode(false);
                      setUnitFilter("UNREVIEWED");
                    }}
                    className="min-h-11 hover:text-foreground hover:underline lg:min-h-0"
                  >
                    <span className="tabular-ledger">{counts.unreviewed}</span> unreviewed
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewMode(false);
                      setUnitFilter("FLAGGED");
                    }}
                    className="min-h-11 hover:text-foreground hover:underline lg:min-h-0"
                  >
                    <span className="tabular-ledger">{counts.flagged}</span> flagged
                  </button>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      setReviewMode(false);
                      setUnitFilter("INCOMPLETE");
                    }}
                    className={`min-h-11 hover:underline lg:min-h-0 ${
                      counts.missingRemarks > 0
                        ? "font-medium text-warning"
                        : "hover:text-foreground"
                    }`}
                  >
                    <span className="tabular-ledger">{counts.missingRemarks}</span>{" "}
                    missing remarks
                  </button>
                </div>
              </div>
              {!reviewMode && counts.unreviewed > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-fit lg:min-h-9"
                  disabled={loadingBulkPreview || submitting || savingPhotoUnits.size > 0}
                  onClick={() => void openBulkPreview()}
                >
                  {loadingBulkPreview ? "Loading preview…" : "Mark remaining Functioning"}
                </Button>
              )}
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuenow={progressPct}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Inspection completion"
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width] duration-200"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </section>

            {rosterChanges.length > 0 && (
              <Alert role="alert" className="border-warning bg-warning-surface text-warning">
                <CircleAlert />
                <AlertTitle>Room roster changed</AlertTitle>
                <AlertDescription className="min-w-0 wrap-anywhere">
                  Your completed entries are kept in this draft. Review the affected units.
                  <ul className="mt-1 list-disc pl-4">
                    {rosterChanges.map(({ unitId, unitCode, kind }) => {
                      const removedItem = kind === "extra" ? draft.items[unitId] : undefined;
                      return (
                        <li key={`${unitId}-${kind}`}>
                          <span>
                            {unitCode} ({kind === "missing" ? "added" : kind === "extra" ? "removed" : "duplicate"})
                          </span>
                          {removedItem?.reviewed && (
                            <span className="block">
                              {[getUnitStatusLabel(removedItem), removedItem.remarks, removedItem.photoName]
                                .filter(Boolean).join(" · ")}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </AlertDescription>
              </Alert>
            )}

            {reviewMode ? (
              <InspectionReviewPanel
                room={room}
                summaryNote={draft.summaryNote}
                counts={counts}
                savingPhotoCount={savingPhotoUnits.size}
                submitting={submitting}
                submitError={submitError}
                itemFor={itemFor}
                hasSavedPhoto={hasSavedPhoto}
                onChangeSummaryNote={(summaryNote) =>
                  updateDraft((prev) => ({ ...prev, summaryNote }))
                }
                onJumpToUnit={(unitId) => {
                  const unit = room.units.find((u) => u.id === unitId);
                  const missing = unit
                    ? itemFor(unit).condition !== "FUNCTIONING" &&
                      itemFor(unit).reviewed
                    : false;
                  jumpToUnit(unitId, missing);
                }}
                onBackToInspection={() => setReviewMode(false)}
                onSubmit={() => void submit()}
              />
            ) : (
              <section
                aria-label="Workstation inspection workspace"
                className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(17rem,36%)_minmax(0,64%)] xl:items-start"
              >
                <WorkstationNav
                  units={room.units}
                  visibleUnits={visibleUnits}
                  selectedUnitId={selectedUnit?.id ?? null}
                  filter={unitFilter}
                  counts={counts}
                  itemFor={itemFor}
                  changedUnitIds={new Set(rosterChanges.map((change) => change.unitId))}
                  onFilterChange={setUnitFilter}
                  onSelectUnit={(id) => {
                    setSubmitError(null);
                    setSelectedUnitId(id);
                  }}
                />

                {selectedUnit ? (
                  <UnitInspectorPanel
                    unit={selectedUnit}
                    unitIndex={selectedUnitIndex}
                    totalUnits={room.units.length}
                    item={itemFor(selectedUnit)}
                    photo={photos[selectedUnit.id]}
                    photoNeedsSave={unsavedPhotoIds.has(selectedUnit.id)}
                    hasPrevUnit={selectedUnitIndex > 0}
                    hasNextUnit={selectedUnitIndex < room.units.length - 1}
                    canUndo={undoStack.length > 0}
                    submitting={submitting || loadingBulkPreview}
                    savingPhoto={savingPhotoUnits.has(selectedUnit.id)}
                    conditionButtonRef={(el) => {
                      conditionRefs.current[selectedUnit.id] = el;
                    }}
                    remarksRef={(el) => {
                      remarksRefs.current[selectedUnit.id] = el;
                    }}
                    onSelectCondition={(condition: Condition) => {
                      setSubmitError(null);
                      updateItem(
                        selectedUnit.id,
                        { condition, reviewed: true },
                        true
                      );
                    }}
                    onChangeRemarks={(remarks) => {
                      setSubmitError(null);
                      updateItem(selectedUnit.id, { remarks });
                    }}
                    onMarkFunctioningAndNext={handleMarkFunctioningAndNext}
                    onSaveAndNext={handleSaveAndNext}
                    onPrevUnit={() => {
                      if (selectedUnitIndex > 0) {
                        setSelectedUnitId(room.units[selectedUnitIndex - 1].id);
                      }
                    }}
                    onNextUnit={() => {
                      if (selectedUnitIndex < room.units.length - 1) {
                        setSelectedUnitId(room.units[selectedUnitIndex + 1].id);
                      }
                    }}
                    onUndo={handleUndo}
                    onSavingPhotoChange={(saving) =>
                      setUnitSavingPhoto(selectedUnit.id, saving)
                    }
                    onPhotoSaved={async (file) => {
                      if (!(await savePhoto(selectedUnit.id, file))) return false;
                      updateItem(selectedUnit.id, { photoName: file.name, photoKey: undefined });
                      return true;
                    }}
                    onPhotoRemoved={async () => {
                      if (!(await removePhoto(selectedUnit.id))) return false;
                      updateItem(selectedUnit.id, { photoKey: undefined, photoName: undefined });
                      return true;
                    }}
                  />
                ) : null}
              </section>
            )}

            {submitError && !reviewMode && (
              <Alert
                variant="destructive"
                className="border-destructive/40 bg-destructive/10"
              >
                <CircleAlert />
                <AlertTitle>Action needed</AlertTitle>
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            {!reviewMode && (
              <StickyActionBar
                className="shadow-md lg:rounded-xl lg:border lg:border-border lg:bg-card lg:px-4 lg:py-3 lg:shadow-xs"
                contentClassName="sm:items-center sm:justify-between"
              >
                <p
                  className={`text-xs font-medium ${
                    counts.missingRemarks > 0
                      ? "text-warning"
                      : "text-muted-foreground"
                  }`}
                >
                  {blockerText}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 lg:min-h-9"
                    disabled={loadingBulkPreview || submitting || savingPhotoUnits.size > 0}
                    onClick={() => setResetConfirmOpen(true)}
                  >
                    <RotateCcw className="size-4" aria-hidden="true" />
                    Reset inspection
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11 lg:min-h-9"
                    disabled={
                      loadingBulkPreview ||
                      submitting ||
                      savingPhotoUnits.size > 0 ||
                      room.units.length === 0
                    }
                    onClick={() => {
                      setSubmitError(null);
                      setReviewMode(true);
                    }}
                  >
                    <ClipboardCheck className="size-4" aria-hidden="true" />
                    Review &amp; submit
                  </Button>
                </div>
              </StickyActionBar>
            )}
          </>
        )}
      </div>

      <ConfirmDialog
        open={bulkPreview !== null}
        onOpenChange={(open) => { if (!open) setBulkPreview(null); }}
        title="Mark remaining Functioning?"
        description={
          <>
            <span className="block">
              Mark {bulkPreview?.length ?? 0} unreviewed units currently listed as Functioning.
              Units needing maintenance or repair still require individual review.
            </span>
            <span className="mt-2 block max-h-40 overflow-y-auto wrap-anywhere">
              {bulkPreview?.map((unit) => unit.unitCode).join(", ")}
            </span>
          </>
        }
        confirmLabel={`Mark ${bulkPreview?.length ?? 0} Functioning`}
        onConfirm={confirmBulkFunctioning}
      />

      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="Discard checklist draft?"
        description="This will clear this room’s draft conditions, remarks, summary notes, and photos from this browser."
        confirmLabel="Discard checklist draft"
        cancelLabel="Keep editing"
        variant="destructive"
        onConfirm={async () => {
          if (submittingRef.current) return;
          submittingRef.current = true;
          setSubmitting(true);
          const cleared = await clearDraft();
          submittingRef.current = false;
          setSubmitting(false);
          setResetConfirmOpen(false);
          if (!cleared) return;
          setRosterChanges([]);
          setUndoStack([]);
          setReviewMode(false);
          setSubmitError(null);
          setSelectedUnitId(null);
          setUnitFilter("ALL");
          setSubmitted(false);
        }}
      />
    </AppShell>
  );
}
