import { formatShiftRange, stripShiftTimeFromLabel } from "@/lib/time";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { isWithinSchedule } from "./useSmartDutyClock";
import type { useSmartDutyClock } from "./useSmartDutyClock";

type DutyScheduleDialogProps = {
  clock: Pick<ReturnType<typeof useSmartDutyClock>,
    | "duty"
    | "eligibilityTime"
    | "eligibleSchedules"
    | "scheduleDialogOpen"
    | "selectedSchedule"
    | "setManualScheduleId"
    | "setScheduleDialogOpen"
  >;
};

export function DutyScheduleDialog({ clock }: DutyScheduleDialogProps) {
  const {
    duty,
    eligibilityTime,
    eligibleSchedules,
    scheduleDialogOpen,
    selectedSchedule,
    setManualScheduleId,
    setScheduleDialogOpen,
  } = clock;

  return (
    <Dialog open={scheduleDialogOpen} onOpenChange={setScheduleDialogOpen}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" data-testid="smart-duty-schedule-dialog">
        <DialogHeader>
          <DialogTitle>Choose your shift</DialogTitle>
          <DialogDescription>
            {eligibleSchedules.length > 1
              ? "More than one shift matches the server time. Choose the one you are attending."
              : "No shift currently matches the schedule window. Choose the shift you intend to record; it may be marked irregular."}
          </DialogDescription>
        </DialogHeader>
        <div role="group" aria-label="Available scheduled shifts" className="grid gap-2">
          {duty?.schedules.map((schedule) => {
            const selected = selectedSchedule?.id === schedule.id;
            return (
              <button
                key={schedule.id}
                type="button"
                aria-pressed={selected}
                className={
                  "flex min-h-14 items-center justify-between gap-3 rounded-lg border px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 " +
                  (selected ? "border-primary bg-accent" : "border-border bg-card hover:bg-muted")
                }
                data-testid={"smart-duty-schedule-" + schedule.id}
                onClick={() => {
                  setManualScheduleId(schedule.id);
                  setScheduleDialogOpen(false);
                }}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{stripShiftTimeFromLabel(schedule.label)}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {formatShiftRange(schedule.startTime, schedule.endTime)}
                    {isWithinSchedule(eligibilityTime ?? duty.serverTime, schedule) ? " · In schedule" : " · Outside window"}
                  </span>
                </span>
                <span className={selected ? "size-3 shrink-0 rounded-full bg-primary" : "size-3 shrink-0 rounded-full border border-input"} aria-hidden="true" />
              </button>
            );
          })}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" onClick={() => setScheduleDialogOpen(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
