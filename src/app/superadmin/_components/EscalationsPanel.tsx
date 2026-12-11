"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ExternalLink, Gavel } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import { EvidencePreview } from "@/components/shell/EvidencePreview";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Sheet } from "@/components/ui/sheet";
import type { EscalationRow } from "./types";
import { jsonFetch } from "@/lib/paginated-resource";
import { formatMinutesHm, logCreditedMinutes, logRecordedMinutes } from "@/lib/hours";
import { formatMandaueDateTime } from "@/lib/time";
import { normalizeTaskAttachments } from "@/lib/task-format";

type QueueTab = "OPEN" | "RESOLVED";
type AttendanceRecord = {
  id: string;
  status: string;
  shiftDate: string;
  timeIn: string;
  timeOut: string | null;
  recordedMinutes?: number;
  creditedMinutes?: number;
  recordedHours: number;
  creditedHours: number;
  isIrregular: boolean;
  irregularReason: string | null;
  photoInKey: string | null;
  photoOutKey: string | null;
  reviewerRemarks: string | null;
  student: { fullName: string; studentIdNo: string | null };
};
type TaskRemark = { body: string; visibility: string; author?: { fullName?: string | null } | null; createdAt: string };
type TaskSubmission = { summary: string; attachmentKeys: unknown[]; submittedAt: string };
type TaskAssignment = {
  id: string;
  status: string;
  student: { fullName: string; studentIdNo?: string | null };
  submissions: TaskSubmission[];
  remarks: TaskRemark[];
};
type TaskRecord = {
  id: string;
  title: string;
  category: string;
  instructions: string;
  deadline: string;
  assignments: TaskAssignment[];
};
type LinkedRecord =
  | { kind: "attendance"; record: AttendanceRecord }
  | { kind: "task"; task: TaskRecord; assignment: TaskAssignment };

const RESOLVED_STATUSES = ["APPROVED", "UPHELD", "DISMISSED"] as const;
const RULING_LABELS = { APPROVED: "Approve", DISMISSED: "Reject" } as const;
type RulingStatus = keyof typeof RULING_LABELS;

async function fetchEscalationPage(status: string, sourceType: string, page: number, pageSize: number) {
  const params = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) });
  if (sourceType) params.set("sourceType", sourceType);
  const { ok, body } = await jsonFetch<{ data: EscalationRow[]; total: number }>(`/api/superadmin/escalations?${params}`);
  if (!ok) throw new Error(body.error ?? "Escalation cases could not be loaded.");
  return { rows: body.data ?? [], total: body.total ?? 0 };
}

async function fetchAllResolved(sourceType: string): Promise<EscalationRow[]> {
  const results = await Promise.all(RESOLVED_STATUSES.map(async (status) => {
    const firstPage = await fetchEscalationPage(status, sourceType, 1, 50);
    const pages = Math.ceil(firstPage.total / 50);
    const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) =>
      fetchEscalationPage(status, sourceType, index + 2, 50),
    ));
    return [...firstPage.rows, ...rest.flatMap((page) => page.rows)];
  }));
  return results.flat().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

async function fetchAttendanceRecord(row: EscalationRow, signal: AbortSignal): Promise<LinkedRecord | null> {
  const params = new URLSearchParams({ page: "1", pageSize: "50" });
  const query = row.student.studentIdNo || row.student.fullName;
  if (query) params.set("search", query);
  const response = await fetch(`/api/attendance?${params}`, { cache: "no-store", signal });
  const body = (await response.json().catch(() => ({}))) as { items?: AttendanceRecord[]; total?: number; error?: string };
  if (!response.ok) throw new Error(body.error ?? "The linked attendance record could not be loaded.");
  let record = body.items?.find((item) => item.id === row.sourceId);
  const pages = Math.ceil((body.total ?? 0) / 50);
  for (let page = 2; !record && page <= pages; page += 1) {
    const nextParams = new URLSearchParams({ page: String(page), pageSize: "50", search: query });
    const nextResponse = await fetch(`/api/attendance?${nextParams}`, { cache: "no-store", signal });
    const nextBody = (await nextResponse.json().catch(() => ({}))) as { items?: AttendanceRecord[]; error?: string };
    if (!nextResponse.ok) throw new Error(nextBody.error ?? "The linked attendance record could not be loaded.");
    record = nextBody.items?.find((item) => item.id === row.sourceId);
  }
  return record ? { kind: "attendance", record } : null;
}

