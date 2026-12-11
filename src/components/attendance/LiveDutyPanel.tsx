"use client";

import * as React from "react";
import Link from "next/link";
import { RefreshCw } from "lucide-react";

import { EmptyState } from "@/components/shell/EmptyState";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { KeyValue } from "@/components/shell/KeyValue";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { formatMandaueTime, formatShiftRange, stripShiftTimeFromLabel } from "@/lib/time";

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

type TaskTemplate = { title: string; category: string; instructions: string };

function manilaDeadlineDefault() {
  const parts = new Intl.DateTimeFormat("en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}T17:00`;
}

export function LiveDutyPanel({ role }: { role: LiveDutyRole }) {
  const [data, setData] = React.useState<LiveDutyResponse | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [scheduleLabel, setScheduleLabel] = React.useState<string | null>(null);
  const [idleOnly, setIdleOnly] = React.useState(false);
  const [periodFilter, setPeriodFilter] = React.useState<"TODAY" | "PRIOR_DAY">("TODAY");
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [quickAssignOpen, setQuickAssignOpen] = React.useState(false);
  const [bulkAssignOpen, setBulkAssignOpen] = React.useState(false);
  const [selectedStudents, setSelectedStudents] = React.useState<Record<string, LiveDutyItem["student"]>>({});
  const [bulkResult, setBulkResult] = React.useState<{ assigned: number; total: number; failures: Array<{ name: string; reason: string }> } | null>(null);
  const [quickAssignStudent, setQuickAssignStudent] = React.useState<LiveDutyItem["student"] | null>(null);
  const [taskCategories, setTaskCategories] = React.useState<string[]>([]);
  const [taskTemplates, setTaskTemplates] = React.useState<TaskTemplate[]>([]);
  const [taskOptionsLoading, setTaskOptionsLoading] = React.useState(false);
  const [taskOptionsError, setTaskOptionsError] = React.useState<string | null>(null);
  const [taskSubmitting, setTaskSubmitting] = React.useState(false);
  const [taskForm, setTaskForm] = React.useState({
    title: "",
    category: "",
    instructions: "",
    targetLab: "",
    deadline: "",
  });
  const requestRef = React.useRef<AbortController | null>(null);
  const [scheduleRanges, setScheduleRanges] = React.useState<Record<string, string>>({});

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
      const nextData = (await response.json()) as LiveDutyResponse;
      if (scheduleLabel === null && !idleOnly) {
        const rangesByLabel = new Map<string, Set<string>>();
        for (const item of nextData.items) {
          if (!item.schedule) continue;
          const ranges = rangesByLabel.get(item.schedule.label) ?? new Set<string>();
          ranges.add(formatShiftRange(item.schedule.startTime, item.schedule.endTime));
          rangesByLabel.set(item.schedule.label, ranges);
        }
        setScheduleRanges(Object.fromEntries(
          Array.from(rangesByLabel, ([label, ranges]) => [label, Array.from(ranges).sort().join(" / ")]),
        ));
      }
      setData(nextData);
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
    let interval: number | null = null;
    const startPolling = () => {
      if (interval !== null) return;
      interval = window.setInterval(() => {
        if (document.visibilityState === "visible") {
          void refresh();
        }
      }, 30_000);
    };
    const stopPolling = () => {
      if (interval !== null) {
        window.clearInterval(interval);
        interval = null;
      }
    };
    const initialLoad = window.setTimeout(() => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    }, 0);
    if (document.visibilityState === "visible") {
      startPolling();
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void refresh();
        startPolling();
      } else {
        stopPolling();
        requestRef.current?.abort();
        requestRef.current = null;
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(initialLoad);
      stopPolling();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      requestRef.current?.abort();
      requestRef.current = null;
    };
  }, [refresh]);

  React.useEffect(() => {
    if (!quickAssignOpen && !bulkAssignOpen) return;
    const controller = new AbortController();
    void fetch("/api/config/options", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Task categories and templates could not be loaded.");
        return response.json() as Promise<{ taskCategories: string[]; taskTemplates: TaskTemplate[] }>;
      })
      .then((options) => {
        if (controller.signal.aborted) return;
        const categories = options.taskCategories ?? [];
        setTaskCategories(categories);
        setTaskTemplates(options.taskTemplates ?? []);
        setTaskForm((current) => ({
          ...current,
          category: categories.includes(current.category) ? current.category : categories[0] ?? "",
        }));
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          const message = cause instanceof Error ? cause.message : "Task options could not be loaded.";
          setTaskOptionsError(message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTaskOptionsLoading(false);
      });
    return () => controller.abort();
  }, [quickAssignOpen, bulkAssignOpen]);

  const openQuickAssign = (item: LiveDutyItem) => {
    setQuickAssignStudent(item.student);
    setTaskForm({ title: "", category: "", instructions: "", targetLab: "", deadline: manilaDeadlineDefault() });
    setTaskCategories([]);
    setTaskTemplates([]);
    setTaskOptionsError(null);
    setTaskOptionsLoading(true);
    setQuickAssignOpen(true);
  };

  const submitQuickAssign = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!quickAssignStudent) return;
    const deadline = new Date(`${taskForm.deadline}:00+08:00`);
    if (Number.isNaN(deadline.getTime())) {
      toast.error("Choose a valid Mandaue deadline.");
      return;
    }
    setTaskSubmitting(true);
    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskForm.title.trim(),
          category: taskForm.category,
          instructions: taskForm.instructions.trim(),
          targetLab: taskForm.targetLab.trim() || null,
          deadline: deadline.toISOString(),
          studentIds: [quickAssignStudent.id],
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        toast.error(result.error ?? "Task could not be assigned.");
        return;
      }
      setQuickAssignOpen(false);
      toast.success("Task assigned successfully.");
      await refresh();
    } catch {
      toast.error("Task could not be assigned. Check your connection and retry.");
    } finally {
      setTaskSubmitting(false);
    }
  };

  const submitBulkAssign = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const students = Object.values(selectedStudents);
    if (students.length === 0) return;
    const deadline = new Date(`${taskForm.deadline}:00+08:00`);
    if (Number.isNaN(deadline.getTime())) {
      toast.error("Choose a valid Mandaue deadline.");
      return;
    }
    setTaskSubmitting(true);
    setBulkResult(null);
    const results = await Promise.allSettled(students.map(async (student) => {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: taskForm.title.trim(),
          category: taskForm.category,
          instructions: taskForm.instructions.trim(),
          targetLab: taskForm.targetLab.trim() || null,
          deadline: deadline.toISOString(),
          studentIds: [student.id],
        }),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Task could not be assigned.");
      return student;
    }));
    const failures = results.flatMap((result, index) => result.status === "rejected"
      ? [{ name: students[index].fullName, reason: result.reason instanceof Error ? result.reason.message : "Check your connection and retry." }]
      : []);
    const assigned = results.length - failures.length;
    setBulkResult({ assigned, total: students.length, failures });
    setTaskSubmitting(false);
    if (assigned > 0) await refresh();
  };

  const openBulkAssign = () => {
    setTaskForm({ title: "", category: "", instructions: "", targetLab: "", deadline: manilaDeadlineDefault() });
    setTaskCategories([]);
    setTaskTemplates([]);
    setTaskOptionsError(null);
    setTaskOptionsLoading(true);
    setBulkResult(null);
    setBulkAssignOpen(true);
  };

  const periodItems = (data?.items ?? []).filter((item) => periodFilter === "TODAY" ? !item.isPriorDay : item.isPriorDay);
  const activeTodayCount = (data?.items ?? []).filter((item) => !item.isPriorDay).length;
  const priorDayUnclosedCount = (data?.items ?? []).filter((item) => item.isPriorDay).length;
  const filteredItems = periodItems.filter((item) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    return [item.student.fullName, item.student.studentIdNo ?? "", item.batch.name, item.batch.section]
      .some((value) => value.toLowerCase().includes(query));
  });
  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const visibleItems = filteredItems.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const visibleStudentIds = visibleItems.map((item) => item.student.id);
  const allVisibleSelected = visibleStudentIds.length > 0 && visibleStudentIds.every((id) => Boolean(selectedStudents[id]));
  const toggleStudent = (student: LiveDutyItem["student"], checked: boolean) => setSelectedStudents((current) => {
    const next = { ...current };
    if (checked) next[student.id] = student;
    else delete next[student.id];
    return next;
  });
  const canMessageStudents = role === "ADMIN";

  const columns: ResponsiveTableColumn<LiveDutyItem>[] = [
    {
      key: "selection",
      header: "Select",
      mobileLabel: "Select student",
      render: (item) => <input type="checkbox" aria-label={`Select ${item.student.fullName}`} checked={Boolean(selectedStudents[item.student.id])} onChange={(event) => toggleStudent(item.student, event.target.checked)} className="min-h-11 min-w-11 cursor-pointer accent-primary" />,
    },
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
        <div className="grid min-w-0 gap-2">
          <span className="break-words">{item.schedule ? stripShiftTimeFromLabel(item.schedule.label) : "Unscheduled"}</span>
          <span className="font-mono text-xs tabular-ledger text-muted-foreground">
            {item.schedule && (
              <span className="block">{formatShiftRange(item.schedule.startTime, item.schedule.endTime)}</span>
            )}
            <span className="block">{formatMandaueTime(item.timeIn)} Mandaue</span>
          </span>
          {item.isPriorDay && (
            <span className="text-xs text-muted-foreground">Prior-day shift: {item.shiftDate}</span>
          )}
          <div className="flex min-w-0 flex-wrap gap-2">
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
      render: (item) => (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => openQuickAssign(item)}
          >
            Assign task
          </Button>
          {canMessageStudents && (
            <Link
              href={`/messages?studentId=${encodeURIComponent(item.student.id)}`}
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
      description={data ? `Shift date ${data.shiftDate} · Last checked ${formatMandaueTime(data.serverTime)} Mandaue` : "Students currently timed in."}
      action={
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void refreshFromButton()} disabled={isRefreshing}>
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
          action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void refreshFromButton()} disabled={isRefreshing}>Retry</Button>}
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
            <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
              <input type="checkbox" aria-label="Select all visible" checked={allVisibleSelected} onChange={(event) => {
                setSelectedStudents((current) => {
                  const next = { ...current };
                  for (const item of visibleItems) {
                    if (event.target.checked) next[item.student.id] = item.student;
                    else delete next[item.student.id];
                  }
                  return next;
                });
              }} className="min-h-11 min-w-11 cursor-pointer accent-primary" />
              Select all visible
            </label>
            <Tabs value={periodFilter} onValueChange={(value) => {
              setPeriodFilter(value as "TODAY" | "PRIOR_DAY");
              setPage(1);
            }} className="min-w-0">
              <TabsList className="grid h-auto w-full grid-cols-2 sm:w-fit">
                <TabsTrigger value="TODAY" className="min-h-11">Active today <span className="font-mono tabular-ledger">{activeTodayCount}</span></TabsTrigger>
                <TabsTrigger value="PRIOR_DAY" className="min-h-11">Prior-day unclosed <span className="font-mono tabular-ledger">{priorDayUnclosedCount}</span></TabsTrigger>
              </TabsList>
            </Tabs>
            <div role="group" aria-label="Filter by schedule" className="flex min-w-0 flex-wrap gap-2">
              <Button
                type="button"
                variant={scheduleLabel === null ? "default" : "outline"}
                className="min-h-11"
                aria-pressed={scheduleLabel === null}
                onClick={() => { setPage(1); setScheduleLabel(null); }}
              >
                All <span className="font-mono tabular-ledger">{data.summary.onDutyTotal}</span>
              </Button>
              {data.summary.bySchedule.map((schedule) => (
                <Button
                  key={schedule.label}
                  type="button"
                  variant={scheduleLabel === schedule.label ? "default" : "outline"}
                  className="min-h-11 max-w-full whitespace-normal text-left"
                  aria-pressed={scheduleLabel === schedule.label}
                  onClick={() => { setPage(1); setScheduleLabel(schedule.label); }}
                >
                  {stripShiftTimeFromLabel(schedule.label)}
                  {scheduleRanges[schedule.label] && (
                    <span className="text-xs"> · {scheduleRanges[schedule.label]}</span>
                  )}
                  <span className="font-mono tabular-ledger">{schedule.count}</span>
                </Button>
              ))}
              <Button
                type="button"
                variant={idleOnly ? "secondary" : "outline"}
                className="min-h-11"
                aria-pressed={idleOnly}
                onClick={() => { setPage(1); setIdleOnly((current) => !current); }}
              >
                Idle only <span className="font-mono tabular-ledger">{data.summary.idleCount}</span>
              </Button>
            </div>

            <DataTableToolbar
              search={search}
              onSearchChange={(value) => { setSearch(value); setPage(1); }}
              searchPlaceholder="Search student, ID, or batch"
              searchLabel="Search live duty by student name, ID, or batch"
            />

            <ResponsiveTable
              caption={periodFilter === "TODAY" ? "Students active today" : "Prior-day unclosed student shifts"}
              columns={columns}
              rows={visibleItems}
              getRowKey={(item) => item.attendanceId}
              emptyState={
                <EmptyState
                  kind={scheduleLabel !== null || idleOnly || search.trim() ? "filtered" : "empty"}
                  title={scheduleLabel !== null || idleOnly || search.trim() ? "No matching students in this duty view" : periodFilter === "TODAY" ? "No students active today" : "No prior-day shifts remain unclosed"}
                  description={scheduleLabel !== null || idleOnly || search.trim() ? "Change or clear the search and duty filters." : periodFilter === "TODAY" ? "Students with active shifts today will appear here." : "Unclosed shifts from the prior day will appear here."}
                />
              }
            />
            <DataTablePagination
              page={currentPage}
              pageSize={pageSize}
              total={filteredItems.length}
              onPageChange={setPage}
              onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
            />
          </div>
        </div>
      )}

      {Object.keys(selectedStudents).length > 0 && (
        <div data-testid="live-duty-bulk-actions" className="sticky-action-bar fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 border-t border-border bg-card p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] shadow-sm lg:sticky lg:bottom-0 lg:mt-4 lg:rounded-lg lg:border lg:pb-3">
          <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
            <span className="font-medium">{Object.keys(selectedStudents).length} selected</span>
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11" onClick={openBulkAssign}>Assign task</Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setSelectedStudents({})}>Clear</Button>
            </div>
          </div>
        </div>
      )}

      <Dialog open={quickAssignOpen} onOpenChange={setQuickAssignOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign task</DialogTitle>
            <DialogDescription>
              {quickAssignStudent
                ? `Assigning to ${quickAssignStudent.fullName} (${quickAssignStudent.studentIdNo ?? "No student ID number"}).`
                : "Assign a task to this student."}
            </DialogDescription>
          </DialogHeader>
          <form className="grid gap-4" onSubmit={submitQuickAssign}>
            {taskTemplates.length > 0 && (
              <div className="grid gap-2">
                <p className="text-sm font-medium">Task templates</p>
                <div role="group" aria-label="Task templates" className="flex flex-wrap gap-2">
                  {taskTemplates.map((template, index) => (
                    <Button
                      key={`${template.title}-${index}`}
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => setTaskForm((current) => ({
                        ...current,
                        title: template.title,
                        category: taskCategories.includes(template.category) ? template.category : taskCategories[0] ?? "",
                        instructions: template.instructions,
                      }))}
                    >
                      {template.title}
                    </Button>
                  ))}
                </div>
              </div>
            )}
            <div className="grid gap-2">
              <Label htmlFor="live-duty-task-title">Title</Label>
              <Input
                id="live-duty-task-title"
                value={taskForm.title}
                onChange={(event) => setTaskForm((current) => ({ ...current, title: event.target.value }))}
                required
                maxLength={160}
                className="min-h-11"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="live-duty-task-category">Category</Label>
              <Select
                items={taskCategories.map((category) => ({ value: category, label: category }))}
                value={taskForm.category || null}
                onValueChange={(value) => setTaskForm((current) => ({ ...current, category: value ?? "" }))}
                disabled={taskOptionsLoading || taskCategories.length === 0}
              >
                <SelectTrigger id="live-duty-task-category" className="min-h-11 w-full">
                  <SelectValue placeholder={taskOptionsLoading ? "Loading categories…" : "Select category"} />
                </SelectTrigger>
                <SelectContent>
                  {taskCategories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="live-duty-task-instructions">Instructions</Label>
              <Textarea
                id="live-duty-task-instructions"
                value={taskForm.instructions}
                onChange={(event) => setTaskForm((current) => ({ ...current, instructions: event.target.value }))}
                required
                maxLength={10000}
                rows={4}
                className="min-h-11"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="live-duty-task-target-lab">Target Lab (optional)</Label>
              <Input
                id="live-duty-task-target-lab"
                value={taskForm.targetLab}
                onChange={(event) => setTaskForm((current) => ({ ...current, targetLab: event.target.value }))}
                maxLength={120}
                className="min-h-11"
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="live-duty-task-deadline">Deadline (Mandaue)</Label>
              <Input
                id="live-duty-task-deadline"
                type="datetime-local"
                value={taskForm.deadline}
                onChange={(event) => setTaskForm((current) => ({ ...current, deadline: event.target.value }))}
                required
                className="min-h-11"
              />
            </div>
            {taskOptionsError && <p role="alert" className="text-sm text-destructive">{taskOptionsError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setQuickAssignOpen(false)} disabled={taskSubmitting}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={taskSubmitting || taskOptionsLoading || taskCategories.length === 0}>
                {taskSubmitting ? "Assigning…" : "Assign task"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={bulkAssignOpen} onOpenChange={(open) => { if (!taskSubmitting) setBulkAssignOpen(open); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign task to selected students</DialogTitle>
            <DialogDescription>Assigning to {Object.keys(selectedStudents).length} students. Each student receives an independent assignment.</DialogDescription>
          </DialogHeader>
          {bulkResult && <div role={bulkResult.failures.length ? "alert" : "status"} className="grid gap-2 rounded-lg border border-border bg-muted p-3 text-sm">
            <p className="font-medium">Assigned to {bulkResult.assigned} of {bulkResult.total} students</p>
            {bulkResult.failures.map((failure) => <p key={failure.name}>{failure.name}: {failure.reason}</p>)}
          </div>}
          <form className="grid gap-4" onSubmit={submitBulkAssign}>
            {taskTemplates.length > 0 && <div className="grid gap-2"><p className="text-sm font-medium">Task templates</p><div role="group" aria-label="Task templates" className="flex flex-wrap gap-2">{taskTemplates.map((template, index) => <Button key={`${template.title}-${index}`} type="button" variant="outline" className="min-h-11" onClick={() => setTaskForm((current) => ({ ...current, title: template.title, category: taskCategories.includes(template.category) ? template.category : taskCategories[0] ?? "", instructions: template.instructions }))}>{template.title}</Button>)}</div></div>}
            <div className="grid gap-2"><Label htmlFor="live-duty-bulk-title">Title</Label><Input id="live-duty-bulk-title" value={taskForm.title} onChange={(event) => setTaskForm((current) => ({ ...current, title: event.target.value }))} required maxLength={160} className="min-h-11" /></div>
            <div className="grid gap-2"><Label htmlFor="live-duty-bulk-category">Category</Label><Select items={taskCategories.map((category) => ({ value: category, label: category }))} value={taskForm.category || null} onValueChange={(value) => setTaskForm((current) => ({ ...current, category: value ?? "" }))} disabled={taskOptionsLoading || taskCategories.length === 0}><SelectTrigger id="live-duty-bulk-category" className="min-h-11 w-full"><SelectValue placeholder={taskOptionsLoading ? "Loading categories…" : "Select category"} /></SelectTrigger><SelectContent>{taskCategories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}</SelectContent></Select></div>
            <div className="grid gap-2"><Label htmlFor="live-duty-bulk-instructions">Description</Label><Textarea id="live-duty-bulk-instructions" value={taskForm.instructions} onChange={(event) => setTaskForm((current) => ({ ...current, instructions: event.target.value }))} required maxLength={10000} rows={4} className="min-h-11" /></div>
            <div className="grid gap-2"><Label htmlFor="live-duty-bulk-target-lab">Lab room (optional)</Label><Input id="live-duty-bulk-target-lab" value={taskForm.targetLab} onChange={(event) => setTaskForm((current) => ({ ...current, targetLab: event.target.value }))} maxLength={120} className="min-h-11" /></div>
            <div className="grid gap-2"><Label htmlFor="live-duty-bulk-deadline">Due date (Mandaue)</Label><Input id="live-duty-bulk-deadline" type="datetime-local" value={taskForm.deadline} onChange={(event) => setTaskForm((current) => ({ ...current, deadline: event.target.value }))} required className="min-h-11" /></div>
            {taskOptionsError && <p role="alert" className="text-sm text-destructive">{taskOptionsError}</p>}
            <DialogFooter><Button type="button" variant="outline" className="min-h-11" onClick={() => setBulkAssignOpen(false)} disabled={taskSubmitting}>Cancel</Button><Button type="submit" className="min-h-11" disabled={taskSubmitting || taskOptionsLoading || taskCategories.length === 0}>{taskSubmitting ? "Assigning…" : "Assign task"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}
