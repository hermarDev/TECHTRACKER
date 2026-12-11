"use client";

import * as React from "react";
import Link from "next/link";
import {
  CircleAlert,
  ClipboardCheck,
  Info,
  Laptop,
} from "lucide-react";
import { formatMinutesHm, hoursToMinutes } from "@/lib/hours";
import { useWorkspaceSession } from "@/lib/workspace-session";

import { AppShell } from "@/components/shell/AppShell";
import { DashboardDisclosure } from "@/components/shell/DashboardDisclosure";
import { DashboardOverview } from "@/components/shell/DashboardOverview";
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
  dutyMinutes?: number | null;
  dutyHours: number | null;
  dailyActivity: DailyActivity[];
  batchDutyProgress: BatchDutyProgress[];
};

type OverviewData = Partial<{ [Key in keyof Metrics]: Metrics[Key] | null }>;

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
  dailyActivity: [],
  batchDutyProgress: [],
};

export default function AdminDashboardPage() {
  const { user, error: sessionError } = useWorkspaceSession();
  const [unread, setUnread] = React.useState(0);
  const [metrics, setMetrics] = React.useState<Metrics>(INITIAL_METRICS);
  const [localError, setError] = React.useState<string | null>(null);
  const error = localError ?? sessionError;
  const [liveDuty, setLiveDuty] = React.useState<LiveDutyData | null>(null);
  const [liveDutyError, setLiveDutyError] = React.useState(false);

  React.useEffect(() => {
    if (!user || user.role === "STUDENT") return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      setError(null);
      try {

        const [overview, notifications, duty] = await Promise.allSettled([
          fetch("/api/admin/overview", { signal }).then(
            (res) => res.ok ? res.json() as Promise<OverviewData | null> : null,
          ),
          fetch("/api/notifications?page=1&pageSize=50", { signal }).then(
            (res) => res.ok ? res.json() as Promise<{ unread?: number; data?: { isRead: boolean }[] }> : null,
          ),
          fetch("/api/admin/live-duty", { cache: "no-store", signal }).then(
            (res) => res.ok ? res.json() as Promise<LiveDutyData | null> : null,
          ),
        ]);
        if (signal.aborted) return;

        const liveDutyData = duty.status === "fulfilled" ? duty.value : null;
        setLiveDuty(liveDutyData);
        setLiveDutyError(!liveDutyData);

        if (notifications.status === "fulfilled" && notifications.value) {
          const { unread, data } = notifications.value;
          setUnread(unread ?? data?.filter((notification) => !notification.isRead).length ?? 0);
        }

        if (overview.status === "fulfilled" && overview.value) {
          const data = overview.value;
          setMetrics({
            ...INITIAL_METRICS,
            ...data,
            dailyActivity: data.dailyActivity ?? [],
            batchDutyProgress: data.batchDutyProgress ?? [],
          });
        } else {
          setError("Dashboard metrics could not be loaded. Refresh the page to try again.");
        }
      } catch {
        if (!signal.aborted) setError("TechTracker could not reach the server. Check your connection and retry.");
      }
    };
    void load();
    return () => controller.abort();
  }, [user, sessionError]);

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        {error ? (
          <EmptyState kind="error" title="Technical Staff dashboard unavailable" description={error} />
        ) : (
          <EmptyState kind="loading" title="Loading Technical Staff dashboard" />
        )}
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Technical Staff Dashboard">
        <Alert variant="destructive" className="border-destructive bg-destructive-fill">
          <CircleAlert />
          <AlertTitle>Technical Staff area</AlertTitle>
          <AlertDescription>
            This dashboard is for Technical Staff accounts. Your student home is at /student.
          </AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const metricValue = (value: number | null) => value === null ? "—" : value.toLocaleString();
  const completedStudents = metrics.batchDutyProgress.reduce((total, batch) => total + batch.completedCount, 0);
  const assignedStudents = metrics.batchDutyProgress.reduce((total, batch) => total + batch.totalStudents, 0);

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Technical Staff Dashboard"
      subtitle="100-hour duty accounting and laboratory condition oversight"
    >
      <div className="grid gap-5">
        {error && (
          <Alert variant="destructive" className="border-destructive bg-destructive-fill">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <SectionCard title="Pending reviews" description="Priority queues with work waiting for Technical Staff review.">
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

        <DashboardOverview label="Program overview" metrics={[
          { label: "Students", href: "/admin/students", value: metrics.studentsTotal, chartTitle: "Weekly accredited duty hours", chart: <MiniBarChart data={metrics.dailyActivity} metric="hours" label="Accredited hours by day" /> },
          { label: "Tasks", href: "/admin/tasks", value: metrics.tasksTotal, chartTitle: "Task review workload", chart: <OutcomeProgressBar label="Tasks" segments={[
            { label: "Awaiting review", value: metrics.tasksPendingReview ?? 0, tone: "warning" },
            { label: "Other tasks", value: (metrics.tasksTotal ?? 0) - (metrics.tasksPendingReview ?? 0) },
          ]} /> },
          { label: "Batches", href: "/admin/batches", value: metrics.batchesTotal, chartTitle: "Duty-hour targets by batch", chart: <OutcomeProgressBar label="Students in duty batches" segments={[
            { label: "Target reached", value: completedStudents, tone: "success" },
            { label: "Below target", value: assignedStudents - completedStudents },
          ]} /> },
          { label: "Lab Inspections", href: "/inspections", value: metrics.inspectionsTotal, chartTitle: "Lab inspection review workload", chart: <OutcomeProgressBar label="Lab inspections" segments={[
            { label: "Awaiting review", value: metrics.inspectionsPendingReview ?? 0, tone: "warning" },
            { label: "Reviewed", value: (metrics.inspectionsTotal ?? 0) - (metrics.inspectionsPendingReview ?? 0), tone: "success" },
          ]} /> },
        ]} />

        <DashboardDisclosure title="100-hour duty progress by batch" description="Average approved hours and students who have reached the target.">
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
        </DashboardDisclosure>

        <DashboardDisclosure title="Live duty" description="Current session summary and students with an open duty session." action={<Link href="/admin/attendance" className="inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Open Live Duty</Link>}>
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
        </DashboardDisclosure>

        <DashboardDisclosure title="Program snapshot" description="Counts scoped to batches you coordinate">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
            <KeyValue label="Duty time recorded" value={metrics.dutyMinutes != null ? formatMinutesHm(metrics.dutyMinutes) : metrics.dutyHours === null ? "—" : formatMinutesHm(hoursToMinutes(metrics.dutyHours))} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Active tasks" value={metricValue(metrics.tasksTotal)} valueClassName="font-mono tabular-ledger" />
            <KeyValue label="Assignments" value={metricValue(metrics.assignmentsTotal)} valueClassName="font-mono tabular-ledger" />
          </dl>
          {(metrics.attendanceEscalated !== null || metrics.defectRooms !== null || metrics.flaggedUnits !== null) && (
            <p className="mt-4 border-t border-border pt-3 text-sm text-muted-foreground">
              {metrics.attendanceEscalated !== null && `${metrics.attendanceEscalated} attendance escalated to the Technical Head`}
              {metrics.defectRooms !== null && ` · ${metrics.defectRooms} rooms with defects`}
              {metrics.flaggedUnits !== null && ` · ${metrics.flaggedUnits} units flagged`}
            </p>
          )}
        </DashboardDisclosure>

        <Alert className="border-border bg-muted/50 text-muted-foreground">
          <Info aria-hidden="true" />
          <AlertTitle>Metrics scope</AlertTitle>
          <AlertDescription>
            Figures cover the batches you coordinate. Operational Reports includes CSV and PDF exports.
          </AlertDescription>
        </Alert>
      </div>
    </AppShell>
  );
}
