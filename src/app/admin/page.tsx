"use client";

import * as React from "react";
import Link from "next/link";
import {
  CalendarClock,
  CircleAlert,
  ClipboardCheck,
  Info,
  FileBarChart2,
  Laptop,
} from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { LiveDutyPanel } from "@/components/attendance/LiveDutyPanel";
import { EmptyState } from "@/components/shell/EmptyState";
import { KeyValue } from "@/components/shell/KeyValue";
import { SectionCard } from "@/components/shell/SectionCard";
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
};

const QUICK_ACTIONS = [
  { href: "/admin/attendance", label: "Attendance review", description: "Approve, correct, or escalate photo duty logs", icon: CalendarClock },
  { href: "/admin/tasks", label: "Task review", description: "Assign technical tasks and grade submissions", icon: ClipboardCheck },
  { href: "/inspections", label: "Lab audit", description: "Room-by-unit condition inspections", icon: Laptop },
  { href: "/admin/reports", label: "Operational reports", description: "CSV/PDF exports for accreditation", icon: FileBarChart2 },
];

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

async function sumDutyHours(): Promise<{ sum: number; truncated: boolean } | null> {
  try {
    let sum = 0;
    let fetched = 0;
    let page = 1;
    let truncated = false;
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`/api/admin/reports?type=duty-hours&page=${page}&pageSize=50`);
      if (!res.ok) return null;
      const body = (await res.json()) as {
        data: { value: string }[];
        total: number;
      };
      for (const row of body.data) {
        const hours = Number(row.value);
        if (Number.isFinite(hours)) sum += hours;
      }
      fetched += body.data.length;
      if (fetched >= body.total || body.data.length === 0) break;
      page += 1;
      if (i === 4) truncated = true;
    }
    return { sum, truncated };
  } catch {
    return null;
  }
}

export default function AdminDashboardPage() {
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [metrics, setMetrics] = React.useState<Metrics>(INITIAL_METRICS);
  const [error, setError] = React.useState<string | null>(null);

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
        const [studentsTotal, studentsPending, batchesTotal, attendancePending, attendanceEscalated, tasksTotal, tasksPendingReview, assignmentsTotal, inspectionsTotal, inspectionsPendingReview, roomsRes, hours, notifications] =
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
          ]);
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
      <AppShell user={user} unreadNotifications={unread} title="Pre-OJT Coordinator Dashboard">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Coordinator area</AlertTitle>
          <AlertDescription>
            This dashboard is for Pre-OJT coordinators. Your student home is at /student.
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
      title="Pre-OJT Coordinator Dashboard"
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

        <div className="grid gap-5 lg:grid-cols-2">
          <SectionCard title="Needs attention" description="Open each queue to review work awaiting action." className="order-first">
            <ul className="grid gap-2.5">
              <li>
                <Link
                  href="/admin/attendance"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <CalendarClock className="size-4 text-primary" aria-hidden="true" />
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
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <ClipboardCheck className="size-4 text-primary" aria-hidden="true" />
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
                  href="/admin/tasks?status=SUBMITTED"
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <ClipboardCheck className="size-4 text-primary" aria-hidden="true" />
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
                  className="flex min-h-12 items-center justify-between gap-3 rounded-lg border border-border px-3.5 py-2.5 text-sm transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <Laptop className="size-4 text-primary" aria-hidden="true" />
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
          <SectionCard title="Quick actions" description="Common coordinator workflows.">
            <ul className="grid gap-2.5 sm:grid-cols-2">
              {QUICK_ACTIONS.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className="flex min-h-12 items-center gap-2.5 rounded-lg border border-border px-3.5 py-2.5 text-sm font-medium transition-colors hover:bg-muted"
                    >
                      <Icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </SectionCard>
        </div>

        <LiveDutyPanel role="ADMIN" />

        <SectionCard title="Program snapshot" description="Counts scoped to batches you coordinate.">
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
