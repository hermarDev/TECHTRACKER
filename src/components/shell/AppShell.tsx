"use client";

import { BrandLogo } from "./BrandLogo";
import { PageHeader } from "./PageHeader";
import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  Activity,
  Bell,
  Building2,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  ClipboardCheck,
  Clock,
  FileBarChart2,
  Gavel,
  Home,
  Laptop,
  LogOut,
  Menu,
  MessageSquare,
  ScrollText,
  Shield,
  SlidersHorizontal,
  UserCircle,
  UserCog,
  Users,
  Layers,
} from "lucide-react";
import type { Role } from "@/lib/types";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ThemeToggle } from "./ThemeToggle";
import { ConfirmDialog } from "./ConfirmDialog";
import { useOptionalWorkspaceSession } from "@/lib/workspace-session";
import { cn } from "cn";

export interface ShellUser {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  mustChangePassword?: boolean;
  studentIdNo?: string | null;
  section?: string | null;
}

type NavGroup = "Workspace" | "Management" | "Governance" | "Communication" | "Account";

interface NavItem {
  href: string;
  label: string;
  shortLabel?: string;
  group: NavGroup;
  icon: React.ComponentType<{ className?: string }>;
  matchPrefix?: string;
}

function getNavForRole(role: Role): NavItem[] {
  if (role === "SUPERADMIN") {
    return [
      { href: "/superadmin", label: "Overview", group: "Workspace", icon: Shield },
      { href: "/superadmin?tab=live-duty", label: "Live Duty", shortLabel: "Live", group: "Workspace", icon: CalendarClock },
      { href: "/admin/attendance", label: "Attendance", shortLabel: "Duty", group: "Workspace", icon: Clock },
      { href: "/admin/tasks", label: "Tasks", group: "Workspace", icon: ClipboardCheck },
      { href: "/inspections", label: "Lab Inspection", group: "Workspace", icon: Laptop },
      { href: "/superadmin?tab=admins", label: "Technical Staff", group: "Management", icon: UserCog },
      { href: "/admin/students", label: "Student Directory", group: "Management", icon: Users },
      { href: "/admin/batches", label: "Batches", group: "Management", icon: Layers },
      { href: "/superadmin?tab=rooms", label: "Lab Rooms", group: "Management", icon: Building2 },
      { href: "/admin/reports", label: "Reports", group: "Management", icon: FileBarChart2 },
      { href: "/superadmin?tab=escalations", label: "Escalations", group: "Governance", icon: Gavel },
      { href: "/superadmin?tab=config", label: "System Policy", group: "Governance", icon: SlidersHorizontal },
      { href: "/superadmin?tab=audit", label: "Audit Trail", group: "Governance", icon: ScrollText },
      { href: "/messages", label: "Messages", group: "Communication", icon: MessageSquare },
      { href: "/notifications", label: "Notifications", group: "Communication", icon: Bell },
      { href: "/profile", label: "Account Settings", group: "Account", icon: UserCircle },
    ];
  }
  if (role === "ADMIN") {
    return [
      { href: "/admin", label: "Dashboard", group: "Workspace", icon: Home },
      { href: "/admin/attendance", label: "Attendance", shortLabel: "Duty", group: "Workspace", icon: CalendarClock },
      { href: "/admin/tasks", label: "Tasks", group: "Workspace", icon: ClipboardCheck },
      { href: "/inspections", label: "Lab Inspection", group: "Workspace", icon: Laptop },
      { href: "/admin/batches", label: "Batches", group: "Management", icon: Layers },
      { href: "/admin/students", label: "Student Directory", group: "Management", icon: Users },
      { href: "/admin/reports", label: "Reports", group: "Management", icon: FileBarChart2 },
      { href: "/admin/logs", label: "Activity Logs", group: "Management", icon: Activity },
      { href: "/messages", label: "Messages", group: "Communication", icon: MessageSquare },
      { href: "/notifications", label: "Notifications", group: "Communication", icon: Bell },
      { href: "/profile", label: "Account Settings", group: "Account", icon: UserCircle },
    ];
  }
  // STUDENT (04W Student Nav: Home, Attendance, Tasks, Lab Inspection, Chat, Account settings)
  return [
    { href: "/student", label: "Home", group: "Workspace", icon: Home },
    { href: "/attendance", label: "Attendance", shortLabel: "Duty", group: "Workspace", icon: CalendarClock },
    { href: "/tasks", label: "Tasks", group: "Workspace", icon: ClipboardCheck },
    { href: "/messages", label: "Messages", shortLabel: "Chat", group: "Communication", icon: MessageSquare },
    { href: "/inspections", label: "Lab Inspection", group: "Workspace", icon: Laptop },
    { href: "/notifications", label: "Notifications", group: "Communication", icon: Bell },
    { href: "/profile", label: "Account Settings", group: "Account", icon: UserCircle },
  ];
}

