"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  ClipboardCheck,
  Laptop,
  MessageSquare,
} from "lucide-react";
import type { Role, TaskAssignmentStatus } from "@/lib/types";
import { formatSafeDate } from "@/lib/task-format";
import { toast } from "sonner";
import { AppShell } from "@/components/shell/AppShell";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { SmartDutyClock } from "@/components/attendance/SmartDutyClock";

const QUICK_LINKS = [
  { href: "/attendance", label: "Time In / Time Out", icon: CalendarClock, description: "Photo-assisted attendance punch" },
  { href: "/tasks", label: "My Tasks", icon: ClipboardCheck, description: "Start, document and resubmit assigned tasks" },
  { href: "/inspections", label: "Lab Audit", icon: Laptop, description: "Room-by-unit condition checklist" },
  { href: "/messages", label: "Messages", icon: MessageSquare, description: "Coordinate with your Pre-OJT coordinator" },
] as const;

const OPEN_TASK_STATUSES: TaskAssignmentStatus[] = ["ASSIGNED", "IN_PROGRESS", "SUBMITTED", "RETURNED"];

type User = {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  studentIdNo?: string | null;
  section?: string | null;
  requiredHours?: number;
  preOjtCompleted?: boolean;
};

type TaskAssignment = {
  id: string;
  status: string;
  task: { title: string; category: string; deadline: string };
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

  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const meResponse = await fetch("/api/auth/me");
        if (meResponse.status === 401) {
          router.replace("/login");
          return;
        }
        if (!meResponse.ok) throw new Error("Authentication failed.");
        const meData = (await meResponse.json()) as { user: User };
        const [profileResponse, tasksResponse, notificationsResponse] = await Promise.all([
          fetch("/api/profile"),
          fetch("/api/tasks?page=1&pageSize=50"),
          fetch("/api/notifications?page=1&pageSize=50"),
        ]);
        if (cancelled) return;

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
                task: { title: task.title, category: task.category, deadline: task.deadline },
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
              router.replace("/login");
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
        toast.error(error instanceof Error ? error.message : "Failed to load dashboard.");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [router]);

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8" role="status">
        <p className="text-sm text-muted-foreground">Loading student dashboard…</p>
      </main>
    );
  }

  const activeTasks = taskAssignments.filter((assignment) => OPEN_TASK_STATUSES.includes(assignment.status as TaskAssignmentStatus));

  return (
    <AppShell
      user={{ id: user.id, fullName: user.fullName, email: user.email, role: user.role, studentIdNo: user.studentIdNo, section: user.section }}
      unreadNotifications={unread}
      title="Your Pre-OJT progress"
      subtitle={"Track attendance, technical tasks and accreditation" + (user.section ? " — " + user.section : "")}
    >
      <div className="grid min-w-0 gap-6">
        <SmartDutyClock
          studentId={user.id}
          requiredHours={user.requiredHours ?? 100}
          preOjtCompleted={user.preOjtCompleted}
        />

        <section aria-label="Active tasks" className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-border bg-card p-5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <ClipboardCheck className="size-4 text-primary" aria-hidden="true" />
              Active Tasks
            </h2>
            <Link href="/tasks" className="-mr-2 inline-flex min-h-11 items-center px-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
              View all
            </Link>
          </div>
          <p className="text-sm text-muted-foreground">Assigned, in-progress, submitted or returned assignments.</p>
          {activeTasks.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">No active task assignments yet. New assignments will appear here.</p>
          ) : (
            <ul className="divide-y divide-border">
              {activeTasks.slice(0, 5).map((assignment) => (
                <li key={assignment.id} className="flex min-w-0 flex-col items-start gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:justify-between">
                  <div className="min-w-0 w-full sm:w-auto sm:flex-1">
                    <p className="truncate text-sm font-medium">{assignment.task.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {assignment.task.category} · Due {formatSafeDate(assignment.task.deadline)}
                    </p>
                  </div>
                  <StatusBadge status={assignment.status} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Quick links">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {QUICK_LINKS.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className="group flex min-h-24 flex-col justify-between rounded-xl border border-border bg-card px-4 py-4 shadow-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Icon className="size-4 text-primary" aria-hidden="true" />
                    {item.label}
                  </span>
                  <span className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                    <span className="line-clamp-2">{item.description}</span>
                    <ArrowRight className="size-3.5 shrink-0 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </AppShell>
  );
}
