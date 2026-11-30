"use client";

import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, FileDown, FileText } from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { useDraftForm } from "@/hooks/useDraftForm";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const REPORT_TYPES = [
  { value: "attendance", label: "Attendance logs" },
  { value: "duty-hours", label: "Duty hours" },
  { value: "task-progress", label: "Task progress" },
  { value: "lab-equipment", label: "Lab equipment condition" },
] as const;

type ReportRow = {
  batch: string;
  section: string;
  metric: string;
  value: string;
  label: string;
};

type AdminBatch = { id: string; name: string; section: string };

function buildQuery(
  filters: { type: string; batchId: string; section: string; dateFrom: string; dateTo: string },
  extra: Record<string, string>,
): string {
  const params = new URLSearchParams();
  if (filters.type) params.set("type", filters.type);
  // The lab-equipment dataset is room-based; batch/section/date filters do not apply to it.
  if (filters.type !== "lab-equipment") {
    if (filters.batchId) params.set("batchId", filters.batchId);
    if (filters.section.trim()) params.set("section", filters.section.trim());
    if (filters.dateFrom) params.set("dateFrom", filters.dateFrom);
    if (filters.dateTo) params.set("dateTo", filters.dateTo);
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value) params.set(key, value);
  }
  return params.toString();
}

type DatePreset = "today" | "week" | "month";

