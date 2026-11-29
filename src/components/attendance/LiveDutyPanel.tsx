"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";

import { EmptyState } from "@/components/shell/EmptyState";
import { KeyValue } from "@/components/shell/KeyValue";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button } from "@/components/ui/button";

type LiveDutyRole = "ADMIN" | "SUPERADMIN";

type LiveDutyTask = {
  id: string;
  title: string;
  status: string;
  origin: string;
  targetLab: string | null;
};

type LiveDutyItem = {
  attendanceId: string;
  student: { id: string; fullName: string; studentIdNo: string | null };
  batch: { id: string; name: string; section: string };
  schedule: {
    id: string;
    label: string;
    startTime: string;
    endTime: string;
    graceMinutes: number;
  } | null;
  shiftDate: string;
  timeIn: string;
  isIrregular: boolean;
  isPriorDay: boolean;
  isOverdueTimeOut: boolean;
  activeTask: LiveDutyTask | null;
};

type LiveDutyResponse = {
  serverTime: string;
  shiftDate: string;
  summary: {
    onDutyTotal: number;
    expectedActiveStudents: number;
    priorDayOpenCount: number;
    idleCount: number;
    bySchedule: Array<{ label: string; count: number }>;
  };
  items: LiveDutyItem[];
};

function formatManilaTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function LiveDutyPanel({ role }: { role: LiveDutyRole }) {
  const [data, setData] = React.useState<LiveDutyResponse | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [scheduleLabel, setScheduleLabel] = React.useState<string | null>(null);
  const [idleOnly, setIdleOnly] = React.useState(false);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const requestRef = React.useRef<AbortController | null>(null);

  const refresh = React.useCallback(async () => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;

    const params = new URLSearchParams();
    if (scheduleLabel !== null) params.set("scheduleLabel", scheduleLabel);
    if (idleOnly) params.set("idleOnly", "true");
    const queryString = params.toString();

    try {
      const response = await fetch(`/api/admin/live-duty${queryString ? `?${queryString}` : ""}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Live duty status is unavailable.");
      setData((await response.json()) as LiveDutyResponse);
      setError(null);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Live duty status is unavailable.");
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
      }
    }
  }, [idleOnly, scheduleLabel]);

  const refreshFromButton = React.useCallback(async () => {
    setIsRefreshing(true);
    await refresh();
    setIsRefreshing(false);
  }, [refresh]);

  React.useEffect(() => {
    const initialLoad = window.setTimeout(() => void refresh(), 0);
    const interval = window.setInterval(() => void refresh(), 30_000);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearInterval(interval);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [refresh]);

  const columns: ResponsiveTableColumn<LiveDutyItem>[] = [
    {
      key: "student",
      header: "Student",
      rowHeader: true,
      render: (item) => (
        <div className="min-w-0">
          <p className="break-words font-medium">{item.student.fullName}</p>
          <p className="mt-1 break-all text-xs text-muted-foreground">
            {item.student.studentIdNo ?? "No student ID number"}
          </p>
        </div>
      ),
    },
    {
      key: "batch",
      header: "Batch",
      render: (item) => (
        <div className="min-w-0">
          <p className="break-words">{item.batch.name}</p>
          <p className="mt-1 break-words text-xs text-muted-foreground">{item.batch.section}</p>
        </div>
      ),
    },
    {
      key: "shift",
      header: "Shift",
      render: (item) => (
        <div className="grid min-w-0 gap-1.5">
          <span className="break-words">{item.schedule?.label ?? "Unscheduled"}</span>
          <span className="font-mono text-xs tabular-ledger text-muted-foreground">
            {formatManilaTime(item.timeIn)} Manila
          </span>
          {item.isPriorDay && (
            <span className="text-xs text-muted-foreground">Prior-day shift: {item.shiftDate}</span>
          )}
          <div className="flex min-w-0 flex-wrap gap-1.5">
            {item.isIrregular && <StatusBadge status="IRREGULAR" />}
            {item.isOverdueTimeOut && <StatusBadge status="OPEN" label="Overdue Time-Out" />}
          </div>
        </div>
      ),
    },
    {
      key: "current-work",
      header: "Current Work",
      render: (item) => item.activeTask ? (
        <div className="grid min-w-0 gap-1">
          <Link
            href={`/tasks/${item.activeTask.id}`}
            prefetch={false}
            className="inline-flex min-h-11 min-w-11 max-w-full items-center break-words text-primary underline-offset-4 hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.activeTask.title}
          </Link>
          <span className="break-words text-xs text-muted-foreground">
            {item.activeTask.targetLab ?? "No target lab"}
          </span>
        </div>
      ) : (
        <span>Idle — no active task</span>
      ),
    },
    {
      key: "actions",
      header: "Action",
      render: () => (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Link
            href="/admin/tasks"
            prefetch={false}
            className="inline-flex min-h-11 min-w-11 items-center rounded-lg border border-border px-3 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Assign task
          </Link>
          {role === "ADMIN" && (
            <Link
              href="/messages"
              prefetch={false}
              className="inline-flex min-h-11 min-w-11 items-center rounded-lg border border-border px-3 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Message
            </Link>
          )}
        </div>
      ),
    },
  ];

  return (
    <SectionCard
      title="Live duty"
      description={data ? `Shift date ${data.shiftDate} · Last checked ${formatManilaTime(data.serverTime)} Manila` : "Students currently timed in."}
      action={
        <Button type="button" variant="outline" onClick={() => void refreshFromButton()} disabled={isRefreshing}>
          <RefreshCw className={`size-4 motion-reduce:animate-none ${isRefreshing ? "animate-spin" : ""}`} aria-hidden="true" />
          Refresh
        </Button>
      }
    >
      {error && data && <p role="alert" className="mb-4 text-sm text-destructive">{error}</p>}
      {!data && error && (
        <EmptyState
          kind="error"
          title="Live duty is unavailable"
          description={error}
          action={<Button type="button" variant="outline" onClick={() => void refreshFromButton()} disabled={isRefreshing}>Retry</Button>}
        />
      )}
      {!data && !error && <EmptyState kind="loading" title="Loading live duty" />}
      {data && (
        <div className="grid min-w-0 gap-5">
          <dl className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-4 sm:grid-cols-3">
            <KeyValue label="On duty now" value={data.summary.onDutyTotal} valueClassName="font-mono text-lg font-semibold tabular-ledger" />
            <KeyValue label="Prior-day open" value={data.summary.priorDayOpenCount} valueClassName="font-mono text-lg font-semibold tabular-ledger" />
            <KeyValue label="Idle (no active task)" value={data.summary.idleCount} valueClassName="font-mono text-lg font-semibold tabular-ledger" />
          </dl>

          <div className="flex min-w-0 flex-col gap-3">
            <div role="group" aria-label="Filter by schedule" className="flex min-w-0 flex-wrap gap-2">
              <Button
                type="button"
                variant={scheduleLabel === null ? "default" : "outline"}
                aria-pressed={scheduleLabel === null}
                onClick={() => setScheduleLabel(null)}
              >
                All <span className="font-mono tabular-ledger">{data.summary.onDutyTotal}</span>
              </Button>
              {data.summary.bySchedule.map((schedule) => (
                <Button
                  key={schedule.label}
                  type="button"
                  variant={scheduleLabel === schedule.label ? "default" : "outline"}
                  className="max-w-full whitespace-normal text-left"
                  aria-pressed={scheduleLabel === schedule.label}
                  onClick={() => setScheduleLabel(schedule.label)}
                >
                  {schedule.label} <span className="font-mono tabular-ledger">{schedule.count}</span>
                </Button>
              ))}
              <Button
                type="button"
                variant={idleOnly ? "secondary" : "outline"}
                aria-pressed={idleOnly}
                onClick={() => setIdleOnly((current) => !current)}
              >
                Idle only <span className="font-mono tabular-ledger">{data.summary.idleCount}</span>
              </Button>
            </div>

            <ResponsiveTable
              caption="Students currently on duty"
              columns={columns}
              rows={data.items}
              getRowKey={(item) => item.attendanceId}
              emptyState={
                <EmptyState
                  kind={scheduleLabel !== null || idleOnly ? "filtered" : "empty"}
                  title={scheduleLabel !== null || idleOnly ? "No matching students on duty" : "No students on duty"}
                  description={scheduleLabel !== null || idleOnly ? "Change or clear the schedule and idle filters." : "Active shifts will appear here."}
                />
              }
            />
          </div>
        </div>
      )}
    </SectionCard>
  );
}