async function fetchTaskRecord(row: EscalationRow, signal: AbortSignal): Promise<LinkedRecord | null> {
  const firstParams = new URLSearchParams({ page: "1", pageSize: "50" });
  const firstResponse = await fetch(`/api/tasks?${firstParams}`, { cache: "no-store", signal });
  const firstBody = (await firstResponse.json().catch(() => ({}))) as {
    items?: { id: string; assignments?: { id: string }[] }[];
    total?: number;
    error?: string;
  };
  if (!firstResponse.ok) throw new Error(firstBody.error ?? "The linked task record could not be loaded.");
  const pages = Math.ceil((firstBody.total ?? 0) / 50);
  const remaining = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, async (_, index) => {
    const params = new URLSearchParams({ page: String(index + 2), pageSize: "50" });
    const response = await fetch(`/api/tasks?${params}`, { cache: "no-store", signal });
    const body = (await response.json().catch(() => ({}))) as { items?: { id: string; assignments?: { id: string }[] }[]; error?: string };
    if (!response.ok) throw new Error(body.error ?? "The linked task record could not be loaded.");
    return body.items ?? [];
  }));
  const taskStub = [firstBody.items ?? [], ...remaining].flat().find((task) => task.assignments?.some((assignment) => assignment.id === row.sourceId));
  if (!taskStub) return null;

  const response = await fetch(`/api/tasks/${encodeURIComponent(taskStub.id)}`, { cache: "no-store", signal });
  const body = (await response.json().catch(() => ({}))) as { task?: TaskRecord; error?: string };
  if (!response.ok || !body.task) throw new Error(body.error ?? "The linked task detail could not be loaded.");
  const assignment = body.task.assignments.find((item) => item.id === row.sourceId);
  return assignment ? { kind: "task", task: body.task, assignment } : null;
}