function manilaDateKey(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function getDatePreset(preset: DatePreset, now = new Date()) {
  const today = manilaDateKey(now);
  if (preset === "today") return { dateFrom: today, dateTo: today };
  const [year, month, day] = today.split("-").map(Number);
  const currentDay = Date.UTC(year, month - 1, day);
  const dateFrom = preset === "week"
    ? new Date(currentDay - ((new Date(currentDay).getUTCDay() + 6) % 7) * 86_400_000)
    : new Date(Date.UTC(year, month - 1, 1));
  return { dateFrom: manilaDateKey(dateFrom), dateTo: today };
}

export default function AdminReportsPage() {
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [batches, setBatches] = React.useState<AdminBatch[]>([]);
  const [batchesLoaded, setBatchesLoaded] = React.useState(false);
  const [rows, setRows] = React.useState<ReportRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);

  const filters = useDraftForm<{ type: string; batchId: string; section: string; dateFrom: string; dateTo: string }>(
    "techtracker-report-filters",
    { type: "attendance", batchId: "", section: "", dateFrom: "", dateTo: "" },
  );
  const [appliedFilters, setAppliedFilters] = React.useState(filters.values);
  const [isGenerating, setIsGenerating] = React.useState(false);

  const isStale =
    filters.values.type !== appliedFilters.type ||
    filters.values.batchId !== appliedFilters.batchId ||
    filters.values.section !== appliedFilters.section ||
    filters.values.dateFrom !== appliedFilters.dateFrom ||
    filters.values.dateTo !== appliedFilters.dateTo;

  React.useEffect(() => {
    void (async () => {
      try {
        const meRes = await fetch("/api/auth/me");
        if (!meRes.ok) {
          setError("Your session expired. Please sign in again.");
          return;
        }
        const meBody = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role } };
        setUser(meBody.user);
        try {
          const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
          if (notifRes.ok) {
            const notifBody = (await notifRes.json()) as { unread: number };
            setUnread(notifBody.unread);
          }
        } catch {
          // Notification badge is best-effort in the local prototype.
        }
        const batchRes = await fetch("/api/admin/batches?page=1&pageSize=50");
        if (batchRes.ok) {
          const batchBody = (await batchRes.json()) as { data: AdminBatch[] };
          setBatches(batchBody.data);
        }
        setBatchesLoaded(true);
      } catch {
        setBatchesLoaded(true);
        setError("TechTracker could not reach the server. Check your connection and retry.");
      }
    })();
  }, []);

  const loadReport = React.useCallback(
    async (
      currentFilters: { type: string; batchId: string; section: string; dateFrom: string; dateTo: string },
      targetPage: number,
      targetSize: number,
    ) => {
      setError(null);
      setIsGenerating(true);
      try {
        const query = buildQuery(currentFilters, {
          page: String(targetPage),
          pageSize: String(targetSize),
        });
        const res = await fetch(`/api/admin/reports?${query}`);
        if (!res.ok) {
          toast.error("The report could not be generated.");
          return;
        }
        const body = (await res.json()) as {
          data: ReportRow[];
          page: number;
          pageSize: number;
          total: number;
        };
        setAppliedFilters({ ...currentFilters });
        setRows(body.data);
        setPage(body.page);
        setPageSize(body.pageSize);
        setTotal(body.total);
      } finally {
        setIsGenerating(false);
      }
    },
    [],
  );

  const appliedRef = React.useRef(appliedFilters);
  React.useEffect(() => {
    appliedRef.current = appliedFilters;
  }, [appliedFilters]);

  const hydratedDraftRef = React.useRef(false);
  React.useEffect(() => {
    if (filters.restoredDraft && !hydratedDraftRef.current) {
      hydratedDraftRef.current = true;
      void loadReport(filters.values, 1, pageSize);
    }
  }, [filters.restoredDraft, filters.values, loadReport, pageSize]);

  React.useEffect(() => {
    // Pagination changes refetch with the latest committed report snapshot.
    void loadReport(appliedRef.current, page, pageSize);
  }, [loadReport, page, pageSize]);

  const runReport = () => {
    setPage(1);
    void loadReport(filters.values, 1, pageSize);
  };

  const exportUrl = (format: "csv" | "pdf") =>
    `/api/admin/reports?${buildQuery(filters.values, { format })}`;

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading reports…</p>
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Operational Reporting">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Coordinator area</AlertTitle>
          <AlertDescription>Operational reporting is limited to Admin accounts.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const showBatchFilters = filters.values.type !== "lab-equipment";
  const reportColumns: ResponsiveTableColumn<ReportRow>[] = appliedFilters.type === "lab-equipment"
    ? [
        { key: "room", header: "Laboratory room", rowHeader: true, render: (row) => row.label.split(" - ")[0] || "—" },
        { key: "unit", header: "Unit code", render: (row) => <span className="font-mono text-xs tabular-ledger">{row.label.split(" - ")[1] || "—"}</span> },
        { key: "condition", header: "Condition", render: (row) => <StatusBadge status={row.value} /> },
      ]
    : appliedFilters.type === "task-progress"
      ? [
          { key: "batch", header: "Batch", render: (row) => row.batch || "—" },
          { key: "section", header: "Section", render: (row) => row.section || "—" },
          { key: "status", header: "Status", render: (row) => <StatusBadge status={row.value} /> },
          {
            key: "student-task",
            header: "Student & task",
            rowHeader: true,
            render: (row) => {
              const [studentName, ...taskParts] = row.label.split(" - ");
              const taskTitle = taskParts.join(" - ");
              return <div className="grid gap-0.5"><span className="font-medium">{studentName || "—"}</span>{taskTitle && <span className="text-xs text-muted-foreground">{taskTitle}</span>}</div>;
            },
          },
        ]
      : [
          { key: "batch", header: "Batch", render: (row) => row.batch || "—" },
          { key: "section", header: "Section", render: (row) => row.section || "—" },
          { key: "hours", header: "Recorded hours", render: (row) => <span className="tabular-ledger">{row.value} hrs</span> },
          {
            key: "status-student",
            header: "Status & student",
            rowHeader: true,
            render: (row) => {
              const [maybeStatus, ...rest] = row.label.split(" - ");
              const student = rest.join(" - ");
              if (["PENDING", "APPROVED", "REJECTED", "ESCALATED"].includes(maybeStatus)) {
                return <div className="flex flex-wrap items-center gap-2"><StatusBadge status={maybeStatus} /><span>{student || "—"}</span></div>;
              }
              return row.label || "—";
            },
          },
        ];

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Operational Reporting & Export"
      subtitle="Attendance, duty hours, task progress, and lab equipment condition"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Filters */}
        <SectionCard title="Report filters" description="Choose a dataset and scope before generating an export." contentClassName="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Quick dataset presets">
            {REPORT_TYPES.map((type) => (
              <Button
                key={type.value}
                type="button"
                variant={filters.values.type === type.value ? "secondary" : "outline"}
                aria-pressed={filters.values.type === type.value}
                className="min-h-11"
                onClick={() => {
                  filters.setValues({ type: type.value });
                  setPage(1);
                }}
              >
                {type.label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 xl:grid-cols-5 [&>div]:min-w-0 [&_input]:min-w-0 [&_input]:max-w-full [&_select]:min-w-0 [&_select]:max-w-full">
            <div className="grid gap-1.5">
              <label htmlFor="report-type" className="text-xs text-muted-foreground">Report type</label>
              <Select
                items={REPORT_TYPES}
                value={filters.values.type}
                onValueChange={(value) => {
                  if (!value) return;
                  filters.setValues({ type: value });
                  setPage(1);
                }}
              >
                <SelectTrigger id="report-type" aria-label="Report type" className="min-h-11 w-full min-w-0 overflow-hidden">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPORT_TYPES.map((type) => (
                    <SelectItem key={type.value} value={type.value}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {showBatchFilters && (
              <>
                <div className="grid gap-1.5">
                  <label htmlFor="report-batch" className="text-xs text-muted-foreground">Batch</label>
                  <Select
                    items={[
                      { value: "ALL", label: "All batches" },
                      ...batches.map((batch) => ({ value: batch.id, label: batch.name })),
                    ]}
                    value={filters.values.batchId || "ALL"}
                    onValueChange={(value) => {
                      filters.setValues({ batchId: value === "ALL" ? "" : (value ?? "") });
                      setPage(1);
                    }}
                  >
                    <SelectTrigger id="report-batch" aria-label="Batch" className="min-h-11 w-full min-w-0 overflow-hidden">
                      <SelectValue placeholder="All batches" className="min-w-0 truncate">
                        {(value: string | null) => value === "ALL"
                          ? "All batches"
                          : batches.find((batch) => batch.id === value)?.name ?? (batchesLoaded ? "Unavailable batch" : "Loading batches…")}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ALL">All batches</SelectItem>
                      {batches.map((batch) => (
                        <SelectItem key={batch.id} value={batch.id}>
                          {batch.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor="report-section" className="text-xs text-muted-foreground">Section</label>
                  <Input
                    id="report-section"
                    value={filters.values.section}
                    onChange={(e) => filters.setValues({ section: e.target.value })}
                    className="min-h-11"
                  />
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor="report-from" className="text-xs text-muted-foreground">
                    Date from
                  </label>
                  <Input
                    id="report-from"
                    type="date"
                    value={filters.values.dateFrom}
                    onChange={(e) => filters.setValues({ dateFrom: e.target.value })}
                    className="min-h-11"
                  />
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor="report-to" className="text-xs text-muted-foreground">
                    Date to
                  </label>
                  <Input
                    id="report-to"
                    type="date"
                    value={filters.values.dateTo}
                    onChange={(e) => filters.setValues({ dateTo: e.target.value })}
                    className="min-h-11"
                  />
                </div>
              </>
            )}
          </div>
          {showBatchFilters && (
            <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="Choose report date range">
              <span className="text-xs text-muted-foreground">Date range</span>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => { setPage(1); filters.setValues(getDatePreset("today")); }}>
                Today
              </Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => { setPage(1); filters.setValues(getDatePreset("week")); }}>
                This Week
              </Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => { setPage(1); filters.setValues(getDatePreset("month")); }}>
                This Month
              </Button>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-2 [&_button]:max-w-full [&_button]:whitespace-normal">
            <Button type="button" className="min-h-11" onClick={runReport} disabled={isGenerating}>
              {isGenerating ? "Generating…" : "Generate report"}
            </Button>
            {isStale ? (
              <>
                <Button type="button" variant="outline" className="min-h-11" disabled>
                  <FileDown className="size-4" />
                  Export CSV
                </Button>
                <Button type="button" variant="outline" className="min-h-11" disabled>
                  <FileText className="size-4" />
                  Export PDF
                </Button>
              </>
            ) : (
              <>
                <a className={`${buttonVariants({ variant: "outline" })} min-h-11`} href={exportUrl("csv")} download>
                  <FileDown className="size-4" />
                  Export CSV
                </a>
                <a className={`${buttonVariants({ variant: "outline" })} min-h-11`} href={exportUrl("pdf")} download>
                  <FileText className="size-4" />
                  Export PDF
                </a>
              </>
            )}
          </div>
          {isStale ? (
            <p role="status" className="mt-2 text-xs font-medium text-warning">
              Filters changed — click Generate report to refresh results and unlock exports for the new snapshot.
            </p>
          ) : filters.isDirty ? (
            <p className="mt-2 text-xs text-muted-foreground">Filter selections preserved locally on this device.</p>
          ) : null}
        </SectionCard>

        {/* Report table */}
        <SectionCard title="Report results" description={`Snapshot: ${REPORT_TYPES.find((t) => t.value === appliedFilters.type)?.label ?? appliedFilters.type}`} contentClassName="space-y-4">
          {isStale ? (
            <EmptyState kind="filtered" title="Report filters updated" description={<>Previous rows stay hidden to avoid mixing report types. Click <strong>Generate report</strong> to load the new snapshot.</>} />
          ) : rows.length === 0 ? (
            <EmptyState kind="filtered" title="No report rows match" description="Adjust the filters or generate the report again." />
          ) : (
            <div className="min-w-0 space-y-3">
              <ResponsiveTable caption="Operational report results" columns={reportColumns} rows={rows} getRowKey={(row, index) => `${row.label}-${index}`} />
              <div className="mt-3 min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
                <DataTablePagination
                  page={page}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => {
                    setPage(1);
                    setPageSize(size);
                  }}
                />
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                CSV and PDF exports capture the current filters (up to 10,000 rows server-side). Every report
                generation is recorded in the audit trail.
              </p>
            </div>
          )}
        </SectionCard>
      </div>
    </AppShell>
  );
}
