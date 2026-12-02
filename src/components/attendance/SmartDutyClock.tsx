"use client";

import type { SmartDutyClockProps } from "./useSmartDutyClock";
import { useSmartDutyClock } from "./useSmartDutyClock";
import { DutyShiftPanel } from "./DutyShiftPanel";
import { DutyProgressPanel } from "./DutyProgressPanel";
import { DutyCaptureDialog } from "./DutyCaptureDialog";
import { DutyScheduleDialog } from "./DutyScheduleDialog";

export type { SmartDutyClockProps } from "./useSmartDutyClock";

export function SmartDutyClock(props: SmartDutyClockProps) {
  const clock = useSmartDutyClock(props);
  const {
    variant,
  } = clock;

  return (
    <section
      aria-label="Today's duty"
      data-testid="smart-duty-clock"
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card shadow-xs"
    >
      <div className={`grid min-w-0 ${variant === "compact" ? "grid-cols-1" : "lg:grid-cols-[minmax(17rem,0.82fr)_minmax(0,1.18fr)]"}`}>
        <DutyShiftPanel clock={clock} />

        <DutyProgressPanel clock={clock} />
      </div>

      <DutyCaptureDialog clock={clock} />

      <DutyScheduleDialog clock={clock} />
    </section>
  );
}
