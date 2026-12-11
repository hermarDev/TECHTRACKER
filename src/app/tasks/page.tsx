"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, Calendar, Check, ClipboardCheck, Loader2, Plus, X } from "lucide-react";

import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { ResponsiveTable } from "@/components/shell/ResponsiveTable";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { Button, buttonVariants } from "@/components/ui/button";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatSafeDate } from "@/lib/task-format";
import { stripImageExif } from "@/lib/image-exif";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { useDraftForm } from "@/hooks/useDraftForm";
import { useWorkspaceSession } from "@/lib/workspace-session";

type TaskTemplate = { title: string; category: string; instructions: string };
type TaskOptions = {
  taskCategories: string[];
  taskTemplates: TaskTemplate[];
  allowStudentSelfTasks: boolean;
  requireSelfTaskEvidence: boolean;
};
type Batchmate = { id: string; fullName: string; studentIdNo: string | null; onDuty: boolean };
type Room = { id: string; name: string; building: string };
type Task = {
  id: string;
  title: string;
  deadline: string;
  category: string;
  origin: "ASSIGNED" | "UNASSIGNED";
  assignments: Array<{ id: string; studentId?: string; status: string }>;
};

type TaskOriginFilter = "ALL" | "ASSIGNED" | "UNASSIGNED";
type WorkflowTab = "ALL" | "TODO" | "IN_PROGRESS" | "IN_REVIEW" | "RETURNED" | "COMPLETED";
const OTHER_ROOM = "__other_room__";
const SELF_TASK_UPLOAD_LIMIT = 5 * 1024 * 1024;
const SELF_TASK_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

type SelfTaskDraft = {
  title: string;
  category: string;
  summary: string;
  roomSelection: string;
  otherTargetLab: string;
  targetUnits: string;
  teammateIds: string[];
};

function OriginBadge({ origin }: { origin: Task["origin"] }) {
  const isUnassigned = origin === "UNASSIGNED";
  return (
    <span className={isUnassigned
      ? "inline-flex rounded-full border border-warning-surface/40 bg-warning-surface/12 px-2 py-0.5 text-xs font-medium text-warning"
      : "inline-flex rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"}
    >
      {isUnassigned ? "Unassigned" : "Assigned"}
    </span>
  );
}

