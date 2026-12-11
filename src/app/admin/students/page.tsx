"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  BadgeCheck,
  CircleAlert,
  CheckCircle2,
  Copy,
  MoreHorizontal,
  Pencil,
  UploadCloud,
  UserCheck,
} from "lucide-react";
import type { Role } from "@/lib/types";
import { preOjtRecordHref } from "@/lib/pre-ojt-records";

import { AppShell } from "@/components/shell/AppShell";
import { ResetPasswordDialog } from "@/components/shell/ResetPasswordDialog";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { EmptyState } from "@/components/shell/EmptyState";
import { InlineError } from "@/components/shell/InlineError";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { useDraftForm } from "@/hooks/useDraftForm";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

type Student = {
  id: string;
  fullName: string;
  email: string;
  studentIdNo: string | null;
  program: string | null;
  section: string | null;
  status: string;
  batch: { id: string; name: string; section: string } | null;
  createdAt: string;
};

type AdminBatch = { id: string; name: string; section: string };

type ParsedRow = {
  email?: string;
  studentIdNo?: string;
  fullName?: string;
  program?: string;
  section?: string;
};

type ImportResult = {
  summary: { created: number; skipped: number; overwritten: number; flagged: number; errors: number };
  errors: { row: ParsedRow; error: string }[];
};

const RESOLUTION_OPTIONS = [
  {
    value: "skip",
    title: "Skip duplicates",
    description: "Existing accounts stay untouched; only new students are imported.",
  },
  {
    value: "overwrite",
    title: "Overwrite duplicates",
    description: "Name, program, and section of matching accounts are replaced with the file values.",
  },
  {
    value: "flag",
    title: "Flag duplicates",
    description: "Conflicting rows are held out and reported for manual resolution.",
  },
] as const;

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
}

