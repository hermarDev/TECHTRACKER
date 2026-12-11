"use client";

import * as React from "react";
import { ArrowLeft, CheckCircle2, CircleAlert, Paperclip, Send } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  CONDITION_LABELS,
  type DraftItem,
  type Room,
  type RoomUnit,
  getUnitStatusLabel,
  isUnitFlagged,
  isUnitMissingRemarks,
} from "./types";

export interface InspectionReviewPanelProps {
  room: Room;
  summaryNote: string;
  counts: {
    total: number;
    reviewed: number;
    unreviewed: number;
    flagged: number;
    missingRemarks: number;
    withPhoto: number;
  };
  savingPhotoCount: number;
  submitting: boolean;
  submitError: string | null;
  itemFor: (unit: RoomUnit) => DraftItem;
  hasSavedPhoto: (unitId: string) => boolean;
  onChangeSummaryNote: (note: string) => void;
  onJumpToUnit: (unitId: string) => void;
  onBackToInspection: () => void;
  onSubmit: () => void;
}

export function InspectionReviewPanel({
  room,
  summaryNote,
  counts,
  savingPhotoCount,
  submitting,
  submitError,
  itemFor,
  hasSavedPhoto,
  onChangeSummaryNote,
  onJumpToUnit,
  onBackToInspection,
  onSubmit,
}: InspectionReviewPanelProps) {
  const [showAllUnits, setShowAllUnits] = React.useState(false);

  const blockers = React.useMemo(() => {
    return room.units.filter((unit) => {
      const item = itemFor(unit);
      return !item.reviewed || item.condition === null || isUnitMissingRemarks(item);
    });
  }, [room.units, itemFor]);

  const flaggedWithRemarks = React.useMemo(() => {
    return room.units.filter((unit) => {
      const item = itemFor(unit);
      return isUnitFlagged(item) && !isUnitMissingRemarks(item);
    });
  }, [room.units, itemFor]);

  const hasBlockers = blockers.length > 0 || savingPhotoCount > 0;

  return (
    <section
      aria-label="Review room inspection"
      className="grid gap-4 rounded-xl border border-border bg-card p-4 shadow-xs sm:p-6"
    >
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Review room inspection</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {room.name} ·{" "}
            <span className="tabular-ledger">
              {counts.reviewed} of {counts.total} reviewed
            </span>{" "}
            · <span className="tabular-ledger">{counts.flagged} flagged</span> ·{" "}
            <span className="tabular-ledger">{counts.withPhoto} with photo</span>
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={submitting}
          onClick={onBackToInspection}
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Back to inspection
        </Button>
      </header>

      {blockers.length > 0 ? (
        <Alert className="border-warning-surface/50 bg-warning-surface/10 text-warning">
          <CircleAlert className="size-4" />
          <AlertTitle>
            Resolve{" "}
            {[
              counts.unreviewed > 0
                ? `${counts.unreviewed} unreviewed unit${counts.unreviewed === 1 ? "" : "s"}`
                : null,
              counts.missingRemarks > 0
                ? `${counts.missingRemarks} missing remark${counts.missingRemarks === 1 ? "" : "s"}`
                : null,
            ]
              .filter(Boolean)
              .join(" and ")}
          </AlertTitle>
          <AlertDescription>
            Select a row below to jump directly to the workstation.
          </AlertDescription>
        </Alert>
      ) : (
        <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
          <CheckCircle2 className="size-4" />
          <AlertTitle>Ready to submit</AlertTitle>
          <AlertDescription>
            All {counts.total} workstations are reviewed and all flagged units have remarks.
          </AlertDescription>
        </Alert>
      )}

      {submitError && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert className="size-4" />
          <AlertTitle>Submission blocked</AlertTitle>
          <AlertDescription>{submitError}</AlertDescription>
        </Alert>
      )}

      {/* Blockers list */}
      {blockers.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Needs attention ({blockers.length})
          </h3>
          <ul className="grid gap-2">
            {blockers.map((unit) => {
              const item = itemFor(unit);
              const missingRemarks = isUnitMissingRemarks(item);
              return (
                <li
                  key={unit.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning-surface/40 bg-warning-surface/5 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <span className="font-mono text-sm font-semibold tabular-ledger text-foreground">
                      {unit.unitCode}
                    </span>
                    <span className="ml-2 text-xs text-warning">
                      {missingRemarks
                        ? `${CONDITION_LABELS[item.condition!]} · remarks required`
                        : "Not reviewed"}
                    </span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 lg:min-h-8"
                    onClick={() => onJumpToUnit(unit.id)}
                  >
                    {missingRemarks ? "Edit" : "Inspect"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Flagged units summary */}
      {flaggedWithRemarks.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Flagged units ({flaggedWithRemarks.length})
          </h3>
          <ul className="grid gap-2">
            {flaggedWithRemarks.map((unit) => {
              const item = itemFor(unit);
              return (
                <li
                  key={unit.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-semibold tabular-ledger text-foreground">
                        {unit.unitCode}
                      </span>
                      <span className="text-xs font-medium text-muted-foreground">
                        {getUnitStatusLabel(item)}
                      </span>
                      {hasSavedPhoto(unit.id) && (
                        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                          <Paperclip className="size-3" aria-hidden="true" />
                          Draft photo
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">{item.remarks}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 lg:min-h-8"
                    onClick={() => onJumpToUnit(unit.id)}
                  >
                    Edit
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Optional expandable full unit list */}
      <div>
        <button
          type="button"
          onClick={() => setShowAllUnits((v) => !v)}
          className="min-h-11 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-8"
        >
          {showAllUnits
            ? "Hide all workstations"
            : `Show all ${room.units.length} workstations`}
        </button>
        {showAllUnits && (
          <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {room.units.map((unit) => {
              const item = itemFor(unit);
              return (
                <li
                  key={unit.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-xs"
                >
                  <span className="font-mono font-semibold tabular-ledger">
                    {unit.unitCode}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">{getUnitStatusLabel(item)}</span>
                    <button
                      type="button"
                      onClick={() => onJumpToUnit(unit.id)}
                      className="font-medium text-primary hover:underline"
                    >
                      Edit
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Optional room summary note */}
      <div className="grid gap-2 border-t border-border pt-4">
        <Label htmlFor="review-summary-note">
          Room summary <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Textarea
          id="review-summary-note"
          placeholder="Overall observations for this lab inspection…"
          value={summaryNote}
          disabled={submitting}
          onChange={(e) => onChangeSummaryNote(e.target.value)}
          className="min-h-20"
        />
      </div>

      <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:justify-between">
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={submitting}
          onClick={onBackToInspection}
        >
          Back to inspection
        </Button>
        <Button
          type="button"
          className="min-h-11"
          disabled={hasBlockers || submitting || room.units.length === 0}
          onClick={onSubmit}
        >
          <Send className="size-4" aria-hidden="true" />
          {submitting
            ? "Submitting…"
            : savingPhotoCount > 0
              ? "Saving draft photos…"
              : "Submit inspection"}
        </Button>
      </div>
    </section>
  );
}
