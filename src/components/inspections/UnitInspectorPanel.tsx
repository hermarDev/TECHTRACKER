"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight, Check, Plus, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/shell/InlineError";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { InspectionPhotoCapture } from "./InspectionPhotoCapture";
import {
  COMMON_DEFECT_REMARKS,
  CONDITIONS,
  CONDITION_LABELS,
  type Condition,
  type DraftItem,
  type RoomUnit,
  formatPreviousCondition,
  getUnitStatusLabel,
  isUnitMissingRemarks,
} from "./types";

export interface UnitInspectorPanelProps {
  unit: RoomUnit;
  unitIndex: number;
  totalUnits: number;
  item: DraftItem;
  photo?: File;
  photoNeedsSave: boolean;
  hasNextUnit: boolean;
  hasPrevUnit: boolean;
  canUndo: boolean;
  submitting: boolean;
  savingPhoto: boolean;
  conditionButtonRef?: (el: HTMLButtonElement | null) => void;
  remarksRef?: (el: HTMLTextAreaElement | null) => void;
  onSelectCondition: (condition: Condition) => void;
  onChangeRemarks: (remarks: string) => void;
  onMarkFunctioningAndNext: () => void;
  onSaveAndNext: () => void;
  onPrevUnit: () => void;
  onNextUnit: () => void;
  onUndo: () => void;
  onSavingPhotoChange: (saving: boolean) => void;
  onPhotoSaved: (file: File) => Promise<boolean>;
  onPhotoRemoved: () => Promise<boolean>;
}

