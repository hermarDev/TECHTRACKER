"use client";

import * as React from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { toast } from "sonner";
import type { Role } from "@/lib/types";
import {
  CheckCircle2,
  CircleAlert,
  ImageUp,
  Paperclip,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";

import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { useDraftForm } from "@/hooks/useDraftForm";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { InlineError } from "@/components/shell/InlineError";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const CONDITIONS = ["FUNCTIONING", "NEEDS_MAINTENANCE", "NEEDS_REPAIR"] as const;
type Condition = (typeof CONDITIONS)[number];

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // Charter: <= 5 MB uploads
const ACCEPTED_UPLOAD_MIMES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

type RoomUnit = { id: string; unitCode: string; condition: string };
type Room = { id: string; name: string; building: string; units: RoomUnit[] };

type DraftItem = {
  condition: Condition;
  remarks: string;
  reviewed?: boolean;
  photoKey?: string;
  photoName?: string;
};

type InspectionDraft = {
  summaryNote: string;
  items: Record<string, DraftItem>;
};

export default function RoomChecklistPage() {
  const params = useParams<{ roomId: string }>();
  const roomId = params.roomId;

  const router = useRouter();
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role; status?: string } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [isLoading, setIsLoading] = React.useState(true);
  const [room, setRoom] = React.useState<Room | null>(null);
  const [roomError, setRoomError] = React.useState<string | null>(null);
  const [submitError, setSubmitError] = React.useState<string | null>(null);
  const [photoErrors, setPhotoErrors] = React.useState<Record<string, string>>({});
  const [unitFilter, setUnitFilter] = React.useState<"ALL" | "FLAGGED_INCOMPLETE">("ALL");
  const [selectedUnitId, setSelectedUnitId] = React.useState<string | null>(null);
  const [submitted, setSubmitted] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = React.useState(false);
  const [uploadingUnits, setUploadingUnits] = React.useState<Set<string>>(() => new Set());
  const uploadingUnitsRef = React.useRef<Set<string>>(new Set());
  const submittingRef = React.useRef(false);
  const remarksRefs = React.useRef<Record<string, HTMLTextAreaElement | null>>({});
  const conditionRefs = React.useRef<Record<string, HTMLButtonElement | null>>({});

  const setUnitUploading = (unitId: string, uploading: boolean) => {
    const next = new Set(uploadingUnitsRef.current);
    if (uploading) next.add(unitId);
    else next.delete(unitId);
    uploadingUnitsRef.current = next;
    setUploadingUnits(next);
  };

  const draft = useDraftForm<InspectionDraft>(`techtracker-inspection-${roomId}`, {
    summaryNote: "",
    items: {},
  });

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
      const me = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role; status?: string } };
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
        // Notification badge is best-effort in the local prototype.
      }
    } catch {
      setRoomError("TechTracker could not reach the server. Check your connection and retry.");
    } finally {
      setIsLoading(false);
    }
  }, [roomId, router]);

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

  const itemFor = React.useCallback(
    (unit: RoomUnit): DraftItem =>
      draft.values.items[unit.id] ?? { condition: unit.condition as Condition, remarks: "", reviewed: false },
    [draft.values.items],
  );

  const updateItem = (unitId: string, patch: Partial<DraftItem>) => {
    const unit = room?.units.find((u) => u.id === unitId);
    if (!unit) return;
    draft.setValues((prev) => ({
      ...prev,
      items: { ...prev.items, [unitId]: { ...(prev.items[unit.id] ?? { condition: unit.condition as Condition, remarks: "", reviewed: false }), ...patch } },
    }));
  };

  const focusUnitCondition = (unitId: string) => {
    setUnitFilter("ALL");
    setSelectedUnitId(unitId);
    window.requestAnimationFrame(() => conditionRefs.current[unitId]?.focus());
  };

  const focusUnitRemarks = (unitId: string) => {
    setUnitFilter("ALL");
    setSelectedUnitId(unitId);
    window.requestAnimationFrame(() => remarksRefs.current[unitId]?.focus());
  };

  const uploadPhoto = async (unitId: string, file: File) => {
    if (submittingRef.current || uploadingUnitsRef.current.has(unitId)) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setPhotoErrors((old) => ({ ...old, [unitId]: "Photo evidence must be 5 MB or smaller." }));
      return;
    }
    if (!ACCEPTED_UPLOAD_MIMES.includes(file.type)) {
      setPhotoErrors((old) => ({
        ...old,
        [unitId]: "Photo evidence must be a JPEG, PNG, WEBP image or PDF.",
      }));
      return;
    }
    setPhotoErrors((old) => ({ ...old, [unitId]: "" }));
    setUnitUploading(unitId, true);
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("category", "inspections");
      const res = await fetch("/api/uploads", { method: "POST", body });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const payload = (await res.json()) as {
        file?: { key: string; name: string };
        error?: string;
      };
      if (!res.ok || !payload.file) {
        toast.error(payload.error ?? "Photo upload failed. Try again.");
        return;
      }
      updateItem(unitId, { photoKey: payload.file.key, photoName: payload.file.name });
      toast.success("Photo evidence attached to the unit record.");
    } catch {
      toast.error("Photo upload failed. Try again.");
    } finally {
      setUnitUploading(unitId, false);
    }
  };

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
        condition: item.condition,
        remarks: item.remarks.trim() || null,
        photoKey: item.photoKey ?? null,
      };
    });

    const unreviewed = room.units.filter((unit) => !itemFor(unit).reviewed);
    if (unreviewed.length > 0) {
      const firstUnreviewed = unreviewed[0];
      setSubmitError(`Review every unit before submitting. ${unreviewed.length} unit${unreviewed.length === 1 ? " is" : "s are"} still unchecked.`);
      focusUnitCondition(firstUnreviewed.id);
      return;
    }

    // Charter: defect remarks are mandatory for NEEDS_MAINTENANCE / NEEDS_REPAIR.
    const missingRemarks = room.units.filter((unit, index) => {
      const item = items[index];
      return item.condition !== "FUNCTIONING" && !item.remarks;
    });
    if (missingRemarks.length > 0) {
      const message = `Defect remarks are required for all flagged units (${missingRemarks.map((unit) => unit.unitCode).join(", ")}).`;
      setSubmitError(message);
      toast.error(message);
      const firstMissing = missingRemarks[0];
      focusUnitRemarks(firstMissing.id);
      window.requestAnimationFrame(() => remarksRefs.current[firstMissing.id]?.scrollIntoView({ behavior: "smooth", block: "center" }));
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
          summaryNote: draft.values.summaryNote.trim() || null,
          items,
        }),
      });
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        const message = payload.error ?? "The inspection could not be submitted.";
        setSubmitError(message);
        toast.error(message);
        return;
      }
      toast.success("Inspection submitted — condition records kept for coordinator review.");
      draft.clearDraft();
      setSubmitted(true);
    } catch {
      const message = "The inspection could not be submitted. Check your connection and retry.";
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
      <AppShell user={user} unreadNotifications={unread} title="Lab Unit Checklist">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Checklist unavailable</AlertTitle>
          <AlertDescription>{roomError}</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  if (!room) {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Lab Unit Checklist">
        <div className="rounded-xl border border-border bg-card p-6 shadow-xs">
          <p className="font-medium">Room not available</p>
          <p className="mt-1 text-sm text-muted-foreground">
            This laboratory room does not exist or is not assigned to your account.
          </p>
          <Link href="/inspections" className={buttonVariants({ variant: "outline", size: "sm", className: "mt-4" })}>
            Back to room selection
          </Link>
        </div>
      </AppShell>
    );
  }

  const flaggedCount = room.units.filter((unit) => itemFor(unit).condition !== "FUNCTIONING").length;
  const reviewedCount = room.units.filter((unit) => itemFor(unit).reviewed).length;
  const missingRemarksCount = room.units.filter(
    (unit) => itemFor(unit).condition !== "FUNCTIONING" && itemFor(unit).remarks.trim() === "",
  ).length;
  const photoCount = room.units.filter((unit) => Boolean(itemFor(unit).photoKey)).length;
  const visibleUnits = room.units.filter((unit) =>
    unitFilter === "ALL" ||
    itemFor(unit).condition !== "FUNCTIONING" ||
    !itemFor(unit).reviewed ||
    (itemFor(unit).condition !== "FUNCTIONING" && !itemFor(unit).remarks.trim()),
  );
  const selectedUnit = visibleUnits.find((unit) => unit.id === selectedUnitId) ?? visibleUnits[0] ?? null;
  const selectedUnitIndex = selectedUnit ? room.units.findIndex((unit) => unit.id === selectedUnit.id) : -1;
  const selectedItem = selectedUnit ? itemFor(selectedUnit) : null;
  const selectedNeedsRemarks = Boolean(selectedItem && selectedItem.condition !== "FUNCTIONING");
  const selectedRemarksInvalid = Boolean(selectedNeedsRemarks && !selectedItem?.remarks.trim());

  const confirmAndNextUnit = () => {
    if (!selectedUnit || !selectedItem) return;
    if (!selectedItem.reviewed) {
      setSubmitError(`Choose a condition for ${selectedUnit.unitCode} before moving to the next unit.`);
      conditionRefs.current[selectedUnit.id]?.focus();
      return;
    }
    if (selectedNeedsRemarks && selectedRemarksInvalid) {
      setSubmitError(`Add defect remarks for ${selectedUnit.unitCode} before moving to the next unit.`);
      remarksRefs.current[selectedUnit.id]?.focus();
      return;
    }
    setSubmitError(null);
    const nextUnit = room.units[selectedUnitIndex + 1];
    if (nextUnit) {
      setUnitFilter("ALL");
      setSelectedUnitId(nextUnit.id);
    }
  };

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title={`Checklist — ${room.name}`}
      subtitle={`${room.building} · unit-by-unit condition audit (A–Z)`}
      actions={
        <Link href="/inspections" className={`${buttonVariants({ variant: "outline", size: "sm" })} min-h-11`}>
          Room selection
        </Link>
      }
    >
      <div className="grid gap-6 pb-28 lg:pb-0">
        {submitted ? (
          <div className="grid gap-4 rounded-xl border border-border bg-card p-6 shadow-xs">
            <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
              <CheckCircle2 />
              <AlertTitle>Inspection submitted</AlertTitle>
              <AlertDescription>
                The room condition record was logged and routed to an Admin for review. No
                repair tickets or urgent dispatches are generated by this prototype.
              </AlertDescription>
            </Alert>
            <div className="flex flex-wrap gap-2">
              <Link href="/inspections" className={buttonVariants({ size: "sm", className: "min-h-11" })}>
                Back to room selection
              </Link>
              <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => setSubmitted(false)}>
                <RotateCcw className="size-4" />
                Start another inspection
              </Button>
            </div>
          </div>
        ) : (
          <>

        {draft.restoredDraft && !submitted && (
          <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
            <CheckCircle2 />
            <AlertTitle>Draft restored</AlertTitle>
            <AlertDescription>
              Your in-progress checklist entries were preserved on this device. Clear the draft to start
              over.
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 min-h-11"
                onClick={() => draft.clearDraft()}
              >
                <Trash2 className="size-4" />
                Clear draft
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {/* Summary strip */}
        <section className="grid gap-3 rounded-xl border border-border bg-card p-5 shadow-xs sm:grid-cols-5">
          <div>
            <p className="text-xs text-muted-foreground">Units in room</p>
            <p className="text-lg font-semibold tabular-ledger">{room.units.length}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Units reviewed</p>
            <p className="text-lg font-semibold tabular-ledger">{reviewedCount} / {room.units.length}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Flagged this session</p>
            <p className="text-lg font-semibold tabular-ledger">{flaggedCount}</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Missing required remarks</p>
            <p className={`text-lg font-semibold tabular-ledger ${missingRemarksCount > 0 ? "text-destructive" : ""}`}>
              {missingRemarksCount}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Photo evidence attached</p>
            <p className="text-lg font-semibold tabular-ledger">{photoCount}</p>
          </div>
        </section>

        <section className="grid gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
          <Label htmlFor="summary-note">Session summary note (optional)</Label>
          <Textarea
            id="summary-note"
            placeholder="Overall room observations for this audit session..."
            value={draft.values.summaryNote}
            onChange={(e) => draft.setValues({ summaryNote: e.target.value })}
            className="min-h-16"
          />
          {draft.isDirty && !submitted && (
            <p className="text-xs text-muted-foreground">
              Draft preserved locally on this device — entries survive an accidental page reload.
            </p>
          )}
        </section>

        <section aria-label="Unit checklist" className="grid gap-4 xl:grid-cols-[minmax(16rem,0.85fr)_minmax(0,1.6fr)]">
          <div className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold">Workstation units</h2>
                <p className="mt-1 text-xs text-muted-foreground">Choose each unit, then record its condition.</p>
              </div>
              <div className="inline-flex min-h-11 rounded-lg border border-border bg-muted/50 p-1" role="group" aria-label="Filter unit checklist">
                <button type="button" aria-pressed={unitFilter === "ALL"} onClick={() => setUnitFilter("ALL")} className={`min-h-11 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${unitFilter === "ALL" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground"}`}>All</button>
                <button type="button" aria-pressed={unitFilter === "FLAGGED_INCOMPLETE"} onClick={() => setUnitFilter("FLAGGED_INCOMPLETE")} className={`min-h-11 rounded-md px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${unitFilter === "FLAGGED_INCOMPLETE" ? "bg-card text-foreground shadow-xs" : "text-muted-foreground"}`}>Flagged &amp; incomplete</button>
              </div>
            </div>
            {room.units.length === 0 ? (
              <p className="mt-4 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">No workstation units are configured for this room yet.</p>
            ) : visibleUnits.length === 0 ? (
              <p className="mt-4 rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">No flagged or incomplete units. Choose All to review the full checklist.</p>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-2 2xl:grid-cols-3" data-testid="unit-grid">
                {visibleUnits.map((unit) => {
                  const item = itemFor(unit);
                  const needsRemarks = item.condition !== "FUNCTIONING";
                  const remarksMissing = needsRemarks && !item.remarks.trim();
                  const conditionLabel = item.condition === "FUNCTIONING" ? "Functioning" : item.condition === "NEEDS_MAINTENANCE" ? "Maint." : "Repair";
                  const status = !item.reviewed ? "Not reviewed" : remarksMissing ? "Remarks needed" : "Reviewed";
                  const selected = selectedUnit?.id === unit.id;
                  return (
                    <button
                      key={unit.id}
                      type="button"
                      data-testid="unit-grid-item"
                      aria-label={`${unit.unitCode}, ${status}, ${item.condition.replaceAll("_", " ")}`}
                      aria-pressed={selected}
                      onClick={() => setSelectedUnitId(unit.id)}
                      className={`flex min-h-16 min-w-0 flex-col items-start justify-center gap-1.5 rounded-lg border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50"}`}
                    >
                      <span className="flex w-full min-w-0 items-center justify-between gap-1">
                        <span className="truncate font-mono text-sm font-semibold tabular-ledger">{unit.unitCode}</span>
                        <StatusBadge status={item.condition} label={conditionLabel} />
                      </span>
                      <span className={`text-xs ${remarksMissing ? "font-medium text-warning" : "text-muted-foreground"}`}>{status}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {selectedUnit && selectedItem ? (
            <article className={`min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5 ${selectedItem.condition === "NEEDS_REPAIR" ? "border-destructive/50" : selectedItem.condition === "NEEDS_MAINTENANCE" ? "border-warning-surface/60" : "border-border"}`}>
              <header className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs text-muted-foreground">Unit {selectedUnitIndex + 1} of {room.units.length}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    <h3 className="font-mono text-lg font-semibold tabular-ledger">{selectedUnit.unitCode}</h3>
                    <StatusBadge status={selectedItem.condition} />
                    <span className="text-xs text-muted-foreground">{selectedItem.reviewed ? "Reviewed this session" : "Not reviewed this session"}</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button type="button" variant="outline" className="min-h-11" disabled={selectedUnitIndex <= 0} onClick={() => setSelectedUnitId(room.units[selectedUnitIndex - 1]?.id ?? null)}>Prev</Button>
                  <Button type="button" variant="outline" className="min-h-11" disabled={selectedUnitIndex >= room.units.length - 1} onClick={() => setSelectedUnitId(room.units[selectedUnitIndex + 1]?.id ?? null)}>Next</Button>
                </div>
              </header>

              <div role="group" aria-label={`Condition for unit ${selectedUnit.unitCode}`} className="mt-5 grid grid-cols-3 gap-1 rounded-lg border border-border bg-muted/50 p-1">
                {CONDITIONS.map((condition) => {
                  const selected = selectedItem.condition === condition;
                  const label = condition === "FUNCTIONING" ? "Functioning" : condition === "NEEDS_MAINTENANCE" ? "Maint." : "Repair";
                  return (
                    <button
                      key={condition}
                      ref={(element) => { if (condition === "FUNCTIONING") conditionRefs.current[selectedUnit.id] = element; }}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateItem(selectedUnit.id, { condition, reviewed: true })}
                      className={`min-h-11 min-w-0 rounded-md px-1.5 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm ${selected ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-card"}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {selectedNeedsRemarks && (
                <p className="mt-3 rounded-lg border border-warning-surface/40 bg-warning-surface/10 px-3 py-2 text-sm font-medium text-warning" role="status">
                  Defect remarks are required for {selectedItem.condition === "NEEDS_REPAIR" ? "repair" : "maintenance"}.
                </p>
              )}
              <div className="mt-3 grid gap-1.5">
                <Label htmlFor={`remarks-${selectedUnit.id}`}>
                  Defect remarks {selectedNeedsRemarks ? <span className="text-destructive">(required)</span> : <span className="font-normal text-muted-foreground">(optional)</span>}
                </Label>
                <Textarea
                  id={`remarks-${selectedUnit.id}`}
                  ref={(element) => { remarksRefs.current[selectedUnit.id] = element; }}
                  aria-invalid={selectedRemarksInvalid}
                  placeholder={selectedNeedsRemarks ? "Describe the observed defect —" : "Only needed when the unit is flagged —"}
                  value={selectedItem.remarks}
                  onChange={(event) => updateItem(selectedUnit.id, { remarks: event.target.value })}
                  aria-describedby={selectedRemarksInvalid ? `remarks-${selectedUnit.id}-error` : undefined}
                  className={selectedRemarksInvalid ? "border-destructive/50" : undefined}
                />
                {selectedRemarksInvalid && <InlineError message="Defect remarks are mandatory for this condition." id={`remarks-${selectedUnit.id}-error`} />}
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 py-2 text-sm hover:bg-muted focus-within:outline-none focus-within:ring-2 focus-within:ring-ring">
                  <ImageUp className="size-4" aria-hidden="true" />
                  {uploadingUnits.has(selectedUnit.id) ? "Uploading…" : selectedItem.photoKey ? "Replace photo (≤ 5 MB)" : "Add photo proof (≤ 5 MB)"}
                  <input type="file" className="sr-only" disabled={submitting || uploadingUnits.has(selectedUnit.id)} accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void uploadPhoto(selectedUnit.id, file); }} aria-invalid={Boolean(photoErrors[selectedUnit.id])} aria-describedby={photoErrors[selectedUnit.id] ? `photo-${selectedUnit.id}-error` : undefined} />
                </label>
                {photoErrors[selectedUnit.id] && <InlineError message={photoErrors[selectedUnit.id]} id={`photo-${selectedUnit.id}-error`} />}
                {selectedItem.photoKey && (
                  <>
                    <a href={`/api/files/${selectedItem.photoKey}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-muted">
                      <Paperclip className="size-4" aria-hidden="true" /><span className="max-w-40 truncate">{selectedItem.photoName ?? "View attachment"}</span>
                    </a>
                    <Button type="button" variant="ghost" className="min-h-11" disabled={submitting || uploadingUnits.has(selectedUnit.id)} onClick={() => updateItem(selectedUnit.id, { photoKey: undefined, photoName: undefined })}>
                      <Trash2 className="size-4" aria-hidden="true" />Remove
                    </Button>
                  </>
                )}
              </div>
              <div className="mt-5 flex justify-end border-t border-border pt-4">
                <Button type="button" className="min-h-11 w-full sm:w-auto" onClick={confirmAndNextUnit} disabled={submitting || uploadingUnits.has(selectedUnit.id)}>
                  Confirm &amp; next unit
                </Button>
              </div>
            </article>
          ) : null}
        </section>

        {submitError && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Cannot submit yet</AlertTitle>
            <AlertDescription>{submitError}</AlertDescription>
          </Alert>
        )}

        <StickyActionBar className="shadow-md" contentClassName="sm:items-center sm:justify-between">
          <div className="text-sm text-muted-foreground">
            <span className="tabular-ledger">{reviewedCount}/{room.units.length}</span> reviewed ·{" "}
            <span className="tabular-ledger">{flaggedCount}</span> flagged ·{" "}
            <span className="tabular-ledger">{missingRemarksCount}</span> missing remarks
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={submitting || uploadingUnits.size > 0}
              onClick={() => setResetConfirmOpen(true)}
            >
              <RotateCcw className="size-4" />
              Reset session
            </Button>
            <Button type="button" className="min-h-11" onClick={() => void submit()} disabled={submitting || uploadingUnits.size > 0 || room.units.length === 0}>
              <Save className="size-4" />
              {submitting ? "Submitting…" : uploadingUnits.size > 0 ? "Waiting for uploads…" : "Submit room inspection"}
            </Button>
          </div>
        </StickyActionBar>
          </>
        )}
      </div>
      <ConfirmDialog
        open={resetConfirmOpen}
        onOpenChange={setResetConfirmOpen}
        title="Discard checklist draft?"
        description="This will clear all unsaved unit conditions, remarks, and summary notes for this room."
        confirmLabel="Discard checklist draft"
        cancelLabel="Keep editing"
        variant="destructive"
        onConfirm={() => {
          draft.clearDraft();
          setSubmitted(false);
          setResetConfirmOpen(false);
        }}
      />
    </AppShell>
  );
}
