import { AlertCircle, Camera, CheckCircle2, Loader2 } from "lucide-react";
import { formatMandaueDate, formatMandaueDateTime, formatShiftRange, stripShiftTimeFromLabel } from "@/lib/time";
import { Button } from "@/components/ui/button";
import type { useSmartDutyClock } from "./useSmartDutyClock";

const COMPACT_DATE_FORMATTER = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  dateStyle: "medium",
});

function formatCompactMandaueDate(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : COMPACT_DATE_FORMATTER.format(date);
}

type DutyShiftPanelProps = {
  clock: Pick<ReturnType<typeof useSmartDutyClock>,
    | "actionLabel"
    | "activeElapsed"
    | "activeSchedule"
    | "canPunch"
    | "duty"
    | "dutyFresh"
    | "eligibleSchedules"
    | "handlePhotoSelect"
    | "isLoading"
    | "isOnDuty"
    | "isRefreshing"
    | "isSubmitting"
    | "loadData"
    | "loadError"
    | "openCapture"
    | "photoError"
    | "photoFile"
    | "photoInputRef"
    | "receipt"
    | "selectedSchedule"
    | "serverClockLabel"
    | "setIsRefreshing"
    | "setPhotoFile"
    | "setScheduleDialogOpen"
    | "showScheduleChoice"
    | "stateLabel"
    | "submitError"
    | "submitSelectedPhoto"
    | "uploadSubmitLabel"
    | "variant"
  >;
};

