export function hoursToMinutes(hours: number): number {
  return Number.isFinite(hours) && hours > 0 ? Math.round(hours * 60) : 0;
}

export function minutesToHours(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;
  return Math.round((minutes / 60) * 100) / 100;
}

export function formatMinutesHm(minutes: number): string {
  const safe = Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export function logRecordedMinutes(log: { recordedMinutes?: number; recordedHours: number }): number {
  return typeof log.recordedMinutes === "number" ? log.recordedMinutes : hoursToMinutes(log.recordedHours);
}

export function logCreditedMinutes(log: { creditedMinutes?: number; creditedHours: number }): number {
  return typeof log.creditedMinutes === "number" ? log.creditedMinutes : hoursToMinutes(log.creditedHours);
}

export function computeHoursProgress(params: {
  logs: Array<{
    status: string;
    recordedHours: number;
    creditedHours: number;
    recordedMinutes?: number;
    creditedMinutes?: number;
  }>;
  requiredHours: number;
  requiredMinutes?: number;
  allAssignedTasksAccepted: boolean;
}) {
  let pendingMinutes = 0;
  let creditedMinutes = 0;

  for (const log of params.logs) {
    if (log.status === "APPROVED") {
      creditedMinutes += logCreditedMinutes(log);
    } else if (log.status === "PENDING" || log.status === "ESCALATED") {
      pendingMinutes += logRecordedMinutes(log);
    }
  }

  const requiredMinutes =
    typeof params.requiredMinutes === "number" ? params.requiredMinutes : hoursToMinutes(params.requiredHours);
  const remainingMinutes = Math.max(0, requiredMinutes - creditedMinutes);
  const pendingHours = minutesToHours(pendingMinutes);
  const creditedHours = minutesToHours(creditedMinutes);
  const remainingHours = minutesToHours(remainingMinutes);
  const percentCredited =
    requiredMinutes > 0
      ? Math.min(100, Math.round((creditedMinutes / requiredMinutes) * 1000) / 10)
      : 0;
  const preOjtEligibleForCompletion =
    requiredMinutes > 0 && creditedMinutes >= requiredMinutes && params.allAssignedTasksAccepted;

  return {
    pendingMinutes,
    creditedMinutes,
    remainingMinutes,
    requiredMinutes,
    pendingHours,
    creditedHours,
    remainingHours,
    requiredHours: params.requiredHours,
    percentCredited,
    preOjtEligibleForCompletion,
  };
}