export default function AdminStudentsPage() {
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [rows, setRows] = React.useState<Student[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [verifyingId, setVerifyingId] = React.useState<string | null>(null);
  const [verifyTarget, setVerifyTarget] = React.useState<Student | null>(null);
  const [verifyBatchId, setVerifyBatchId] = React.useState<string>("");
  const [verifyError, setVerifyError] = React.useState<string | null>(null);
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);
  const [bulkVerifyOpen, setBulkVerifyOpen] = React.useState(false);
  const [bulkBatchId, setBulkBatchId] = React.useState<string>("");
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [bulkError, setBulkError] = React.useState<string | null>(null);
  const [resetTarget, setResetTarget] = React.useState<Student | null>(null);
  const [manageTarget, setManageTarget] = React.useState<Student | null>(null);
  const [manageStatus, setManageStatus] = React.useState<string>("ACTIVE");
  const [manageProgram, setManageProgram] = React.useState<string>("");
  const [manageSection, setManageSection] = React.useState<string>("");
  const [manageBatchId, setManageBatchId] = React.useState<string>("");
  const [manageBusy, setManageBusy] = React.useState(false);
  const [manageError, setManageError] = React.useState<string | null>(null);

  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [wizardStep, setWizardStep] = React.useState(1);
  const [wizardFile, setWizardFile] = React.useState<File | null>(null);
  const [parsedRows, setParsedRows] = React.useState<ParsedRow[]>([]);
  const [fileError, setFileError] = React.useState<string | null>(null);
  const [parsing, setParsing] = React.useState(false);
  const [importBusy, setImportBusy] = React.useState(false);
  const [unassignedOnly, setUnassignedOnly] = React.useState(false);
  const [importResult, setImportResult] = React.useState<ImportResult | null>(null);
  const [wizardError, setWizardError] = React.useState<string | null>(null);
  const [batches, setBatches] = React.useState<AdminBatch[]>([]);

  const importDraft = useDraftForm<{ duplicateResolution: "skip" | "overwrite" | "flag"; batchId: string }>(
    "techtracker-student-import",
    { duplicateResolution: "skip", batchId: "" },
  );

  const load = React.useCallback(async () => {
    setError(null);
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
    } catch {
      setError("TechTracker could not reach the server. Check your connection and retry.");
    }
  }, []);

  const [searchDraft, setSearchDraft] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");

  const loadStudents = React.useCallback(
    async (targetPage: number, targetSize: number) => {
      const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
      if (searchDraft.trim()) params.set("search", searchDraft.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (unassignedOnly) params.set("unassigned", "true");
      const res = await fetch(`/api/admin/students?${params}`);
      if (!res.ok) {
        toast.error("The student directory could not be loaded.");
        return;
      }
      const body = (await res.json()) as { data: Student[]; page: number; pageSize: number; total: number };
      setRows(body.data);
      setSelectedIds([]);
      setPage(body.page);
      setPageSize(body.pageSize);
      setTotal(body.total);
    },
    [searchDraft, statusFilter, unassignedOnly],
  );

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

  React.useEffect(() => {
    const loadData = async () => {
      void loadStudents(page, pageSize);
    };
    loadData();
  }, [loadStudents, page, pageSize]);

  React.useEffect(() => {
    if (!wizardOpen && !manageTarget && !verifyTarget && !bulkVerifyOpen) return;
    void (async () => {
      const res = await fetch("/api/admin/batches?page=1&pageSize=50");
      if (res.ok) {
        const body = (await res.json()) as { data: AdminBatch[] };
        setBatches(body.data);
      }
    })();
  }, [wizardOpen, manageTarget, verifyTarget, bulkVerifyOpen]);

  const openManage = (student: Student) => {
    setManageTarget(student);
    setManageStatus(student.status);
    setManageProgram(student.program ?? "");
    setManageSection(student.section ?? "");
    setManageBatchId(student.batch?.id ?? "");
    setManageError(null);
  };

  const saveManage = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!manageTarget) return;
    if (manageStatus === "ACTIVE" && !manageBatchId) {
      setManageError("Active students must be assigned to a batch.");
      return;
    }
    if (manageTarget.status === "ACTIVE" && manageStatus === "PENDING_VERIFICATION") {
      setManageError("Active students cannot be reverted to pending verification.");
      return;
    }
    setManageBusy(true);
    setManageError(null);
    try {
      const res = await fetch("/api/admin/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: manageTarget.id,
          status: manageStatus,
          program: manageProgram.trim() || undefined,
          section: manageSection.trim() || undefined,
          batchId: manageBatchId || null,
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        setManageError(body.error ?? "Student account could not be updated.");
        return;
      }
      toast.success(`Updated ${manageTarget.fullName}.`);
      setManageTarget(null);
      await loadStudents(page, pageSize);
    } catch {
      setManageError("The server could not be reached. Check your connection and retry.");
    } finally {
      setManageBusy(false);
    }
  };

  const openVerify = (student: Student) => {
    setVerifyTarget(student);
    setVerifyBatchId(student.batch?.id ?? "");
    setVerifyError(null);
  };

  const verifyStudent = async (student: Student, batchId: string) => {
    if (!batchId) {
      setVerifyError("Choose a batch before activating this student.");
      return false;
    }
    setVerifyingId(student.id);
    setVerifyError(null);
    try {
      const res = await fetch("/api/admin/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentId: student.id, batchId }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        const message = body.error ?? "Verification could not be recorded.";
        setVerifyError(message);
        toast.error(message);
        return false;
      }
      toast.success(`${student.fullName} is now verified and active.`);
      await loadStudents(page, pageSize);
      return true;
    } catch {
      setVerifyError("Verification could not be recorded. Check your connection and retry.");
      toast.error("Verification could not be recorded. Check your connection and retry.");
      return false;
    } finally {
      setVerifyingId(null);
    }
  };

  const runBulkVerify = async (event: React.FormEvent) => {
    event.preventDefault();
    if (selectedIds.length === 0) return;
    if (!bulkBatchId) {
      setBulkError("Choose a batch to assign the selected students.");
      return;
    }
    setBulkBusy(true);
    setBulkError(null);
    try {
      const res = await fetch("/api/admin/students", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ studentIds: selectedIds, batchId: bulkBatchId }),
      });
      const body = (await res.json()) as { verifiedCount?: number; error?: string };
      if (!res.ok) {
        const message = body.error ?? "Students could not be verified.";
        setBulkError(message);
        toast.error(message);
        return;
      }
      toast.success(`Verified and assigned ${body.verifiedCount ?? selectedIds.length} student(s).`);
      setBulkVerifyOpen(false);
      setBulkBatchId("");
      setSelectedIds([]);
      await loadStudents(page, pageSize);
    } catch {
      setBulkError("The server could not be reached. Check your connection and retry.");
    } finally {
      setBulkBusy(false);
    }
  };

  // ---- Import wizard: client-side parse preview (Step 2) ----
  const parseFile = async (file: File) => {
    setWizardFile(file);
    setParsedRows([]);
    setFileError(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setFileError("The roster file exceeds the 5 MB limit.");
      return;
    }
    const isCsv = file.type === "text/csv" || file.name.toLowerCase().endsWith(".csv");
    const isXlsx =
      file.type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
      file.name.toLowerCase().endsWith(".xlsx");
    if (!isCsv && !isXlsx) {
      setFileError("Unsupported file type. Upload a CSV or XLSX roster.");
      return;
    }
    setParsing(true);
    try {
      const formData = new FormData();
      formData.set("file", file);
      formData.set("previewOnly", "true");
      const response = await fetch("/api/admin/students/import", { method: "POST", body: formData });
      const body = (await response.json()) as { rows?: ParsedRow[]; error?: string };
      if (!response.ok) throw new Error(body.error ?? "The roster could not be previewed.");
      let parsed = body.rows ?? [];
      parsed = parsed.filter((r) => r.email || r.studentIdNo || r.fullName);
      if (parsed.length === 0) {
        setFileError("No roster rows were detected. Check that the file has a header row.");
        return;
      }
      setParsedRows(parsed);
    } catch {
      setFileError("The file could not be parsed. Confirm it is a valid CSV or XLSX roster.");
    } finally {
      setParsing(false);
    }
  };

  const invalidRowCount = parsedRows.filter((r) => !r.email || !r.studentIdNo || !r.fullName).length;

  const continueImport = () => {
    if (wizardStep === 3 && user?.role === "ADMIN" && !importDraft.values.batchId) {
      setWizardError("Choose a batch for this import. Technical Staff imports must be assigned to a batch.");
      return;
    }
    setWizardError(null);
    setWizardStep((step) => Math.min(4, step + 1));
  };

  const openWizard = () => {
    setWizardStep(1);
    setWizardFile(null);
    setParsedRows([]);
    setFileError(null);
    setImportResult(null);
    setWizardError(null);
    setWizardOpen(true);
  };

  const runImport = async () => {
    if (!wizardFile) {
      setFileError("Choose a CSV or XLSX roster file first.");
      return;
    }
    if (user?.role === "ADMIN" && !importDraft.values.batchId) {
      setWizardError("Choose a batch for this import. Technical Staff imports must be assigned to a batch.");
      setWizardStep(3);
      return;
    }
    setFileError(null);
    setImportBusy(true);
    setWizardError(null);
    try {
      const formData = new FormData();
      formData.set("file", wizardFile);
      formData.set("duplicateResolution", importDraft.values.duplicateResolution);
      if (importDraft.values.batchId) formData.set("batchId", importDraft.values.batchId);
      const res = await fetch("/api/admin/students/import", { method: "POST", body: formData });
      const body = (await res.json()) as ImportResult & { error?: string };
      if (!res.ok) {
        setWizardError(body.error ?? "The import could not be completed.");
        toast.error(body.error ?? "The import could not be completed.");
        return;
      }
      setImportResult(body);
      toast.success(
        `Import finished — ${body.summary.created} created, ${body.summary.skipped} skipped, ${body.summary.overwritten} overwritten, ${body.summary.flagged} flagged.`,
      );
      await loadStudents(page, pageSize);
    } catch {
      setWizardError("The import could not be completed. Check your connection and retry.");
    } finally {
      setImportBusy(false);
    }
  };

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading student directory…</p>
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Student Directory">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Technical Staff area</AlertTitle>
          <AlertDescription>The student directory is limited to Technical Staff accounts.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const pendingOnPage = rows.filter((student) => student.status === "PENDING_VERIFICATION");
  const allPendingSelected =
    pendingOnPage.length > 0 && pendingOnPage.every((student) => selectedIds.includes(student.id));

  const studentColumns: ResponsiveTableColumn<Student>[] = [
    {
      key: "select",
      header: (
        <Checkbox
          aria-label="Select all pending verification students on this page"
          checked={allPendingSelected}
          disabled={pendingOnPage.length === 0}
          onCheckedChange={(checked) => {
            if (checked) {
              setSelectedIds(pendingOnPage.map((student) => student.id));
            } else {
              setSelectedIds([]);
            }
          }}
        />
      ),
      render: (student) => (
        <Checkbox
          aria-label={`Select ${student.fullName}`}
          checked={selectedIds.includes(student.id)}
          disabled={student.status !== "PENDING_VERIFICATION"}
          onCheckedChange={(checked) => {
            setSelectedIds((current) =>
              checked
                ? Array.from(new Set([...current, student.id]))
                : current.filter((id) => id !== student.id),
            );
          }}
        />
      ),
    },
    { key: "student", header: "Student", rowHeader: true, render: (student) => <div><p className="font-medium">{student.fullName}</p><p className="text-xs text-muted-foreground">{student.email}</p></div> },
    { key: "id", header: "Student ID", render: (student) => <span className="font-mono tabular-ledger">{student.studentIdNo ?? "—"}</span> },
    { key: "program", header: "Program / Section", render: (student) => `${student.program ?? "—"} / ${student.section ?? "—"}` },
    { key: "batch", header: "Batch", render: (student) => student.batch?.name ?? "—" },
    { key: "status", header: "Status", render: (student) => <StatusBadge status={student.status} /> },
    { key: "registered", header: "Registered", render: (student) => <span className="tabular-ledger">{formatDate(student.createdAt)}</span> },
    {
      key: "actions",
      header: "Actions",
      render: (student) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Link href={preOjtRecordHref("daily-time-record", student.id)} aria-label={`Pre-OJT records for ${student.fullName}`} className={buttonVariants({ variant: "outline", size: "sm", className: "min-h-11 lg:min-h-9" })}>Pre-OJT records</Link>
          {student.status === "PENDING_VERIFICATION" && (
            <Button type="button" size="sm" className="min-h-11 lg:min-h-9" disabled={verifyingId === student.id} onClick={() => openVerify(student)}>
              <BadgeCheck className="size-4" />{verifyingId === student.id ? "Verifying…" : "Verify & assign"}
            </Button>
          )}
          {user?.role === "SUPERADMIN" && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 lg:min-h-9" onClick={() => setResetTarget(student)}>
              Reset password
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon" className="size-11" aria-label={`More actions for ${student.fullName}`} />}>
              <MoreHorizontal className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem className="min-h-11" onClick={() => openManage(student)}>
                <Pencil className="size-4" />Manage account
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-11" onClick={() => { void navigator.clipboard.writeText(student.email); toast.success("Email address copied."); }}>
                <Copy className="size-4" />Copy email
              </DropdownMenuItem>
              {student.studentIdNo && (
                <DropdownMenuItem className="min-h-11" onClick={() => { void navigator.clipboard.writeText(student.studentIdNo!); toast.success("Student ID copied."); }}>
                  <Copy className="size-4" />Copy student ID
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ),
    },
  ];

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Student Directory & Import"
      subtitle="Verify accounts and import student rosters (CSV/XLSX)"
      actions={
        <Button type="button" size="sm" className="min-h-11" onClick={openWizard}>
          <UploadCloud className="size-4" />
          Import Roster
        </Button>
      }
    >
      <div className="grid min-w-0 gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <SectionCard title="Student directory" description="Verify accounts and search students by identity, batch, or section" contentClassName="space-y-4">
          <DataTableToolbar
            search={searchDraft}
            onSearchChange={(value) => { setPage(1); setSearchDraft(value); }}
            searchPlaceholder="Search name, ID, email, or section"
            searchLabel="Search students by name, ID, email, or section"
            hasActiveFilters={Boolean(searchDraft || statusFilter || unassignedOnly)}
            onClearFilters={() => {
              setPage(1);
              setSearchDraft("");
              setStatusFilter("");
              setUnassignedOnly(false);
            }}
            filters={
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex flex-wrap gap-2" role="group" aria-label="Quick student filters">
                  <Button
                    type="button"
                    size="sm"
                    variant={statusFilter === "PENDING_VERIFICATION" ? "secondary" : "outline"}
                    aria-pressed={statusFilter === "PENDING_VERIFICATION"}
                    className="min-h-11"
                    onClick={() => {
                      setPage(1);
                      setStatusFilter((current) => current === "PENDING_VERIFICATION" ? "" : "PENDING_VERIFICATION");
                    }}
                  >
                    Pending Verification
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={unassignedOnly ? "secondary" : "outline"}
                    aria-pressed={unassignedOnly}
                    className="min-h-11"
                    onClick={() => { setPage(1); setUnassignedOnly((current) => !current); }}
                  >
                    Unassigned
                  </Button>
                </div>
                <Select
                  items={[
                    { value: "ALL", label: "All statuses" },
                    { value: "PENDING_VERIFICATION", label: "Pending Verification" },
                    { value: "ACTIVE", label: "Active" },
                    { value: "SUSPENDED", label: "Suspended" },
                    { value: "DEACTIVATED", label: "Deactivated" },
                  ]}
                  value={statusFilter || "ALL"}
                  onValueChange={(value) => { setPage(1); setStatusFilter(value === "ALL" ? "" : (value ?? "")); }}
                >
                  <SelectTrigger className="min-h-11 w-44" aria-label="Filter students by status">
                    <SelectValue placeholder="All statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All statuses</SelectItem>
                    <SelectItem value="PENDING_VERIFICATION">Pending Verification</SelectItem>
                    <SelectItem value="ACTIVE">Active</SelectItem>
                    <SelectItem value="SUSPENDED">Suspended</SelectItem>
                    <SelectItem value="DEACTIVATED">Deactivated</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            }
          />
          {rows.length === 0 ? (
            <EmptyState
              kind={searchDraft || statusFilter || unassignedOnly ? "filtered" : "empty"}
              title={searchDraft || statusFilter || unassignedOnly ? "No students match these filters" : "No students in your directory yet"}
              description={searchDraft || statusFilter || unassignedOnly ? "Change or clear filters to see other students" : "Students appear here after they register and are placed in one of your batches"}
            />
          ) : (
            <>
              <ResponsiveTable caption="Student directory results" rows={rows} columns={studentColumns} getRowKey={(student) => student.id} />
              {selectedIds.length > 0 && (
                <StickyActionBar
                  className="shadow-md lg:rounded-xl lg:border lg:border-border lg:bg-card lg:px-4 lg:py-3 lg:shadow-xs"
                  contentClassName="sm:items-center sm:justify-between"
                >
                  <p role="status" className="text-sm font-medium">
                    {selectedIds.length} pending student{selectedIds.length === 1 ? "" : "s"} selected
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      onClick={() => setSelectedIds([])}
                    >
                      Clear selection
                    </Button>
                    <Button
                      type="button"
                      className="min-h-11"
                      onClick={() => {
                        setBulkBatchId("");
                        setBulkError(null);
                        setBulkVerifyOpen(true);
                      }}
                    >
                      <BadgeCheck className="size-4" />
                      Verify &amp; assign to Batch
                    </Button>
                  </div>
                </StickyActionBar>
              )}
              <div className="min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
                <DataTablePagination
                  page={page}
                  pageSize={pageSize}
                  total={total}
                  onPageChange={setPage}
                  onPageSizeChange={(size) => { setPage(1); setPageSize(size); }}
                />
              </div>
            </>
          )}
        </SectionCard>
      </div>

      {/* 15W — 4-Step Import Wizard */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="sm:max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Student Roster Import — Step {wizardStep} of 4</DialogTitle>
            <DialogDescription>
              {wizardStep === 1 && "Upload a CSV or XLSX roster file (up to 5 MB)."}
              {wizardStep === 2 && "Review the parsed preview before choosing how duplicates are handled."}
              {wizardStep === 3 && `Choose duplicate handling and ${user.role === "ADMIN" ? "a required batch assignment" : "an optional batch assignment"}.`}
              {wizardStep === 4 && "Confirm to run the import; a per-row summary is shown afterwards"}
            </DialogDescription>
          </DialogHeader>

          {wizardStep === 1 && (
            <div className="grid gap-3">
              <label className="flex min-h-32 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/30 p-6 text-center hover:bg-muted/60">
                <UploadCloud className="size-6 text-muted-foreground" aria-hidden="true" />
                <span className="text-sm font-medium">
                  {wizardFile ? wizardFile.name : "Choose roster file (CSV or XLSX)"}
                </span>
                <span className="text-xs text-muted-foreground">
                  Columns: email, studentIdNo, fullName, program, section — up to 5 MB
                </span>
                <input
                  type="file"
                  className="sr-only"
                  accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (file) void parseFile(file);
                  }}
                  aria-invalid={Boolean(fileError)}
                  aria-describedby={fileError ? "roster-file-error" : undefined}
                />
              </label>
              {parsing && <p className="text-sm text-muted-foreground">Parsing roster…</p>}
              {fileError && <InlineError message={fileError} id="roster-file-error" />}
            </div>
          )}

          {wizardStep === 2 && (
            <div className="grid gap-3">
              <p className="text-sm text-muted-foreground">
                <span className="tabular-ledger">{parsedRows.length}</span> rows parsed from{" "}
                {wizardFile?.name ?? "the file"} ·{" "}
                <span className={invalidRowCount > 0 ? "font-medium text-destructive" : ""}>
                  <span className="tabular-ledger">{invalidRowCount}</span> row{invalidRowCount === 1 ? "" : "s"} missing
                  required fields
                </span>
              </p>
              <div className="max-h-64 overflow-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead>Student ID</TableHead>
                      <TableHead>Full name</TableHead>
                      <TableHead>Program</TableHead>
                      <TableHead>Section</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {parsedRows.slice(0, 10).map((row, index) => (
                      <TableRow key={index}>
                        <TableCell>{row.email ?? <span className="text-destructive">missing</span>}</TableCell>
                        <TableCell className="tabular-ledger">
                          {row.studentIdNo ?? <span className="text-destructive">missing</span>}
                        </TableCell>
                        <TableCell>{row.fullName ?? <span className="text-destructive">missing</span>}</TableCell>
                        <TableCell>{row.program ?? "—"}</TableCell>
                        <TableCell>{row.section ?? "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {parsedRows.length > 10 && (
                <p className="text-xs text-muted-foreground">
                  Showing the first 10 of <span className="tabular-ledger">{parsedRows.length}</span> rows.
                </p>
              )}
            </div>
          )}

          {wizardStep === 3 && (
            <div className="grid gap-3">
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium">Duplicate resolution</legend>
                {RESOLUTION_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    className={`flex min-h-11 items-start gap-3 rounded-lg border p-3 text-sm ${
                      importDraft.values.duplicateResolution === option.value
                        ? "border-primary/40 bg-primary/5"
                        : "border-border"
                    }`}
                  >
                    <input
                      type="radio"
                      name="duplicate-resolution"
                      value={option.value}
                      checked={importDraft.values.duplicateResolution === option.value}
                      onChange={() => importDraft.setValues({ duplicateResolution: option.value })}
                      className="mt-1"
                    />
                    <span>
                      <span className="font-medium">{option.title}</span>
                      <span className="block text-xs text-muted-foreground">{option.description}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-1.5">
                <label htmlFor="import-batch" className="text-sm font-medium">
                  Assign imported students to batch {user.role === "ADMIN" ? "(required)" : "(optional)"}
                </label>
                <Select
                  items={[
                    ...(user.role === "ADMIN" ? [] : [{ value: "NONE", label: "No batch assignment" }]),
                    ...batches.map((batch) => ({
                      value: batch.id,
                      label: `${batch.name} (${batch.section})`,
                    })),
                  ]}
                  value={importDraft.values.batchId || (user.role === "ADMIN" ? null : "NONE")}
                  onValueChange={(value) =>
                    importDraft.setValues({ batchId: value === "NONE" ? "" : (value ?? "") })
                  }
                >
                  <SelectTrigger id="import-batch" className="min-h-11 w-full" aria-required={user.role === "ADMIN"}>
                    <SelectValue placeholder={user.role === "ADMIN" ? "Choose a batch" : "No batch assignment"}>
                      {(value: string | null) => {
                        if (value === "NONE") return "No batch assignment";
                        const batch = batches.find((item) => item.id === value);
                        return batch ? `${batch.name} (${batch.section})` : "Batch unavailable";
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                  {user.role !== "ADMIN" && <SelectItem value="NONE">No batch assignment</SelectItem>}
                    {batches.map((batch) => (
                      <SelectItem key={batch.id} value={batch.id}>
                        {batch.name} ({batch.section})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {importDraft.isDirty && (
                <p className="text-xs text-muted-foreground">Import choices preserved locally on this device.</p>
              )}
            </div>
          )}

          {wizardStep === 4 && !importResult && (
            <div className="grid gap-2 rounded-lg border border-border bg-muted/30 p-4 text-sm">
              <p>
                <span className="text-muted-foreground">File:</span> {wizardFile?.name ?? "—"}{" "}
                {wizardFile && (
                  <span className="tabular-ledger text-muted-foreground">
                    ({(wizardFile.size / 1024).toFixed(0)} KB)
                  </span>
                )}
              </p>
              <p>
                <span className="text-muted-foreground">Rows parsed:</span>{" "}
                <span className="tabular-ledger">{parsedRows.length}</span> ·{" "}
                <span className="text-muted-foreground">Duplicates:</span>{" "}
                {importDraft.values.duplicateResolution}
              </p>
              <p>
                <span className="text-muted-foreground">Batch assignment:</span>{" "}
                {batches.find((b) => b.id === importDraft.values.batchId)?.name ?? "None"}
              </p>
            </div>
          )}

          {wizardStep === 4 && importResult && (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(
                  [
                    ["Created", importResult.summary.created],
                    ["Skipped", importResult.summary.skipped],
                    ["Overwritten", importResult.summary.overwritten],
                    ["Flagged", importResult.summary.flagged],
                    ["Errors", importResult.summary.errors],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="rounded-lg border border-border bg-card p-3 text-center">
                    <p className="text-lg font-semibold tabular-ledger">{value}</p>
                    <p className="text-xs text-muted-foreground">{label}</p>
                  </div>
                ))}
              </div>
              {importResult.errors.length > 0 && (
                <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                  <CircleAlert />
                  <AlertTitle>Rows needing attention</AlertTitle>
                  <AlertDescription>
                    <ul className="list-disc space-y-1 pl-4">
                      {importResult.errors.slice(0, 5).map((entry, index) => (
                        <li key={index}>
                          {entry.row.email ?? entry.row.studentIdNo ?? "Row"} — {entry.error}
                        </li>
                      ))}
                    </ul>
                  </AlertDescription>
                </Alert>
              )}
            </div>
          )}

          {wizardError && (
            <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
              <CircleAlert />
              <AlertTitle>Import blocked</AlertTitle>
              <AlertDescription>{wizardError}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => setWizardStep((s) => Math.max(1, s - 1))}
              disabled={wizardStep === 1 || importBusy}
            >
              Back
            </Button>
            <div className="flex gap-2">
              {wizardStep < 4 ? (
                <Button
                  type="button"
                  className="min-h-11"
                  disabled={wizardStep === 1 && (!wizardFile || parsedRows.length === 0)}
                  onClick={continueImport}
                >
                  <UserCheck className="size-4" />
                  Continue
                </Button>
              ) : importResult ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => {
                    setWizardOpen(false);
                    setImportResult(null);
                  }}
                >
                  <CheckCircle2 className="size-4" />
                  Done
                </Button>
              ) : (
                <div>
                  <Button type="button" className="min-h-11" onClick={() => void runImport()} disabled={importBusy}>
                    <UploadCloud className="size-4" />
                    {importBusy ? "Importing…" : "Confirm & import"}
                  </Button>
                  {fileError && !wizardFile && (
                    <InlineError message={fileError} id="roster-file-error" />
                  )}
                </div>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {user?.role === "SUPERADMIN" && resetTarget && (
        <ResetPasswordDialog target={resetTarget} onClose={() => setResetTarget(null)} />
      )}

      <Dialog open={manageTarget !== null} onOpenChange={(open) => { if (!open && !manageBusy) setManageTarget(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{manageTarget ? `Manage ${manageTarget.fullName}` : "Manage student"}</DialogTitle>
            <DialogDescription>Update account status, batch assignment, program, or section.</DialogDescription>
          </DialogHeader>
          <form onSubmit={(e) => void saveManage(e)} className="grid gap-3">
            {manageError && <InlineError message={manageError} />}
            <div className="grid gap-1.5">
              <Label htmlFor="manage-status">Account status</Label>
              <Select value={manageStatus} onValueChange={(value) => setManageStatus(value ?? "ACTIVE")}>
                <SelectTrigger id="manage-status" className="min-h-11 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ACTIVE">Active</SelectItem>
                  <SelectItem value="SUSPENDED">Suspended</SelectItem>
                  <SelectItem value="DEACTIVATED">Deactivated</SelectItem>
                  {manageTarget?.status !== "ACTIVE" && (
                    <SelectItem value="PENDING_VERIFICATION">Pending verification</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="manage-batch">Batch</Label>
              <Select value={manageBatchId || "NONE"} onValueChange={(value) => setManageBatchId(value === "NONE" ? "" : (value ?? ""))}>
                <SelectTrigger id="manage-batch" className="min-h-11 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {user?.role === "SUPERADMIN" && <SelectItem value="NONE">Unassigned</SelectItem>}
                  {batches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name} ({b.section})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="manage-program">Program</Label>
                <Input id="manage-program" value={manageProgram} onChange={(e) => setManageProgram(e.target.value)} className="min-h-11" />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="manage-section">Section</Label>
                <Input id="manage-section" value={manageSection} onChange={(e) => setManageSection(e.target.value)} className="min-h-11" />
              </div>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setManageTarget(null)} disabled={manageBusy}>Cancel</Button>
              <Button type="submit" className="min-h-11" disabled={manageBusy}>{manageBusy ? "Saving…" : "Save changes"}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={verifyTarget !== null} onOpenChange={(open) => { if (!open && verifyingId === null) setVerifyTarget(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{verifyTarget ? `Verify & assign ${verifyTarget.fullName}` : "Verify & assign to Batch"}</DialogTitle>
            <DialogDescription>
              Activate this student account and assign them to a batch in your scope.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={async (event) => {
              event.preventDefault();
              if (!verifyTarget) return;
              const ok = await verifyStudent(verifyTarget, verifyBatchId);
              if (ok) setVerifyTarget(null);
            }}
            className="grid gap-3"
          >
            {verifyError && <InlineError message={verifyError} />}
            <div className="grid gap-1.5">
              <Label htmlFor="verify-batch">Batch</Label>
              <Select value={verifyBatchId || "NONE"} onValueChange={(value) => setVerifyBatchId(value === "NONE" ? "" : (value ?? ""))}>
                <SelectTrigger id="verify-batch" className="min-h-11 w-full">
                  <SelectValue placeholder="Choose a batch" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">Choose a batch…</SelectItem>
                  {batches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name} ({b.section})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setVerifyTarget(null)} disabled={verifyingId !== null}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={verifyingId !== null || !verifyBatchId}>
                {verifyingId !== null ? "Verifying…" : "Verify & assign to Batch"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={bulkVerifyOpen} onOpenChange={(open) => { if (!open && !bulkBusy) setBulkVerifyOpen(false); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Verify &amp; assign to Batch</DialogTitle>
            <DialogDescription>
              Activate {selectedIds.length} selected student{selectedIds.length === 1 ? "" : "s"} and place them in one batch.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={(event) => void runBulkVerify(event)} className="grid gap-3">
            {bulkError && <InlineError message={bulkError} />}
            <div className="grid gap-1.5">
              <Label htmlFor="bulk-verify-batch">Batch</Label>
              <Select value={bulkBatchId || "NONE"} onValueChange={(value) => setBulkBatchId(value === "NONE" ? "" : (value ?? ""))}>
                <SelectTrigger id="bulk-verify-batch" className="min-h-11 w-full">
                  <SelectValue placeholder="Choose a batch" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">Choose a batch…</SelectItem>
                  {batches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name} ({b.section})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="mt-2 flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setBulkVerifyOpen(false)} disabled={bulkBusy}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-11" disabled={bulkBusy || !bulkBatchId}>
                {bulkBusy ? "Verifying…" : "Verify & assign to Batch"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
