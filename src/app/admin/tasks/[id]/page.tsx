"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { EvidencePreview } from "@/components/shell/EvidencePreview";
import { KeyValue } from "@/components/shell/KeyValue";
import { SectionCard } from "@/components/shell/SectionCard";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { formatSafeDateTime, normalizeTaskAttachments, type RawAttachmentEntry } from "@/lib/task-format";
import { toast } from "sonner";
import { File, Image as ImageIcon, CheckCircle2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { InlineError } from "@/components/shell/InlineError";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { useWorkspaceSession } from "@/lib/workspace-session";

type User = { id: string; fullName: string; email: string; role: "ADMIN" | "SUPERADMIN" };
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
  student: { id: string; fullName: string; studentIdNo?: string | null };
  submissions: Submission[];
  remarks: Remark[];
  startedAt?: string | null;
  acceptedAt?: string | null;
};
type Task = {
  title: string;
  instructions: string;
  category: string;
  deadline: string;
  createdById: string;
  assignments: Assignment[]
};

export default function AdminTaskDetailPage() {
  const params = useParams<{ id: string }>();
  const { user: sessionUser } = useWorkspaceSession();
  const user = sessionUser && (sessionUser.role === "ADMIN" || sessionUser.role === "SUPERADMIN")
    ? (sessionUser as User)
    : null;
  const [loadedTask, setLoadedTask] = React.useState<{ routeId: string; task: Task } | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [reloadKey, setReloadKey] = React.useState(0);
  const [remarks, setRemarks] = React.useState<Record<string, string>>({});
  const [remarkErrors, setRemarkErrors] = React.useState<Record<string, string>>({});
  const [notes, setNotes] = React.useState<Record<string, string>>({});
  const [previewImage, setPreviewImage] = React.useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = React.useState(false);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const result = await fetch(`/api/tasks/${params.id}`, { signal });
        if (!result.ok) throw new Error("Failed to load task");
        const detail = (await result.json()) as { task: Task };
        if (signal.aborted) return;
        setLoadedTask({ routeId: params.id, task: detail.task });
        setLoadError(false);
      } catch {
        if (!signal.aborted) {
          setLoadError(true);
          toast.error("Failed to load task");
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [params.id, reloadKey]);

  const review = async (assignmentId: string, status: "ACCEPTED" | "RETURNED") => {
    const studentRemark = remarks[assignmentId] ?? "";
    const internalNote = notes[assignmentId] ?? "";

    if (status === "RETURNED" && !studentRemark.trim()) {
      setRemarkErrors((old) => ({
        ...old,
        [assignmentId]: "Student-visible return remarks are mandatory.",
      }));
      return;
    }
    setRemarkErrors((old) => ({ ...old, [assignmentId]: "" }));

    try {
      const response = await fetch(`/api/tasks/${params.id}/review`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignmentId, status, studentRemark, internalNote }),
      });
      if (response.ok) {
        toast.success(`Task ${status.toLowerCase()}`);
        setReloadKey((key) => key + 1);
      } else {
        const body = await response.json();
        toast.error(body.error || "Failed to review");
      }
    } catch {
      toast.error("Network error");
    }
  };

  const openPreview = (url: string) => {
    setPreviewImage(url);
    setIsPreviewOpen(true);
  };

  const task = loadedTask?.routeId === params.id ? loadedTask.task : null;
  if (!user || !task) {
    return (
      <main className="p-8">
        {loadError ? (
          <EmptyState kind="error" title="Task review unavailable" />
        ) : (
          <EmptyState kind="loading" title="Loading task review" />
        )}
      </main>
    );
  }

  return (
    <AppShell user={user} title={task.title} subtitle="Student-visible return remarks and private staff notes">
      <div className="space-y-4">
        {task.assignments.length === 0 ? (
          <EmptyState kind="empty" title="No student assignments" description="This task has no submissions to review" />
        ) : task.assignments.map((assignment) => (
          <SectionCard key={assignment.id} title={assignment.student.fullName} action={<StatusBadge status={assignment.status} />} contentClassName="space-y-4">
              <dl className="grid gap-3 sm:grid-cols-3">
                <KeyValue label="Student ID" value={assignment.student.studentIdNo ?? "—"} valueClassName="font-mono tabular-ledger" />
                <KeyValue label="Task category" value={task.category} />
                <KeyValue label="Deadline" value={formatSafeDateTime(task.deadline)} valueClassName="font-mono tabular-ledger" />
              </dl>

              <Separator />

              <div className="space-y-2">
                <p className="font-medium">Latest Submission</p>
                <div className="rounded-lg border bg-muted p-4">
                  {assignment.submissions.length > 0 ? (
                    <>
                      <p className="whitespace-pre-wrap text-sm">{assignment.submissions[0].summary}</p>
                      {(() => {
                        const attachments = normalizeTaskAttachments(assignment.submissions[0].attachmentKeys);
                        if (attachments.length === 0) return null;
                        return (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {attachments.map((att) => (
                              <Button
                                key={att.key}
                                type="button"
                                variant="outline"
                                className="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left"
                                onClick={() => openPreview(att.key)}
                              >
                                {att.isImage ? <ImageIcon className="size-4" aria-hidden="true" /> : <File className="size-4" aria-hidden="true" />}
                                <span className="min-w-0 wrap-anywhere">{att.name}</span>
                              </Button>
                            ))}
                          </div>
                        );
                      })()}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">No submission yet.</p>
                  )}
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor={`remarks-${assignment.id}`}>Student-visible return remarks (required on return)</Label>
                  <Textarea
                    id={`remarks-${assignment.id}`}
                    value={remarks[assignment.id] ?? ""}
                    onChange={(e) => {
                      setRemarks((old) => ({ ...old, [assignment.id]: e.target.value }));
                      setRemarkErrors((old) => ({ ...old, [assignment.id]: "" }));
                    }}
                    placeholder="Enter remarks visible to the student"
                    rows={3}
                    aria-invalid={Boolean(remarkErrors[assignment.id])}
                    aria-describedby={
                      remarkErrors[assignment.id]
                        ? `remarks-${assignment.id}-error`
                        : undefined
                    }
                  />
                  {remarkErrors[assignment.id] && (
                    <InlineError
                      message={remarkErrors[assignment.id]}
                      id={`remarks-${assignment.id}-error`}
                    />
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`notes-${assignment.id}`}>Private staff-only notes</Label>
                  <Textarea
                    id={`notes-${assignment.id}`}
                    value={notes[assignment.id] ?? ""}
                    onChange={(e) => setNotes((old) => ({ ...old, [assignment.id]: e.target.value }))}
                    placeholder="Enter private notes for staff only"
                    rows={3}
                  />
                </div>
              </div>

              <div className="flex gap-2">
                <Button
                  type="button"
                  className="min-h-11"
                  onClick={() => void review(assignment.id, "ACCEPTED")}
                  disabled={assignment.status === "ACCEPTED"}
                >
                  <CheckCircle2 className="size-4 mr-1" />
                  Accept
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  onClick={() => void review(assignment.id, "RETURNED")}
                  disabled={assignment.status === "RETURNED"}
                >
                  <AlertTriangle className="size-4 mr-1" />
                  Return
                </Button>
              </div>

              <div className="space-y-2">
                <p className="font-medium">Remarks History</p>
                {assignment.remarks.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No remarks yet.</p>
                ) : (
                  <div className="space-y-3">
                    {assignment.remarks.map((remark, index) => (
                      <div key={index} className="rounded-lg border bg-muted p-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium">
                            {remark.visibility === "STUDENT_VISIBLE" ? (
                              <Badge variant="secondary" className="bg-primary/10 text-primary">Student Visible</Badge>
                            ) : (
                              <Badge variant="secondary" className="bg-warning-surface/10 text-warning">Internal Only</Badge>
                            )}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {remark.author?.fullName ?? "Technical Staff"} · {formatSafeDateTime(remark.createdAt)}
                          </span>
                        </div>
                        <p className="mt-2 whitespace-pre-wrap text-sm">{remark.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <Separator />

              <div className="space-y-2">
                <p className="font-medium">Submission History</p>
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
                        <div key={submission.id} className="rounded-lg border bg-muted p-4">
                          <div className="flex items-center justify-between">
                            <span className="font-medium">Version {submission.version}</span>
                            <span className="text-sm text-muted-foreground">
                              {formatSafeDateTime(submission.submittedAt)}
                            </span>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap text-sm">{submission.summary}</p>
                          {attachments.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              {attachments.map((att) => (
                                <Button
                                  key={att.key}
                                  type="button"
                                  variant="outline"
                                  className="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left"
                                  onClick={() => openPreview(att.key)}
                                >
                                  {att.isImage ? <ImageIcon className="size-4" aria-hidden="true" /> : <File className="size-4" aria-hidden="true" />}
                                  <span className="min-w-0 wrap-anywhere">{att.name}</span>
                                </Button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                      })}
                  </div>
                )}
              </div>
          </SectionCard>
        ))}

        <Dialog open={isPreviewOpen} onOpenChange={setIsPreviewOpen}>
      <DialogContent className="max-w-2xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Attachment Preview</DialogTitle>
            </DialogHeader>
            <div className="p-2">
              <EvidencePreview fileKey={previewImage} alt="Submission attachment preview" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setIsPreviewOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </AppShell>
  );
}
