"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, BellRing, CheckCheck, CheckCircle2, CircleAlert } from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { formatMandaueDateTime } from "@/lib/time";
import { useWorkspaceSession } from "@/lib/workspace-session";

type Notification = {
  id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  isRead: boolean;
  createdAt: string;
};
type NotificationPageResult =
  | { kind: "category"; data: Notification[]; unread: number; allTotal: number }
  | { kind: "page"; data: Notification[]; page: number; pageSize: number; total: number; unread: number };

const NOTIFICATION_FILTERS = [
  ["ALL", "All"],
  ["UNREAD", "Unread"],
  ["ATTENDANCE", "Attendance"],
  ["TASKS", "Tasks"],
  ["INSPECTIONS", "Inspections"],
  ["ESCALATION", "Escalations"],
  ["SYSTEM", "System"],
] as const;
type NotificationFilter = (typeof NOTIFICATION_FILTERS)[number][0];

function isCategoryFilter(filter: NotificationFilter) {
  return filter !== "ALL" && filter !== "UNREAD";
}

const TYPE_LABELS: Record<string, string> = {
  ASSIGNMENT: "Assignment",
  TASK_REVIEW: "Task Review",
  ATTENDANCE: "Attendance",
  INSPECTION: "Inspection",
  MESSAGE: "Message",
  ESCALATION: "Escalation",
  SYSTEM_ALERT: "System Alert",
};

function manilaDateKey(value: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: "year" | "month" | "day") => parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function safeInternalHref(value: string | null): string | null {
  if (!value?.startsWith("/") || value.startsWith("//")) return null;
  try {
    const base = "https://techtracker.invalid";
    const url = new URL(value, base);
    return url.origin === base ? `${url.pathname}${url.search}${url.hash}` : null;
  } catch {
    return null;
  }
}

function filterNotifications(rows: Notification[], filter: NotificationFilter): Notification[] {
  if (filter === "ATTENDANCE") return rows.filter((notification) => notification.type === "ATTENDANCE");
  if (filter === "TASKS") return rows.filter((notification) => notification.type === "ASSIGNMENT" || notification.type === "TASK_REVIEW");
  if (filter === "INSPECTIONS") return rows.filter((notification) => notification.type === "INSPECTION");
  if (filter === "ESCALATION") return rows.filter((notification) => notification.type === "ESCALATION");
  if (filter === "SYSTEM") return rows.filter((notification) => notification.type === "SYSTEM_ALERT");
  return rows;
}

function useManilaTodayKey(): string {
  return React.useSyncExternalStore(
    React.useCallback((onChange) => {
      const timer = window.setInterval(onChange, 60_000);
      window.addEventListener("focus", onChange);
      return () => {
        window.clearInterval(timer);
        window.removeEventListener("focus", onChange);
      };
    }, []),
    () => manilaDateKey(new Date().toISOString()),
    () => "",
  );
}

export default function NotificationsPage() {
  return (
    <React.Suspense fallback={<main className="p-6 text-sm text-muted-foreground">Loading notifications…</main>}>
      <NotificationsContent />
    </React.Suspense>
  );
}

function NotificationsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const filterParam = searchParams.get("filter");
  const notificationFilter = NOTIFICATION_FILTERS.find(([filter]) => filter.toLowerCase() === filterParam)?.[0] ?? "ALL";
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role; status?: string } | null>(null);
  const [rows, setRows] = React.useState<Notification[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [allTotal, setAllTotal] = React.useState(0);
  const [previousFilter, setPreviousFilter] = React.useState(notificationFilter);
  const todayKey = useManilaTodayKey();
  const { unreadCount: unread, setUnreadCount: setUnread } = useWorkspaceSession();
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [isLoading, setIsLoading] = React.useState(true);
  const [allNotifications, setAllNotifications] = React.useState<Notification[] | null>(null);
  const [refreshKey, setRefreshKey] = React.useState(0);

  if (previousFilter !== notificationFilter) {
    setPreviousFilter(notificationFilter);
    setPage(1);
    setError(null);
    setIsLoading(!isCategoryFilter(notificationFilter) || allNotifications === null);
  }

  function changeFilter(filter: NotificationFilter) {
    if (filter === notificationFilter) return;
    const url = new URL(window.location.href);
    if (filter === "ALL") url.searchParams.delete("filter");
    else url.searchParams.set("filter", filter.toLowerCase());
    window.history.pushState(null, "", url);
  }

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

  const fetchNotifications = React.useCallback(
    async (targetPage: number, targetSize: number, filter: NotificationFilter, signal: AbortSignal) => {
      await Promise.resolve();
      if (signal.aborted) return null;
      const fetchPage = async (pageNumber: number, pageSize: number, unreadOnly = false) => {
        const params = new URLSearchParams({ page: String(pageNumber), pageSize: String(pageSize) });
        if (unreadOnly) params.set("unreadOnly", "true");
        const res = await fetch("/api/notifications?" + params.toString(), { signal });
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          throw new Error("Your session has expired.");
        }
        if (!res.ok) throw new Error("Notifications could not be loaded. Please retry.");
        return await res.json() as {
          data: Notification[];
          page: number;
          pageSize: number;
          total: number;
          unread: number;
        };
      };

      if (isCategoryFilter(filter)) {
        const firstPage = await fetchPage(1, 50);
        let allRows = firstPage.data;
        const pageCount = Math.ceil(firstPage.total / firstPage.pageSize);
        for (let batchStart = 2; batchStart <= pageCount; batchStart += 4) {
          const batchEnd = Math.min(batchStart + 3, pageCount);
          const pages = await Promise.all(
            Array.from({ length: batchEnd - batchStart + 1 }, (_, index) => fetchPage(batchStart + index, 50)),
          );
          allRows = allRows.concat(...pages.map((result) => result.data));
        }
        return { kind: "category", data: allRows, unread: firstPage.unread, allTotal: firstPage.total } satisfies NotificationPageResult;
      }

      const body = await fetchPage(targetPage, targetSize, filter === "UNREAD");
      if (signal.aborted) return null;
      return { kind: "page", ...body } satisfies NotificationPageResult;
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
    if (isCategoryFilter(notificationFilter) && allNotifications !== null) return;
    const controller = new AbortController();
    void fetchNotifications(page, pageSize, notificationFilter, controller.signal)
      .then((result) => {
        if (!result || controller.signal.aborted) return;
        setUnread(result.unread);
        if (result.kind === "category") {
          setAllNotifications(result.data);
          setAllTotal(result.allTotal);
        } else {
          setRows(result.data);
          setPage(result.page);
          setPageSize(result.pageSize);
          setTotal(result.total);
          if (notificationFilter === "ALL") setAllTotal(result.total);
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        const message = cause instanceof Error ? cause.message : "Notifications could not be loaded.";
        setError(message);
        toast.error(message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoading(false);
      });
    return () => controller.abort();
  }, [allNotifications, fetchNotifications, page, pageSize, notificationFilter, refreshKey, setUnread, user]);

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
      setAllNotifications(null);
      setIsLoading(true);
      setRefreshKey((current) => current + 1);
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

  const categoryFiltered = allNotifications && isCategoryFilter(notificationFilter)
    ? filterNotifications(allNotifications, notificationFilter)
    : null;
  const visible = categoryFiltered
    ? categoryFiltered.slice((page - 1) * pageSize, page * pageSize)
    : notificationFilter === "UNREAD" ? rows.filter((notification) => !notification.isRead) : rows;
  const visibleTotal = categoryFiltered?.length ?? total;
  const [year, month, day] = (todayKey || "1970-01-01").split("-").map(Number);
  const yesterdayKey = new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
  const groupedVisible = [
    { title: "Today", dateKey: todayKey },
    { title: "Yesterday", dateKey: yesterdayKey },
    { title: "Earlier", dateKey: null },
  ].map((group) => ({
    ...group,
    items: visible.filter((notification) => {
      const dateKey = manilaDateKey(notification.createdAt);
      return group.dateKey ? dateKey === group.dateKey : dateKey !== todayKey && dateKey !== yesterdayKey;
    }),
  })).filter((group) => group.items.length > 0);

  return (
    <AppShell
      user={user}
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
                <span className="tabular-ledger">{allTotal}</span> total notices
              </p>
              <p className="text-xs text-muted-foreground">Newest first — open a notice to follow its deep link.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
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

        <div className="flex min-w-0 flex-wrap gap-1 border-b border-border" role="group" aria-label="Filter notifications">
          {NOTIFICATION_FILTERS.map(([filter, label]) => (
            <button
              key={filter}
              type="button"
              aria-pressed={notificationFilter === filter}
              className={`min-h-11 min-w-11 border-b-2 px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${notificationFilter === filter ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              onClick={() => changeFilter(filter)}
            >
              {label}
            </button>
          ))}
        </div>

        <section aria-label="Notification inbox" className="grid gap-3">
          {error ? (
            <div role="alert" className="grid justify-items-center gap-3 py-12 text-center">
              <p className="text-sm text-destructive">{error}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => { setError(null); setIsLoading(true); setRefreshKey((current) => current + 1); }}>
                Retry loading notifications
              </Button>
            </div>
          ) : isLoading ? (
            <p className="py-12 text-center text-sm text-muted-foreground" role="status">Loading notifications…</p>
          ) : visible.length === 0 ? (
            <EmptyState
              kind={notificationFilter === "ALL" ? "empty" : "filtered"}
              title={notificationFilter === "UNREAD"
                ? "No unread notifications"
                : notificationFilter === "ALL"
                  ? "No notifications yet"
                  : `No ${notificationFilter.toLowerCase()} notifications`}
              description={notificationFilter === "UNREAD"
                ? "You are all caught up."
                : notificationFilter === "ALL"
                  ? "Activity notices will appear here as your duty records are processed."
                  : "Change or clear the notification filter to see other activity."}
              className="rounded-xl border border-border bg-card shadow-xs"
            />
          ) : (
            groupedVisible.map((group) => (
              <section key={group.title} aria-labelledby={`notifications-${group.title.toLowerCase()}-heading`} className="grid gap-2">
                <h2 id={`notifications-${group.title.toLowerCase()}-heading`} className="px-1 text-sm font-semibold">{group.title}</h2>
                <ul className="divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                  {group.items.map((notification) => {
                    const link = safeInternalHref(notification.link);
                    const rowClass = `grid min-h-20 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-muted/40 ${notification.isRead ? "" : "bg-primary/[0.035]"}`;
                    const content = <>
                      <span className="min-w-0">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          {!notification.isRead && <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />}
                          <StatusBadge status={notification.type} label={TYPE_LABELS[notification.type] ?? notification.type} />
                          <span className="text-xs tabular-ledger text-muted-foreground">{formatMandaueDateTime(notification.createdAt)}</span>
                        </span>
                        <span className={`mt-1 block break-words text-sm ${notification.isRead ? "font-medium" : "font-semibold"}`}>{notification.title}</span>
                        <span className="mt-0.5 block break-words text-sm text-muted-foreground">{notification.body}</span>
                      </span>
                      {link ? <span className="inline-flex min-h-11 items-center gap-1 whitespace-nowrap text-sm font-medium text-primary">Open<ArrowRight className="size-4" aria-hidden="true" /></span> : !notification.isRead ? <span className="min-h-11 self-center text-xs font-medium text-primary">Mark as read</span> : null}
                    </>;
                    return <li key={notification.id}>
                      {link ? (
                        <Link href={link} className={rowClass} onClick={() => { if (!notification.isRead) void markRead([notification.id]); }}>{content}</Link>
                      ) : !notification.isRead ? (
                        <button type="button" className={`${rowClass} w-full`} disabled={busy} aria-label={`Mark as read: ${notification.title}`} onClick={() => void markRead([notification.id])}>{content}</button>
                      ) : (
                        <div className={`${rowClass} cursor-default hover:bg-transparent`}>{content}</div>
                      )}
                    </li>;
                  })}
                </ul>
              </section>
            ))
          )}
        </section>

        <section className="min-w-0 max-w-full rounded-xl border border-border bg-card p-4 shadow-xs [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
          <DataTablePagination
            page={page}
            pageSize={pageSize}
            total={visibleTotal}
            onPageChange={(nextPage) => { setPage(nextPage); if (categoryFiltered === null) setIsLoading(true); }}
            onPageSizeChange={(size) => {
              setPage(1);
              setPageSize(size);
              if (categoryFiltered === null) setIsLoading(true);
            }}
          />
        </section>

        <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
          <CheckCircle2 />
          <AlertTitle>Delivery note</AlertTitle>
          <AlertDescription>
            Escalation rulings and attendance decisions also notify you here. Messages between students and
            Technical Staff stay inside the Messages screen.
          </AlertDescription>
        </Alert>
      </div>
    </AppShell>
  );
}
