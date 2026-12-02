"use client";

import { CircleAlert, X } from "lucide-react";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MAX_WORKSTATIONS_PER_ADD, MAX_SPEC_LENGTH } from "./useAddWorkstations";
import type { Props } from "./useAddWorkstations";
import { useAddWorkstations } from "./useAddWorkstations";
import { WorkstationQuantitySection } from "./WorkstationQuantitySection";
import { WorkstationIdsSection } from "./WorkstationIdsSection";
import { WorkstationHardwareSection } from "./WorkstationHardwareSection";
import { WorkstationPreviewSection } from "./WorkstationPreviewSection";

export function AddWorkstationsDialog(props: Props) {
  const draft = useAddWorkstations(props);
  const {
    adjustToCapacity,
    busy,
    handleOpenChange,
    maxQuantity,
    missingCopySource,
    namingError,
    open,
    quantity,
    room,
    specsLength,
    submissionError,
    submit,
    suggestNextAvailableIds,
    suggestingIds,
    tooLongCodes,
  } = draft;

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
            <WorkstationQuantitySection draft={draft} />

            <WorkstationIdsSection draft={draft} />

            <WorkstationHardwareSection draft={draft} />

            <WorkstationPreviewSection draft={draft} />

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
