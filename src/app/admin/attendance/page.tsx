"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { AttendanceReviewModal } from "@/components/attendance/AttendanceReviewModal";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { toast } from "sonner";
import { Image as ImageIcon, Edit, AlertTriangle, Download, MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { InlineError } from "@/components/shell/InlineError";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { formatMinutesHm, logRecordedMinutes } from "@/lib/hours";
import { formatMandaueDate, formatMandaueDateTime, preserveUnchangedManilaTimestamp, toManilaDateTimeInput } from "@/lib/time";
import { useWorkspaceSession } from "@/lib/workspace-session";

type Item = { 
  id: string; 
  status: string; 
  isIrregular: boolean; 
  recordedMinutes?: number;
  recordedHours: number; 
  student: {
    id: string;
    fullName: string;
    studentIdNo: string | null;
    creditedMinutes?: number;
    requiredMinutes?: number;
    accreditationEligible?: boolean;
  };
  photoInKey: string;
  photoOutKey?: string | undefined;
  shiftDate: string;
  timeIn: string;
  timeOut?: string | null;
};

function AdminAttendanceContent() {
  const searchParams = useSearchParams();
  const { user } = useWorkspaceSession();
  const [items, setItems] = React.useState<Item[]>([]);
  const [total, setTotal] = React.useState(0);
  const [cleanPendingCount, setCleanPendingCount] = React.useState(0);
  const [remarks, setRemarks] = React.useState<Record<string, string>>({});
  const [remarkErrors, setRemarkErrors] = React.useState<Record<string, string>>({});
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState<string>(() => {
    const status = searchParams.get("status") ?? "";
    return ["PENDING", "APPROVED", "REJECTED", "ESCALATED"].includes(status) ? status : "PENDING";
  });
  const [isLoading, setIsLoading] = React.useState(true);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [reviewItemId, setReviewItemId] = React.useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = React.useState(false);
  const pendingAutoOpenRef = React.useRef(false);
  const [approveTargetId, setApproveTargetId] = React.useState<string | null>(null);
  const [approveTargetNext, setApproveTargetNext] = React.useState(false);
  const [approveBusy, setApproveBusy] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [bulkApproveIds, setBulkApproveIds] = React.useState<string[]>([]);
  const [bulkApproveBusy, setBulkApproveBusy] = React.useState(false);
  const [cleanApprovalBusy, setCleanApprovalBusy] = React.useState(false);
  const [cleanApprovalConfirmOpen, setCleanApprovalConfirmOpen] = React.useState(false);
  const [cleanApprovalError, setCleanApprovalError] = React.useState<string | null>(null);
  const [cleanApprovalStatus, setCleanApprovalStatus] = React.useState<string | null>(null);
  const [correctDialogOpen, setCorrectDialogOpen] = React.useState<string | null>(null);
  const [correctTimeIn, setCorrectTimeIn] = React.useState("");
  const [correctTimeOut, setCorrectTimeOut] = React.useState("");
  const [correctReason, setCorrectReason] = React.useState("");
  const [correctReasonError, setCorrectReasonError] = React.useState("");
  const [escalateDialogOpen, setEscalateDialogOpen] = React.useState<string | null>(null);
  const [escalateSummary, setEscalateSummary] = React.useState("");
  const [escalatePolicy, setEscalatePolicy] = React.useState("");
  const [escalateErrors, setEscalateErrors] = React.useState({ summary: "", policy: "" });

  const prevSearchRef = React.useRef(search);

  // Session resolved once via WorkspaceSessionProvider

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      setIsLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          ...(search && { search }),
          ...(statusFilter && { status: statusFilter }),
        });
        const response = await fetch(`/api/attendance?${params}`, { signal });
        if (!response.ok) throw new Error("Request failed");
        const data = (await response.json()) as { items: Item[]; total?: number; cleanPendingCount?: number };
        if (signal.aborted) return;
        setItems(data.items);
        const nextTotal = data.total ?? data.items.length;
        setTotal(nextTotal);
        setCleanPendingCount(typeof data.cleanPendingCount === "number"
          ? data.cleanPendingCount
          : data.items.filter((item) => item.status === "PENDING" && !item.isIrregular && Boolean(item.timeOut)).length);
        if (pendingAutoOpenRef.current) {
          const nextPending = data.items.find((item) => item.status === "PENDING");
          if (nextPending) {
            pendingAutoOpenRef.current = false;
            setReviewItemId(nextPending.id);
          } else if (page * pageSize < nextTotal) {
            setPage((current) => current + 1);
          } else {
            pendingAutoOpenRef.current = false;
            setReviewItemId(null);
          }
        }
      } catch {
        if (!signal.aborted) toast.error("Failed to load attendance");
      } finally {
        if (!signal.aborted) setIsLoading(false);
      }
    };
    const searchChanged = prevSearchRef.current !== search;
    prevSearchRef.current = search;
    if (!searchChanged) {
      void load();
      return () => controller.abort();
    }
    const timer = window.setTimeout(() => { void load(); }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [page, pageSize, search, statusFilter, reloadKey]);

  const reload = () => {
    setIsLoading(true);
    setReloadKey((key) => key + 1);
  };

  const review = async (id: string, status: "APPROVED" | "REJECTED", advanceToNext = false) => {
    const remark = (remarks[id] ?? "").trim();
    if (status === "REJECTED" && !remark) {
      setRemarkErrors((old) => ({ ...old, [id]: "Rejection remarks are required." }));
      setReviewItemId(id);
      return;
    }
    setRemarkErrors((old) => ({ ...old, [id]: "" }));
    setReviewBusy(true);
    try {
      const response = await fetch(`/api/attendance/${id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, remarks: remark }),
      });
      if (response.ok) {
        toast.success(`Attendance ${status.toLowerCase()}`);
        if (advanceToNext) {
          const currentIndex = items.findIndex((item) => item.id === id);
          const nextAfter = items.slice(currentIndex + 1).find((item) => item.id !== id && item.status === "PENDING");
          if (nextAfter) {
            setReviewItemId(nextAfter.id);
          } else if (statusFilter === "PENDING" && total > page * pageSize) {
            pendingAutoOpenRef.current = true;
          } else if (page * pageSize < total) {
            pendingAutoOpenRef.current = true;
            setPage((current) => current + 1);
          } else {
            const earlier = items.slice(0, Math.max(0, currentIndex)).find((item) => item.id !== id && item.status === "PENDING");
            if (earlier) {
              setReviewItemId(earlier.id);
            } else if (page > 1 && statusFilter === "PENDING" && total > 1) {
              pendingAutoOpenRef.current = true;
              setPage(1);
            } else {
              setReviewItemId(null);
            }
          }
        } else {
          setReviewItemId(null);
        }
        reload();
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to review");
      }
    } catch {
      toast.error("Network error");
    } finally {
      setReviewBusy(false);
    }
  };

  const requestApproval = (id: string, advanceToNext = false) => {
    setRemarkErrors((old) => ({ ...old, [id]: "" }));
    setApproveTargetId(id);
    setApproveTargetNext(advanceToNext);
  };

  const requestBulkApproval = () => {
    const selected = items.filter((item) => selectedIds.includes(item.id) && item.status === "PENDING");
    if (selected.length === 0) {
      toast.error("Select pending attendance records first.");
      return;
    }
    setBulkApproveIds(selected.map((item) => item.id));
  };

  const approveSelected = async () => {
    if (bulkApproveIds.length === 0) return;
    setBulkApproveBusy(true);
    try {
      const selectedRemarks: Record<string, string> = {};
      for (const id of bulkApproveIds) {
        const value = remarks[id]?.trim();
        if (value) selectedRemarks[id] = value;
      }
      const response = await fetch("/api/admin/attendance/approve-selected", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: bulkApproveIds, remarks: selectedRemarks }),
      });
      const body = (await response.json().catch(() => ({}))) as { approvedCount?: number; error?: string };
      if (!response.ok) {
        toast.error(body.error || "Selected attendance records could not be approved.");
        return;
      }
      const approvedCount = typeof body.approvedCount === "number" ? body.approvedCount : bulkApproveIds.length;
      toast.success(`${approvedCount} attendance record${approvedCount === 1 ? "" : "s"} approved.`);
      setSelectedIds((current) => current.filter((id) => !bulkApproveIds.includes(id)));
      reload();
    } catch {
      toast.error("Network error while approving selected records.");
    } finally {
      setBulkApproveBusy(false);
      setBulkApproveIds([]);
    }
  };

  const approveAllClean = async () => {
    setCleanApprovalBusy(true);
    setCleanApprovalError(null);
    setCleanApprovalStatus(null);
    try {
      const response = await fetch("/api/admin/attendance/approve-clean", { method: "POST" });
      const body = await response.json();
      if (!response.ok) {
        setCleanApprovalError(body.error || "Clean attendance records could not be approved.");
        return;
      }
      const approvedCount = typeof body.approvedCount === "number" ? body.approvedCount : 0;
      setCleanApprovalStatus(`${approvedCount} clean attendance record${approvedCount === 1 ? "" : "s"} approved.`);
      setCleanPendingCount(0);
      setCleanApprovalConfirmOpen(false);
      reload();
    } catch {
      setCleanApprovalError("Network error while approving clean attendance records.");
    } finally {
      setCleanApprovalBusy(false);
    }
  };

  const pendingOnPage = items.filter((item) => item.status === "PENDING");
  const selectedPendingCount = pendingOnPage.filter((item) => selectedIds.includes(item.id)).length;
  const attendanceColumns: ResponsiveTableColumn<Item>[] = [
    {
      key: "student",
      header: "Student",
      mobileLabel: "Student",
      rowHeader: true,
      render: (item) => (
        <div className="grid justify-items-start gap-0.5">
          <span>{item.student.fullName}</span>
          <span className="font-mono text-xs font-normal text-muted-foreground">{item.student.studentIdNo ?? "—"}</span>
        </div>
      ),
    },
    {
      key: "shift-date",
      header: "Shift date",
      render: (item) => formatMandaueDate(item.shiftDate),
    },
    { key: "hours", header: "Recorded time", render: (item) => <span className="tabular-ledger">{formatMinutesHm(logRecordedMinutes(item))}</span> },
    { key: "status", header: "Status", render: (item) => <StatusBadge status={item.isIrregular ? "IRREGULAR" : item.status} /> },
    {
      key: "actions",
      header: "Actions",
      mobileLabel: "Actions",
      render: (item) => (
        <div className="flex min-w-40 flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="min-h-11 lg:min-h-9" onClick={() => setReviewItemId(item.id)}>
            <ImageIcon aria-hidden="true" className="size-4" />
            Evidence
          </Button>
          {item.status === "PENDING" && (
            <>
              <Button
                type="button"
                className="min-h-11 lg:min-h-9"
                disabled={!item.timeOut}
                title={!item.timeOut ? "Open Duty Shift cannot be approved without Time-Out" : undefined}
                onClick={() => requestApproval(item.id)}
              >
                Approve
              </Button>
              <Button type="button" variant="destructive" className="min-h-11 lg:min-h-9" onClick={() => void review(item.id, "REJECTED")}>Reject</Button>
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-11 lg:size-9" aria-label={`More actions for ${item.student.fullName}`} />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => {
                setCorrectDialogOpen(item.id);
                setCorrectReason("");
                setCorrectReasonError("");
                setCorrectTimeIn(toManilaDateTimeInput(item.timeIn));
                setCorrectTimeOut(toManilaDateTimeInput(item.timeOut));
              }}>
                <Edit className="size-4" />Correct time
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => {
                setEscalateDialogOpen(item.id);
                setEscalateSummary("");
                setEscalatePolicy("");
                setEscalateErrors({ summary: "", policy: "" });
              }}>
                <AlertTriangle className="size-4" />Escalate
              </DropdownMenuItem>
              {(() => {
                const isAccreditationEligible =
                  typeof item.student.accreditationEligible === "boolean"
                    ? item.student.accreditationEligible
                    : typeof item.student.creditedMinutes === "number" &&
                      typeof item.student.requiredMinutes === "number" &&
                      item.student.requiredMinutes > 0 &&
                      item.student.creditedMinutes >= item.student.requiredMinutes;
                return isAccreditationEligible ? (
                  <DropdownMenuItem render={<a href={`/api/attendance/accreditation-pdf?studentId=${item.student.id}`} className="inline-flex w-full items-center gap-1.5" />}>
                    <Download className="size-4" />Accreditation PDF
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem disabled title="Available after completing required accredited hours">
                    <Download className="size-4" />Accreditation PDF (incomplete)
                  </DropdownMenuItem>
                );
              })()}
            </DropdownMenuContent>
          </DropdownMenu>
          {item.status === "PENDING" && (
            <label className="inline-flex min-h-11 items-center gap-2 px-1 text-xs font-medium lg:min-h-9">
              <Checkbox
                checked={selectedIds.includes(item.id)}
                onCheckedChange={(checked) => setSelectedIds((current) => checked ? [...new Set([...current, item.id])] : current.filter((id) => id !== item.id))}
                aria-label={`Select ${item.student.fullName} for bulk approval`}
              />
              Select
            </label>
          )}
        </div>
      ),
    },
  ];

  // Cancel/Escape clears the draft so it cannot leak to another student;
  // failed saves keep the dialog open and never reach these helpers.
  const closeCorrectDialog = () => {
    setCorrectDialogOpen(null);
    setCorrectTimeIn("");
    setCorrectTimeOut("");
    setCorrectReason("");
    setCorrectReasonError("");
  };

  const closeEscalateDialog = () => {
    setEscalateDialogOpen(null);
    setEscalateSummary("");
    setEscalatePolicy("");
    setEscalateErrors({ summary: "", policy: "" });
  };

  const handleCorrect = async (id: string) => {
    if (!correctReason.trim()) {
      setCorrectReasonError("Correction reason is required.");
      return;
    }
    const target = items.find((item) => item.id === id);
    const parsedTimeIn = preserveUnchangedManilaTimestamp(correctTimeIn, target?.timeIn);
    const parsedTimeOut = correctTimeOut
      ? preserveUnchangedManilaTimestamp(correctTimeOut, target?.timeOut)
      : null;
    if (!parsedTimeIn || (correctTimeOut && !parsedTimeOut)) {
      toast.error("Enter valid Asia/Manila date and time values.");
      return;
    }
    setCorrectReasonError("");
    try {
      const response = await fetch(`/api/attendance/${id}/correct`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timeIn: parsedTimeIn,
          timeOut: parsedTimeOut,
          correctionReason: correctReason,
        }),
      });
      if (response.ok) {
        toast.success("Attendance time corrected");
        closeCorrectDialog();
        reload();
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to correct");
      }
    } catch {
      toast.error("Network error");
    }
  };

  const handleEscalate = async (id: string) => {
    const summaryError = escalateSummary.trim() ? "" : "Summary is required.";
    const policyError = escalatePolicy.trim() ? "" : "Policy details are required.";
    setEscalateErrors({ summary: summaryError, policy: policyError });
    if (summaryError || policyError) return;
    try {
      const response = await fetch(`/api/attendance/${id}/escalate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ summary: escalateSummary, policyDetails: escalatePolicy }),
      });
      if (response.ok) {
        toast.success("Escalated to the Technical Head");
        closeEscalateDialog();
        reload();
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to escalate");
      }
    } catch {
      toast.error("Network error");
    }
  };

  if (!user) return <main className="p-8"><EmptyState kind="loading" title="Loading attendance queue" /></main>;
  const reviewItem = items.find((item) => item.id === reviewItemId) ?? null;
  const pendingItems = items.filter((item) => item.status === "PENDING");
  const pendingCount = pendingItems.length;
  const pendingIndex = Math.max(1, pendingItems.findIndex((item) => item.id === reviewItemId) + 1);
  const skipToNextPending = () => {
    if (!reviewItemId) return;
    const currentIndex = items.findIndex((item) => item.id === reviewItemId);
    const nextAfter = items.slice(currentIndex + 1).find((item) => item.id !== reviewItemId && item.status === "PENDING");
    if (nextAfter) {
      setReviewItemId(nextAfter.id);
      return;
    }
    if (page * pageSize < total) {
      pendingAutoOpenRef.current = true;
      setPage((current) => current + 1);
      return;
    }
    const earlier = items.slice(0, Math.max(0, currentIndex)).find((item) => item.id !== reviewItemId && item.status === "PENDING");
    if (earlier) {
      setReviewItemId(earlier.id);
      return;
    }
    if (page > 1) {
      pendingAutoOpenRef.current = true;
      setPage(1);
    }
  };

  return (
    <AppShell user={user} title="Attendance Review Queue" subtitle="Review, correct, and escalate duty evidence">
      <SectionCard
        title="Attendance queue"
        description="Review pending duty shifts and add a reason when rejecting an entry. Approved hours count toward the student's Pre-OJT total."
      >
        <div className="space-y-4">
          <DataTableToolbar
            search={search}
            onSearchChange={(value) => { setPage(1); setSelectedIds([]); setSearch(value); }}
            searchPlaceholder="Search by student name or ID"
            searchLabel="Search attendance by student name or ID"
            hasActiveFilters={Boolean(search || statusFilter)}
            onClearFilters={() => {
              setPage(1);
              setSelectedIds([]);
              setSearch("");
              setStatusFilter("");
            }}
            filters={
              <Select
                items={[
                  { value: "ALL", label: "All statuses" },
                  { value: "PENDING", label: "Pending Review" },
                  { value: "APPROVED", label: "Approved" },
                  { value: "REJECTED", label: "Rejected" },
                  { value: "ESCALATED", label: "Escalated" },
                ]}
                value={statusFilter || "ALL"}
                onValueChange={(value) => { setPage(1); setSelectedIds([]); setStatusFilter(value === "ALL" ? "" : (value ?? "")); }}
              >
                <SelectTrigger size="sm" className="min-h-11 w-36 lg:min-h-9" aria-label="Filter by attendance status">
                  <SelectValue placeholder="All statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All statuses</SelectItem>
                  <SelectItem value="PENDING">Pending Review</SelectItem>
                  <SelectItem value="APPROVED">Approved</SelectItem>
                  <SelectItem value="REJECTED">Rejected</SelectItem>
                  <SelectItem value="ESCALATED">Escalated</SelectItem>
                </SelectContent>
              </Select>
            }
            actions={
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 lg:min-h-9"
                  onClick={() => setCleanApprovalConfirmOpen(true)}
                  disabled={cleanPendingCount === 0 || cleanApprovalBusy}
                >
                  {cleanApprovalBusy ? "Approving…" : `Approve All Clean${cleanPendingCount > 0 ? ` (${cleanPendingCount})` : ""}`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 lg:min-h-9"
                  onClick={() => setSelectedIds((current) =>
                    selectedPendingCount === pendingOnPage.length
                      ? current.filter((id) => !pendingOnPage.some((item) => item.id === id))
                      : [...new Set([...current.filter((id) => !items.some((item) => item.id === id)), ...pendingOnPage.map((item) => item.id)])]
                  )}
                  disabled={pendingOnPage.length === 0}
                >
                  {selectedPendingCount === pendingOnPage.length && pendingOnPage.length > 0 ? "Clear page selection" : "Select pending on page"}
                </Button>
                <Button
                  type="button"
                  className="min-h-11 lg:min-h-9"
                  onClick={requestBulkApproval}
                  disabled={selectedPendingCount === 0}
                >
                  Approve selected ({selectedPendingCount})
                </Button>
              </div>
            }
          />

          {cleanApprovalError && <p role="alert" className="text-sm text-destructive">{cleanApprovalError}</p>}
          {cleanApprovalStatus && <p role="status" className="text-sm text-success">{cleanApprovalStatus}</p>}

          {isLoading ? (
            <EmptyState kind="loading" title="Loading attendance records" />
          ) : items.length === 0 ? (
            <EmptyState
              kind={search || statusFilter ? "filtered" : "empty"}
              title={search || statusFilter ? "No attendance records match" : "No attendance records yet"}
              description={search || statusFilter ? "Change or clear your filters to see more records" : "Student duty records will appear here after the first Time-In"}
            />
          ) : (
            <>
              <ResponsiveTable
                caption="Attendance review queue"
                columns={attendanceColumns}
                rows={items}
                getRowKey={(item) => item.id}
                emptyState={<EmptyState kind="filtered" title="No attendance records match" />}
              />
              <div className="min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
                <DataTablePagination
                  page={page}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={(nextPage) => { setSelectedIds([]); setPage(nextPage); }}
                  onPageSizeChange={(size) => { setSelectedIds([]); setPage(1); setPageSize(size); }}
                />
              </div>
            </>
          )}

          <AttendanceReviewModal
            open={reviewItemId !== null}
            item={reviewItem}
            pendingIndex={pendingIndex}
            pendingCount={pendingCount}
            hasMorePages={page * pageSize < total || page > 1}
            busy={reviewBusy}
            remarks={remarks}
            remarkError={reviewItem ? remarkErrors[reviewItem.id] : undefined}
            onRemarksChange={(id, value) => {
              setRemarks((old) => ({ ...old, [id]: value }));
              setRemarkErrors((old) => ({ ...old, [id]: "" }));
            }}
            onOpenChange={(open) => {
              if (!open) {
                pendingAutoOpenRef.current = false;
                setReviewItemId(null);
              }
            }}
            onSkip={skipToNextPending}
            onApprove={(id, autoAdvance) => void review(id, "APPROVED", autoAdvance)}
            onReject={(id, autoAdvance) => void review(id, "REJECTED", autoAdvance)}
          />

          <Dialog open={correctDialogOpen !== null} onOpenChange={(open) => !open && closeCorrectDialog()}>
            <DialogContent className="sm:max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Correct Attendance Time</DialogTitle>
                <DialogDescription>Provide corrected time-in/out in Asia/Manila (+08:00) and mandatory reason</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                {(() => {
                  const target = items.find((i) => i.id === correctDialogOpen);
                  if (!target) return null;
                  return (
                    <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                      <p className="font-medium text-foreground">{target.student.fullName}</p>
                      <p className="mt-1 font-mono text-muted-foreground tabular-ledger">
                        Original In: {formatMandaueDateTime(target.timeIn)}
                        {target.timeOut ? ` · Out: ${formatMandaueDateTime(target.timeOut)}` : ""}
                      </p>
                    </div>
                  );
                })()}
                <div className="space-y-2">
                  <Label htmlFor="correctTimeIn">Corrected Time-In</Label>
                  <Input
                    id="correctTimeIn"
                    type="datetime-local"
                    value={correctTimeIn}
                    onChange={(e) => setCorrectTimeIn(e.target.value)}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="correctTimeOut">Time-Out</Label>
                  <Input
                    id="correctTimeOut"
                    type="datetime-local"
                    value={correctTimeOut}
                    onChange={(e) => setCorrectTimeOut(e.target.value)}
                    className="h-11"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="correctReason">Correction Reason *</Label>
                  <Textarea
                    id="correctReason"
                    value={correctReason}
                    onChange={(e) => {
                      setCorrectReason(e.target.value);
                      setCorrectReasonError("");
                    }}
                    placeholder="Explain why the time needs correction"
                    rows={3}
                    aria-invalid={Boolean(correctReasonError)}
                    aria-describedby={correctReasonError ? "correctReason-error" : undefined}
                  />
                  {correctReasonError && (
                    <InlineError message={correctReasonError} id="correctReason-error" />
                  )}
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" className="min-h-11" onClick={closeCorrectDialog}>Cancel</Button>
                <Button type="button" className="min-h-11" onClick={() => correctDialogOpen && handleCorrect(correctDialogOpen)}>Save Correction</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={escalateDialogOpen !== null} onOpenChange={(open) => !open && closeEscalateDialog()}>
            <DialogContent className="sm:max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Escalate to the Technical Head</DialogTitle>
                <DialogDescription>Provide summary and policy details for escalation</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="escalateSummary">Summary *</Label>
                  <Textarea
                    id="escalateSummary"
                    value={escalateSummary}
                    onChange={(e) => {
                      setEscalateSummary(e.target.value);
                      setEscalateErrors((old) => ({ ...old, summary: "" }));
                    }}
                    placeholder="Brief summary of the issue"
                    rows={3}
                    aria-invalid={Boolean(escalateErrors.summary)}
                    aria-describedby={escalateErrors.summary ? "escalateSummary-error" : undefined}
                  />
                  {escalateErrors.summary && (
                    <InlineError message={escalateErrors.summary} id="escalateSummary-error" />
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="escalatePolicy">Policy Details *</Label>
                  <Textarea
                    id="escalatePolicy"
                    value={escalatePolicy}
                    onChange={(e) => {
                      setEscalatePolicy(e.target.value);
                      setEscalateErrors((old) => ({ ...old, policy: "" }));
                    }}
                    placeholder="Relevant policy details and justification"
                    rows={4}
                    aria-invalid={Boolean(escalateErrors.policy)}
                    aria-describedby={escalateErrors.policy ? "escalatePolicy-error" : undefined}
                  />
                  {escalateErrors.policy && (
                    <InlineError message={escalateErrors.policy} id="escalatePolicy-error" />
                  )}
                </div>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" className="min-h-11" onClick={closeEscalateDialog}>Cancel</Button>
                <Button type="button" variant="destructive" className="min-h-11" onClick={() => escalateDialogOpen && handleEscalate(escalateDialogOpen)}>Escalate</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </SectionCard>

      <ConfirmDialog
        open={approveTargetId !== null}
        onOpenChange={(open) => {
          if (!open) {
            setApproveTargetId(null);
            setApproveTargetNext(false);
          }
        }}
        title={approveTargetNext ? "Approve attendance and open the next record?" : "Approve attendance log?"}
        description="Recorded hours from this shift will be credited toward the student's 100-hour Pre-OJT total"
        confirmLabel={approveTargetNext ? "Approve & Next" : "Approve & credit hours"}
        cancelLabel="Cancel"
        busy={approveBusy}
        onConfirm={async () => {
          if (!approveTargetId) return;
          setApproveBusy(true);
          try {
            await review(approveTargetId, "APPROVED", approveTargetNext);
          } finally {
            setApproveBusy(false);
            setApproveTargetId(null);
            setApproveTargetNext(false);
          }
        }}
      />
      <ConfirmDialog
        open={cleanApprovalConfirmOpen}
        onOpenChange={(open) => { if (!cleanApprovalBusy) setCleanApprovalConfirmOpen(open); }}
        title={`Approve ${cleanPendingCount} clean pending attendance records?`}
        description={`${cleanPendingCount} clean pending record${cleanPendingCount === 1 ? "" : "s"} will be credited using their recorded hours`}
        confirmLabel="Approve clean records"
        cancelLabel="Review first"
        busy={cleanApprovalBusy}
        onConfirm={approveAllClean}
      />
      <ConfirmDialog
        open={bulkApproveIds.length > 0}
        onOpenChange={(open) => { if (!open && !bulkApproveBusy) setBulkApproveIds([]); }}
        title={`Approve ${bulkApproveIds.length} attendance record${bulkApproveIds.length === 1 ? "" : "s"}?`}
        description="Each selected record will be credited using its recorded hours and the remarks shown in the queue"
        confirmLabel="Approve selected records"
        cancelLabel="Review records"
        busy={bulkApproveBusy}
        onConfirm={approveSelected}
      />
    </AppShell>
  );
}

export default function AdminAttendancePage() {
  return (
    <React.Suspense fallback={<main className="p-6 text-sm text-muted-foreground">Loading attendance queue…</main>}>
      <AdminAttendanceContent />
    </React.Suspense>
  );
}
