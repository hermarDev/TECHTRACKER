"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowRight,
  CircleAlert,
  FileDown,
} from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { DashboardDisclosure } from "@/components/shell/DashboardDisclosure";
import { DashboardOverview } from "@/components/shell/DashboardOverview";
import { LiveDutyPanel } from "@/components/attendance/LiveDutyPanel";
import { AdminsPanel } from "./_components/AdminsPanel";
import { AuditLogView } from "@/components/shell/AuditLogView";
import { ConfigPanel } from "./_components/ConfigPanel";
import { EscalationsPanel } from "./_components/EscalationsPanel";
import { RoomsPanel } from "./_components/RoomsPanel";
import type { Overview } from "./_components/types";
import { jsonFetch } from "@/lib/paginated-resource";
import { useWorkspaceSession } from "@/lib/workspace-session";
import { SectionCard } from "@/components/shell/SectionCard";
import { EmptyState } from "@/components/shell/EmptyState";
import { MiniBarChart, OutcomeProgressBar, type DailyActivity } from "@/components/shell/DashboardCharts";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const TAB_META = [
  { value: "overview", label: "Overview" },
  { value: "live-duty", label: "Live Duty" },
  { value: "admins", label: "Technical Staff" },
  { value: "escalations", label: "Escalations" },
  { value: "config", label: "Policies & Rules" },
  { value: "rooms", label: "Lab Rooms" },
  { value: "audit", label: "Audit Log" },
] as const;

type TabValue = (typeof TAB_META)[number]["value"];
type ExecutiveOverviewData = Overview & {
  activeBatchCount?: number;
  dailyActivity?: DailyActivity[] | null;
  inspectionOutcomes?: { functioning: number; maintenance: number; repair: number } | null;
  taskCompletion?: { done: number; inProgress: number; pending: number } | null;
};
type RecentAudit = { id: string; action: string; entityType: string; createdAt: string; actor: { fullName: string } | null };

// ============================================================================
// Page shell
// ============================================================================

function SuperAdminContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, error: sessionError } = useWorkspaceSession();
  const [unread, setUnread] = React.useState(0);
  const [overview, setOverview] = React.useState<ExecutiveOverviewData | null>(null);
  const [recentAudit, setRecentAudit] = React.useState<RecentAudit[]>([]);
  const [localError, setError] = React.useState<string | null>(null);
  const error = localError ?? sessionError;

  const qTab = searchParams.get("tab");
  const tab: TabValue = qTab && TAB_META.some((t) => t.value === qTab) ? (qTab as TabValue) : "overview";

  const refreshOverview = React.useCallback(async () => {
    const { ok, body } = await jsonFetch<ExecutiveOverviewData>("/api/superadmin/overview");
    if (ok) setOverview(body);
  }, []);

  React.useEffect(() => {
    if (!user) return;
    void (async () => {
      setError(null);
      try {
        try {
          const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
          if (notifRes.ok) {
            const notifBody = (await notifRes.json()) as { unread: number };
            setUnread(notifBody.unread);
          }
        } catch {
          // Notification badge is best-effort in the local prototype.
        }
        if (user.role === "SUPERADMIN") {
          await Promise.all([
            refreshOverview(),
            fetch("/api/superadmin/audit?page=1&pageSize=5")
              .then(async (response) => {
                if (!response.ok) return;
                const body = await response.json() as { data?: RecentAudit[] };
                setRecentAudit(Array.isArray(body.data) ? body.data.slice(0, 5) : []);
              })
              .catch(() => setRecentAudit([])),
          ]);
        }
      } catch {
        setError("TechTracker could not reach the server. Check your connection and retry.");
      }
    })();
  }, [user, refreshOverview]);

  if (!user) {
    if (error) {
      return (
        <main className="flex min-h-screen items-center justify-center p-8">
          <div className="grid max-w-md gap-4">
            <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
              <CircleAlert />
              <AlertTitle>Session unavailable</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
            <div>
              <Link href="/login" className={`${buttonVariants({ size: "sm" })} min-h-11`}>
                Sign in
              </Link>
            </div>
          </div>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading Technical Head console…</p>
      </main>
    );
  }

  if (user.role !== "SUPERADMIN") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="Technical Head Console">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Technical Head area</AlertTitle>
          <AlertDescription>The Technical Head console is limited to the Technical Head account.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const roleCounts = (role: Role) => overview ? (overview.usersByRole.find((r) => r.role === role)?._count.id ?? 0) : null;
  const openEscalationsCount =
    overview?.escalationsByStatus.find((e) => e.status === "OPEN")?._count.id ?? 0;

  const summaryCards = [
    { label: "Students", value: roleCounts("STUDENT") },
    { label: "Technical Staff", value: roleCounts("ADMIN") },
    { label: "Batches", value: overview?.batchCount ?? null },
    { label: "Lab Inspections", value: overview?.inspectionCount ?? null },
  ] as const;

  const exportOverviewCsv = async () => {
    if (!overview) {
      toast.error("Overview metrics are still loading.");
      return;
    }
    try {
      const { generateCsv } = await import("@/lib/reports-export");
      const csv = generateCsv([
        ...summaryCards.map((c) => ({ metric: c.label, value: c.value ?? 0 })),
        { metric: "Technical Heads", value: roleCounts("SUPERADMIN") ?? 0 },
        { metric: "Open escalations", value: openEscalationsCount },
        { metric: "Prior-day open sessions", value: overview.priorDayOpenCount ?? 0 },
        { metric: "Personal unread notifications", value: overview.personalUnreadNotifications ?? unread },
        { metric: "System-wide unread alerts (all users)", value: overview.systemUnreadNotifications ?? overview.unreadNotifications },
        ...(Array.isArray(overview.dailyActivity) ? overview.dailyActivity.map((day) => ({ metric: `Activity ${day.date} completed`, value: day.completed })) : []),
        ...(Array.isArray(overview.dailyActivity) ? overview.dailyActivity.map((day) => ({ metric: `Activity ${day.date} open`, value: day.open })) : []),
        ...(Array.isArray(overview.dailyActivity) ? overview.dailyActivity.map((day) => ({ metric: `Activity ${day.date} hours`, value: day.hours })) : []),
        { metric: "Inspection outcomes functioning", value: overview.inspectionOutcomes?.functioning ?? 0 },
        { metric: "Inspection outcomes maintenance", value: overview.inspectionOutcomes?.maintenance ?? 0 },
        { metric: "Inspection outcomes repair", value: overview.inspectionOutcomes?.repair ?? 0 },
        { metric: "Task completion done", value: overview.taskCompletion?.done ?? 0 },
        { metric: "Task completion in progress", value: overview.taskCompletion?.inProgress ?? 0 },
        { metric: "Task completion pending", value: overview.taskCompletion?.pending ?? 0 },
      ]);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "techtracker-superadmin-overview.csv";
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Overview summary exported.");
    } catch {
      toast.error("The overview export could not be generated.");
    }
  };

  const selectTab = (value: string) => {
    const next = value as TabValue;
    router.replace(next === "overview" ? "/superadmin" : `/superadmin?tab=${next}`, { scroll: false });
  };

  const activeMeta = TAB_META.find((meta) => meta.value === tab) ?? TAB_META[0];
  const inspectionOutcomes = overview?.inspectionOutcomes;
  const taskCompletion = overview?.taskCompletion;
  const activity = Array.isArray(overview?.dailyActivity) ? overview.dailyActivity : [];

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title={activeMeta.label}
      subtitle="Institutional oversight — accounts, rules, escalations, audit, and lab configuration"
      actions={tab === "overview" ? (
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void exportOverviewCsv()} disabled={!overview}>
          <FileDown className="size-4" />
          Export CSV
        </Button>
      ) : undefined}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <div className="lg:hidden">
          <Select
            items={TAB_META.map((meta) => ({ value: meta.value, label: meta.label }))}
            value={tab}
            onValueChange={(value) => { if (value) selectTab(value); }}
          >
            <SelectTrigger className="min-h-11 w-full" aria-label="Choose Technical Head panel">
              <SelectValue placeholder="Choose a panel" />
            </SelectTrigger>
            <SelectContent>
              {TAB_META.map((meta) => <SelectItem key={meta.value} value={meta.value}>{meta.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {tab === "overview" ? (
          <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
            <DashboardOverview label="Institution summary" metrics={[
              { ...summaryCards[0], href: "/admin/students", chartTitle: "Attendance activity (7 days)", chart: <MiniBarChart data={activity} metric="completed" compareOpen label="Completed and open attendance sessions by day" /> },
              { ...summaryCards[1], href: "/superadmin?tab=admins", chartTitle: "Staff accounts by role", chart: overview ? <OutcomeProgressBar label="Staff accounts" segments={[
                { label: "Technical Staff", value: roleCounts("ADMIN") ?? 0 },
                { label: "Technical Head", value: roleCounts("SUPERADMIN") ?? 0, tone: "success" },
              ]} /> : <EmptyState kind="loading" title="Loading staff accounts" /> },
              { ...summaryCards[2], href: "/admin/batches", chartTitle: "Batch status", chart: overview?.activeBatchCount !== undefined ? <OutcomeProgressBar label="Batch status" segments={[
                { label: "Active", value: overview.activeBatchCount, tone: "success" },
                { label: "Inactive", value: overview.batchCount - overview.activeBatchCount },
              ]} /> : <EmptyState kind="empty" title="Batch status unavailable" /> },
              { ...summaryCards[3], href: "/inspections", chartTitle: "Lab inspection outcomes", chart: inspectionOutcomes ? <OutcomeProgressBar label="Inspection outcomes" segments={[
                { label: "Functioning", value: inspectionOutcomes.functioning, tone: "success" },
                { label: "Maintenance", value: inspectionOutcomes.maintenance, tone: "warning" },
                { label: "Repair", value: inspectionOutcomes.repair, tone: "destructive" },
              ]} /> : <EmptyState kind="empty" title="Inspection outcomes unavailable" /> },
            ]} />

            <SectionCard title="Action center" description="Open priority queues that need review.">
              <ul className="grid gap-3 sm:grid-cols-2">
                {[
                  { label: "Prior-day unclosed sessions", value: overview?.priorDayOpenCount, hint: "Attendance sessions from earlier Manila dates", href: "/superadmin?tab=live-duty" },
                  { label: "Open escalations", value: openEscalationsCount, hint: "Flagged attendance and task rulings awaiting review", href: "/superadmin?tab=escalations" },
                ].map((item) => (
                  <li key={item.label}>
                    <Link href={item.href} className="flex min-h-12 items-center justify-between gap-4 rounded-lg border border-border p-3 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="min-w-0"><span className="block text-sm font-semibold">{item.label}</span><span className="block text-xs text-muted-foreground">{item.hint}</span></span>
                      <span className="flex shrink-0 items-center gap-2 font-mono text-xl font-semibold tabular-ledger">{item.value ?? "—"}<ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            </SectionCard>

            <DashboardDisclosure title="Task completion" description="Current task status totals.">
                  {taskCompletion ? <OutcomeProgressBar label="Task status" segments={[
                    { label: "Done", value: taskCompletion.done, tone: "success" },
                    { label: "In progress", value: taskCompletion.inProgress, tone: "primary" },
                    { label: "Pending", value: taskCompletion.pending, tone: "warning" },
                  ]} /> : <EmptyState kind="empty" title="Task metrics unavailable" />}
            </DashboardDisclosure>

            <DashboardDisclosure title="Recent system activity" description="Latest entries from the institutional audit trail." action={<Link href="/superadmin?tab=audit" className="inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">View audit trail <ArrowRight className="size-4" aria-hidden="true" /></Link>}>
              {recentAudit.length === 0 ? <EmptyState kind="empty" title="No recent activity" /> : (
                <ul className="divide-y divide-border">
                  {recentAudit.map((entry) => (
                    <li key={entry.id} className="flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 text-sm">
                      <span className="min-w-0 break-words"><span className="font-medium">{entry.action}</span><span className="text-muted-foreground"> · {entry.entityType} · {entry.actor?.fullName ?? "System"}</span></span>
                      <time className="shrink-0 text-xs text-muted-foreground" dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}</time>
                    </li>
                  ))}
                </ul>
              )}
            </DashboardDisclosure>
          </div>
        ) : (
          <section aria-label="Subsystem workspace" className="min-w-0">
            {tab === "admins" && <AdminsPanel onMutate={refreshOverview} />}
            {tab === "config" && <ConfigPanel />}
            {tab === "escalations" && <EscalationsPanel onMutate={refreshOverview} />}
            {tab === "audit" && (
              <AuditLogView
                endpoint="/api/superadmin/audit"
                exportEndpoint="/api/superadmin/audit/export"
                heading="Full system audit trail"
                caption="Full system audit entries"
                exportFilename="techtracker-audit-log.csv"
                exportLabel="Export CSV"
              />
            )}
            {tab === "rooms" && <RoomsPanel />}
            {tab === "live-duty" && <LiveDutyPanel role="SUPERADMIN" />}
          </section>
        )}
      </div>
    </AppShell>
  );
}

export default function SuperAdminPage() {
  return (
    <React.Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center p-8">
          <p className="text-sm text-muted-foreground">Loading Technical Head console…</p>
        </main>
      }
    >
      <SuperAdminContent />
    </React.Suspense>
  );
}
