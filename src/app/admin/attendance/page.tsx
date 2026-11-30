"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { EvidencePreview } from "@/components/shell/EvidencePreview";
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
import { formatMandaueDate, formatMandaueDateTime } from "@/lib/time";

type User = { id: string; fullName: string; email: string; role: "ADMIN" | "SUPERADMIN" };
type Item = { 
  id: string; 
  status: string; 
  isIrregular: boolean; 
  recordedHours: number; 
  student: { id: string; fullName: string; studentIdNo: string | null };
  photoInKey: string;
  photoOutKey?: string | undefined;
  shiftDate: string;
  timeIn: string;
  timeOut?: string | null;
};

function AdminAttendanceContent() {
  const searchParams = useSearchParams();
  const [user, setUser] = React.useState<User | null>(null);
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
  const [reviewItemId, setReviewItemId] = React.useState<string | null>(null);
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

  const load = React.useCallback(async () => {
    setIsLoading(true);
    try {
      const params = new URLSearchParams({
        page: page.toString(),
        pageSize: pageSize.toString(),
        ...(search && { search }),
        ...(statusFilter && { status: statusFilter }),
      });
      const [me, records] = await Promise.all([
        fetch("/api/auth/me"),
        fetch(`/api/attendance?${params.toString()}`)
      ]);
      if (me.ok) setUser((await me.json()).user);
      if (records.ok) {
        const data = await records.json();
        setItems(data.items);
        setTotal(data.total ?? data.items.length);
        setCleanPendingCount(typeof data.cleanPendingCount === "number"
          ? data.cleanPendingCount
          : data.items.filter((item: Item) => item.status === "PENDING" && !item.isIrregular && Boolean(item.timeOut)).length);
      }
    } catch {
      toast.error("Failed to load attendance queue");
    } finally {
      setIsLoading(false);
    }
  }, [page, pageSize, search, statusFilter]);

  React.useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/me", { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => { if (data) setUser(data.user); })
      .catch((error) => { if (error.name !== "AbortError") toast.error("Failed to load account"); });
    return () => controller.abort();
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsLoading(true);
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), ...(search && { search }), ...(statusFilter && { status: statusFilter }) });
        const response = await fetch(`/api/attendance?${params}`, { signal: controller.signal });
        if (!response.ok) throw new Error("Request failed");
        const data = await response.json();
        if (!controller.signal.aborted) {
          setItems(data.items);
          setTotal(data.total ?? data.items.length);
          setCleanPendingCount(typeof data.cleanPendingCount === "number"
            ? data.cleanPendingCount
            : data.items.filter((item: Item) => item.status === "PENDING" && !item.isIrregular && Boolean(item.timeOut)).length);
        }
      } catch {
        if (!controller.signal.aborted) toast.error("Failed to load attendance");
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [page, pageSize, search, statusFilter]);

  const review = async (id: string, status: "APPROVED" | "REJECTED", advanceToNext = false) => {
    const remark = remarks[id] ?? "";
    if (!remark.trim()) {
      setRemarkErrors((old) => ({ ...old, [id]: "Review remarks are mandatory." }));
      setReviewItemId(id);
      return;
    }
    setRemarkErrors((old) => ({ ...old, [id]: "" }));
    try {
      const response = await fetch(`/api/attendance/${id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, remarks: remark }),
      });
      if (response.ok) {
        toast.success(`Attendance ${status.toLowerCase()}`);
        const currentIndex = items.findIndex((item) => item.id === id);
        const nextPending = advanceToNext
          ? [...items.slice(currentIndex + 1), ...items.slice(0, Math.max(0, currentIndex))]
              .find((item) => item.id !== id && item.status === "PENDING")
          : undefined;
        setReviewItemId(nextPending?.id ?? null);
        await load();
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to review");
      }
    } catch {
      toast.error("Network error");
    }
  };

  const requestApproval = (id: string, advanceToNext = false) => {
    if (!(remarks[id] ?? "").trim()) {
      setRemarkErrors((old) => ({ ...old, [id]: "Review remarks are mandatory." }));
      return;
    }
    setApproveTargetId(id);
    setApproveTargetNext(advanceToNext);
  };

  const requestBulkApproval = () => {
    const selected = items.filter((item) => selectedIds.includes(item.id) && item.status === "PENDING");
    if (selected.length === 0) {
      toast.error("Select pending attendance records first.");
      return;
    }
    const missingRemark = selected.find((item) => !(remarks[item.id] ?? "").trim());
    if (missingRemark) {
      setRemarkErrors((old) => ({ ...old, [missingRemark.id]: "Review remarks are mandatory." }));
      toast.error("Add review remarks to each selected record before approving.");
      return;
    }
    setBulkApproveIds(selected.map((item) => item.id));
  };

  const approveSelected = async () => {
    if (bulkApproveIds.length === 0) return;
    setBulkApproveBusy(true);
    let approved = 0;
    let failure: string | null = null;
    for (const id of bulkApproveIds) {
      try {
        const response = await fetch(`/api/attendance/${id}/review`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "APPROVED", remarks: remarks[id] }),
        });
        if (!response.ok) {
          const body = await response.json();
          failure = body.error || "A selected record could not be approved.";
          break;
        }
        approved += 1;
      } catch {
        failure = "Network error while approving selected records.";
        break;
      }
    }
    if (approved > 0) {
      toast.success(`${approved} attendance record${approved === 1 ? "" : "s"} approved.`);
      setSelectedIds((current) => current.filter((id) => !bulkApproveIds.includes(id)));
      await load();
    }
    if (failure) toast.error(failure);
    setBulkApproveBusy(false);
    setBulkApproveIds([]);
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
      await load();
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
    { key: "hours", header: "Recorded hours", render: (item) => <span className="tabular-ledger">{item.recordedHours.toFixed(2)} h</span> },
    { key: "status", header: "Status", render: (item) => <StatusBadge status={item.isIrregular ? "IRREGULAR" : item.status} /> },
    {
      key: "remarks",
      header: "Review remarks (required)",
      mobileLabel: "Review remarks (required)",
      render: (item) => item.status === "PENDING" ? (
        <div className="min-w-0 space-y-1.5 md:min-w-48">
          <Textarea
            rows={2}
            value={remarks[item.id] ?? ""}
            onChange={(event) => {
              setRemarks((current) => ({ ...current, [item.id]: event.target.value }));
              setRemarkErrors((current) => ({ ...current, [item.id]: "" }));
            }}
            aria-label={`Review remarks for ${item.student.fullName}`}
            aria-invalid={Boolean(remarkErrors[item.id])}
            aria-describedby={remarkErrors[item.id] ? `queue-remark-error-${item.id}` : undefined}
            className="min-h-11 min-w-0 resize-y"
          />
          {remarkErrors[item.id] && <InlineError message={remarkErrors[item.id]} id={`queue-remark-error-${item.id}`} />}
        </div>
      ) : <span className="text-sm text-muted-foreground">No review needed</span>,
    },
    {
      key: "actions",
      header: "Actions",
      mobileLabel: "Actions",
      render: (item) => (
        <div className="flex min-w-40 flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={() => setReviewItemId(item.id)}>
            <ImageIcon aria-hidden="true" className="size-4" />
            Evidence
          </Button>
          {item.status === "PENDING" && (
            <>
              <Button type="button" className="min-h-11 sm:min-h-9" onClick={() => requestApproval(item.id)}>Approve</Button>
              <Button type="button" variant="destructive" className="min-h-11 sm:min-h-9" onClick={() => void review(item.id, "REJECTED")}>Reject</Button>
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-11 sm:size-9" aria-label={`More actions for ${item.student.fullName}`} />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => {
                const toLocalInput = (iso: string) => {
                  const date = new Date(iso);
                  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                };
                setCorrectDialogOpen(item.id);
                setCorrectReasonError("");
                setCorrectTimeIn(toLocalInput(item.timeIn));
                setCorrectTimeOut(item.timeOut ? toLocalInput(item.timeOut) : "");
              }}>
                <Edit className="size-4" />Correct time
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => {
                setEscalateDialogOpen(item.id);
                setEscalateErrors({ summary: "", policy: "" });
              }}>
                <AlertTriangle className="size-4" />Escalate
              </DropdownMenuItem>
              <DropdownMenuItem render={<a href={`/api/attendance/accreditation-pdf?studentId=${item.student.id}`} className="inline-flex w-full items-center gap-1.5" />}>
                <Download className="size-4" />Accreditation PDF
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {item.status === "PENDING" && (
            <label className="inline-flex min-h-11 items-center gap-2 px-1 text-xs font-medium sm:min-h-9">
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

  const handleCorrect = async (id: string) => {
    if (!correctReason.trim()) {
      setCorrectReasonError("Correction reason is required.");
      return;
    }
    setCorrectReasonError("");
    try {
      const response = await fetch(`/api/attendance/${id}/correct`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timeIn: new Date(correctTimeIn).toISOString(),
          timeOut: correctTimeOut ? new Date(correctTimeOut).toISOString() : null,
          correctionReason: correctReason,
        }),
      });
      if (response.ok) {
        toast.success("Attendance time corrected");
        setCorrectDialogOpen(null);
        setCorrectTimeIn("");
        setCorrectTimeOut("");
        setCorrectReason("");
        await load();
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
        toast.success("Escalated to SuperAdmin");
        setEscalateDialogOpen(null);
        setEscalateSummary("");
        setEscalatePolicy("");
        await load();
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

  return (
    <AppShell user={user} title="Attendance Review Queue" subtitle="Review, correct, and escalate duty evidence.">
      <SectionCard
        title="Attendance queue"
        description="Review every pending punch with a required coordinator note. Approved hours are credited to the student's Pre-OJT total."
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
                <SelectTrigger size="sm" className="min-h-11 w-36 sm:min-h-9" aria-label="Filter by attendance status">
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
                  className="min-h-11 sm:min-h-9"
                  onClick={() => setCleanApprovalConfirmOpen(true)}
                  disabled={cleanPendingCount === 0 || cleanApprovalBusy}
                >
                  {cleanApprovalBusy ? "Approving…" : `Approve All Clean${cleanPendingCount > 0 ? ` (${cleanPendingCount})` : ""}`}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 sm:min-h-9"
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
                  className="min-h-11 sm:min-h-9"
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
              description={search || statusFilter ? "Change or clear your filters to see more records." : "Student duty records will appear here after the first Time-In."}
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

          {/* Review evidence: photos + remarks */}
          <Dialog open={reviewItemId !== null} onOpenChange={(open) => !open && setReviewItemId(null)}>
            <DialogContent className="sm:max-w-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Attendance evidence</DialogTitle>
                <DialogDescription>
                  {reviewItem?.student.fullName} ·{" "}
                  {reviewItem ? formatMandaueDate(reviewItem.shiftDate) : ""}
                </DialogDescription>
              </DialogHeader>
              {reviewItem && (
                <div className="grid gap-4">
                  <div className="grid gap-3 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-3">
                    <div>
                      <p className="text-xs text-muted-foreground">Recorded Time In</p>
                      <p className="font-mono text-xs font-medium tabular-ledger">
                        {formatMandaueDateTime(reviewItem.timeIn)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Recorded Time Out</p>
                      <p className="font-mono text-xs font-medium tabular-ledger">
                        {reviewItem.timeOut ? formatMandaueDateTime(reviewItem.timeOut) : "Open shift"}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">Recorded Duration</p>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold tabular-ledger">
                          {reviewItem.recordedHours.toFixed(2)} hrs
                        </span>
                        <StatusBadge status={reviewItem.isIrregular ? "IRREGULAR" : reviewItem.status} />
                      </div>
                    </div>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor={`remarks-${reviewItem.id}`}>Review remarks <span aria-hidden="true">*</span></Label>
                    <Textarea
                      id={`remarks-${reviewItem.id}`}
                      rows={3}
                      required
                      placeholder="Add a note for this review"
                      value={remarks[reviewItem.id] ?? ""}
                      onChange={(e) => {
                        setRemarks((old) => ({ ...old, [reviewItem.id]: e.target.value }));
                        setRemarkErrors((old) => ({ ...old, [reviewItem.id]: "" }));
                      }}
                      aria-invalid={Boolean(remarkErrors[reviewItem.id])}
                      aria-describedby={
                        remarkErrors[reviewItem.id] ? `remarks-${reviewItem.id}-error` : undefined
                      }
                    />
                    {remarkErrors[reviewItem.id] && (
                      <InlineError
                        message={remarkErrors[reviewItem.id]}
                        id={`remarks-${reviewItem.id}-error`}
                      />
                    )}
                  </div>
                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <p className="text-sm font-medium">Time-In Photo</p>
                      <EvidencePreview
                        fileKey={reviewItem.photoInKey}
                        alt={`Time-In evidence for ${reviewItem.student.fullName}`}
                        emptyLabel="No Time-In photo recorded."
                      />
                    </div>
                    <div className="space-y-2">
                      <p className="text-sm font-medium">Time-Out Photo</p>
                      <EvidencePreview
                        fileKey={reviewItem.photoOutKey}
                        alt={`Time-Out evidence for ${reviewItem.student.fullName}`}
                        emptyLabel="No Time-Out photo recorded yet."
                      />
                    </div>
                  </div>
                  <DialogFooter>
                    {reviewItem.status === "PENDING" && <>
                      <Button type="button" className="min-h-11" onClick={() => requestApproval(reviewItem.id)}>Approve</Button>
                      <Button type="button" variant="outline" className="min-h-11" onClick={() => requestApproval(reviewItem.id, true)}>Approve &amp; Next</Button>
                      <Button type="button" variant="destructive" className="min-h-11" onClick={() => void review(reviewItem.id, "REJECTED")}>Reject</Button>
                      <Button type="button" variant="outline" className="min-h-11" onClick={() => void review(reviewItem.id, "REJECTED", true)}>Reject &amp; Next</Button>
                    </>}
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => setReviewItemId(null)}>
                      Close
                    </Button>
                  </DialogFooter>
                </div>
              )}
            </DialogContent>
          </Dialog>

          <Dialog open={correctDialogOpen !== null} onOpenChange={(open) => !open && setCorrectDialogOpen(null)}>
            <DialogContent className="sm:max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Correct Attendance Time</DialogTitle>
                <DialogDescription>Provide corrected time-in/out and mandatory reason</DialogDescription>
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
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setCorrectDialogOpen(null)}>Cancel</Button>
                <Button type="button" className="min-h-11" onClick={() => correctDialogOpen && handleCorrect(correctDialogOpen)}>Save Correction</Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          <Dialog open={escalateDialogOpen !== null} onOpenChange={(open) => !open && setEscalateDialogOpen(null)}>
            <DialogContent className="sm:max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto">
              <DialogHeader>
                <DialogTitle>Escalate to SuperAdmin</DialogTitle>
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
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setEscalateDialogOpen(null)}>Cancel</Button>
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
        description="Recorded hours from this shift will be credited toward the student's 100-hour Pre-OJT total."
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
        description={`${cleanPendingCount} clean pending record${cleanPendingCount === 1 ? "" : "s"} will be credited using their recorded hours.`}
        confirmLabel="Approve clean records"
        cancelLabel="Review first"
        busy={cleanApprovalBusy}
        onConfirm={approveAllClean}
      />
      <ConfirmDialog
        open={bulkApproveIds.length > 0}
        onOpenChange={(open) => { if (!open && !bulkApproveBusy) setBulkApproveIds([]); }}
        title={`Approve ${bulkApproveIds.length} attendance record${bulkApproveIds.length === 1 ? "" : "s"}?`}
        description="Each selected record will be credited using its recorded hours and the remarks shown in the queue."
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
