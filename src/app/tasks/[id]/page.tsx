"use client";

import * as React from "react";
import Image from "next/image";
import { useParams, useRouter } from "next/navigation";
import { AppShell } from "@/components/shell/AppShell";
import { EvidencePreview } from "@/components/shell/EvidencePreview";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { formatSafeDate, formatSafeDateTime, normalizeTaskAttachments, type RawAttachmentEntry } from "@/lib/task-format";
import { canSubmitTaskStatus, isActiveAccountStatus } from "@/lib/ux/workflow";
import { useDraftForm } from "@/hooks/useDraftForm";
import { toast } from "sonner";
import { Loader2, File, Image as ImageIcon, X, Upload, CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";

type User = { id: string; fullName: string; email: string; role: "STUDENT"; status?: string };
type Submission = { 
  id: string; 
  version: number; 
  summary: string; 
  attachmentKeys: RawAttachmentEntry[];
  submittedAt: string;
};
type Remark = { body: string; visibility: string; author?: { fullName?: string | null } | null; createdAt: string };
type Assignment = { 
  id: string; 
  status: string; 
  student: { fullName: string }; 
  submissions: Submission[];
  remarks: Remark[];
  startedAt?: string | null;
};
type Task = { title: string; instructions: string; category: string; deadline: string; assignments: Assignment[] };

export default function TaskDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [user, setUser] = React.useState<User | null>(null);
  const [task, setTask] = React.useState<Task | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [attachment, setAttachment] = React.useState<File | null>(null);
  const [attachmentPreview, setAttachmentPreview] = React.useState<string | null>(null);
  const [previewImage, setPreviewImage] = React.useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = React.useState(false);
  const [message, setMessage] = React.useState("");
  const [messageType, setMessageType] = React.useState<"success" | "error">("success");
  const summaryRef = React.useRef<HTMLTextAreaElement | null>(null);

  const draft = useDraftForm("techtracker-task-detail-" + params.id, { summary: "" });

  const load = React.useCallback((signal?: AbortSignal) => {
    return fetch("/api/auth/me", { signal })
      .then(async (meResponse) => {
        if (meResponse.status === 401) {
          router.replace("/login?session=inactive");
          return null;
        }
        if (!meResponse.ok) throw new Error("Your account could not be verified.");
        const meBody = (await meResponse.json()) as { user: User };
        if (!isActiveAccountStatus(meBody.user.status)) {
          router.replace("/login?session=inactive");
          return null;
        }

        const result = await fetch(`/api/tasks/${params.id}`, { signal });
        if (result.status === 401) {
          router.replace("/login?session=inactive");
          return null;
        }
        if (result.status === 404) throw new Error("This task was not found or is no longer assigned to your account.");
        if (!result.ok) throw new Error("Task details could not be loaded. Please retry.");
        const taskBody = (await result.json()) as { task?: Task };
        if (!taskBody.task) throw new Error("Task details could not be loaded. Please retry.");
        return { user: meBody.user, task: taskBody.task };
      })
      .then((result) => {
        if (!result) return;
        setLoadError(null);
        setUser(result.user);
        setTask(result.task);
      })
      .catch((cause: unknown) => {
        if (cause instanceof Error && cause.name === "AbortError") return;
        setLoadError(cause instanceof Error ? cause.message : "TechTracker could not reach the server. Check your connection and retry.");
      })
      .finally(() => {
        if (!signal?.aborted) setIsLoading(false);
      });
  }, [params.id, router]);

  React.useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const start = async () => {
    setIsSubmitting(true);
    try {
      const response = await fetch(`/api/tasks/${params.id}/start`, { method: "POST" });
      const data = (await response.json().catch(() => ({}))) as {
        error?: string;
        assignment?: { id?: string; status?: string; startedAt?: string | null };
      };
      if (!response.ok || data.assignment?.status !== "IN_PROGRESS") {
        toast.error(data.error ?? "Task could not be started.");
        return;
      }
      toast.success("Task started");
      setTask((current) => current ? {
        ...current,
        assignments: current.assignments.map((assignment, index) =>
          assignment.id === data.assignment?.id || (!data.assignment?.id && index === 0)
            ? { ...assignment, status: data.assignment?.status ?? "IN_PROGRESS", startedAt: data.assignment?.startedAt ?? assignment.startedAt }
            : assignment,
        ),
      } : current);
      summaryRef.current?.focus();
    } catch {
      toast.error("Failed to start task");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        toast.error("File must be 5MB or less");
        return;
      }
      setAttachment(file);
      const url = URL.createObjectURL(file);
      setAttachmentPreview(url);
    }
  };

  const removeAttachment = () => {
    setAttachment(null);
    setAttachmentPreview(null);
  };

  const submit = async () => {
    if (!canSubmitTaskStatus(task?.assignments?.[0]?.status ?? "")) {
      return toast.error("Start the task before submitting your completion report.");
    }
    if (!draft.values.summary.trim()) {
      return toast.error("Completion summary is required.");
    }
    setIsSubmitting(true);
    setMessage("");
    try {
      const body = new FormData();
      body.set("summary", draft.values.summary);
      if (attachment) body.set("attachments", attachment);
      const response = await fetch(`/api/tasks/${params.id}/submit`, { method: "POST", body });
      const data = await response.json();
      if (response.ok) {
        setMessage("Completion report submitted successfully.");
        setMessageType("success");
        toast.success("Submitted");
        draft.clearDraft();
        setAttachment(null);
        setAttachmentPreview(null);
        await load();
      } else {
        setMessage(data.error || "Failed to submit");
        setMessageType("error");
        toast.error(data.error || "Failed to submit");
      }
    } catch {
      setMessage("Network error. Please try again.");
      setMessageType("error");
      toast.error("Network error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const openPreview = (url: string) => {
    setPreviewImage(url);
    setIsPreviewOpen(true);
  };

  if (!user || !task) {
    if (loadError) {
      return (
        <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10">
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            {loadError}
          </div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => { setLoadError(null); setIsLoading(true); void load(); }}>
            Retry loading task
          </Button>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8" role="status">
        <p className="text-sm text-muted-foreground">{isLoading ? "Loading task…" : "Task unavailable."}</p>
      </main>
    );
  }
  const assignment = task.assignments[0];
  if (!assignment) {
    return (
      <AppShell user={user} title={task.title} subtitle="Technical task / Detail and submission history">
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
          This task has no assignment available for your account.
        </div>
      </AppShell>
    );
  }
  // A task can only be submitted while it is in progress or awaiting revision.
  const canSubmit = canSubmitTaskStatus(assignment.status);
  const visibleRemarks = assignment.remarks.filter((remark) => remark.visibility !== "INTERNAL_STAFF_ONLY");
  const latestRemark = visibleRemarks[visibleRemarks.length - 1];

  return (
    <AppShell user={user} title={task.title} subtitle="Technical task / Detail and submission history">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-start">
        <div className="space-y-6">
          <section className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
            <CardHeader className="px-0 pb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>Task instructions</CardTitle>
                <StatusBadge status={assignment.status} />
              </div>
              <CardDescription>{task.category} · Due {formatSafeDate(task.deadline)}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-5 px-0 pb-0">
              {assignment.startedAt && (
                <p className="text-xs text-muted-foreground">Started {formatSafeDateTime(assignment.startedAt)}</p>
              )}
              <p className="whitespace-pre-wrap text-sm leading-6">{task.instructions}</p>
              {assignment.status === "RETURNED" && (
                <div role="status" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-destructive">
                  <p className="font-medium">Returned for revision</p>
                  {latestRemark && (
                    <p className="mt-1 whitespace-pre-wrap text-sm">{latestRemark.body}</p>
                  )}
                </div>
              )}
              {["ASSIGNED", "RETURNED"].includes(assignment.status) && (
                <Button className="min-h-11" onClick={start} disabled={isSubmitting}>
                  Start task
                </Button>
              )}
            </CardContent>
          </section>

          <section className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
            <CardHeader className="px-0 pb-4">
              <CardTitle>Completion Report</CardTitle>
              <CardDescription>Submit your work summary and optional attachment (≤5MB)</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 px-0 pb-0">
              <div className="space-y-2">
                <Label htmlFor="summary">Completion Summary</Label>
                <Textarea
                  id="summary"
                  ref={summaryRef}
                  className="min-h-36 rounded-lg"
                  value={draft.values.summary}
                  onChange={(e) => draft.setValues({ summary: e.target.value })}
                  placeholder="Describe what you completed, any issues encountered, and results..."
                />
              </div>

              <div className="space-y-2">
                <Label>Attachment (optional, ≤5MB)</Label>
                <div className="flex flex-col gap-2">
                  <div className="flex gap-2">
                    <Button variant="outline" onClick={() => document.getElementById("task-attachment")?.click()}>
                      <Upload className="size-4 mr-2" />
                      Choose File
                    </Button>
                    <input
                      id="task-attachment"
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      onChange={handleFileSelect}
                      className="hidden"
                    />
                  </div>
                  {attachmentPreview && (
                    <div className="flex items-center gap-3 rounded-lg border bg-muted p-3">
                      {attachmentPreview.startsWith("blob:") && attachment?.type.startsWith("image/") ? (
                        <Image src={attachmentPreview} alt="Preview" width={64} height={64} unoptimized className="h-16 w-16 rounded-md object-cover" />
                      ) : (
                        <File className="size-8 text-muted-foreground" />
                      )}
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{attachment?.name}</p>
                        <p className="text-sm text-muted-foreground">{((attachment?.size ?? 0) / 1024 / 1024).toFixed(2)} MB</p>
                      </div>
                      <Button variant="ghost" size="icon" onClick={removeAttachment}>
                        <X className="size-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </div>

              <Button className="w-full min-h-11" onClick={submit} disabled={isSubmitting || !canSubmit}>
                {isSubmitting && <Loader2 className="size-4 mr-2 animate-spin" />}
                Submit / Resubmit
              </Button>

              {!canSubmit && (
                <p className="text-sm text-muted-foreground">
                  {assignment.status === "ASSIGNED"
                    ? "Start the task before submitting your completion report."
                    : "This report has already been submitted. Wait for the coordinator's review."}
                </p>
              )}

              {message && (
                <div
                  role={messageType === "success" ? "status" : "alert"}
                  className={`flex items-center gap-2 rounded-lg p-3 text-sm ${
                    messageType === "success"
                      ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                      : "border border-destructive/40 bg-destructive/10 text-destructive"
                  }`}
                >
                  {messageType === "success" ? <CheckCircle2 className="size-4" /> : <CircleAlert className="size-4" />}
                  {message}
                </div>
              )}
            </CardContent>
          </section>
        </div>

        <div className="space-y-6">
          <section className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
            <CardHeader className="px-0 pb-4">
              <CardTitle>Remarks</CardTitle>
              <CardDescription>Coordinator feedback &amp; threaded remarks</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pb-0">
              {visibleRemarks.length === 0 ? (
                <p className="text-sm text-muted-foreground">No remarks yet. Feedback appears after coordinator review.</p>
              ) : (
                <div className="space-y-4">
                  {visibleRemarks.map((remark, index) => (
                    <div key={index} className="border-l-2 border-primary/50 pl-4">
                      <p className="text-xs text-muted-foreground">
                        {remark.author?.fullName ?? "Coordinator"} · {formatSafeDateTime(remark.createdAt)}
                      </p>
                      <p className="mt-1 whitespace-pre-wrap text-sm">{remark.body}</p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </section>

          <section className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
            <CardHeader className="px-0 pb-4">
              <CardTitle>Submission History</CardTitle>
              <CardDescription>Previous versions of your completion reports</CardDescription>
            </CardHeader>
            <CardContent className="px-0 pb-0">
              {assignment.submissions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No submissions yet.</p>
              ) : (
                <div className="space-y-3">
                  {assignment.submissions
                    .slice()
                    .sort((a, b) => b.version - a.version)
                    .map((submission) => {
                      const attachments = normalizeTaskAttachments(submission.attachmentKeys);
                      return (
                        <div key={submission.id} className="rounded-lg border border-border bg-muted/50 p-4">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">Version {submission.version}</span>
                            <span className="text-xs text-muted-foreground">
                              {formatSafeDateTime(submission.submittedAt)}
                            </span>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap text-sm">{submission.summary}</p>
                          {attachments.length > 0 && (
                            <div className="mt-3 flex flex-wrap gap-2">
                              {attachments.map((att) => (
                                <Button
                                  key={att.key}
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => openPreview(att.key)}
                                >
                                  {att.isImage ? <ImageIcon className="size-3 mr-1" /> : <File className="size-3 mr-1" />}
                                  {att.name}
                                </Button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              )}
            </CardContent>
          </section>
        </div>

        <Dialog open={isPreviewOpen} onOpenChange={setIsPreviewOpen}>
          <DialogContent className="max-w-2xl max-h-[90dvh]">
            <DialogHeader>
              <DialogTitle>Attachment Preview</DialogTitle>
            </DialogHeader>
            <div className="p-2">
              <EvidencePreview fileKey={previewImage} alt="Submission attachment preview" />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setIsPreviewOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
  );
}