function SearchTabTracker({ onTab }: { onTab: (tab: string | null) => void }) {
  const searchParams = useSearchParams();
  const tab = searchParams.get("tab");
  React.useEffect(() => {
    onTab(tab);
  }, [onTab, tab]);
  return null;
}

function isNavItemActive(pathname: string, currentTab: string | null, href: string): boolean {
  const [basePath, query] = href.split("?");
  if (query) {
    const targetTab = new URLSearchParams(query).get("tab");
    return pathname === basePath && currentTab === targetTab;
  }
  if (basePath === "/superadmin") {
    return pathname === "/superadmin" && (!currentTab || currentTab === "overview");
  }
  return (
    pathname === basePath ||
    (basePath !== "/admin" && basePath !== "/student" && pathname.startsWith(basePath + "/"))
  );
}

export function AppShell({
  user,
  unreadNotifications,
  title,
  subtitle,
  actions,
  children,
}: {
  user: ShellUser;
  unreadNotifications?: number;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const workspaceSession = useOptionalWorkspaceSession();
  const [currentTab, setCurrentTab] = React.useState<string | null>(null);
  const [loggingOut, setLoggingOut] = React.useState(false);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [notifOpen, setNotifOpen] = React.useState(false);
  const [notifBusy, setNotifBusy] = React.useState(false);
  const [recentNotifs, setRecentNotifs] = React.useState<Array<{
    id: string;
    title: string;
    body: string;
    link: string | null;
    isRead: boolean;
    createdAt: string;
  }>>([]);
  const [unreadState, setUnreadState] = React.useState({
    source: unreadNotifications,
    value: unreadNotifications ?? 0,
  });
  if (unreadState.source !== unreadNotifications) {
    setUnreadState({ source: unreadNotifications, value: unreadNotifications ?? 0 });
  }
  const sharesUnreadCount = workspaceSession?.gate.kind === "ready" &&
    workspaceSession.gate.user.id === user.id;
  const unread = sharesUnreadCount ? workspaceSession.unreadCount : unreadState.value;
  const unreadLabel = unread > 99 ? "99+" : String(unread);
  const setLocalUnread = React.useCallback((update: React.SetStateAction<number>) => {
    setUnreadState((current) => ({
      ...current,
      value: typeof update === "function" ? update(current.value) : update,
    }));
  }, []);
  const setUnread = sharesUnreadCount ? workspaceSession.setUnreadCount : setLocalUnread;

  const setSharedUnreadCount = workspaceSession?.setUnreadCount;
  React.useEffect(() => {
    if (sharesUnreadCount && typeof unreadNotifications === "number") {
      setSharedUnreadCount?.(unreadNotifications);
    }
  }, [sharesUnreadCount, unreadNotifications, setSharedUnreadCount]);

  const fetchNotifications = React.useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/notifications?page=1&pageSize=5", { signal });
      if (!response.ok) return null;
      const data = await response.json();
      const list = Array.isArray(data.data ?? data.items) ? (data.data ?? data.items) : [];
      return {
        list: list.slice(0, 5),
        unread: typeof data.unread === "number"
          ? data.unread
          : list.filter((item: { isRead: boolean }) => !item.isRead).length,
      };
    } catch {
      /* An unavailable count must not block navigation. */
      return null;
    }
  }, []);

  const refreshNotifications = React.useCallback((signal?: AbortSignal) => {
    void fetchNotifications(signal).then((result) => {
      if (!result || signal?.aborted) return;
      setRecentNotifs(result.list);
      setUnread(result.unread);
    });
  }, [fetchNotifications, setUnread]);

  React.useEffect(() => {
    if (user.mustChangePassword) return;
    const controller = new AbortController();
    refreshNotifications(controller.signal);
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshNotifications(controller.signal);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => { controller.abort(); document.removeEventListener("visibilitychange", onVisibility); };
  }, [refreshNotifications, user.mustChangePassword]);

  const markNotifRead = async (item: { id: string; link: string | null; isRead: boolean }) => {
    if (!item.isRead) {
      setRecentNotifs((prev) => prev.map((n) => (n.id === item.id ? { ...n, isRead: true } : n)));
      setUnread((prev) => Math.max(0, prev - 1));
      void fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [item.id] }),
        keepalive: true,
      }).catch(() => {});
    }
    setNotifOpen(false);
    const target = item.link?.startsWith("/") ? item.link : "/notifications";
    router.push(target);
  };

  const markAllRead = async () => {
    if (notifBusy || unread === 0) return;
    setNotifBusy(true);
    try {
      const res = await fetch("/api/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ all: true }),
      });
      if (res.ok) {
        setRecentNotifs((prev) => prev.map((n) => ({ ...n, isRead: true })));
        setUnread(0);
      }
    } catch {
      /* Ignore transient network failure; user can retry. */
    } finally {
      setNotifBusy(false);
    }
  };
  const navItems = React.useMemo(() => getNavForRole(user.role), [user.role]);
  const mobilePrimary = navItems.slice(0, 4);
  const mobileOverflow = navItems.slice(4);
  const overflowActive = mobileOverflow.some((item) => isNavItemActive(pathname, currentTab, item.href));

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      workspaceSession?.clearSession();
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  };

  const roleLabel =
    user.role === "SUPERADMIN"
      ? "Technical Head"
      : user.role === "ADMIN"
        ? "Technical Staff"
        : "Student";

  return (
    <div className="relative flex min-h-screen w-full bg-background text-foreground">
      <React.Suspense fallback={null}>
        <SearchTabTracker onTab={setCurrentTab} />
      </React.Suspense>
      <a
        href="#main-content"
        className="absolute left-4 top-2 z-50 -translate-y-20 rounded-lg border border-border bg-card px-4 py-3 text-sm font-semibold text-primary shadow-xs focus:translate-y-0 focus:outline-none focus:ring-2 focus:ring-ring"
      >
        Skip to main content
      </a>
      {/* Desktop Institutional Rail */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground h-screen sticky top-0 overflow-hidden">
        <div className="flex h-16 shrink-0 items-center gap-3 border-b border-sidebar-border px-5">
          <BrandLogo variant="on-dark" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight">TechTracker</p>
            <p className="truncate text-[11px] text-sidebar-foreground/70">ACLC Mandaue BSIT</p>
          </div>
        </div>

        <nav className="flex-1 space-y-5 overflow-y-auto p-3" aria-label="Primary navigation">
          {(["Workspace", "Management", "Governance", "Communication", "Account"] as const).map((group) => {
            const groupItems = navItems.filter((item) => item.group === group);
            if (groupItems.length === 0) return null;
            return (
              <div key={group}>
                <p className="px-3 pb-1.5 text-[11px] font-semibold text-sidebar-foreground/55">
                  {group}
                </p>
                <div className="space-y-0.5">
                  {groupItems.map((item) => {
                    const Icon = item.icon;
                    const active = isNavItemActive(pathname, currentTab, item.href);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={cn(
                          "relative flex min-h-10 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                          active
                            ? "bg-sidebar-accent text-sidebar-accent-foreground shadow-xs before:absolute before:inset-y-2 before:left-0 before:border-l-2 before:border-[#E3EBFA]"
                            : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground"
                        )}
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                        {item.href === "/notifications" && unread > 0 && (
                          <span aria-hidden="true" className="ml-auto min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[10px] font-semibold leading-4 text-primary-foreground tabular-ledger">
                            {unreadLabel}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="shrink-0 border-t border-sidebar-border p-4 space-y-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{user.fullName}</p>
            <p className="truncate text-xs text-sidebar-foreground/70">{roleLabel}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => setLogoutConfirmOpen(true)}
            disabled={loggingOut}
            className="w-full min-h-11 justify-start gap-2 border-sidebar-border bg-transparent text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
          >
            <LogOut className="size-4" />
            <span>{loggingOut ? "Signing out..." : "Log out"}</span>
          </Button>
        </div>
      </aside>

      {/* Main Content Workspace */}
      <div className="flex min-w-0 flex-1 flex-col pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-border bg-card px-4 lg:px-8">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-muted-foreground">
            <span className="truncate text-foreground">{roleLabel}</span>
            <span aria-hidden="true">/</span>
            <span className="truncate">{title}</span>
          </div>
          <div className="flex min-w-0 max-w-full shrink-0 flex-nowrap items-center gap-2 [&_button]:max-w-full [&_button]:whitespace-normal">
            <DropdownMenu
              open={notifOpen}
              onOpenChange={(open) => {
                setNotifOpen(open);
                if (open) refreshNotifications();
              }}
            >
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    aria-label={`Notifications (${unread} unread)`}
                    className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:size-9"
                  >
                    <Bell className="size-4" aria-hidden="true" />
                    {unread > 0 && (
                      <span className="absolute -right-1 -top-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-ledger">
                        {unreadLabel}
                      </span>
                    )}
                  </button>
                }
              />
              <DropdownMenuContent align="end" className="w-80 p-0 sm:w-96">
                <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
                  <span className="text-xs font-semibold text-foreground">
                    Notifications {unread > 0 ? `(${unread})` : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => void markAllRead()}
                    disabled={unread === 0 || notifBusy}
                    className="inline-flex min-h-11 items-center gap-1 rounded px-2 py-1 text-xs font-medium text-primary hover:bg-muted disabled:pointer-events-none disabled:opacity-40"
                  >
                    <CheckCheck className="size-3.5" aria-hidden="true" />
                    Mark all read
                  </button>
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-border">
                  {recentNotifs.length === 0 ? (
                    <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                      No notifications yet.
                    </p>
                  ) : (
                    recentNotifs.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void markNotifRead(item)}
                        className="flex min-h-11 w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "mt-1.5 size-2 shrink-0 rounded-full",
                            item.isRead ? "bg-transparent" : "bg-primary"
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <p className={cn("truncate text-xs", item.isRead ? "font-normal text-foreground/80" : "font-semibold text-foreground")}>
                            {item.title}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">{item.body}</p>
                        </div>
                      </button>
                    ))
                  )}
                </div>
                <div className="border-t border-border p-1.5">
                  <Link
                    href="/notifications"
                    onClick={() => setNotifOpen(false)}
                    className="flex min-h-11 w-full items-center justify-center rounded-md px-2 py-1.5 text-xs font-medium text-primary hover:bg-muted"
                  >
                    View all notifications
                  </Link>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            <ThemeToggle />

            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <button
                    type="button"
                    className="hidden min-h-11 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:inline-flex lg:min-h-9"
                  >
                    <UserCircle className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span>Account</span>
                    <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" />
                  </button>
                }
              />
              <DropdownMenuContent align="end" className="w-60">
                <div className="px-2 py-1.5">
                  <p className="truncate text-xs font-semibold text-foreground">{user.fullName}</p>
                  <p className="truncate text-[11px] text-muted-foreground">{user.email}</p>
                  <p className="mt-0.5 text-[10px] font-medium text-muted-foreground">{roleLabel}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem render={<Link href="/profile" />}>
                  <UserCircle className="size-4" aria-hidden="true" />
                  <span>Account Settings</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" disabled={loggingOut} onClick={() => setLogoutConfirmOpen(true)}>
                  <LogOut className="size-4" aria-hidden="true" />
                  <span>{loggingOut ? "Signing out..." : "Log out"}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-6 focus:outline-none lg:px-8 lg:py-8">
          <PageHeader
            title={title}
            description={subtitle}
            action={actions}
            className="[&_button]:max-w-full [&_button]:whitespace-normal"
          />
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        data-testid="mobile-navigation"
        className="fixed inset-x-0 bottom-0 z-40 flex min-h-16 items-center justify-around border-t border-border bg-card pt-1 safe-area-x safe-area-pb lg:hidden"
      >
        {mobilePrimary.map((item) => {
          const Icon = item.icon;
          const active = isNavItemActive(pathname, currentTab, item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "text-primary" : "text-muted-foreground hover:text-foreground"
              )}
              aria-label={item.href === "/notifications" && unread > 0 ? `${item.label}, ${unread} unread` : undefined}
            >
              <Icon className="size-4" aria-hidden="true" />
              <span className="truncate max-w-full">{item.shortLabel ?? item.label}</span>
              {item.href === "/notifications" && unread > 0 && (
                <span aria-hidden="true" className="absolute right-1 top-0 min-w-4 rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground tabular-ledger">
                  {unreadLabel}
                </span>
              )}
            </Link>
          );
        })}

        <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
          <SheetTrigger
            render={
              <button
                type="button"
                data-testid="mobile-more-trigger"
                className={cn("flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 text-[11px] font-medium", overflowActive ? "text-primary" : "text-muted-foreground hover:text-foreground")}
              />
            }
          >
            <Menu className="size-4" aria-hidden="true" />
            <span>More</span>
          </SheetTrigger>
          <SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto safe-area-pb">
            <SheetHeader>
              <SheetTitle>
                {user.fullName} ({roleLabel})
              </SheetTitle>
            </SheetHeader>
            <div className="mt-4 grid gap-2 pb-4">
              {(mobileOverflow.length > 0 ? mobileOverflow : navItems).map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMoreOpen(false)}
                    aria-label={item.href === "/notifications" && unread > 0 ? `${item.label}, ${unread} unread` : undefined}
                    className="flex min-h-11 items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted"
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    <span className="flex-1">{item.label}</span>
                    {item.href === "/notifications" && unread > 0 && (
                      <span aria-hidden="true" className="min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[10px] font-semibold leading-4 text-primary-foreground tabular-ledger">
                        {unreadLabel}
                      </span>
                    )}
                  </Link>
                );
              })}
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  setMoreOpen(false);
                  setLogoutConfirmOpen(true);
                }}
                disabled={loggingOut}
                className="mt-2 min-h-11 justify-start gap-2"
              >
                <LogOut className="size-4" />
                <span>{loggingOut ? "Signing out..." : "Log out"}</span>
              </Button>
            </div>
          </SheetContent>
        </Sheet>
      </nav>

      <ConfirmDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="Sign out of TechTracker?"
        description="You will need to sign in again to access your workspace."
        confirmLabel="Sign out"
        cancelLabel="Stay signed in"
        variant="destructive"
        busy={loggingOut}
        onConfirm={handleLogout}
      />
    </div>
  );
}
