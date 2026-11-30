"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { BellRing, CheckCheck, CheckCircle2, CircleAlert, MailOpen } from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { formatMandaueDateTime } from "@/lib/time";

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  isRead: boolean;
  createdAt: string;
};

type NotificationFilter = "ALL" | "UNREAD" | "ESCALATION" | "ATTENDANCE" | "SYSTEM";

const NOTIFICATION_FILTERS: { value: NotificationFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "UNREAD", label: "Unread" },
  { value: "ESCALATION", label: "Escalations" },
  { value: "ATTENDANCE", label: "Attendance" },
  { value: "SYSTEM", label: "System" },
];

const TYPE_LABELS: Record<string, string> = {
  ASSIGNMENT: "Assignment",
  TASK_REVIEW: "Task Review",
  ATTENDANCE: "Attendance",
  INSPECTION: "Inspection",
  MESSAGE: "Message",
  ESCALATION: "Escalation",
  SYSTEM_ALERT: "System Alert",
};

export default function NotificationsPage() {
  const router = useRouter();
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role; status?: string } | null>(null);
  const [rows, setRows] = React.useState<Notification[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [categoryFilter, setCategoryFilter] = React.useState<NotificationFilter>("ALL");
  const [unread, setUnread] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const unreadOnly = categoryFilter === "UNREAD";

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const meRes = await fetch("/api/auth/me");
      if (meRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!meRes.ok) throw new Error("Your account could not be verified.");
      const meBody = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role; status?: string } };
      if (!isActiveAccountStatus(meBody.user.status)) {
        router.replace("/login?session=inactive");
        return;
      }
      setUser(meBody.user);
    } catch {
      setError("TechTracker could not reach the server. Check your connection and retry.");
    }
  }, [router]);

  const loadNotifications = React.useCallback(
    async (targetPage: number, targetSize: number, unreadOnlyFilter: boolean) => {
      setIsLoading(true);
      setError(null);
      const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
      if (unreadOnlyFilter) params.set("unreadOnly", "true");
      try {
        const res = await fetch("/api/notifications?" + params.toString());
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!res.ok) throw new Error("Notifications could not be loaded. Please retry.");
        const body = (await res.json()) as {
          data: Notification[];
          page: number;
          pageSize: number;
          total: number;
          unread: number;
        };
        setRows(body.data);
        setPage(body.page);
        setPageSize(body.pageSize);
        setTotal(body.total);
        setUnread(body.unread);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : "Notifications could not be loaded.";
        setError(message);
        toast.error(message);
      } finally {
        setIsLoading(false);
      }
    },
    [router],
  );

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

  React.useEffect(() => {
    if (!user) return;
    const loadData = async () => {
      void loadNotifications(page, pageSize, unreadOnly);
    };
    loadData();
  }, [loadNotifications, page, pageSize, unreadOnly, user]);

  const markRead = async (ids: string[], all = false) => {
    if (!all && ids.length === 0) return;
    setBusy(true);
    try {
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(all ? { all: true } : { ids }),
      });
      const body = (await res.json()) as { error?: string; markedRead?: number };
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!res.ok) {
        toast.error(body.error ?? "Notifications could not be marked as read.");
        return;
      }
      toast.success(
        body.markedRead === 1 ? "Notification marked as read." : `${body.markedRead ?? 0} notifications marked as read.`,
      );
      await loadNotifications(page, pageSize, unreadOnly);
    } catch {
      toast.error("Notifications could not be marked as read. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  if (!user) {
    if (error) {
      return (
        <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10">
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{error}</div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>
            Retry loading notifications
          </Button>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading notifications…</p>
      </main>
    );
  }

  // The alerts API returns the newest entries per page; the unread filter is applied
  const visible = rows.filter((notification) => {
    if (categoryFilter === "UNREAD") return !notification.isRead;
    if (categoryFilter === "ESCALATION") return notification.type === "ESCALATION";
    if (categoryFilter === "ATTENDANCE") return notification.type === "ATTENDANCE";
    if (categoryFilter === "SYSTEM") return notification.type === "SYSTEM_ALERT";
    return true;
  });

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Notifications"
      subtitle="Assignment, attendance, inspection, and escalation notices"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-5 shadow-xs [&_button]:max-w-full [&_button]:whitespace-normal">
          <div className="flex items-center gap-3">
            <BellRing className="size-5 text-muted-foreground" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold">
                <span className="tabular-ledger">{unread}</span> unread ·{" "}
                <span className="tabular-ledger">{total}</span> total notices
              </p>
              <p className="text-xs text-muted-foreground">Newest first — open a notice to follow its deep link.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Filter notifications by category">
              {NOTIFICATION_FILTERS.map((filter) => (
                <Button
                  key={filter.value}
                  type="button"
                  size="sm"
                  variant={categoryFilter === filter.value ? "secondary" : "outline"}
                  aria-pressed={categoryFilter === filter.value}
                  className="min-h-11"
                  onClick={() => { setPage(1); setCategoryFilter(filter.value); }}
                >
                  {filter.label}
                </Button>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11"
              disabled={busy || unread === 0}
              onClick={() => void markRead([], true)}
            >
              <CheckCheck className="size-4" />
              Mark all as read
            </Button>
          </div>
        </section>

        <section aria-label="Notification inbox" className="grid gap-3">
          {error ? (
            <div role="alert" className="grid justify-items-center gap-3 py-12 text-center">
              <p className="text-sm text-destructive">{error}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void loadNotifications(page, pageSize, unreadOnly)}>
                Retry loading notifications
              </Button>
            </div>
          ) : isLoading ? (
            <p className="py-12 text-center text-sm text-muted-foreground" role="status">Loading notifications…</p>
          ) : visible.length === 0 ? (
            <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground shadow-xs">
              {categoryFilter === "UNREAD"
                ? "No unread notifications — you are all caught up."
                : categoryFilter === "ALL"
                  ? "No notifications yet. Activity notices will appear here as your duty records are processed."
                  : `No ${NOTIFICATION_FILTERS.find((filter) => filter.value === categoryFilter)?.label.toLowerCase()} notifications yet.`}
            </p>
          ) : (
            visible.map((notification) => (
              <article
                key={notification.id}
                className={`grid grid-cols-[minmax(0,1fr)] gap-2 rounded-xl border bg-card p-5 shadow-xs [&_a]:max-w-full [&_a]:whitespace-normal [&_button]:max-w-full [&_button]:whitespace-normal ${
                  notification.isRead ? "border-border" : "border-primary/30 bg-primary/[0.04]"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {!notification.isRead && (
                    <span aria-label="Unread" className="size-2 shrink-0 rounded-full bg-primary" />
                  )}
                  <StatusBadge status={notification.type} label={TYPE_LABELS[notification.type] ?? notification.type} />
                  <span className="text-xs tabular-ledger text-muted-foreground">
                    {formatMandaueDateTime(notification.createdAt)}
                  </span>
                </div>
                <p className={`text-sm ${notification.isRead ? "font-medium" : "font-semibold"}`}>
                  {notification.title}
                </p>
                <p className="text-sm text-muted-foreground">{notification.body}</p>
                <div className="flex flex-wrap gap-2">
                  {notification.link && (
                    <Link
                      href={notification.link}
                      className={`${buttonVariants({ variant: "outline", size: "sm" })} min-h-11`}
                      onClick={() => {
                        if (!notification.isRead) void markRead([notification.id]);
                      }}
                    >
                      Open linked record
                    </Link>
                  )}
                  {!notification.isRead && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => void markRead([notification.id])}
                    >
                      <MailOpen className="size-4" />
                      Mark as read
                    </Button>
                  )}
                </div>
              </article>
            ))
          )}
        </section>

        <section className="min-w-0 max-w-full rounded-xl border border-border bg-card p-4 shadow-xs [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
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
        </section>

        <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
          <CheckCircle2 />
          <AlertTitle>Delivery note</AlertTitle>
          <AlertDescription>
            Escalation rulings and attendance decisions also notify you here. Messages between students and
            coordinators stay inside the Messages screen.
          </AlertDescription>
        </Alert>
      </div>
    </AppShell>
  );
}
