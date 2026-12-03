"use client";

import * as React from "react";
import Link from "next/link";
import {
  CircleAlert,
  ClipboardCheck,
  Info,
  Laptop,
} from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { KeyValue } from "@/components/shell/KeyValue";
import { SectionCard } from "@/components/shell/SectionCard";
import { MiniBarChart, OutcomeProgressBar, type DailyActivity } from "@/components/shell/DashboardCharts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

type Metrics = {
  studentsTotal: number | null;
  studentsPending: number | null;
  batchesTotal: number | null;
  attendancePending: number | null;
  attendanceEscalated: number | null;
  tasksPendingReview: number | null;
  tasksTotal: number | null;
  assignmentsTotal: number | null;
  inspectionsTotal: number | null;
  inspectionsPendingReview: number | null;
  defectRooms: number | null;
  flaggedUnits: number | null;
  dutyHours: number | null;
  dutyHoursTruncated: boolean;
  dailyActivity: DailyActivity[];
  batchDutyProgress: BatchDutyProgress[];
};

type BatchDutyProgress = {
  batchId: string;
  batchName: string;
  avgHours: number;
  targetHours: number;
  completedCount: number;
  totalStudents: number;
};

type LiveDutyData = {
  summary: { onDutyTotal: number; activeTodayCount?: number; priorDayOpenCount: number; idleCount: number };
  items: Array<{ attendanceId: string; isPriorDay: boolean; student: { id: string; fullName: string }; activeTask: { id: string } | null }>;
};

const INITIAL_METRICS: Metrics = {
  studentsTotal: null,
  studentsPending: null,
  batchesTotal: null,
  attendancePending: null,
  attendanceEscalated: null,
  tasksPendingReview: null,
  tasksTotal: null,
  assignmentsTotal: null,
  inspectionsTotal: null,
  inspectionsPendingReview: null,
  defectRooms: null,
  flaggedUnits: null,
  dutyHours: null,
  dutyHoursTruncated: false,
  dailyActivity: [],
  batchDutyProgress: [],
};

async function countOf(url: string): Promise<number | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const body = (await res.json()) as { total?: number };
    return typeof body.total === "number" ? body.total : null;
  } catch {
    return null;
  }
}

async function sumDutyHours(): Promise<{ sum: number; truncated: boolean; dailyActivity: DailyActivity[]; batchDutyProgress: BatchDutyProgress[] } | null> {
  try {
    let sum = 0;
    let fetched = 0;
    let page = 1;
    let truncated = false;
    let dailyActivity: DailyActivity[] = [];
    let batchDutyProgress: BatchDutyProgress[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`/api/admin/reports?type=duty-hours&page=${page}&pageSize=50`);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        data?: { value: string }[];
        total: number;
        dailyActivity?: DailyActivity[] | null;
        batchDutyProgress?: BatchDutyProgress[] | null;
      };
      const records = Array.isArray(body.data) ? body.data : [];
      if (i === 0) {
        dailyActivity = Array.isArray(body.dailyActivity) ? body.dailyActivity : [];
        batchDutyProgress = Array.isArray(body.batchDutyProgress) ? body.batchDutyProgress : [];
      }
      for (const row of records) {
        const hours = Number(row.value);
        if (Number.isFinite(hours)) sum += hours;
      }
      fetched += records.length;
      if (fetched >= body.total || records.length === 0) break;
      page += 1;
      if (i === 4) truncated = true;
    }
    return { sum, truncated, dailyActivity, batchDutyProgress };
  } catch {
    return null;
  }
}