export function DutyShiftPanel({ clock }: DutyShiftPanelProps) {
  const {
    actionLabel,
    activeElapsed,
    activeSchedule,
    canPunch,
    duty,
    dutyFresh,
    eligibleSchedules,
    handlePhotoSelect,
    isLoading,
    isOnDuty,
    isRefreshing,
    isSubmitting,
    loadData,
    loadError,
    openCapture,
    photoError,
    photoFile,
    photoInputRef,
    receipt,
    selectedSchedule,
    serverClockLabel,
    setIsRefreshing,
    setPhotoFile,
    setScheduleDialogOpen,
    showScheduleChoice,
    stateLabel,
    submitError,
    submitSelectedPhoto,
    uploadSubmitLabel,
    variant,
  } = clock;

  return (
    <div className={`min-w-0 ${variant === "compact" ? "p-3 sm:p-4" : "p-4 sm:p-5 lg:border-r lg:border-border lg:p-6"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Today’s duty</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {duty ? (variant === "compact" ? formatCompactMandaueDate(duty.shiftDate) : formatMandaueDate(duty.shiftDate)) : variant === "compact" ? "Shift status" : "Server-aligned shift status"}
          </p>
        </div>
        <span
          className={
            isOnDuty
              ? "inline-flex min-h-7 items-center rounded-full border border-success-surface/35 bg-success-surface/10 px-2.5 text-xs font-medium text-success"
              : "inline-flex min-h-7 items-center rounded-full border border-border bg-muted px-2.5 text-xs font-medium text-muted-foreground"
          }
          data-testid="smart-duty-state"
        >
          {stateLabel}
        </span>
      </div>

      {isLoading ? (
        <div className="flex min-h-48 flex-col items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          <Loader2 className="size-6 animate-spin" aria-hidden="true" />
          Checking current duty…
        </div>
      ) : !duty ? (
        <div className="mt-6 rounded-lg border border-destructive/30 bg-destructive/5 p-4" role="alert">
          <p className="flex items-center gap-2 text-sm font-medium text-destructive">
            <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
            {loadError ?? "Current duty is unavailable."}
          </p>
          <Button type="button" variant="outline" className="mt-3 min-h-11 sm:min-h-11" onClick={() => { setIsRefreshing(true); void loadData(); }} disabled={isRefreshing}>
            {isRefreshing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
            Refresh duty status
          </Button>
        </div>
      ) : (
        <>
          <div className={`${variant === "compact" ? "mt-3 text-left" : "mt-7 text-center"}`}>
            <p className={`font-mono ${variant === "compact" ? "text-2xl" : "text-4xl"} font-semibold tracking-tight tabular-ledger text-foreground`} data-testid="smart-duty-time">
              {serverClockLabel}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">Philippine time · confirmed by server</p>
            {duty.openSession && activeElapsed && (
              <div className="mt-5">
                <p className="font-mono text-3xl font-semibold tabular-ledger" aria-label={"Elapsed duty time " + activeElapsed}>
                  {activeElapsed}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Elapsed duty time</p>
                <p className="mt-3 text-xs text-muted-foreground">
                  Time-In recorded {formatMandaueDateTime(duty.openSession.timeIn)}
                </p>
              </div>
            )}
          </div>

          <div className={`${variant === "compact" ? "mt-3" : "mt-6"} rounded-lg border border-border bg-muted/40 px-4 py-3`}>
            <div className="flex min-w-0 items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold" data-testid="smart-duty-shift">
                  {activeSchedule ? stripShiftTimeFromLabel(activeSchedule.label) : (duty.openSession ? "Scheduled shift" : "No shift selected")}
                </p>
                {activeSchedule && (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {formatShiftRange(activeSchedule.startTime, activeSchedule.endTime)}
                  </p>
                )}
              </div>
              {showScheduleChoice && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 shrink-0 px-2 text-primary sm:min-h-11"
                  data-testid="smart-duty-schedule-change"
                  onClick={() => setScheduleDialogOpen(true)}
                >
                  {selectedSchedule ? "Change" : "Choose shift"}
                </Button>
              )}
            </div>
          </div>

          {duty.warning && (
            <p className={`${variant === "compact" ? "mt-2 px-3 py-2 text-xs" : "mt-3 px-3 py-3 text-sm"} rounded-lg border border-warning-surface/35 bg-warning-surface/10 text-warning`} role="status" data-testid="smart-duty-warning">
              {duty.warning}
            </p>
          )}
          {selectedSchedule && !eligibleSchedules.some((schedule) => schedule.id === selectedSchedule.id) && !duty.openSession && (
            <p className="mt-3 rounded-lg border border-warning-surface/35 bg-warning-surface/10 px-3 py-3 text-sm text-warning" role="status">
              This shift is outside its scheduled window. Your punch may need coordinator review.
            </p>
          )}

          {loadError && duty && (
            <p className="mt-3 text-sm text-destructive" role="alert">{loadError}</p>
          )}
          {!dutyFresh && (
            <Button type="button" variant="outline" className="mt-2 min-h-11 sm:min-h-11" onClick={() => { setIsRefreshing(true); void loadData(); }} disabled={isRefreshing}>
              {isRefreshing ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              Check current duty status
            </Button>
          )}
          {submitError && (
            <p className="mt-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-3 text-sm text-destructive" role="alert" data-testid="smart-duty-error">
              {submitError}
            </p>
          )}
          {photoError && (
            <p className="mt-3 text-sm text-destructive" role="alert">{photoError}</p>
          )}

          <input
            ref={photoInputRef}
            id="smart-duty-photo"
            name="photo"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            onChange={handlePhotoSelect}
            className="sr-only"
            aria-hidden="true"
            tabIndex={-1}
          />

          {photoFile ? (
            <div className="mt-5 rounded-lg border border-border bg-muted/30 p-4" data-testid="smart-duty-photo-ready">
              <p className="truncate text-sm font-medium">{photoFile.name}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Photo ready · {(photoFile.size / 1024 / 1024).toFixed(2)} MB · server checks image contents
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button type="button" className="min-h-11 flex-1 sm:min-h-11" data-testid="smart-duty-primary" onClick={() => void submitSelectedPhoto()} disabled={!canPunch || isSubmitting}>
                  {isSubmitting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <CheckCircle2 className="size-4" aria-hidden="true" />}
                  {isSubmitting ? "Recording…" : uploadSubmitLabel}
                </Button>
                <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" onClick={() => setPhotoFile(null)} disabled={isSubmitting}>
                  Remove
                </Button>
              </div>
            </div>
          ) : (
            <div className={`${variant === "compact" ? "mt-3" : "mt-5"} space-y-2.5`}>
              <Button
                type="button"
                className="min-h-12 w-full sm:min-h-12"
                data-testid="smart-duty-primary"
                onClick={() => openCapture(isOnDuty ? "TIME_OUT" : "TIME_IN")}
                disabled={!canPunch || isSubmitting}
              >
                <Camera className="size-4" aria-hidden="true" />
                {actionLabel}
              </Button>
              <p className="text-center text-xs text-muted-foreground">Photo evidence required · no GPS</p>
            </div>
          )}

          {receipt && (
            <div className="mt-4 rounded-lg border border-success-surface/35 bg-success-surface/10 p-4" role="status" data-testid="smart-duty-receipt">
              <p className="flex items-center gap-2 text-sm font-semibold text-success">
                <CheckCircle2 className="size-4" aria-hidden="true" />
                {receipt.action === "TIME_IN" ? "Time-In recorded" : "Time-Out recorded"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Server confirmed at {formatMandaueDateTime(receipt.confirmedAt)} · Receipt {receipt.id}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
