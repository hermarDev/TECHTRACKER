import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { formatMandaueDate } from "@/lib/time";
import { formatMinutesHm, logCreditedMinutes, logRecordedMinutes } from "@/lib/hours";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button, buttonVariants } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import type { useSmartDutyClock } from "./useSmartDutyClock";

type DutyProgressPanelProps = {
  clock: Pick<ReturnType<typeof useSmartDutyClock>,
    | "allAssignedTasksAccepted"
    | "isAccreditationUnlocked"
    | "isLoading"
    | "lockReasons"
    | "progress"
    | "progressError"
    | "progressReady"
    | "records"
    | "sessionCount"
    | "showRecentAttendance"
    | "showViewAll"
    | "studentId"
    | "variant"
  >;
};

export function DutyProgressPanel({ clock }: DutyProgressPanelProps) {
  const {
    allAssignedTasksAccepted,
    isAccreditationUnlocked,
    isLoading,
    lockReasons,
    progress,
    progressError,
    progressReady,
    records,
    sessionCount,
    showRecentAttendance,
    showViewAll,
    studentId,
    variant,
  } = clock;

  return (
    <div className={`min-w-0 border-t border-border ${variant === "compact" ? "" : "lg:border-t-0"}`}>
      {variant === "compact" ? (
        <section aria-label="Attendance summary" className="p-3 sm:p-4" data-testid="smart-duty-progress">
          <div className="grid grid-cols-3 gap-2">
            <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
              <p className="text-xs text-muted-foreground">Credited</p>
              <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? formatMinutesHm(progress.creditedMinutes) : "—"}</p>
            </div>
            <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
              <p className="text-xs text-muted-foreground">Pending</p>
              <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? formatMinutesHm(progress.pendingMinutes) : "—"}</p>
            </div>
            <div className="min-w-0 rounded-lg bg-muted/50 p-2.5">
              <p className="text-xs text-muted-foreground">{sessionCount === undefined ? "Remaining" : "Duty Shifts"}</p>
              <p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{sessionCount === undefined ? progressReady ? formatMinutesHm(progress.remainingMinutes) : "—" : sessionCount}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <p className="text-xs text-muted-foreground" data-testid="smart-duty-lock-reason">
              {!progressReady ? "Accreditation status is unavailable until attendance and tasks load." : isAccreditationUnlocked ? `${progress.requiredHours} credited hours reached and assigned tasks accepted.` : progress.remainingMinutes > 0 ? `${formatMinutesHm(progress.remainingMinutes)} remain${allAssignedTasksAccepted ? "" : " · tasks need acceptance"}` : !allAssignedTasksAccepted ? "Get assigned tasks accepted." : "Finish the remaining accreditation steps."}
            </p>
            {isAccreditationUnlocked ? (
              <a href={`/api/attendance/accreditation-pdf?studentId=${encodeURIComponent(studentId)}`} className={buttonVariants({ variant: "outline", className: "min-h-11" })} data-testid="smart-duty-accreditation-link">Download log</a>
            ) : progressReady && progress.remainingMinutes <= 0 && !allAssignedTasksAccepted ? (
              <Link href="/tasks" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>Review tasks</Link>
            ) : <Button type="button" variant="outline" className="min-h-11" disabled title="Accreditation unlocks after the credited-hour requirement and task acceptance are complete.">Accreditation PDF locked</Button>}
          </div>
        </section>
      ) : (
        <>
      <section aria-label="Pre-OJT progress" className="p-4 sm:p-5 lg:p-6" data-testid="smart-duty-progress">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">Pre-OJT progress</h3>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2" aria-label="Pre-OJT hour summary">
          <div className="min-w-0 border-r border-border pr-2"><p className="text-xs text-muted-foreground">Credited</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? formatMinutesHm(progress.creditedMinutes) : "—"}</p></div>
          <div className="min-w-0 border-r border-border px-2"><p className="text-xs text-muted-foreground">Pending</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? formatMinutesHm(progress.pendingMinutes) : "—"}</p></div>
          <div className="min-w-0 pl-2"><p className="text-xs text-muted-foreground">Remaining</p><p className="mt-1 truncate font-mono text-sm font-semibold tabular-ledger">{progressReady ? formatMinutesHm(progress.remainingMinutes) : "—"}</p></div>
        </div>
        {progressReady ? (
          <Progress value={progress.percentCredited} className="mt-3 h-2.5 w-full" aria-label="Credited hours toward the Pre-OJT requirement" />
        ) : (
          <p className="mt-3 text-sm text-muted-foreground" role="status">{progressError ?? "Loading attendance and task totals…"}</p>
        )}
        {progressError && progressReady && <p className="mt-2 text-xs text-destructive" role="alert">{progressError}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">Accreditation PDF</p>
            <p className="mt-1 text-xs text-muted-foreground" data-testid="smart-duty-lock-reason">
              {!progressReady
                ? "Status is unavailable until attendance and tasks load."
                : isAccreditationUnlocked
                  ? `${progress.requiredHours} credited hours reached and assigned tasks accepted.`
                  : lockReasons.length
                    ? lockReasons.join(" · ")
                    : "Finish all assigned tasks and meet your credited-hour requirement."}
            </p>
          </div>
            {isAccreditationUnlocked ? (
            <a
              href={"/api/attendance/accreditation-pdf?studentId=" + encodeURIComponent(studentId)}
              className={buttonVariants({ variant: "outline", className: "min-h-11" })}
              data-testid="smart-duty-accreditation-link"
            >
              Download log <ChevronRight className="size-4" aria-hidden="true" />
            </a>
            ) : progressReady && progress.remainingMinutes <= 0 && !allAssignedTasksAccepted ? (
              <Link href="/tasks" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>
                Review outstanding tasks <ChevronRight className="size-4" aria-hidden="true" />
              </Link>
            ) : (
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-11" disabled title="Accreditation unlocks after the credited-hour requirement and task acceptance are complete.">
              Locked
            </Button>
          )}
        </div>
      </section>

      {showRecentAttendance && <section aria-label="Recent attendance" className="border-t border-border p-4 sm:p-5 lg:p-6" data-testid="smart-duty-recent-records">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold">Recent attendance</h3>
          {showViewAll && (
            <Link href="/attendance" className="inline-flex min-h-11 shrink-0 items-center gap-1 px-2 text-sm font-medium text-primary hover:underline hover:underline-offset-4" data-testid="smart-duty-view-all">
              View all <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          )}
        </div>
        {isLoading && records.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground" role="status">Loading attendance records…</p>
        ) : records.length === 0 ? (
          <EmptyState kind="empty" title="No duty records yet" description="Your confirmed Duty Shifts will appear here." />
        ) : (
          <ul className="mt-2 divide-y divide-border">
            {records.slice(0, 5).map((record) => (
              <li key={record.id} className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">
                    {formatMandaueDate(record.shiftDate)}
                    {record.schedule?.label ? " · " + record.schedule.label : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {record.timeOut
                      ? record.status === "APPROVED"
                        ? formatMinutesHm(logCreditedMinutes(record)) + " credited"
                        : formatMinutesHm(logRecordedMinutes(record)) + " recorded"
                      : "Awaiting Time-Out"}
                    {record.isIrregular ? " · Irregular" : ""}
                  </p>
                </div>
                <StatusBadge status={record.status} />
              </li>
            ))}
          </ul>
        )}
      </section>}
        </>
      )}
    </div>
  );
}