export default function AdminDashboardPage() {
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [metrics, setMetrics] = React.useState<Metrics>(INITIAL_METRICS);
  const [error, setError] = React.useState<string | null>(null);
  const [liveDuty, setLiveDuty] = React.useState<LiveDutyData | null>(null);
  const [liveDutyError, setLiveDutyError] = React.useState(false);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setError(null);
      try {
        const meRes = await fetch("/api/auth/me");
        if (!meRes.ok) {
          setError("Your session expired. Please sign in again.");
          return;
        }
        const meBody = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role } };
        if (cancelled) return;
        setUser(meBody.user);
        if (meBody.user.role === "STUDENT") return;
        const [studentsTotal, studentsPending, batchesTotal, attendancePending, attendanceEscalated, tasksTotal, tasksPendingReview, assignmentsTotal, inspectionsTotal, inspectionsPendingReview, roomsRes, hours, notifications, liveDutyRes] =
          await Promise.all([
            countOf("/api/admin/students?page=1&pageSize=1"),
            countOf("/api/admin/students?page=1&pageSize=1&status=PENDING_VERIFICATION"),
            countOf("/api/admin/batches?page=1&pageSize=1"),
            countOf("/api/attendance?page=1&pageSize=1&status=PENDING"),
            countOf("/api/attendance?page=1&pageSize=1&status=ESCALATED"),
            countOf("/api/tasks?page=1&pageSize=1"),
            countOf("/api/tasks?page=1&pageSize=1&status=SUBMITTED"),
            countOf("/api/admin/reports?type=task-progress&page=1&pageSize=1"),
            countOf("/api/inspections?page=1&pageSize=1"),
            countOf("/api/inspections?page=1&pageSize=1&status=SUBMITTED"),
            fetch("/api/inspections/rooms").then(
              (res) => res.ok ? (res.json() as Promise<{ rooms: { id: string; name: string; building: string; units: { id: string; unitCode: string; condition: string }[] }[] }>) : null,
              () => null,
            ),
            sumDutyHours(),
            fetch("/api/notifications?page=1&pageSize=50").then(
              (res) => res.ok ? (res.json() as Promise<{ unread?: number; data: { isRead: boolean }[] }>) : null,
              () => null,
            ),
            fetch("/api/admin/live-duty", { cache: "no-store" }).then(
              async (res) => res.ok ? await res.json() as LiveDutyData : null,
              () => null,
            ),
          ]);
        if (!cancelled) {
          setLiveDuty(liveDutyRes);
          setLiveDutyError(!liveDutyRes);
        }
        if (!cancelled && notifications) setUnread(notifications.unread ?? notifications.data.filter((n) => !n.isRead).length);

        if (cancelled) return;
        let defectRooms: number | null = null;
        let flaggedUnits: number | null = null;
        if (roomsRes) {
          const roomsWithDefects = roomsRes.rooms.filter((room) =>
            room.units.some((unit) => unit.condition === "NEEDS_MAINTENANCE" || unit.condition === "NEEDS_REPAIR"),
          );
          defectRooms = roomsWithDefects.length;
          flaggedUnits = roomsRes.rooms.reduce(
            (acc, room) =>
              acc + room.units.filter((unit) => unit.condition !== "FUNCTIONING").length,
            0,
          );
        }
        setMetrics({
          studentsTotal,
          studentsPending,
          batchesTotal,
          attendancePending,
          attendanceEscalated,
          tasksTotal,
          tasksPendingReview,
          assignmentsTotal,
          inspectionsTotal,
          inspectionsPendingReview,
          defectRooms,
          flaggedUnits,
          dutyHours: hours?.sum ?? null,
          dutyHoursTruncated: hours?.truncated ?? false,
          dailyActivity: hours?.dailyActivity ?? [],
          batchDutyProgress: hours?.batchDutyProgress ?? [],
        });
      } catch {
        if (!cancelled) setError("TechTracker could not reach the server. Check your connection and retry.");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        {error ? (
          <EmptyState kind="error" title="Coordinator dashboard unavailable" description={error} />
        ) : (
          <EmptyState kind="loading" title="Loading coordinator dashboard" />
        )}
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Admin Dashboard">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Coordinator area</AlertTitle>
          <AlertDescription>
            This dashboard is for Admin accounts. Your student home is at /student.
          </AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const metricValue = (value: number | null) => value === null ? "—" : value.toLocaleString();

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Admin Dashboard"
      subtitle="100-hour duty accounting and laboratory condition oversight"
    >
      <div className="grid gap-5">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <SectionCard title="Pending reviews" description="Priority queues with work waiting for coordinator review.">
          <ul className="grid gap-2">
              <li>
                <Link
                  href="/admin/attendance"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    Attendance reviews pending
                  </span>
                  <span className="flex items-center gap-2 font-mono font-semibold tabular-ledger">
                    {metrics.attendancePending ?? "—"}
                    <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
              <li>
                <Link
                  href="/admin/students"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />
                    Student verifications pending
                  </span>
                  <span className="flex items-center gap-2 font-mono font-semibold tabular-ledger">
                    {metrics.studentsPending ?? "—"}
                    <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
              <li>
                <Link
                  href="/admin/tasks"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <ClipboardCheck className="size-4 text-muted-foreground" aria-hidden="true" />
                    Task submissions awaiting review
                  </span>
                  <span className="flex items-center gap-2 font-mono font-semibold tabular-ledger">
                    {metricValue(metrics.tasksPendingReview)}
                    <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
              <li>
                <Link
                  href="/inspections?status=SUBMITTED"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <Laptop className="size-4 text-muted-foreground" aria-hidden="true" />
                    Lab inspections awaiting review
                  </span>
                  <span className="flex items-center gap-2 font-mono font-semibold tabular-ledger">
                    {metricValue(metrics.inspectionsPendingReview)}
                    <span aria-hidden="true">→</span>
                  </span>
                </Link>
              </li>
          </ul>
        </SectionCard>

        <div className="grid min-w-0 gap-5 lg:grid-cols-2">
          <SectionCard title="100-hour duty progress by batch" description="Average approved hours and students who have reached the target.">
            {metrics.batchDutyProgress.length === 0 ? <EmptyState kind="empty" title="Batch progress unavailable" description="Progress appears when approved duty-hour data is available." /> : (
              <ul className="grid gap-3">
                {metrics.batchDutyProgress.map((batch) => (
                  <li key={batch.batchId}>
                    <OutcomeProgressBar
                      label={batch.batchName}
                      progress={Number.isFinite(batch.avgHours) ? batch.avgHours : 0}
                      target={Number.isFinite(batch.targetHours) && batch.targetHours > 0 ? batch.targetHours : 100}
                      progressLabel={`${(Number.isFinite(batch.avgHours) ? batch.avgHours : 0).toFixed(1)} / ${Number.isFinite(batch.targetHours) && batch.targetHours > 0 ? batch.targetHours : 100} hrs`}
                      detail={`${batch.completedCount} / ${batch.totalStudents} students completed`}
                      href={`/admin/students?batchId=${encodeURIComponent(batch.batchId)}`}
                    />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
          <SectionCard title="Weekly duty hours" description="Approved or logged duty hours across the last 7 days.">
            <MiniBarChart data={metrics.dailyActivity} metric="hours" label="Duty hours by day" />
          </SectionCard>
        </div>

        <SectionCard title="Live duty" description="Current session summary and students with an open duty session." action={<Link href="/admin/attendance" className="inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open Live Duty</Link>}>
          {liveDutyError ? <EmptyState kind="error" title="Live duty is unavailable" description="The current summary could not be loaded." /> : !liveDuty ? <EmptyState kind="loading" title="Loading live duty" /> : (
            <>
              <dl className="mb-4 grid grid-cols-3 gap-3">
                <KeyValue label="Active today" value={liveDuty.summary?.activeTodayCount ?? Math.max(0, (liveDuty.summary?.onDutyTotal ?? 0) - (liveDuty.summary?.priorDayOpenCount ?? 0))} valueClassName="font-mono tabular-ledger" />
                <KeyValue label="Prior-day open" value={liveDuty.summary?.priorDayOpenCount ?? 0} valueClassName="font-mono tabular-ledger" />
                <KeyValue label="Idle" value={liveDuty.summary?.idleCount ?? 0} valueClassName="font-mono tabular-ledger" />
              </dl>
              {liveDuty.items?.length ? (
                <ul className="grid gap-2 sm:grid-cols-2">
                  {liveDuty.items.slice(0, 5).map((item) => (
                    <li key={item.attendanceId} className="flex min-h-11 min-w-0 items-center justify-between gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                      <span className="min-w-0 truncate">{item.student.fullName}</span>
                      <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">{item.activeTask ? "Active" : "Idle"}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-muted-foreground">No students have an open duty session.</p>}
            </>
          )}
        </SectionCard>

        <SectionCard title="Program snapshot" description="Counts scoped to batches you coordinate">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
            <KeyValue label="Duty hours recorded" value={metrics.dutyHours === null ? "—" : `${metrics.dutyHoursTruncated ? "≥ " : ""}${metrics.dutyHours.toFixed(2)} h`} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Active tasks" value={metricValue(metrics.tasksTotal)} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Lab inspections" value={metricValue(metrics.inspectionsTotal)} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Students" value={metricValue(metrics.studentsTotal)} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Duty batches" value={metricValue(metrics.batchesTotal)} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Assignments" value={metricValue(metrics.assignmentsTotal)} valueClassName="font-mono tabular-ledger" />
          </dl>
          {(metrics.attendanceEscalated !== null || metrics.defectRooms !== null || metrics.flaggedUnits !== null) && (
            <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
              {metrics.attendanceEscalated !== null && `${metrics.attendanceEscalated} attendance escalated to SuperAdmin`}
              {metrics.defectRooms !== null && ` · ${metrics.defectRooms} rooms with defects`}
              {metrics.flaggedUnits !== null && ` · ${metrics.flaggedUnits} units flagged`}
            </p>
          )}
        </SectionCard>

        <Alert className="border-border bg-muted/50 text-muted-foreground">
          <Info aria-hidden="true" />
          <AlertTitle>Metrics scope</AlertTitle>
          <AlertDescription>
            Figures cover the batches you coordinate. Duty hours aggregate logged attendance on this device
            session; the exact total is available in Operational Reports with CSV/PDF export.
          </AlertDescription>
        </Alert>
      </div>
    </AppShell>
  );
}
