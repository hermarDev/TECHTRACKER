"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowRight,
  ClipboardCheck,
} from "lucide-react";
import type { Role, TaskAssignmentStatus } from "@/lib/types";
import { formatSafeDate } from "@/lib/task-format";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { SmartDutyClock } from "@/components/attendance/SmartDutyClock";
import { isActiveAccountStatus } from "@/lib/ux/workflow";

const ACTIONABLE_TASK_STATUSES: TaskAssignmentStatus[] = ["ASSIGNED", "IN_PROGRESS", "RETURNED"];

type User = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  status?: string;
  studentIdNo?: string | null;
  section?: string | null;
  requiredHours?: number;
  preOjtCompleted?: boolean;
};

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
  const [user, setUser] = React.useState<User | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [taskAssignments, setTaskAssignments] = React.useState<TaskAssignment[]>([]);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [reloadKey, setReloadKey] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoadError(null);
      try {
        const meResponse = await fetch("/api/auth/me");
        if (meResponse.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!meResponse.ok) throw new Error("Authentication failed.");
        const meData = (await meResponse.json()) as { user: User };
        if (!isActiveAccountStatus(meData.user.status)) {
          router.replace("/login?session=inactive");
          return;
        }
        const [profileResponse, tasksResponse, notificationsResponse] = await Promise.all([
          fetch("/api/profile"),
          fetch("/api/tasks?page=1&pageSize=50"),
          fetch("/api/notifications?page=1&pageSize=50"),
        ]);
        if (cancelled) return;
        if ([profileResponse, tasksResponse, notificationsResponse].some((response) => response.status === 401)) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!tasksResponse.ok) throw new Error("Your task assignments could not be loaded. Please retry.");

        let fullUser = meData.user;
        if (profileResponse.ok) {
          const profile = (await profileResponse.json()) as { user: Partial<User> };
          fullUser = { ...fullUser, ...profile.user };
        }
        setUser(fullUser);

        const allAssignments: TaskAssignment[] = [];
        const collect = (tasks: TaskPageItem[]) => {
          for (const task of tasks) {
            for (const assignment of task.assignments ?? []) {
              allAssignments.push({
                id: assignment.id,
                status: assignment.status,
                task: { id: task.id, title: task.title, category: task.category, deadline: task.deadline },
              });
            }
          }
        };
        if (tasksResponse.ok) {
          const firstPage = (await tasksResponse.json()) as { items?: TaskPageItem[]; total?: number; pageSize?: number };
          const tasks = firstPage.items ?? [];
          collect(tasks);
          const total = firstPage.total ?? tasks.length;
          const pageSize = firstPage.pageSize ?? 50;
          let fetched = tasks.length;
          let page = 2;
          while (fetched < total) {
            const response = await fetch("/api/tasks?page=" + page + "&pageSize=" + pageSize);
            if (response.status === 401) {
              router.replace("/login?session=inactive");
              return;
            }
            if (!response.ok) break;
            const data = (await response.json()) as { items?: TaskPageItem[] };
            const batch = data.items ?? [];
            if (batch.length === 0) break;
            collect(batch);
            fetched += batch.length;
            page += 1;
          }
        }
        setTaskAssignments(allAssignments);

        if (notificationsResponse.ok) {
          const data = (await notificationsResponse.json()) as {
            unread?: number;
            data?: Array<{ isRead: boolean }>;
            items?: Array<{ isRead: boolean }>;
          };
          if (typeof data.unread === "number") setUnread(data.unread);
          else setUnread((data.data ?? data.items ?? []).filter((notification) => !notification.isRead).length);
        }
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
  }, [reloadKey, router]);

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
      unreadNotifications={unread}
      title="Your Pre-OJT progress"
      subtitle={"Track attendance, technical tasks and accreditation" + (user.section ? " — " + user.section : "")}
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
