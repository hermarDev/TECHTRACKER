"use client";

import * as React from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, Layers, Pencil, PowerOff, Users } from "lucide-react";
import { useWorkspaceSession } from "@/lib/workspace-session";

import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { KeyValue } from "@/components/shell/KeyValue";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { InlineError } from "@/components/shell/InlineError";
import { useDraftForm } from "@/hooks/useDraftForm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { formatShiftRange, stripShiftTimeFromLabel } from "@/lib/time";

type Batch = {
  id: string;
  name: string;
  section: string;
  academicYear: string;
  isActive: boolean;
  createdAt: string;
  technicalStaff: { fullName: string } | null;
  students: { id: string; fullName?: string; studentIdNo?: string | null }[];
  schedules?: { id: string; label: string; startTime: string; endTime: string; graceMinutes?: number }[];
};

type DirectoryStudent = {
  id: string;
  fullName: string;
  email: string;
  studentIdNo: string | null;
  program: string | null;
  section: string | null;
};

type WizardDraft = {
  name: string;
  section: string;
  academicYear: string;
  isActive: boolean;
  scheduleLabel: string;
  startTime: string;
  endTime: string;
  graceMinutes: string;
  selectedStudentIds: string[];
};

const WIZARD_INITIAL: WizardDraft = {
  name: "",
  section: "",
  academicYear: String(new Date().getFullYear()),
  isActive: true,
  scheduleLabel: "",
  startTime: "08:00",
  endTime: "17:00",
  graceMinutes: "15",
  selectedStudentIds: [],
};

const SCHEDULE_PRESETS = [
  { label: `Morning (${formatShiftRange("08:00", "12:00")})`, scheduleLabel: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: "15" },
  { label: `Afternoon (${formatShiftRange("13:00", "17:00")})`, scheduleLabel: "Afternoon", startTime: "13:00", endTime: "17:00", graceMinutes: "15" },
  { label: `Full Day (${formatShiftRange("08:00", "17:00")})`, scheduleLabel: "Full Day", startTime: "08:00", endTime: "17:00", graceMinutes: "15" },
];

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString(undefined, { dateStyle: "medium" });
}

function ScheduleTimePicker({
  id,
  label,
  value,
  onChange,
  invalid,
  errorId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
  errorId?: string;
}) {
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="time"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-11"
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
        step="60"
      />
    </div>
  );
}

