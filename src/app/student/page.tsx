"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowRight,
  ClipboardCheck,
} from "lucide-react";
import type { TaskAssignmentStatus } from "@/lib/types";
import { formatSafeDate } from "@/lib/task-format";
import { preOjtRecordHref } from "@/lib/pre-ojt-records";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { SmartDutyClock } from "@/components/attendance/SmartDutyClock";
import { buttonVariants } from "@/components/ui/button";
import { useWorkspaceSession } from "@/lib/workspace-session";

const ACTIONABLE_TASK_STATUSES: TaskAssignmentStatus[] = ["ASSIGNED", "IN_PROGRESS", "RETURNED"];

type TaskAssignment = {
  id: string;
  status: string;
  task: { id: string; title: string; category: string; deadline: string };
};

type TaskPageItem = {
  id: string;
  title: string;
  category: string;
  deadline: string;
  assignments?: Array<{ id: string; status: string }>;
};

export default function StudentDashboardPage() {
  const router = useRouter();
  const { user: sessionUser, error: sessionError } = useWorkspaceSession();
  const [tasksReady, setTasksReady] = React.useState(false);
  const [taskAssignments, setTaskAssignments] = React.useState<TaskAssignment[]>([]);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);

  React.useEffect(() => {
    if (sessionError) {
      router.replace("/login?session=inactive");
      return;
    }
    if (!sessionUser) return;
    if (sessionUser.status && sessionUser.status !== "ACTIVE") {
      router.replace("/login?session=inactive");
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoadError(null);
      try {
        const tasksResponse = await fetch("/api/tasks?activeOnly=true&page=1&pageSize=50");
        if (cancelled) return;
        if (tasksResponse.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!tasksResponse.ok) throw new Error("Your task assignments could not be loaded. Please retry.");

        const { items } = (await tasksResponse.json()) as { items?: TaskPageItem[] | null };
        if (cancelled) return;
        setTaskAssignments((items ?? []).flatMap(({ id, title, category, deadline, assignments }) =>
          (assignments ?? []).map((assignment) => ({
            id: assignment.id,
            status: assignment.status,
            task: { id, title, category, deadline },
          })),
        ));
        setTasksReady(true);
      } catch (error) {
        if (!cancelled) {
          const message = error instanceof Error ? error.message : "Failed to load dashboard.";
          setLoadError(message);
          toast.error(message);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadKey, router, sessionUser, sessionError]);

  const user = sessionUser && tasksReady ? sessionUser : null;

  if (!user) {
    if (loadError) {
      return (
        <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10">
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
            {loadError}
          </div>
          <button
            type="button"
            className="min-h-11 rounded-md border border-border px-4 text-sm font-medium hover:bg-muted"
            onClick={() => setReloadKey((current) => current + 1)}
          >
            Retry loading dashboard
          </button>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8" role="status">
        <p className="text-sm text-muted-foreground">Loading student dashboard…</p>
      </main>
    );
  }

  const activeTasks = taskAssignments.filter((assignment) => ACTIONABLE_TASK_STATUSES.includes(assignment.status as TaskAssignmentStatus));

  return (
    <AppShell
      user={{ id: user.id, fullName: user.fullName, email: user.email, role: user.role, studentIdNo: user.studentIdNo, section: user.section }}
      title="Your Pre-OJT progress"
      subtitle={"Track attendance, technical tasks and accreditation" + (user.section ? " — " + user.section : "")}
      actions={<Link href={preOjtRecordHref("daily-time-record")} className={buttonVariants({ variant: "outline", className: "min-h-11" })}>Pre-OJT records</Link>}
    >
      <div className="grid min-w-0 items-start gap-6 xl:grid-cols-[minmax(0,1.65fr)_minmax(18rem,0.85fr)]">
        <SmartDutyClock
          studentId={user.id}
          requiredHours={user.requiredHours ?? 100}
          preOjtCompleted={user.preOjtCompleted}
          variant="compact"
          showRecentAttendance={false}
        />

        <section aria-label="Tasks requiring attention" className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <ClipboardCheck className="size-4 text-primary" aria-hidden="true" />
              Tasks requiring attention
            </h2>
            <Link href="/tasks" className="-mr-2 inline-flex min-h-11 items-center gap-1 px-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
              View all <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
          {activeTasks.length === 0 ? (
            <EmptyState kind="empty" title="No tasks need your attention right now" />
          ) : (
            <ul className="divide-y divide-border">
              {activeTasks.slice(0, 5).map((assignment) => (
                <li key={assignment.id} className="min-w-0 py-3 first:pt-0 last:pb-0">
                  <Link
                    href={`/tasks/${assignment.task.id}`}
                    className="flex min-h-11 min-w-0 flex-col items-start justify-between gap-2 rounded-md py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0 w-full sm:w-auto sm:flex-1">
                      <p className="truncate text-sm font-medium">{assignment.task.title}</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {assignment.task.category} · Due {formatSafeDate(assignment.task.deadline)}
                      </p>
                    </div>
                    <span className="inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-semibold text-primary">
                      {assignment.status === "ASSIGNED" ? "Start" : assignment.status === "IN_PROGRESS" ? "Continue" : "Revise"}
                      <ArrowRight className="size-4" aria-hidden="true" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