export function UnitInspectorPanel({
  unit,
  unitIndex,
  totalUnits,
  item,
  photo,
  photoNeedsSave,
  hasNextUnit,
  hasPrevUnit,
  canUndo,
  submitting,
  savingPhoto,
  conditionButtonRef,
  remarksRef,
  onSelectCondition,
  onChangeRemarks,
  onMarkFunctioningAndNext,
  onSaveAndNext,
  onPrevUnit,
  onNextUnit,
  onUndo,
  onSavingPhotoChange,
  onPhotoSaved,
  onPhotoRemoved,
}: UnitInspectorPanelProps) {
  const isFlagged =
    item.reviewed && item.condition !== null && item.condition !== "FUNCTIONING";
  const remarksMissing = isUnitMissingRemarks(item);
  const hasOptionalContent = Boolean(item.remarks.trim() || item.photoKey || item.photoName || photo);
  const [optionalUnitId, setOptionalUnitId] = React.useState<string | null>(null);
  const optionalOpen = optionalUnitId === unit.id;

  const showDetails = isFlagged || optionalOpen || hasOptionalContent;
  const statusLabel = getUnitStatusLabel(item);

  const appendPresetRemark = (preset: string) => {
    const current = item.remarks.trim();
    if (!current) {
      onChangeRemarks(preset);
      return;
    }
    if (current.toLowerCase().includes(preset.toLowerCase())) return;
    onChangeRemarks(`${current}; ${preset}`);
  };

  return (
    <article
      aria-label={`Inspector for ${unit.unitCode}`}
      className={`min-w-0 rounded-xl border bg-card p-4 shadow-xs sm:p-5 ${
        item.reviewed && item.condition === "NEEDS_REPAIR"
          ? "border-destructive/50"
          : item.reviewed && item.condition === "NEEDS_MAINTENANCE"
            ? "border-warning-surface/60"
            : "border-border"
      }`}
    >
      {/* Active workstation header */}
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-xl font-semibold tabular-ledger break-all text-foreground">
              {unit.unitCode}
            </h2>
            <span className="text-xs text-muted-foreground tabular-ledger">
              {unitIndex + 1} of {totalUnits}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                !item.reviewed || item.condition === null
                  ? "border-border bg-muted text-muted-foreground"
                  : remarksMissing
                    ? "border-warning-surface/40 bg-warning-surface/12 text-warning"
                    : item.condition === "NEEDS_REPAIR"
                      ? "border-destructive/45 bg-destructive/12 text-destructive"
                      : item.condition === "NEEDS_MAINTENANCE"
                        ? "border-warning-surface/40 bg-warning-surface/12 text-warning"
                        : "border-success-surface/35 bg-success-surface/12 text-success"
              }`}
            >
              {statusLabel}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Previous condition:{" "}
            <span className="font-medium text-foreground">
              {formatPreviousCondition(unit.condition)}
            </span>
          </p>
        </div>

        {canUndo && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-h-11 lg:min-h-8"
            disabled={submitting}
            onClick={onUndo}
          >
            <Undo2 className="size-3.5" aria-hidden="true" />
            Undo
          </Button>
        )}
      </header>

      {/* Current inspection result */}
      <div className="mt-4 grid gap-2">
        <span className="text-xs font-medium text-foreground">
          Current inspection result
        </span>
        <div
          role="group"
          aria-label={`Condition for unit ${unit.unitCode}`}
          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {CONDITIONS.map((condition) => {
            const selected = item.reviewed && item.condition === condition;
            const activeClass =
              condition === "FUNCTIONING"
                ? "border-primary bg-primary text-primary-foreground"
                : condition === "NEEDS_MAINTENANCE"
                  ? "border-warning-surface bg-warning-surface text-white"
                  : "border-destructive bg-destructive text-white";
            return (
              <button
                key={condition}
                ref={(el) => {
                  if (condition === "FUNCTIONING") conditionButtonRef?.(el);
                }}
                type="button"
                aria-pressed={selected}
                disabled={submitting}
                onClick={() => onSelectCondition(condition)}
                className={`min-h-11 rounded-lg border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  selected
                    ? activeClass
                    : "border-border bg-card text-foreground hover:bg-muted/60"
                }`}
              >
                {CONDITION_LABELS[condition]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Contextual notes/remarks & evidence */}
      {!showDetails ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setOptionalUnitId(unit.id)}
            className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-8"
          >
            <Plus className="size-4" aria-hidden="true" />
            Optional notes or photo
          </button>
        </div>
      ) : (
        <div className="mt-4 grid gap-4 rounded-lg border border-border bg-muted/20 p-3.5">
          <div className="grid gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={`remarks-${unit.id}`}>
                Defect remarks{" "}
                {isFlagged ? (
                  <span className="text-destructive">* (required)</span>
                ) : (
                  <span className="font-normal text-muted-foreground">(optional)</span>
                )}
              </Label>
            </div>

            {isFlagged && (
              <div className="flex flex-wrap gap-1.5" aria-label="Common defect suggestions">
                {COMMON_DEFECT_REMARKS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={submitting}
                    onClick={() => appendPresetRemark(preset)}
                    className="min-h-11 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-7"
                  >
                    + {preset}
                  </button>
                ))}
              </div>
            )}

            <Textarea
              id={`remarks-${unit.id}`}
              ref={remarksRef}
              aria-invalid={remarksMissing}
              aria-describedby={remarksMissing ? `remarks-${unit.id}-error` : undefined}
              placeholder={
                isFlagged
                  ? "Describe the observed issue (e.g., keyboard not responding)…"
                  : "Optional observation for this unit…"
              }
              value={item.remarks}
              disabled={submitting}
              onChange={(e) => onChangeRemarks(e.target.value)}
              className={`min-h-20 bg-card ${remarksMissing ? "border-destructive/60" : ""}`}
            />
            {remarksMissing && (
              <InlineError
                id={`remarks-${unit.id}-error`}
                message="Defect remarks are required before submitting a flagged unit."
              />
            )}
          </div>

          <InspectionPhotoCapture
            key={unit.id}
            unitId={unit.id}
            unitCode={unit.unitCode}
            photo={photo}
            photoNeedsSave={photoNeedsSave}
            photoKey={item.photoKey}
            photoName={item.photoName}
            disabled={submitting}
            saving={savingPhoto}
            onSavingChange={onSavingPhotoChange}
            onSave={onPhotoSaved}
            onRemove={onPhotoRemoved}
          />
        </div>
      )}

      {/* Primary & navigation controls */}
      <div className="mt-5 flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
        {isFlagged ? (
          <Button
            type="button"
            className="min-h-11 w-full sm:w-auto"
            disabled={submitting || savingPhoto}
            onClick={onSaveAndNext}
          >
            <Check className="size-4" aria-hidden="true" />
            {hasNextUnit ? "Save & next" : "Save unit"}
          </Button>
        ) : (
          <Button
            type="button"
            className="min-h-11 w-full sm:w-auto"
            disabled={submitting || savingPhoto}
            onClick={onMarkFunctioningAndNext}
          >
            <Check className="size-4" aria-hidden="true" />
            {hasNextUnit ? "Mark functioning & next" : "Mark functioning"}
          </Button>
        )}

        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={!hasPrevUnit || submitting}
            onClick={onPrevUnit}
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={!hasNextUnit || submitting}
            onClick={onNextUnit}
          >
            Next
            <ArrowRight className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </article>
  );
}