export default function AdminBatchesPage() {
  const { user, error: sessionError } = useWorkspaceSession();
  const [unread, setUnread] = React.useState(0);
  const [rows, setRows] = React.useState<Batch[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  const [wizardOpen, setWizardOpen] = React.useState(false);
  const [wizardStep, setWizardStep] = React.useState(1);
  const [wizardStudents, setWizardStudents] = React.useState<DirectoryStudent[]>([]);
  const [wizardStudentSearch, setWizardStudentSearch] = React.useState("");
  const [wizardError, setWizardError] = React.useState<string | null>(null);
  const [wizardFieldErrors, setWizardFieldErrors] = React.useState({
    name: "", section: "", academicYear: "", scheduleLabel: "", startTime: "", endTime: "", graceMinutes: "",
  });
  const [wizardBusy, setWizardBusy] = React.useState(false);

  const [editing, setEditing] = React.useState<Batch | null>(null);
  const [pendingToggle, setPendingToggle] = React.useState<Batch | null>(null);
  const [toggleBusy, setToggleBusy] = React.useState(false);
  const [rosterBatch, setRosterBatch] = React.useState<Batch | null>(null);
  const [editDraft, setEditDraft] = React.useState({
    name: "",
    section: "",
    academicYear: "",
    scheduleId: "",
    scheduleLabel: "",
    startTime: "08:00",
    endTime: "17:00",
    graceMinutes: "15",
  });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editFieldErrors, setEditFieldErrors] = React.useState({
    name: "",
    section: "",
    academicYear: "",
    scheduleLabel: "",
    startTime: "",
    endTime: "",
    graceMinutes: "",
  });
  const [editBusy, setEditBusy] = React.useState(false);

  const wizard = useDraftForm<WizardDraft>("techtracker-batch-wizard", WIZARD_INITIAL);

  const load = React.useCallback(async () => {
    setError(null);
    if (sessionError) {
      setError(sessionError);
      return;
    }
    if (!user) return;
    try {
      const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
      if (notifRes.ok) {
        const notifBody = (await notifRes.json()) as { unread: number };
        setUnread(notifBody.unread);
      }
    } catch {
      // Notification badge is best-effort in the local prototype.
    }
  }, [user, sessionError]);

  const loadBatches = React.useCallback(async (targetPage: number, targetSize: number, targetSearch: string) => {
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (targetSearch.trim()) params.set("search", targetSearch.trim());
    const res = await fetch(`/api/admin/batches?${params.toString()}`);
    if (!res.ok) {
      toast.error("Batches could not be loaded.");
      return;
    }
    const body = (await res.json()) as { data: Batch[]; page: number; pageSize: number; total: number };
    setRows(body.data);
    setPage(body.page);
    setPageSize(body.pageSize);
    setTotal(body.total);
  }, []);

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

  React.useEffect(() => {
    const loadData = async () => {
      void loadBatches(page, pageSize, search);
    };
    loadData();
  }, [loadBatches, page, pageSize, search]);

  // ---- Wizard: step 2 loads verified students ----
  React.useEffect(() => {
    if (!wizardOpen || wizardStep !== 2) return;
    void (async () => {
      const res = await fetch("/api/admin/students?page=1&pageSize=50&status=ACTIVE&unassigned=true");
      if (!res.ok) {
        toast.error("Verified students could not be loaded.");
        return;
      }
      const body = (await res.json()) as { data: DirectoryStudent[] };
      setWizardStudents(body.data);
    })();
  }, [wizardOpen, wizardStep]);

  const openWizard = () => {
    setWizardStep(1);
    setWizardError(null);
    setWizardStudents([]);
    setWizardStudentSearch("");
    setWizardOpen(true);
  };

  const wizardValidateStep = (): boolean => {
    const errors = { name: "", section: "", academicYear: "", scheduleLabel: "", startTime: "", endTime: "", graceMinutes: "" };
    errors.name = wizard.values.name.trim().length < 2 ? "Batch name must be at least 2 characters." : "";
    errors.section = wizard.values.section.trim() ? "" : "Section is required.";
    errors.academicYear = wizard.values.academicYear.trim() ? "" : "Academic year is required.";
    errors.scheduleLabel = wizard.values.scheduleLabel.trim() ? "" : "Schedule label is required.";
    const missingTime = !wizard.values.startTime || !wizard.values.endTime;
    errors.startTime = missingTime ? "Start and end times are required." : "";
    errors.endTime = !missingTime && wizard.values.endTime <= wizard.values.startTime
      ? "End time must be after the start time."
      : "";
    const grace = Number(wizard.values.graceMinutes);
    errors.graceMinutes = !Number.isInteger(grace) || grace < 0
      ? "Grace minutes must be a whole number of 0 or more."
      : "";
    setWizardFieldErrors(errors);
    return !Object.values(errors).some(Boolean);
  };

  const wizardNext = () => {
    if (!wizardValidateStep()) return;
    setWizardError(null);
    setWizardStep(2);
  };

  const wizardCreate = async (enrollSelectedStudents = true) => {
    if (!wizardValidateStep()) {
      setWizardStep(1);
      return;
    }
    const selected = enrollSelectedStudents
      ? wizardStudents.filter((s) => wizard.values.selectedStudentIds.includes(s.id))
      : [];
    setWizardBusy(true);
    try {
      const res = await fetch("/api/admin/batches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batch: {
            name: wizard.values.name.trim(),
            section: wizard.values.section.trim(),
            academicYear: wizard.values.academicYear.trim(),
            isActive: wizard.values.isActive,
          },
          schedule: {
            label: wizard.values.scheduleLabel.trim(),
            startTime: wizard.values.startTime,
            endTime: wizard.values.endTime,
            graceMinutes: Number(wizard.values.graceMinutes),
          },
          students: selected.map((s) => ({
            email: s.email,
            studentIdNo: s.studentIdNo ?? "",
            fullName: s.fullName,
            program: s.program ?? undefined,
            section: s.section ?? undefined,
          })),
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        const message = body.error ?? "The batch could not be created.";
        setWizardError(message);
        toast.error(message);
        return;
      }
      toast.success(`Batch “${wizard.values.name.trim()}” created with its duty shift schedule.`);
      wizard.setValues(WIZARD_INITIAL);
      wizard.clearDraft();
      setWizardOpen(false);
      await loadBatches(page, pageSize, search);
    } catch {
      const message = "The batch could not be created. Check your connection and retry.";
      setWizardError(message);
      toast.error(message);
    } finally {
      setWizardBusy(false);
    }
  };

  const toggleActive = async (batch: Batch) => {
    try {
      const res = await fetch(`/api/admin/batches/${batch.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !batch.isActive }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        toast.error(body.error ?? "The batch could not be updated.");
        return;
      }
      toast.success(batch.isActive ? `Batch “${batch.name}” deactivated.` : `Batch “${batch.name}” activated.`);
      await loadBatches(page, pageSize, search);
    } catch {
      toast.error("The batch could not be updated. Check your connection and retry.");
    }
  };

  const openEdit = (batch: Batch) => {
    const primarySchedule = batch.schedules?.[0];
    setEditing(batch);
    setEditDraft({
      name: batch.name,
      section: batch.section,
      academicYear: batch.academicYear,
      scheduleId: primarySchedule?.id ?? "",
      scheduleLabel: primarySchedule?.label ?? "Regular Shift",
      startTime: primarySchedule?.startTime ?? "08:00",
      endTime: primarySchedule?.endTime ?? "17:00",
      graceMinutes: String(primarySchedule?.graceMinutes ?? 15),
    });
    setEditFieldErrors({
      name: "",
      section: "",
      academicYear: "",
      scheduleLabel: "",
      startTime: "",
      endTime: "",
      graceMinutes: "",
    });
    setEditError(null);
  };

  const saveEdit = async () => {
    if (!editing) return;
    const grace = Number(editDraft.graceMinutes);
    const errors = {
      name: editDraft.name.trim().length < 2 ? "Batch name must be at least 2 characters." : "",
      section: editDraft.section.trim() ? "" : "Section is required.",
      academicYear: editDraft.academicYear.trim() ? "" : "Academic year is required.",
      scheduleLabel: editDraft.scheduleLabel.trim() ? "" : "Schedule label is required.",
      startTime: editDraft.startTime ? "" : "Start time is required.",
      endTime: !editDraft.endTime
        ? "End time is required."
        : editDraft.endTime <= editDraft.startTime
          ? "End time must be after start time."
          : "",
      graceMinutes: !Number.isInteger(grace) || grace < 0 ? "Grace minutes must be 0 or greater." : "",
    };
    setEditFieldErrors(errors);
    if (Object.values(errors).some(Boolean)) return;
    setEditBusy(true);
    try {
      const res = await fetch(`/api/admin/batches/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editDraft.name.trim(),
          section: editDraft.section.trim(),
          academicYear: editDraft.academicYear.trim(),
          schedule: {
            id: editDraft.scheduleId || undefined,
            label: editDraft.scheduleLabel.trim(),
            startTime: editDraft.startTime,
            endTime: editDraft.endTime,
            graceMinutes: grace,
          },
        }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        const message = body.error ?? "The batch could not be updated.";
        setEditError(message);
        toast.error(message);
        return;
      }
      toast.success("Batch details saved.");
      setEditing(null);
      await loadBatches(page, pageSize, search);
    } catch {
      setEditError("The batch could not be updated. Check your connection and retry.");
    } finally {
      setEditBusy(false);
    }
  };

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading batches…</p>
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Batch & Schedule Management">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Technical Staff area</AlertTitle>
          <AlertDescription>Batch management is limited to Technical Staff accounts.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const selectedCount = wizard.values.selectedStudentIds.length;
  const normalizedWizardSearch = wizardStudentSearch.trim().toLowerCase();
  const filteredWizardStudents = wizardStudents.filter((student) =>
    !normalizedWizardSearch || [student.fullName, student.studentIdNo, student.section]
      .some((value) => value?.toLowerCase().includes(normalizedWizardSearch))
  );
  const matchingSectionStudents = wizard.values.section.trim()
    ? wizardStudents.filter((student) => student.section?.trim().toLowerCase() === wizard.values.section.trim().toLowerCase())
    : [];
  const batchColumns: ResponsiveTableColumn<Batch>[] = [
    { key: "batch", header: "Batch", rowHeader: true, render: (batch) => batch.name },
    { key: "section", header: "Section", render: (batch) => batch.section },
    { key: "year", header: "Academic year", render: (batch) => <span className="tabular-ledger">{batch.academicYear}</span> },
    {
      key: "schedule",
      header: "Schedule",
      render: (batch) => batch.schedules?.length ? (
        <div className="grid min-w-0 gap-1">
          {batch.schedules.map((schedule) => (
            <span key={schedule.id} className="break-words text-xs">
              <span className="font-medium">{stripShiftTimeFromLabel(schedule.label)}</span>
              <span className="ml-1 text-muted-foreground">{formatShiftRange(schedule.startTime, schedule.endTime)}</span>
            </span>
          ))}
        </div>
      ) : "—",
    },
    { key: "technicalStaff", header: "Technical Staff", render: (batch) => batch.technicalStaff?.fullName ?? "—" },
    { key: "students", header: "Students", render: (batch) => <span className="tabular-ledger">{batch.students.length}</span> },
    { key: "created", header: "Created", render: (batch) => <span className="tabular-ledger">{formatDate(batch.createdAt)}</span> },
    { key: "status", header: "Status", render: (batch) => <StatusBadge status={batch.isActive ? "ACTIVE" : "DEACTIVATED"} /> },
    {
      key: "actions",
      header: "Actions",
      render: (batch) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="ghost" size="sm" className="min-h-11 lg:min-h-9" onClick={() => setRosterBatch(batch)}>
            <Users className="size-4" />Students ({batch.students.length})
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 lg:min-h-9" onClick={() => openEdit(batch)}>
            <Pencil className="size-4" />Edit
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 lg:min-h-9" onClick={() => setPendingToggle(batch)}>
            <PowerOff className="size-4" />{batch.isActive ? "Deactivate" : "Activate"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Batch & Schedule Management"
      subtitle="Duty batches, shift schedules, and roster assignment"
      actions={
        <Button type="button" size="sm" onClick={openWizard}>
          <Layers className="size-4" />
          New Batch
        </Button>
      }
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <SectionCard title="Batch directory" description="Review duty batches, Technical Staff, schedules, and enrollment" contentClassName="space-y-4">
          <DataTableToolbar
            search={search}
            onSearchChange={(value) => {
              setPage(1);
              setSearch(value);
            }}
            searchPlaceholder="Search batch or section"
            searchLabel="Search batches by name or section"
          />

          {rows.length === 0 ? (
            <EmptyState
              kind={search ? "filtered" : "empty"}
              title={search ? "No batches match this search" : "No batches yet"}
              description={search ? "Change the search to find another batch" : "Create a duty batch and shift schedule to begin"}
            />
          ) : (
            <>
              <ResponsiveTable caption="Duty batch directory" columns={batchColumns} rows={rows} getRowKey={(batch) => batch.id} />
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
            </>
          )}
        </SectionCard>
      </div>

      {/* 13W — 2-Step Batch Creation Wizard */}
      <Dialog open={wizardOpen} onOpenChange={setWizardOpen}>
        <DialogContent className="sm:max-w-xl max-h-[90dvh] overflow-y-auto [&_[data-slot=dialog-close]]:min-h-11 [&_[data-slot=dialog-close]]:min-w-11">
          <DialogHeader>
            <DialogTitle>New Batch</DialogTitle>
            <DialogDescription>
              {wizardStep === 1
                ? "Step 1 of 2: Batch & Schedule. Set the batch details and duty shift."
                : "Step 2 of 2: Enroll Students — Optional. Choose verified students for this batch."}
            </DialogDescription>
          </DialogHeader>

          {wizard.restoredDraft && wizardStep === 1 && (
            <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
              <CheckCircle2 />
              <AlertTitle>Draft restored</AlertTitle>
              <AlertDescription>
                Your in-progress batch wizard entries were preserved on this device.
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    wizard.setValues(WIZARD_INITIAL);
                    wizard.clearDraft();
                  }}
                >
                  Clear draft
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {wizardStep === 1 && (
            <div className="grid min-w-0 gap-4">
              <fieldset className="grid min-w-0 gap-3">
                <legend className="mb-1 text-sm font-semibold">Batch details</legend>
                <FloatingInput
                  id="wizard-name"
                  label="Batch name"
                  value={wizard.values.name}
                  onChange={(e) => {
                    wizard.setValues({ name: e.target.value });
                    setWizardFieldErrors((old) => ({ ...old, name: "" }));
                  }}
                  error={wizardFieldErrors.name}
                />
                <FloatingInput
                  id="wizard-section"
                  label="Section"
                  value={wizard.values.section}
                  onChange={(e) => {
                    wizard.setValues({ section: e.target.value });
                    setWizardFieldErrors((old) => ({ ...old, section: "" }));
                  }}
                  error={wizardFieldErrors.section}
                />
                <FloatingInput
                  id="wizard-year"
                  label="Academic year"
                  value={wizard.values.academicYear}
                  onChange={(e) => {
                    wizard.setValues({ academicYear: e.target.value });
                    setWizardFieldErrors((old) => ({ ...old, academicYear: "" }));
                  }}
                  error={wizardFieldErrors.academicYear}
                />
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <Checkbox
                    checked={wizard.values.isActive}
                    onCheckedChange={(checked) => wizard.setValues({ isActive: checked === true })}
                  />
                  Batch is active for duty logging
                </label>
              </fieldset>

              <fieldset className="grid min-w-0 gap-3">
                <legend className="mb-1 text-sm font-semibold">Duty schedule</legend>
                <div className="grid gap-1.5">
                  <Label>Schedule presets</Label>
                  <div role="group" aria-label="Schedule presets" className="flex min-w-0 flex-wrap gap-2">
                    {SCHEDULE_PRESETS.map((preset) => {
                      const selected = wizard.values.scheduleLabel === preset.scheduleLabel
                        && wizard.values.startTime === preset.startTime
                        && wizard.values.endTime === preset.endTime
                        && wizard.values.graceMinutes === preset.graceMinutes;
                      return (
                        <Button
                          key={preset.label}
                          type="button"
                          variant={selected ? "secondary" : "outline"}
                          aria-pressed={selected}
                          className="min-h-11 max-w-full whitespace-normal text-left"
                          onClick={() => {
                            wizard.setValues({
                              scheduleLabel: preset.scheduleLabel,
                              startTime: preset.startTime,
                              endTime: preset.endTime,
                              graceMinutes: preset.graceMinutes,
                            });
                            setWizardFieldErrors((old) => ({
                              ...old, scheduleLabel: "", startTime: "", endTime: "", graceMinutes: "",
                            }));
                          }}
                        >
                          {preset.label}
                        </Button>
                      );
                    })}
                  </div>
                </div>
                <FloatingInput
                  id="wizard-schedule-label"
                  label="Schedule label"
                  value={wizard.values.scheduleLabel}
                  onChange={(e) => {
                    wizard.setValues({ scheduleLabel: e.target.value });
                    setWizardFieldErrors((old) => ({ ...old, scheduleLabel: "" }));
                  }}
                  error={wizardFieldErrors.scheduleLabel}
                />
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <div className="grid min-w-0 gap-1.5">
                    <ScheduleTimePicker
                      id="wizard-start"
                      label="Shift start"
                      value={wizard.values.startTime}
                      onChange={(startTime) => {
                        wizard.setValues({ startTime });
                        setWizardFieldErrors((old) => ({ ...old, startTime: "", endTime: "" }));
                      }}
                      invalid={Boolean(wizardFieldErrors.startTime)}
                      errorId={wizardFieldErrors.startTime ? "wizard-start-error" : undefined}
                    />
                    {wizardFieldErrors.startTime && (
                      <InlineError message={wizardFieldErrors.startTime} id="wizard-start-error" />
                    )}
                  </div>
                  <div className="grid min-w-0 gap-1.5">
                    <ScheduleTimePicker
                      id="wizard-end"
                      label="Shift end"
                      value={wizard.values.endTime}
                      onChange={(endTime) => {
                        wizard.setValues({ endTime });
                        setWizardFieldErrors((old) => ({ ...old, endTime: "" }));
                      }}
                      invalid={Boolean(wizardFieldErrors.endTime)}
                      errorId={wizardFieldErrors.endTime ? "wizard-end-error" : undefined}
                    />
                    {wizardFieldErrors.endTime && (
                      <InlineError message={wizardFieldErrors.endTime} id="wizard-end-error" />
                    )}
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="wizard-grace">Grace minutes</Label>
                  <Input
                    id="wizard-grace"
                    type="number"
                    className="min-h-11"
                    min={0}
                    value={wizard.values.graceMinutes}
                    onChange={(e) => {
                      wizard.setValues({ graceMinutes: e.target.value });
                      setWizardFieldErrors((old) => ({ ...old, graceMinutes: "" }));
                    }}
                    aria-invalid={Boolean(wizardFieldErrors.graceMinutes)}
                    aria-describedby={wizardFieldErrors.graceMinutes ? "wizard-grace-error" : undefined}
                  />
                  {wizardFieldErrors.graceMinutes && (
                    <InlineError message={wizardFieldErrors.graceMinutes} id="wizard-grace-error" />
                  )}
                </div>
              </fieldset>
            </div>
          )}

          {wizardStep === 2 && (
            <div className="grid min-w-0 gap-3">
              <dl className="grid min-w-0 gap-3 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
                <KeyValue
                  label="Batch"
                  value={
                    <>
                      <span className="block break-words font-medium">{wizard.values.name.trim()}</span>
                      <span className="block text-xs text-muted-foreground">
                        {wizard.values.section.trim()} · AY {wizard.values.academicYear.trim()} · {wizard.values.isActive ? "Active" : "Inactive"}
                      </span>
                    </>
                  }
                />
                <KeyValue
                  label="Schedule"
                  value={
                    <>
                      <span className="block break-words font-medium">{wizard.values.scheduleLabel.trim()}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatShiftRange(wizard.values.startTime, wizard.values.endTime)} · {wizard.values.graceMinutes} min grace
                      </span>
                    </>
                  }
                />
                <KeyValue
                  label="Enrollment"
                  value={<span aria-live="polite" className="tabular-ledger">{selectedCount} selected</span>}
                />
              </dl>

              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="wizard-student-search">Search verified students</Label>
                <Input
                  id="wizard-student-search"
                  type="search"
                  className="min-h-11"
                  value={wizardStudentSearch}
                  onChange={(event) => setWizardStudentSearch(event.target.value)}
                  placeholder="Name, student ID, or section"
                />
              </div>

              <div role="group" aria-label="Student selection actions" className="flex min-w-0 flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full whitespace-normal text-left"
                  disabled={filteredWizardStudents.length === 0}
                  onClick={() => wizard.setValues({
                    selectedStudentIds: Array.from(new Set([
                      ...wizard.values.selectedStudentIds,
                      ...filteredWizardStudents.map((student) => student.id),
                    ])),
                  })}
                >
                  Select all
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 max-w-full whitespace-normal text-left"
                  disabled={selectedCount === 0}
                  onClick={() => wizard.setValues({ selectedStudentIds: [] })}
                >
                  Clear
                </Button>
                {matchingSectionStudents.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 min-w-0 max-w-full whitespace-normal break-all text-left"
                    onClick={() => wizard.setValues({
                      selectedStudentIds: Array.from(new Set([
                        ...wizard.values.selectedStudentIds,
                        ...matchingSectionStudents.map((student) => student.id),
                      ])),
                    })}
                  >
                    Select {wizard.values.section.trim()}
                  </Button>
                )}
              </div>

              <fieldset className="grid max-h-64 min-w-0 gap-1.5 overflow-y-auto rounded-md border border-input p-2">
                <legend className="px-1 text-xs text-muted-foreground">Verified students (A–Z)</legend>
                {filteredWizardStudents.length === 0 ? (
                  <EmptyState
                    kind={wizardStudents.length === 0 ? "empty" : "filtered"}
                    title={wizardStudents.length === 0 ? "No verified students found" : "No students match this search"}
                    description={wizardStudents.length === 0
                      ? "There are no verified students in your scope."
                      : "Search by name, student ID, or section."}
                    className="py-2"
                  />
                ) : filteredWizardStudents.map((student) => (
                  <label key={student.id} className="flex min-h-11 min-w-0 items-center gap-2 text-sm">
                    <Checkbox
                      checked={wizard.values.selectedStudentIds.includes(student.id)}
                      onCheckedChange={(checked) =>
                        wizard.setValues({
                          selectedStudentIds: checked
                            ? Array.from(new Set([...wizard.values.selectedStudentIds, student.id]))
                            : wizard.values.selectedStudentIds.filter((id) => id !== student.id),
                        })
                      }
                    />
                    <Users className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{student.fullName}</span>
                      <span className="block truncate text-xs tabular-ledger text-muted-foreground">
                        {student.studentIdNo ?? "No student ID"}{student.section ? ` · ${student.section}` : ""}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </div>
          )}

          {wizardError && (
            <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
              <CircleAlert />
              <AlertTitle>Check the wizard entries</AlertTitle>
              <AlertDescription>{wizardError}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            {wizardStep === 2 ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full sm:w-auto"
                onClick={() => setWizardStep(1)}
                disabled={wizardBusy}
              >
                Back
              </Button>
            ) : <span className="hidden sm:block" />}
            <div className="flex w-full flex-wrap gap-2 sm:w-auto sm:justify-end">
              {wizardStep === 1 ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 min-w-0 flex-1 whitespace-normal sm:flex-none"
                    onClick={() => void wizardCreate(false)}
                    disabled={wizardBusy}
                  >
                    {wizardBusy ? "Creating…" : "Create batch now"}
                  </Button>
                  <Button
                    type="button"
                    className="min-h-11 min-w-0 flex-1 whitespace-normal sm:flex-none"
                    onClick={wizardNext}
                    disabled={wizardBusy}
                  >
                    Next: Enroll students
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  className="min-h-11 w-full whitespace-normal sm:w-auto"
                  onClick={() => void wizardCreate()}
                  disabled={wizardBusy}
                >
                  <CheckCircle2 className="size-4" />
                  {wizardBusy ? "Creating…" : "Confirm & create batch"}
                </Button>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Edit batch dialog */}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit batch</DialogTitle>
            <DialogDescription>Update the batch identity and duty schedule. Activation is toggled from the list.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="edit-name"
              label="Batch name"
              value={editDraft.name}
              onChange={(e) => {
                setEditDraft((d) => ({ ...d, name: e.target.value }));
                setEditFieldErrors((old) => ({ ...old, name: "" }));
              }}
              error={editFieldErrors.name}
            />
            <FloatingInput
              id="edit-section"
              label="Section"
              value={editDraft.section}
              onChange={(e) => {
                setEditDraft((d) => ({ ...d, section: e.target.value }));
                setEditFieldErrors((old) => ({ ...old, section: "" }));
              }}
              error={editFieldErrors.section}
            />
            <FloatingInput
              id="edit-year"
              label="Academic year"
              value={editDraft.academicYear}
              onChange={(e) => {
                setEditDraft((d) => ({ ...d, academicYear: e.target.value }));
                setEditFieldErrors((old) => ({ ...old, academicYear: "" }));
              }}
              error={editFieldErrors.academicYear}
            />
            <div className="grid gap-2 border-t border-border pt-3">
              <p className="text-sm font-medium">Duty schedule</p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Schedule presets">
                {SCHEDULE_PRESETS.map((preset) => (
                  <Button
                    key={preset.scheduleLabel}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="min-h-11 lg:min-h-9"
                    onClick={() => {
                      setEditDraft((d) => ({
                        ...d,
                        scheduleLabel: preset.scheduleLabel,
                        startTime: preset.startTime,
                        endTime: preset.endTime,
                        graceMinutes: preset.graceMinutes,
                      }));
                      setEditFieldErrors((old) => ({
                        ...old,
                        scheduleLabel: "",
                        startTime: "",
                        endTime: "",
                        graceMinutes: "",
                      }));
                    }}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
              <FloatingInput
                id="edit-schedule-label"
                label="Schedule label"
                value={editDraft.scheduleLabel}
                onChange={(e) => {
                  setEditDraft((d) => ({ ...d, scheduleLabel: e.target.value }));
                  setEditFieldErrors((old) => ({ ...old, scheduleLabel: "" }));
                }}
                error={editFieldErrors.scheduleLabel}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <ScheduleTimePicker
                  id="edit-start-time"
                  label="Start time"
                  value={editDraft.startTime}
                  onChange={(value) => {
                    setEditDraft((d) => ({ ...d, startTime: value }));
                    setEditFieldErrors((old) => ({ ...old, startTime: "", endTime: "" }));
                  }}
                  invalid={Boolean(editFieldErrors.startTime)}
                  errorId={editFieldErrors.startTime ? "edit-start-time-error" : undefined}
                />
                <ScheduleTimePicker
                  id="edit-end-time"
                  label="End time"
                  value={editDraft.endTime}
                  onChange={(value) => {
                    setEditDraft((d) => ({ ...d, endTime: value }));
                    setEditFieldErrors((old) => ({ ...old, endTime: "" }));
                  }}
                  invalid={Boolean(editFieldErrors.endTime)}
                  errorId={editFieldErrors.endTime ? "edit-end-time-error" : undefined}
                />
              </div>
              {(editFieldErrors.startTime || editFieldErrors.endTime) && (
                <InlineError
                  id={editFieldErrors.endTime ? "edit-end-time-error" : "edit-start-time-error"}
                  message={editFieldErrors.endTime || editFieldErrors.startTime}
                />
              )}
              <FloatingInput
                id="edit-grace-minutes"
                label="Grace minutes"
                type="number"
                min={0}
                value={editDraft.graceMinutes}
                onChange={(e) => {
                  setEditDraft((d) => ({ ...d, graceMinutes: e.target.value }));
                  setEditFieldErrors((old) => ({ ...old, graceMinutes: "" }));
                }}
                error={editFieldErrors.graceMinutes}
              />
            </div>
            {editError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot save batch</AlertTitle>
                <AlertDescription>{editError}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void saveEdit()} disabled={editBusy}>
                {editBusy ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={rosterBatch !== null} onOpenChange={(open) => { if (!open) setRosterBatch(null); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{rosterBatch ? `${rosterBatch.name} — Enrolled Students` : "Enrolled Students"}</DialogTitle>
            <DialogDescription>
              {rosterBatch ? `${rosterBatch.section} · ${rosterBatch.academicYear} (${rosterBatch.students.length} enrolled)` : ""}
            </DialogDescription>
          </DialogHeader>
          {rosterBatch && rosterBatch.students.length === 0 ? (
            <p className="py-4 text-sm text-muted-foreground">No students enrolled in this batch yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {rosterBatch?.students.map((student) => (
                <li key={student.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="font-medium">{student.fullName ?? "Unnamed student"}</span>
                  <span className="font-mono text-xs text-muted-foreground tabular-ledger">{student.studentIdNo ?? "—"}</span>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pendingToggle !== null}
        onOpenChange={(open) => {
          if (!open) setPendingToggle(null);
        }}
        title={
          pendingToggle
            ? `${pendingToggle.isActive ? "Deactivate" : "Activate"} batch “${pendingToggle.name}”?`
            : ""
        }
        description={
          pendingToggle?.isActive
            ? "Students in this batch will no longer be able to log shifts against an inactive batch."
            : "Students in this batch will be able to log shifts against this batch again."
        }
        confirmLabel={pendingToggle?.isActive ? "Deactivate batch" : "Activate batch"}
        cancelLabel={pendingToggle?.isActive ? "Keep active" : "Cancel"}
        variant={pendingToggle?.isActive ? "destructive" : "default"}
        busy={toggleBusy}
        onConfirm={async () => {
          if (!pendingToggle) return;
          setToggleBusy(true);
          try {
            await toggleActive(pendingToggle);
          } finally {
            setToggleBusy(false);
            setPendingToggle(null);
          }
        }}
      />
    </AppShell>
  );
}