export function EscalationsPanel({ onMutate }: { onMutate?: () => void }) {
  const [tab, setTab] = React.useState<QueueTab>("OPEN");
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [rows, setRows] = React.useState<EscalationRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [linkedRecordState, setLinkedRecordState] = React.useState<{
    id: string;
    record: LinkedRecord | null;
    error: string | null;
  } | null>(null);
  const [rulingStatus, setRulingStatus] = React.useState<RulingStatus>("APPROVED");
  const [rulingNote, setRulingNote] = React.useState("");
  const [rulingNoteError, setRulingNoteError] = React.useState("");
  const [rulingError, setRulingError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = React.useState(false);

  const load = React.useCallback(async (targetTab: QueueTab, targetPage: number, targetPageSize: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      if (targetTab === "RESOLVED") {
        const resolved = await fetchAllResolved(sourceFilter);
        setRows(resolved);
        setTotal(resolved.length);
        setSelectedId((current) => current && resolved.some((row) => row.id === current) ? current : resolved[0]?.id ?? null);
        return resolved;
      }
      const result = await fetchEscalationPage("OPEN", sourceFilter, targetPage, targetPageSize);
      setRows(result.rows);
      setTotal(result.total);
      setSelectedId((current) => current && result.rows.some((row) => row.id === current) ? current : result.rows[0]?.id ?? null);
      return result.rows;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "Escalation cases could not be loaded.";
      setLoadError(message);
      return [];
    } finally {
      setLoading(false);
    }
  }, [sourceFilter]);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(tab, page, pageSize), 0);
    return () => window.clearTimeout(timer);
  }, [load, page, pageSize, tab]);

  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const selectedRecordState = selected && linkedRecordState?.id === selected.id ? linkedRecordState : null;
  const linkedRecord = selectedRecordState?.record ?? null;
  const recordLoading = Boolean(selected && !selectedRecordState);
  const recordError = selectedRecordState?.error ?? null;
  const sourceMissing = selected?.sourceType === "ATTENDANCE"
    && selectedRecordState !== null && !recordError && linkedRecord === null;

  React.useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const loadRecord = selected.sourceType === "ATTENDANCE"
      ? fetchAttendanceRecord(selected, controller.signal)
      : fetchTaskRecord(selected, controller.signal);
    void loadRecord
      .then((record) => {
        if (!controller.signal.aborted) setLinkedRecordState({ id: selected.id, record, error: null });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setLinkedRecordState({
          id: selected.id,
          record: null,
          error: cause instanceof Error ? cause.message : "The linked record could not be loaded.",
        });
      });
    return () => controller.abort();
  }, [selected]);

  const selectCase = (row: EscalationRow) => {
    if (row.id !== selectedId) {
      setRulingStatus("APPROVED");
      setRulingNote("");
      setRulingNoteError("");
      setRulingError(null);
    }
    setSelectedId(row.id);
    if (window.matchMedia("(max-width: 1023px)").matches) setMobileSheetOpen(true);
  };

  const recordRuling = async () => {
    if (!selected || selected.status !== "OPEN" || busy || recordLoading || recordError) return;
    const status = sourceMissing ? "DISMISSED" : rulingStatus;
    if (!rulingNote.trim()) {
      setRulingNoteError("A written ruling note is mandatory.");
      return;
    }
    setRulingNoteError("");
    setRulingError(null);
    setBusy(true);
    try {
      const { ok, body } = await jsonFetch<{ escalation: EscalationRow }>("/api/superadmin/escalations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ escalationId: selected.id, status, rulingNote: rulingNote.trim() }),
      });
      if (!ok) {
        if (selected.sourceType === "ATTENDANCE" && body.error === "Source record missing") {
          setLinkedRecordState({ id: selected.id, record: null, error: null });
        } else {
          setRulingError(body.error ?? "The ruling could not be recorded.");
        }
        return;
      }
      toast.success(`Case ruled ${status.toLowerCase()}.`);
      setRulingStatus("APPROVED");
      setRulingNote("");
      setTab("OPEN");
      setPage(1);
      const nextOpenCases = await load("OPEN", 1, pageSize);
      if (!sourceMissing) setSelectedId(nextOpenCases[0]?.id ?? null);
      setMobileSheetOpen(!sourceMissing && Boolean(nextOpenCases[0]));
      onMutate?.();
    } catch {
      setRulingError("The ruling could not be recorded.");
    } finally {
      setBusy(false);
    }
  };

  const visibleRows = tab === "RESOLVED"
    ? rows.slice((page - 1) * pageSize, page * pageSize)
    : rows;
  const displayedTotal = tab === "RESOLVED" ? total : total;
  const detail = selected && (
    <CaseDetail
      row={selected}
      linkedRecord={linkedRecord}
      recordLoading={recordLoading}
      recordError={recordError}
      sourceMissing={sourceMissing}
      rulingStatus={sourceMissing ? "DISMISSED" : rulingStatus}
      rulingNote={rulingNote}
      rulingNoteError={rulingNoteError}
      rulingError={rulingError}
      busy={busy}
      onRulingStatusChange={setRulingStatus}
      onRulingNoteChange={(value) => {
        setRulingNote(value);
        if (value.trim()) setRulingNoteError("");
      }}
      onRecordRuling={() => void recordRuling()}
    />
  );

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Gavel className="size-4 text-muted-foreground" aria-hidden="true" />
          Escalation cases
        </h2>
        <Select
          items={[
            { value: "ALL", label: "All sources" },
            { value: "ATTENDANCE", label: "Attendance" },
            { value: "TASK_REVIEW", label: "Task review" },
          ]}
          value={sourceFilter || "ALL"}
          onValueChange={(value) => {
            setPage(1);
            setSourceFilter(value === "ALL" ? "" : value ?? "");
          }}
        >
          <SelectTrigger className="min-h-11 w-full sm:w-48" aria-label="Filter cases by source">
            <SelectValue placeholder="All sources" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All sources</SelectItem>
            <SelectItem value="ATTENDANCE">Attendance</SelectItem>
            <SelectItem value="TASK_REVIEW">Task review</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <Tabs value={tab} onValueChange={(value) => {
        setTab(value as QueueTab);
        setPage(1);
        setMobileSheetOpen(false);
      }} className="min-w-0">
        <TabsList className="grid h-auto w-full grid-cols-2 sm:w-fit">
          <TabsTrigger value="OPEN" className="min-h-11">Open cases</TabsTrigger>
          <TabsTrigger value="RESOLVED" className="min-h-11">Resolved cases</TabsTrigger>
        </TabsList>
      </Tabs>

      {loadError ? (
        <EmptyState
          kind="error"
          title="Escalation queue unavailable"
          description={loadError}
          action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void load(tab, page, pageSize)}>Retry</Button>}
        />
      ) : loading && rows.length === 0 ? (
        <EmptyState kind="loading" title="Loading escalation cases" />
      ) : visibleRows.length === 0 ? (
        <EmptyState kind="empty" title={tab === "OPEN" ? "No open cases" : "No resolved cases"} description="Cases that match this source filter will appear here." />
      ) : (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(18rem,0.85fr)_minmax(0,1.35fr)]">
          <section aria-label={tab === "OPEN" ? "Open case queue" : "Resolved case queue"} className="grid min-w-0 gap-2">
            <h4 className="text-sm font-semibold">{tab === "OPEN" ? "Queue" : "Resolved"} <span className="font-normal text-muted-foreground">({displayedTotal})</span></h4>
            <ul className="grid min-w-0 gap-2 lg:max-h-[calc(100dvh-22rem)] lg:overflow-y-auto lg:pr-1">
              {visibleRows.map((row) => (
                <li key={row.id} className="min-w-0">
                  <button
                    type="button"
                    aria-pressed={selectedId === row.id}
                    onClick={() => selectCase(row)}
                    className="grid min-h-20 w-full min-w-0 gap-2 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary aria-pressed:bg-primary/5"
                  >
                    <span className="flex min-w-0 items-start justify-between gap-2">
                      <span className="min-w-0 break-words font-medium">{row.summary}</span>
                      <StatusBadge status={row.status} />
                    </span>
                    <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      <span className="min-w-0 break-words">{row.student.fullName} · {row.sourceType === "ATTENDANCE" ? "Attendance" : "Task review"}</span>
                      <span className="tabular-ledger">{formatMandaueDateTime(row.createdAt)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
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
          </section>
          <section aria-label="Selected escalation case" className="hidden min-w-0 lg:block">
            {detail ?? <EmptyState kind="empty" title="Select an open case" description="Choose a case from the queue to review its evidence and ruling controls." />}
          </section>
        </div>
      )}

      <Sheet open={mobileSheetOpen} onOpenChange={setMobileSheetOpen}>
        <SheetPrimitive.Portal>
          <SheetPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/10 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 lg:hidden" />
          <SheetPrimitive.Popup
            aria-label="Escalation case details"
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] min-w-0 flex-col overflow-y-auto rounded-t-xl border border-border bg-popover p-4 text-popover-foreground shadow-xl lg:hidden"
          >
            <div className="mb-4 flex min-h-11 items-center justify-between gap-2 border-b border-border pb-3">
              <p className="min-w-0 break-words text-sm font-semibold">Case details</p>
              <SheetPrimitive.Close render={<Button type="button" variant="outline" className="min-h-11 shrink-0" />}>Close</SheetPrimitive.Close>
            </div>
            {detail ?? <EmptyState kind="empty" title="Case unavailable" />}
          </SheetPrimitive.Popup>
        </SheetPrimitive.Portal>
      </Sheet>
    </div>
  );
}

