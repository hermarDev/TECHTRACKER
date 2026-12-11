"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import type { Role } from "@/lib/types";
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
  type Room,
  type RoomUnit,
  type RosterChange,
  type UndoEntry,
  type UnitFilter,
  computeChecklistCounts,
  createEmptyDraftItem,
  getBulkFunctioningCandidates,
  getUnitStatusLabel,
  matchesUnitFilter,
} from "@/components/inspections/types";
import { useInspectionDraft } from "@/components/inspections/useInspectionDraft";
import { WorkstationNav } from "@/components/inspections/WorkstationNav";
import { UnitInspectorPanel } from "@/components/inspections/UnitInspectorPanel";
import { InspectionReviewPanel } from "@/components/inspections/InspectionReviewPanel";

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

  const router = useRouter();
  const [user, setUser] = React.useState<{
    id: string;
    fullName: string;
    email: string;
    role: Role;
    status?: string;
  } | null>(null);
  const [unread, setUnread] = React.useState(0);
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
  const [uploadingUnits, setUploadingUnits] = React.useState<Set<string>>(
    () => new Set()
  );

  const uploadingUnitsRef = React.useRef<Set<string>>(new Set());
  const submittingRef = React.useRef(false);
  const remarksRefs = React.useRef<Record<string, HTMLTextAreaElement | null>>({});
  const conditionRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});

  const setUnitUploading = React.useCallback((unitId: string, uploading: boolean) => {
    const next = new Set(uploadingUnitsRef.current);
    if (uploading) next.add(unitId);
    else next.delete(unitId);
    uploadingUnitsRef.current = next;
    setUploadingUnits(next);
  }, []);

  const { draft, updateDraft, clearDraft, saveStatus } = useInspectionDraft(
    user?.id ?? null,
    roomId
  );

  const load = React.useCallback(async () => {
    setRoomError(null);
    setIsLoading(true);
    try {
      const meRes = await fetch("/api/auth/me");
      if (meRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!meRes.ok) throw new Error("Your account could not be verified.");
      const me = (await meRes.json()) as {
        user: {
          id: string;
          fullName: string;
          email: string;
          role: Role;
          status?: string;
        };
      };
      if (!isActiveAccountStatus(me.user.status)) {
        router.replace("/login?session=inactive");
        return;
      }
      setUser(me.user);

      const roomsRes = await fetch("/api/inspections/rooms");
      if (roomsRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!roomsRes.ok) {
        setRoomError("Laboratory rooms could not be loaded. Please retry.");
        return;
      }
      const body = (await roomsRes.json()) as { rooms: Room[] };
      setRoom(body.rooms.find((r) => r.id === roomId) ?? null);

      try {
        const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
        if (notifRes.ok) {
          const notifBody = (await notifRes.json()) as { unread: number };
          setUnread(notifBody.unread);
        }
      } catch {
        // Notification badge is best-effort.
      }
    } catch {
      setRoomError(
        "TechTracker could not reach the server. Check your connection and retry."
      );
    } finally {
      setIsLoading(false);
    }
  }, [roomId, router]);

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
      if (last.previousItem) {
        nextItems[last.unitId] = last.previousItem;
      } else {
        delete nextItems[last.unitId];
      }
      return { ...draft, items: nextItems };
    });
    setSelectedUnitId(last.previousSelectedUnitId ?? last.unitId);
    setReviewMode(false);
    setUndoStack(undoStack.slice(0, -1));
  }, [undoStack, updateDraft]);

  const counts = React.useMemo(
    () => (room ? computeChecklistCounts(room.units, itemFor) : null),
    [room, itemFor]
  );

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
    if (submittingRef.current) return;
    if (uploadingUnitsRef.current.size > 0) {
      const message = "Wait for all evidence uploads to finish before submitting.";
      setSubmitError(message);
      toast.error(message);
      return;
    }
    setSubmitError(null);

    const items = room.units.map((unit) => {
      const item = itemFor(unit);
      return {
        unitId: unit.id,
        condition: item.condition ?? "FUNCTIONING",
        remarks: item.remarks.trim() || null,
        photoKey: item.photoKey ?? null,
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
    try {
      const res = await fetch("/api/inspections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: room.id,
          retryId: draft.sessionId,
          summaryNote: draft.summaryNote.trim() || null,
          items,
        }),
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const payload = (await res.json()) as {
        error?: string;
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
      toast.success(
        "Inspection submitted — condition records kept for Technical Staff review."
      );
      clearDraft();
      setRosterChanges([]);
      setUndoStack([]);
      setReviewMode(false);
      setSelectedUnitId(null);
      setUnitFilter("ALL");
      setSubmitted(true);
    } catch {
      const message =
        "The inspection could not be submitted. Check your connection and retry.";
      setSubmitError(message);
      toast.error(message);
    } finally {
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
      <AppShell user={user} unreadNotifications={unread} title="Lab Audit">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Checklist unavailable</AlertTitle>
          <AlertDescription>{roomError}</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  if (!room || !counts) {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Lab Audit">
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
      unreadNotifications={unread}
      title={room.name}
      subtitle={room.building}
      actions={
        <div className="flex flex-wrap items-center gap-3">
          {saveStatus !== "idle" && !submitted && (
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
                onClick={() => setSubmitted(false)}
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
                  disabled={loadingBulkPreview || submitting || uploadingUnits.size > 0}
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
                uploadingCount={uploadingUnits.size}
                submitting={submitting}
                submitError={submitError}
                itemFor={itemFor}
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
                    hasPrevUnit={selectedUnitIndex > 0}
                    hasNextUnit={selectedUnitIndex < room.units.length - 1}
                    canUndo={undoStack.length > 0}
                    submitting={submitting || loadingBulkPreview}
                    uploading={uploadingUnits.has(selectedUnit.id)}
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
                    onUploadingChange={(uploading) =>
                      setUnitUploading(selectedUnit.id, uploading)
                    }
                    onPhotoUploaded={(file) =>
                      updateItem(selectedUnit.id, {
                        photoKey: file.key,
                        photoName: file.name,
                      })
                    }
                    onPhotoRemoved={() =>
                      updateItem(selectedUnit.id, {
                        photoKey: undefined,
                        photoName: undefined,
                      })
                    }
                    onAuthExpired={() => router.replace("/login?session=inactive")}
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
                    disabled={loadingBulkPreview || submitting || uploadingUnits.size > 0}
                    onClick={() => setResetConfirmOpen(true)}
                  >
                    <RotateCcw className="size-4" aria-hidden="true" />
                    Reset session
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11 lg:min-h-9"
                    disabled={
                      loadingBulkPreview ||
                      submitting ||
                      uploadingUnits.size > 0 ||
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
        description="This will clear all unsaved unit conditions, remarks, and summary notes for this room."
        confirmLabel="Discard checklist draft"
        cancelLabel="Keep editing"
        variant="destructive"
        onConfirm={() => {
          clearDraft();
          setRosterChanges([]);
          setUndoStack([]);
          setReviewMode(false);
          setSubmitError(null);
          setSelectedUnitId(null);
          setUnitFilter("ALL");
          setSubmitted(false);
          setResetConfirmOpen(false);
        }}
      />
    </AppShell>
  );
}