export default function TasksPage() {
  const router = useRouter();
  const { user: sessionUser, error: sessionError, refreshSession } = useWorkspaceSession();
  const user = sessionUser && isActiveAccountStatus(sessionUser.status) ? sessionUser : null;
  const authError = sessionError;
  const [tasks, setTasks] = React.useState<Task[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [search, setSearch] = React.useState("");
  const prevSearchRef = React.useRef(search);
  const [statusFilter, setStatusFilter] = React.useState("");
  const [workflowTab, setWorkflowTab] = React.useState<WorkflowTab>("ALL");
  const [originFilter, setOriginFilter] = React.useState<TaskOriginFilter>("ALL");
  const [isLoading, setIsLoading] = React.useState(true);
  const [total, setTotal] = React.useState(0);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [taskCategories, setTaskCategories] = React.useState<string[]>([]);
  const [taskTemplates, setTaskTemplates] = React.useState<TaskTemplate[]>([]);
  const [allowStudentSelfTasks, setAllowStudentSelfTasks] = React.useState(false);
  const [requireSelfTaskEvidence, setRequireSelfTaskEvidence] = React.useState(false);
  const [batchmates, setBatchmates] = React.useState<Batchmate[]>([]);
  const [rooms, setRooms] = React.useState<Room[]>([]);

  const [isSelfTaskDialogOpen, setIsSelfTaskDialogOpen] = React.useState(false);
  const [selfTaskPreset, setSelfTaskPreset] = React.useState("");
  const selfTaskDraft = useDraftForm<SelfTaskDraft>(`techtracker-self-task-${user?.id ?? "pending"}`, {
    title: "",
    category: taskCategories[0] ?? "",
    summary: "",
    roomSelection: "",
    otherTargetLab: "",
    targetUnits: "",
    teammateIds: [],
  });
  const updateSelfTaskDraft = selfTaskDraft.setValues;
  const selfTask = selfTaskDraft.values;
  const roomSelection = selfTask.roomSelection;
  const otherTargetLab = selfTask.otherTargetLab;
  const targetUnits = selfTask.targetUnits;
  const teammateIds = selfTask.teammateIds;
  const [attachments, setAttachments] = React.useState<File[]>([]);
  const [attachmentError, setAttachmentError] = React.useState("");
  const [showLocationOptions, setShowLocationOptions] = React.useState(false);
  const [showTeammateOptions, setShowTeammateOptions] = React.useState(false);
  const [teammateSearch, setTeammateSearch] = React.useState("");
  const [isSelfTaskSubmitting, setIsSelfTaskSubmitting] = React.useState(false);
  const [confirmingTaskId, setConfirmingTaskId] = React.useState<string | null>(null);
  const [declineTarget, setDeclineTarget] = React.useState<Task | null>(null);
  const selfTaskFormRef = React.useRef<HTMLFormElement>(null);
  const attachmentInputRef = React.useRef<HTMLInputElement>(null);
  const categoryTriggerRef = React.useRef<HTMLButtonElement>(null);
  const titleInputRef = React.useRef<HTMLInputElement>(null);
  const summaryInputRef = React.useRef<HTMLTextAreaElement>(null);

  const setSelfTask = (patch: Partial<Pick<SelfTaskDraft, "title" | "category" | "summary">>) => {
    selfTaskDraft.setValues(patch);
  };
  const setRoomSelection = (roomSelection: string) => selfTaskDraft.setValues({ roomSelection });
  const setOtherTargetLab = (otherTargetLab: string) => selfTaskDraft.setValues({ otherTargetLab });
  const setTargetUnits = (targetUnits: string) => selfTaskDraft.setValues({ targetUnits });
  const updateTeammateIds = (updater: (current: string[]) => string[]) => {
    selfTaskDraft.setValues((current) => ({ ...current, teammateIds: updater(current.teammateIds) }));
  };

  React.useEffect(() => {
    if (sessionUser && !isActiveAccountStatus(sessionUser.status)) {
      router.replace("/login?session=inactive");
    }
  }, [router, sessionUser]);

  React.useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const handleFailure = (message: string) => (error: unknown) => {
      if (!(error instanceof Error && error.name === "AbortError")) toast.error(message);
    };

    void fetch("/api/config/options", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Task options could not be loaded.");
        return response.json() as Promise<TaskOptions>;
      })
      .then((options) => {
        if (controller.signal.aborted) return;
        const categories = options.taskCategories ?? [];
        setTaskCategories(categories);
        setTaskTemplates(options.taskTemplates ?? []);
        setAllowStudentSelfTasks(options.allowStudentSelfTasks === true);
        setRequireSelfTaskEvidence(options.requireSelfTaskEvidence === true);
        updateSelfTaskDraft((current) => ({ ...current, category: current.category || categories[0] || "" }));
      })
      .catch(handleFailure("Task options could not be loaded."));

    if (user.role === "STUDENT") {
      void fetch("/api/tasks/batchmates", { signal: controller.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("Batchmates could not be loaded.");
          return response.json() as Promise<{ batchmates: Batchmate[] }>;
        })
        .then((body) => { if (!controller.signal.aborted) setBatchmates(body.batchmates ?? []); })
        .catch(handleFailure("Batchmates could not be loaded."));
    }

    void fetch("/api/inspections/rooms", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Lab rooms could not be loaded.");
        return response.json() as Promise<{ rooms: Room[] }>;
      })
      .then((body) => { if (!controller.signal.aborted) setRooms(body.rooms ?? []); })
      .catch(handleFailure("Lab rooms could not be loaded. You can enter a location manually."));

    return () => controller.abort();
  }, [updateSelfTaskDraft, user]);

  React.useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    const loadTasks = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          ...(search && { search }),
          ...(statusFilter && { status: statusFilter }),
          ...(originFilter !== "ALL" && { origin: originFilter }),
        });
        const response = await fetch("/api/tasks?" + params.toString(), { signal: controller.signal });
        if (response.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!response.ok) throw new Error("Request failed");
        const data = await response.json() as { items: Task[]; total?: number };
        if (!controller.signal.aborted) {
          setTasks(data.items ?? []);
          setTotal(data.total ?? data.items?.length ?? 0);
        }
      } catch {
        if (!controller.signal.aborted) setLoadError("Tasks could not be loaded. Check your connection and retry.");
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    };
    const searchChanged = prevSearchRef.current !== search;
    prevSearchRef.current = search;
    if (!searchChanged) {
      void loadTasks();
      return () => controller.abort();
    }
    const timer = window.setTimeout(() => { void loadTasks(); }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [user, page, pageSize, search, statusFilter, originFilter, refreshKey, router]);

  const handleSelfTaskSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selfTask.title.trim()) {
      toast.error("Enter a task title.");
      titleInputRef.current?.focus();
      return;
    }
    if (!selfTask.summary.trim()) {
      toast.error("Describe the work completed.");
      summaryInputRef.current?.focus();
      return;
    }
    if (!taskCategories.includes(selfTask.category)) {
      toast.error("Choose a task category.");
      categoryTriggerRef.current?.focus();
      return;
    }
    const invalidAttachment = attachments.find((file) =>
      file.size > SELF_TASK_UPLOAD_LIMIT || !SELF_TASK_UPLOAD_TYPES.includes(file.type),
    );
    if (invalidAttachment) {
      toast.error(invalidAttachment.size > SELF_TASK_UPLOAD_LIMIT
        ? `${invalidAttachment.name} is larger than 5 MB.`
        : `${invalidAttachment.name} must be a JPEG, PNG, WebP, or PDF file.`);
      attachmentInputRef.current?.focus();
      return;
    }
    if (requireSelfTaskEvidence && attachments.length === 0) {
      toast.error("Attach photo or file evidence before submitting.");
      attachmentInputRef.current?.focus();
      return;
    }

    const selectedRoom = rooms.find((room) => room.id === roomSelection);
    const targetLab = roomSelection === OTHER_ROOM
      ? otherTargetLab.trim()
      : selectedRoom?.name ?? (rooms.length === 0 ? otherTargetLab.trim() : "");
    const body = new FormData();
    body.set("title", selfTask.title.trim());
    body.set("category", selfTask.category);
    body.set("summary", selfTask.summary.trim());
    if (targetLab) body.set("targetLab", targetLab);
    if (targetUnits.trim()) body.set("targetUnits", targetUnits.trim());
    body.set("teammateIds", JSON.stringify(teammateIds));
    for (const file of attachments) {
      const safeFile = await stripImageExif(file, SELF_TASK_UPLOAD_LIMIT);
      body.append("attachments", safeFile, safeFile.name);
    }

    setIsSelfTaskSubmitting(true);
    try {
      const response = await fetch("/api/tasks/self", { method: "POST", body });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Task could not be logged.");
      toast.success("Unassigned task logged.");
      setIsSelfTaskDialogOpen(false);
      resetSelfTaskDraft();
      setPage(1);
      setRefreshKey((current) => current + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Task could not be logged.");
    } finally {
      setIsSelfTaskSubmitting(false);
    }
  };

  const confirmParticipation = async (task: Task, action: "CONFIRM" | "DECLINE") => {
    setConfirmingTaskId(task.id);
    try {
      const response = await fetch(`/api/tasks/${task.id}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const result = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Participation could not be updated.");
      toast.success(action === "CONFIRM" ? "Participation confirmed." : "Task declined.");
      setRefreshKey((current) => current + 1);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Participation could not be updated.");
    } finally {
      setConfirmingTaskId(null);
    }
  };

  const resetSelfTaskDraft = () => {
    selfTaskDraft.clearDraft();
    setAttachments([]);
    setAttachmentError("");
    setSelfTaskPreset("");
    setShowLocationOptions(false);
    setShowTeammateOptions(false);
    setTeammateSearch("");
    selfTaskFormRef.current?.reset();
  };

  const setWorkflow = (tab: WorkflowTab) => {
    setPage(1);
    setWorkflowTab(tab);
    setStatusFilter(
      tab === "TODO"
        ? "ASSIGNED"
        : tab === "IN_PROGRESS"
          ? "IN_PROGRESS"
          : tab === "IN_REVIEW"
            ? "SUBMITTED"
            : tab === "RETURNED"
              ? "RETURNED"
              : tab === "COMPLETED"
                ? "ACCEPTED"
                : "",
    );
  };

  const taskStatus = (task: Task) =>
    (task.assignments.find((assignment) => assignment.studentId === user?.id) ?? task.assignments[0])?.status ?? "ASSIGNED";
  const taskAction = (status: string) =>
    status === "ASSIGNED" ? "Start" : status === "IN_PROGRESS" ? "Continue" : status === "RETURNED" ? "Revise" : "View";

  const visibleBatchmates = batchmates.filter((batchmate) => {
    const query = teammateSearch.trim().toLowerCase();
    return !query || batchmate.fullName.toLowerCase().includes(query) || (batchmate.studentIdNo ?? "").toLowerCase().includes(query);
  });

  const statusOptions = ["ALL", "ASSIGNED", "IN_PROGRESS", "SUBMITTED", "RETURNED", "ACCEPTED"];
  if (!user) {
    return (
      <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10" role={authError ? undefined : "status"}>
        {authError ? (
          <>
            <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
              {authError}
            </div>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => { void refreshSession(); }}>
              Retry loading tasks
            </Button>
          </>
        ) : <p className="text-sm text-muted-foreground">Loading tasks…</p>}
      </main>
    );
  }

  return (
    <AppShell
      user={user}
      title="Technical Tasks"
      subtitle="Start, document, and resubmit assigned work."
      actions={(
        <>
          {user.role === "STUDENT" && allowStudentSelfTasks && (
            <Dialog
              open={isSelfTaskDialogOpen}
              onOpenChange={(open) => {
                setIsSelfTaskDialogOpen(open);
                if (!open) {
                  setShowLocationOptions(false);
                  setShowTeammateOptions(false);
                  setTeammateSearch("");
                }
              }}
            >
              <DialogTrigger render={<button type="button" className={buttonVariants({ className: "min-h-11" })} />}>
                <Plus className="mr-2 size-4" aria-hidden="true" />
                Log Unassigned Task
              </DialogTrigger>
              <DialogContent className="flex max-h-[90dvh] w-[calc(100vw-1rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:w-[calc(100vw-2rem)]">
                <DialogHeader className="shrink-0 border-b border-border px-4 py-4 pr-14 sm:px-6">
                  <DialogTitle>Log technical work</DialogTitle>
                  <DialogDescription>
                    Record technical work you completed outside an assigned Task.
                  </DialogDescription>
                </DialogHeader>
                <form ref={selfTaskFormRef} onSubmit={handleSelfTaskSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                  <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4 sm:px-6">
                    <div className="grid gap-2">
                      <Label htmlFor="self-task-preset">Use a task preset</Label>
                      <Select items={taskTemplates.map((template, index) => ({ value: String(index), label: template.title }))} value={selfTaskPreset || null} onValueChange={(value) => {
                        setSelfTaskPreset(value ?? "");
                        const preset = value === null ? undefined : taskTemplates[Number(value)];
                        if (preset) setSelfTask({ title: preset.title, category: preset.category, summary: preset.instructions });
                        setSelfTaskPreset("");
                      }}>
                        <SelectTrigger id="self-task-preset" aria-label="Use a task preset" className="min-h-11"><SelectValue placeholder={taskTemplates.length ? "Choose a preset to fill the form" : "No presets available"} /></SelectTrigger>
                        <SelectContent>{taskTemplates.map((template, index) => <SelectItem key={`${template.title}-${index}`} value={String(index)}>{template.title}</SelectItem>)}</SelectContent>
                      </Select>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="grid gap-2">
                        <Label htmlFor="self-task-title">Task title <span className="text-destructive">*</span></Label>
                        <Input ref={titleInputRef} id="self-task-title" name="title" required maxLength={160} className="min-h-11" value={selfTask.title} onChange={(event) => setSelfTask({ title: event.target.value })} />
                      </div>
                      <div className="grid gap-2">
                        <Label htmlFor="self-task-category">Category <span className="text-destructive">*</span></Label>
                        <Select items={taskCategories.map((category) => ({ value: category, label: category }))} value={selfTask.category || null} onValueChange={(value) => setSelfTask({ category: value ?? "" })} disabled={taskCategories.length === 0}>
                          <SelectTrigger ref={categoryTriggerRef} id="self-task-category" aria-label="Task category" aria-required="true" className="min-h-11"><SelectValue placeholder={taskCategories.length ? "Choose a category" : "No categories configured"} /></SelectTrigger>
                          <SelectContent>{taskCategories.map((category) => <SelectItem key={category} value={category}>{category}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="grid gap-2">
                      <Label htmlFor="self-task-summary">Work summary <span className="text-destructive">*</span></Label>
                      <Textarea ref={summaryInputRef} id="self-task-summary" name="summary" required maxLength={4000} rows={4} className="min-h-24" value={selfTask.summary} onChange={(event) => setSelfTask({ summary: event.target.value })} placeholder="Describe the work completed and its outcome." />
                    </div>

                    <div className="grid gap-2">
                      <Label htmlFor="self-task-attachments">Supporting evidence {requireSelfTaskEvidence && <span className="text-destructive">*</span>}</Label>
                      <Input ref={attachmentInputRef} id="self-task-attachments" name="attachments" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" multiple required={requireSelfTaskEvidence} aria-describedby="self-task-evidence-help" className="min-h-11" onChange={(event) => {
                        const selected = Array.from(event.target.files ?? []);
                        const invalid = selected.find((file) => file.size > SELF_TASK_UPLOAD_LIMIT || !SELF_TASK_UPLOAD_TYPES.includes(file.type));
                        if (invalid) {
                          setAttachments([]);
                          setAttachmentError(invalid.size > SELF_TASK_UPLOAD_LIMIT ? `${invalid.name} is larger than 5 MB.` : `${invalid.name} must be a JPEG, PNG, WebP, or PDF file.`);
                          event.currentTarget.value = "";
                          return;
                        }
                        setAttachmentError("");
                        setAttachments(selected);
                      }} />
                      <p id="self-task-evidence-help" className="text-xs text-muted-foreground">{requireSelfTaskEvidence ? "Required by school policy · Photos or PDF · Up to 5 MB each. Evidence files stay attached until you submit." : "Optional by school policy · Photos or PDF · Up to 5 MB each. Evidence files stay attached until you submit."}</p>
                      {attachmentError && <p className="text-sm text-destructive" role="alert">{attachmentError}</p>}
                      {attachments.length > 0 && <ul className="grid gap-2 sm:grid-cols-2" aria-label="Selected supporting evidence" data-testid="self-task-evidence-previews">
                        {attachments.map((file, index) => <li key={`${file.name}-${file.lastModified}-${index}`} className="flex min-w-0 items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 p-2">
                          <span className="min-w-0 flex-1 truncate text-sm">{file.name}<span className="ml-2 text-xs text-muted-foreground">{(file.size / 1024 / 1024).toFixed(2)} MB</span></span>
                          <Button type="button" variant="ghost" className="min-h-11 min-w-11 shrink-0 px-2" aria-label={`Remove ${file.name}`} onClick={() => {
                            const next = attachments.filter((_, fileIndex) => fileIndex !== index);
                            setAttachments(next);
                            if (next.length === 0 && attachmentInputRef.current) attachmentInputRef.current.value = "";
                          }}><X className="size-4" aria-hidden="true" /></Button>
                        </li>)}
                      </ul>}
                    </div>

                    <section className="grid gap-2 border-t border-border pt-3">
                      <Button type="button" variant="outline" className="min-h-11 w-full justify-start whitespace-normal text-left" aria-expanded={showLocationOptions} aria-controls="self-task-location-options" onClick={() => setShowLocationOptions((open) => !open)}>
                        <span className="inline-flex min-w-0 items-center gap-2"><Plus className="size-4 shrink-0" aria-hidden="true" /><span className="min-w-0">Add location or workstation</span><span className="shrink-0 text-xs text-muted-foreground">Optional</span></span>
                      </Button>
                      {showLocationOptions && <div id="self-task-location-options" className="grid gap-4 sm:grid-cols-2">
                        <div className="grid gap-2">
                          <Label htmlFor="self-task-room">Lab room or location</Label>
                          {rooms.length > 0 ? <>
                            <Select items={[...rooms.map((room) => ({ value: room.id, label: `${room.name} — ${room.building}` })), { value: OTHER_ROOM, label: "Other location" }]} value={roomSelection || null} onValueChange={(value) => setRoomSelection(value ?? "")}>
                              <SelectTrigger id="self-task-room" aria-label="Lab room or location" className="min-h-11"><SelectValue placeholder="Choose a room or enter a location" /></SelectTrigger>
                              <SelectContent>{rooms.map((room) => <SelectItem key={room.id} value={room.id}>{room.name} — {room.building}</SelectItem>)}<SelectItem value={OTHER_ROOM}>Other location</SelectItem></SelectContent>
                            </Select>
                            {roomSelection === OTHER_ROOM && <Input aria-label="Other lab location" value={otherTargetLab} className="min-h-11" onChange={(event) => setOtherTargetLab(event.target.value)} maxLength={120} placeholder="Enter lab or work location" />}
                          </> : <Input id="self-task-room" name="targetLab" value={otherTargetLab} className="min-h-11" onChange={(event) => setOtherTargetLab(event.target.value)} maxLength={120} placeholder="Enter lab or work location" />}
                        </div>
                        <div className="grid gap-2"><Label htmlFor="self-task-units">Workstation or area</Label><Input id="self-task-units" name="targetUnits" value={targetUnits} className="min-h-11" onChange={(event) => setTargetUnits(event.target.value)} maxLength={500} placeholder="For example, PC-12 or networking area" /></div>
                      </div>}
                    </section>

                    <section className="grid min-w-0 gap-2 border-t border-border pt-3">
                      <Button type="button" variant="outline" className="min-h-11 w-full justify-start whitespace-normal text-left" aria-expanded={showTeammateOptions} aria-controls="self-task-teammate-options" onClick={() => setShowTeammateOptions((open) => !open)}>
                        <span className="inline-flex min-w-0 items-center gap-2"><Plus className="size-4 shrink-0" aria-hidden="true" /><span className="min-w-0">Add teammates</span><span className="shrink-0 text-xs text-muted-foreground">{teammateIds.length ? `${teammateIds.length} selected` : "Optional"}</span></span>
                      </Button>
                      {showTeammateOptions && <div id="self-task-teammate-options" className="grid min-w-0 gap-3">
                        {teammateIds.length > 0 && <ul className="flex flex-wrap gap-2" aria-label="Selected teammates">{teammateIds.map((id) => {
                          const teammate = batchmates.find((batchmate) => batchmate.id === id);
                          if (!teammate) return null;
                          return <li key={id} className="inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-muted/40 pl-3 pr-1 text-sm">{teammate.fullName}<Button type="button" variant="ghost" className="min-h-11 min-w-11 rounded-full px-0" aria-label={`Remove ${teammate.fullName}`} onClick={() => updateTeammateIds((current) => current.filter((teammateId) => teammateId !== id))}><X className="size-4" aria-hidden="true" /></Button></li>;
                        })}</ul>}
                        <Input value={teammateSearch} onChange={(event) => setTeammateSearch(event.target.value)} placeholder="Search teammates…" aria-label="Search teammates" className="min-h-11 w-full min-w-0" />
                        {visibleBatchmates.length === 0 ? <EmptyState kind="filtered" title="No teammates match this search" /> : <fieldset className="grid max-h-52 min-w-0 gap-1 overflow-y-auto overflow-x-hidden rounded-lg border border-border p-2 sm:grid-cols-2">
                          <legend className="sr-only">Choose teammates</legend>
                          {visibleBatchmates.map((batchmate) => <label key={batchmate.id} className="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-sm">
                            <input type="checkbox" name="teammateIds" value={batchmate.id} disabled={!batchmate.onDuty} checked={teammateIds.includes(batchmate.id)} onChange={(event) => updateTeammateIds((current) => event.target.checked ? [...current, batchmate.id] : current.filter((id) => id !== batchmate.id))} className="size-4 shrink-0 accent-primary" />
                            <span className="min-w-0 flex-1 truncate">{batchmate.fullName}</span>{!batchmate.onDuty && <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">Offline</span>}
                          </label>)}
                        </fieldset>}
                      </div>}
                    </section>
                  </div>
                  <DialogFooter className="mx-0 mb-0 flex-col shrink-0 items-stretch gap-2 rounded-b-xl border-t border-border bg-card px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:flex-row sm:items-center sm:px-6">
                    <span className="text-xs text-muted-foreground sm:mr-auto" role="status">{selfTaskDraft.isDirty ? "Draft saved on this device" : "Draft"}</span>
                    <Button type="button" variant="outline" className="min-h-11 w-full sm:w-auto" onClick={() => setIsSelfTaskDialogOpen(false)}>Cancel</Button>
                    <Button type="submit" className="min-h-11 w-full sm:w-auto" disabled={isSelfTaskSubmitting}>
                      {isSelfTaskSubmitting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Plus className="size-4" aria-hidden="true" />}
                      {isSelfTaskSubmitting ? "Submitting…" : "Submit task"}
                    </Button>
                  </DialogFooter>
                </form>
              </DialogContent>
            </Dialog>
          )}
          <Link href="/inspections" className={buttonVariants({ variant: "outline", className: "min-h-11" })}>
            <ClipboardCheck className="size-4" aria-hidden="true" />
            Go to Lab Inspection
          </Link>
        </>
      )}
    >
      <section className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
        <CardHeader className="pb-4">
          <CardTitle>My Tasks</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex min-w-0 flex-wrap gap-1 border-b border-border" role="group" aria-label="Task workflow">
            {([
              ["ALL", "All tasks"],
              ["TODO", "To do"],
              ["IN_PROGRESS", "In progress"],
              ["IN_REVIEW", "In review"],
              ["RETURNED", "Returned for Revision"],
              ["COMPLETED", "Completed"],
            ] as const).map(([tab, label]) => (
              <button key={tab} type="button" aria-pressed={workflowTab === tab} className={`min-h-11 rounded-t-md border-b-2 px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${workflowTab === tab ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`} onClick={() => setWorkflow(tab)}>{label}</button>
            ))}
          </div>
          <DataTableToolbar
            search={search}
            onSearchChange={(value) => { setPage(1); setSearch(value); }}
            searchPlaceholder="Search tasks"
            filters={(
              <>
                <Select
                  items={statusOptions.map((status) => ({
                    value: status,
                    label: status === "ALL" ? "All Statuses" : status.replaceAll("_", " "),
                  }))}
                  value={statusFilter || "ALL"}
                  onValueChange={(value) => {
                    const next = value === "ALL" ? "" : value ?? "";
                    setPage(1);
                    setStatusFilter(next);
                    setWorkflowTab(
                      next === "ASSIGNED"
                        ? "TODO"
                        : next === "IN_PROGRESS"
                          ? "IN_PROGRESS"
                          : next === "SUBMITTED"
                            ? "IN_REVIEW"
                            : next === "RETURNED"
                              ? "RETURNED"
                              : next === "ACCEPTED"
                                ? "COMPLETED"
                                : "ALL",
                    );
                  }}
                >
                  <SelectTrigger size="sm" className="min-h-11 w-40" aria-label="Filter by status">
                    <SelectValue placeholder="All statuses" />
                  </SelectTrigger>
                  <SelectContent>
                    {statusOptions.map((status) => (
                      <SelectItem key={status} value={status}>
                        {status === "ALL" ? "All Statuses" : status.replaceAll("_", " ")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select
                  items={[
                    { value: "ALL", label: "All origins" },
                    { value: "ASSIGNED", label: "Assigned" },
                    { value: "UNASSIGNED", label: "Unassigned" },
                  ]}
                  value={originFilter}
                  onValueChange={(value) => {
                    setPage(1);
                    setOriginFilter((value as TaskOriginFilter | null) ?? "ALL");
                  }}
                >
                  <SelectTrigger size="sm" className="min-h-11 w-40" aria-label="Filter by task origin">
                    <SelectValue placeholder="All origins" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All origins</SelectItem>
                    <SelectItem value="ASSIGNED">Assigned</SelectItem>
                    <SelectItem value="UNASSIGNED">Unassigned</SelectItem>
                  </SelectContent>
                </Select>
              </>
            )}
          />

          {isLoading ? (
            <div className="flex items-center justify-center py-8" role="status" aria-label="Loading tasks">
              <Loader2 className="size-8 animate-spin text-muted-foreground" aria-hidden="true" />
            </div>
          ) : loadError ? (
            <div role="alert" className="grid justify-items-center gap-3 py-8 text-center">
              <p className="text-sm text-destructive">{loadError}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setRefreshKey((current) => current + 1)}>
                Retry loading tasks
              </Button>
            </div>
          ) : tasks.length === 0 ? (
            <EmptyState
              kind={search.trim() || statusFilter || workflowTab !== "ALL" || originFilter !== "ALL" ? "filtered" : "empty"}
              title={search.trim() || statusFilter || workflowTab !== "ALL" || originFilter !== "ALL" ? "No tasks match the current filters" : "No tasks found"}
              description={search.trim() || statusFilter || workflowTab !== "ALL" || originFilter !== "ALL" ? "Change or clear the search and task filters." : "Assigned tasks will appear here."}
            />
          ) : (
            <>
              <ResponsiveTable
                caption="My tasks"
                rows={tasks}
                getRowKey={(task) => task.id}
                columns={[
                  {
                    key: "task",
                    header: "Task",
                    mobileLabel: "Task",
                    rowHeader: true,
                    render: (task) => (
                      <Link href={`/tasks/${task.id}`} className="inline-flex min-h-11 max-w-full items-center break-words font-medium hover:underline">
                        {task.title}
                      </Link>
                    ),
                  },
                  { key: "category", header: "Category", render: (task) => task.category },
                  {
                    key: "deadline",
                    header: <span className="inline-flex items-center gap-2"><Calendar className="size-4" aria-hidden="true" />Due date</span>,
                    mobileLabel: "Due date",
                    render: (task) => <span className="tabular-ledger">{formatSafeDate(task.deadline)}</span>,
                  },
                  {
                    key: "status",
                    header: "Status",
                    render: (task) => {
                      const assignment = task.assignments.find((item) => item.studentId === user.id) ?? task.assignments[0];
                      return <StatusBadge status={assignment?.status ?? "ASSIGNED"} />;
                    },
                  },
                  {
                    key: "action",
                    header: "Action",
                    render: (task) => {
                      const action = taskAction(taskStatus(task));
                      return <Link href={`/tasks/${task.id}`} className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{action}<ArrowRight className="size-4" aria-hidden="true" /></Link>;
                    },
                  },
                  { key: "origin", header: "Origin", render: (task) => <OriginBadge origin={task.origin} /> },
                  {
                    key: "participation",
                    header: "Participation",
                    render: (task) => {
                      const assignment = task.assignments.find((item) => item.studentId === user.id) ?? task.assignments[0];
                      const canConfirm = task.origin === "UNASSIGNED" && assignment?.status === "ASSIGNED";
                      return canConfirm ? (
                        <div className="flex min-w-0 flex-wrap justify-end gap-2 md:min-w-52 md:justify-start">
                          <Button
                            type="button"
                            size="sm"
                            className="min-h-11 max-w-full whitespace-normal"
                            disabled={confirmingTaskId === task.id}
                            onClick={() => void confirmParticipation(task, "CONFIRM")}
                          >
                            {confirmingTaskId === task.id ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Check className="size-4" aria-hidden="true" />}
                            Confirm Participation
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="min-h-11 max-w-full whitespace-normal"
                            disabled={confirmingTaskId === task.id}
                            onClick={() => setDeclineTarget(task)}
                          >
                            <X className="size-4" aria-hidden="true" />
                            Not Me
                          </Button>
                        </div>
                      ) : <span className="text-xs text-muted-foreground">—</span>;
                    },
                  },
                ]}
              />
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
        </CardContent>
      </section>
      <ConfirmDialog
        open={declineTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeclineTarget(null);
        }}
        title="Remove yourself from this task?"
        description={declineTarget ? `Your assignment on “${declineTarget.title}” will be removed permanently.` : ""}
        confirmLabel="Remove me from task"
        cancelLabel="Keep task"
        variant="destructive"
        busy={declineTarget !== null && confirmingTaskId === declineTarget.id}
        onConfirm={async () => {
          if (!declineTarget) return;
          await confirmParticipation(declineTarget, "DECLINE");
          setDeclineTarget(null);
        }}
      />
    </AppShell>
  );
}