function CaseDetail({
  row,
  linkedRecord,
  recordLoading,
  recordError,
  sourceMissing,
  rulingStatus,
  rulingNote,
  rulingNoteError,
  rulingError,
  busy,
  onRulingStatusChange,
  onRulingNoteChange,
  onRecordRuling,
}: {
  row: EscalationRow;
  linkedRecord: LinkedRecord | null;
  recordLoading: boolean;
  recordError: string | null;
  sourceMissing: boolean;
  rulingStatus: RulingStatus;
  rulingNote: string;
  rulingNoteError: string;
  rulingError: string | null;
  busy: boolean;
  onRulingStatusChange: (value: RulingStatus) => void;
  onRulingNoteChange: (value: string) => void;
  onRecordRuling: () => void;
}) {
  const detailId = React.useId();
  const taskRecord = linkedRecord?.kind === "task" ? linkedRecord : null;
  const attendanceRecord = linkedRecord?.kind === "attendance" ? linkedRecord.record : null;
  const attachments = taskRecord
    ? normalizeTaskAttachments(taskRecord.assignment.submissions[0]?.attachmentKeys)
    : [];
  const technicalStaffNotes = taskRecord?.assignment.remarks.filter((remark) => remark.visibility === "INTERNAL_STAFF_ONLY") ?? [];

  return (
    <div className="grid min-w-0 gap-4">
      <header className="grid min-w-0 gap-2 border-b border-border pb-4">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h4 className="min-w-0 break-words text-base font-semibold">{row.summary}</h4>
          <StatusBadge status={row.status} />
        </div>
        <p className="break-words text-sm text-muted-foreground">{row.student.fullName} · {row.student.studentIdNo ?? "No student ID"}</p>
        <p className="text-xs text-muted-foreground">Raised by {row.raisedBy?.fullName ?? "Unknown"}{row.raisedBy?.role ? ` · ${row.raisedBy.role}` : ""} · {formatMandaueDateTime(row.createdAt)}</p>
      </header>

      <section className="grid min-w-0 gap-2" aria-labelledby={`escalation-policy-heading-${detailId}`}>
        <h5 id={`escalation-policy-heading-${detailId}`} className="text-sm font-semibold">Technical Staff notes</h5>
        <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted p-3 text-sm">{row.policyDetails || "No Technical Staff note was recorded."}</p>
        {taskRecord && technicalStaffNotes.length > 0 && (
          <ul className="grid min-w-0 gap-2">
            {technicalStaffNotes.map((note, index) => (
              <li key={`${note.createdAt}-${index}`} className="min-w-0 rounded-lg border border-border p-3">
                <p className="whitespace-pre-wrap break-words text-sm">{note.body}</p>
                <p className="mt-2 text-xs text-muted-foreground">{note.author?.fullName ?? "Staff"} · {formatMandaueDateTime(note.createdAt)}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grid min-w-0 gap-3" aria-labelledby={`escalation-record-heading-${detailId}`}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h5 id={`escalation-record-heading-${detailId}`} className="text-sm font-semibold">Linked record</h5>
          {row.sourceType === "ATTENDANCE" ? (
            <Link href="/admin/attendance" className={buttonVariants({ variant: "outline", size: "sm", className: "min-h-11" })}>
              <ExternalLink className="size-4" aria-hidden="true" />Open attendance
            </Link>
          ) : taskRecord ? (
            <Link href={`/admin/tasks/${encodeURIComponent(taskRecord.task.id)}`} className={buttonVariants({ variant: "outline", size: "sm", className: "min-h-11" })}>
              <ExternalLink className="size-4" aria-hidden="true" />Open task
            </Link>
          ) : null}
        </div>
        {recordLoading ? <EmptyState kind="loading" title="Loading linked record" className="min-h-24 p-3" /> : recordError ? (
          <p role="alert" className="break-words text-sm text-destructive">{recordError}</p>
        ) : attendanceRecord ? (
          <div className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
            <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Shift date</dt><dd className="break-words">{formatMandaueDateTime(attendanceRecord.shiftDate)}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Status</dt><dd><StatusBadge status={attendanceRecord.status} /></dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Recorded time</dt><dd className="tabular-nums">{formatMinutesHm(logRecordedMinutes(attendanceRecord))}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Accredited time</dt><dd className="tabular-nums">{formatMinutesHm(logCreditedMinutes(attendanceRecord))}</dd></div>
            </dl>
            {attendanceRecord.irregularReason && <p className="whitespace-pre-wrap break-words text-sm">Irregularity: {attendanceRecord.irregularReason}</p>}
            {attendanceRecord.reviewerRemarks && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">Review note: {attendanceRecord.reviewerRemarks}</p>}
            <div className="grid min-w-0 gap-3 sm:grid-cols-2">
              <div className="grid min-w-0 gap-2"><p className="text-xs font-medium">Time-in evidence</p><EvidencePreview fileKey={attendanceRecord.photoInKey} alt={`Time-in evidence for ${row.student.fullName}`} /></div>
              <div className="grid min-w-0 gap-2"><p className="text-xs font-medium">Time-out evidence</p><EvidencePreview fileKey={attendanceRecord.photoOutKey} alt={`Time-out evidence for ${row.student.fullName}`} /></div>
            </div>
          </div>
        ) : taskRecord ? (
          <div className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
            <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Task</dt><dd className="break-words font-medium">{taskRecord.task.title}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Category</dt><dd className="break-words">{taskRecord.task.category}</dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Assignment status</dt><dd><StatusBadge status={taskRecord.assignment.status} /></dd></div>
              <div className="min-w-0"><dt className="text-xs text-muted-foreground">Deadline</dt><dd className="break-words">{formatMandaueDateTime(taskRecord.task.deadline)}</dd></div>
            </dl>
            <p className="whitespace-pre-wrap break-words text-sm">{taskRecord.assignment.submissions[0]?.summary ?? "No submission summary recorded."}</p>
            {attachments.length > 0 ? (
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                {attachments.map((attachment) => <EvidencePreview key={attachment.key} fileKey={attachment.key} alt={attachment.name} />)}
              </div>
            ) : <EvidencePreview alt="Task submission evidence" emptyLabel="No submission evidence was attached." />}
          </div>
        ) : sourceMissing ? (
          <p role="status" className="rounded-xl border border-border p-3 text-sm text-muted-foreground">Source record missing</p>
        ) : (
          <div className="rounded-xl border border-border p-3 text-sm text-muted-foreground">Record ID <span className="break-all font-mono text-xs">{row.sourceId}</span> could not be found.</div>
        )}
      </section>

      {row.status === "OPEN" ? (
        <form className="grid min-w-0 gap-3 border-t border-border pt-4" aria-labelledby={`ruling-heading-${detailId}`} noValidate onSubmit={(event) => {
          event.preventDefault();
          if (!rulingNote.trim()) event.currentTarget.querySelector("textarea")?.focus();
          onRecordRuling();
        }}>
          <h5 id={`ruling-heading-${detailId}`} className="text-sm font-semibold">Ruling</h5>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`ruling-status-${detailId}`}>Outcome</Label>
            <Select value={rulingStatus} onValueChange={(value) => {
              if (value) onRulingStatusChange(value);
            }} disabled={busy}>
              <SelectTrigger id={`ruling-status-${detailId}`} className="min-h-11 w-full"><SelectValue>{RULING_LABELS[rulingStatus]}</SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="APPROVED" disabled={sourceMissing || recordLoading || Boolean(recordError)}>Approve</SelectItem>
                <SelectItem value="DISMISSED">Reject</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`ruling-note-${detailId}`}>Ruling note <span aria-hidden="true">*</span></Label>
            <Textarea id={`ruling-note-${detailId}`} name="rulingNote" value={rulingNote} required disabled={busy} onChange={(event) => onRulingNoteChange(event.target.value)} rows={4} maxLength={2000} className="min-h-28 resize-y" aria-invalid={Boolean(rulingNoteError)} aria-describedby={rulingNoteError ? `ruling-note-error-${detailId}` : undefined} placeholder="Explain the decision and any action taken." />
            {rulingNoteError && <p id={`ruling-note-error-${detailId}`} role="alert" className="text-sm text-destructive">{rulingNoteError}</p>}
          </div>
          {rulingError && <p role="alert" className="break-words text-sm text-destructive">{rulingError}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type={sourceMissing ? "button" : "submit"} className="min-h-11 w-full sm:w-fit" disabled={busy || sourceMissing || recordLoading || Boolean(recordError)}>
              <Gavel className="size-4" aria-hidden="true" />
              {busy && !sourceMissing ? "Recording…" : "Record & Next Open Case"}
            </Button>
            {sourceMissing && (
              <Button type="submit" className="min-h-11 w-full sm:w-fit" disabled={busy}>
                {busy ? "Recording…" : "Record Rejection"}
              </Button>
            )}
          </div>
        </form>
      ) : (
        <section className="grid min-w-0 gap-2 border-t border-border pt-4">
          <h5 className="text-sm font-semibold">Recorded ruling</h5>
          <StatusBadge status={row.status} />
          <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 text-sm">{row.rulingNote || "No ruling note recorded."}</p>
          {row.ruledAt && <p className="text-xs text-muted-foreground">Recorded {formatMandaueDateTime(row.ruledAt)}{row.ruledBy?.fullName ? ` by ${row.ruledBy.fullName}` : ""}</p>}
        </section>
      )}
    </div>
  );
}
