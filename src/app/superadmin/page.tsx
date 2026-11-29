"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  BellRing,
  CalendarClock,
  CircleAlert,
  FileDown,
  Gavel,
  Laptop,
  Layers,
  ScrollText,
  SlidersHorizontal,
  UserCog,
} from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { LiveDutyPanel } from "@/components/attendance/LiveDutyPanel";
import { AdminsPanel } from "./_components/AdminsPanel";
import { AlertsPanel } from "./_components/AlertsPanel";
import { AuditPanel } from "./_components/AuditPanel";
import { BatchesPanel } from "./_components/BatchesPanel";
import { ConfigPanel } from "./_components/ConfigPanel";
import { EscalationsPanel } from "./_components/EscalationsPanel";
import { RoomsPanel } from "./_components/RoomsPanel";
import type { Overview } from "./_components/types";
import { jsonFetch } from "./_components/api";
import { KeyValue } from "@/components/shell/KeyValue";
import { SectionCard } from "@/components/shell/SectionCard";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const TAB_META = [
  { value: "admins", label: "Admins", icon: UserCog },
  { value: "config", label: "100-Hr Config", icon: SlidersHorizontal },
  { value: "batches", label: "Batches", icon: Layers },
  { value: "escalations", label: "Rulings", icon: Gavel },
  { value: "audit", label: "Audit Log", icon: ScrollText },
  { value: "rooms", label: "Lab Rooms", icon: Laptop },
  { value: "alerts", label: "Alerts", icon: BellRing },
  { value: "live-duty", label: "Live Duty", icon: CalendarClock },
] as const;

type TabValue = (typeof TAB_META)[number]["value"];

// ============================================================================
// Page shell
// ============================================================================

function SuperAdminContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [overview, setOverview] = React.useState<Overview | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const qTab = searchParams.get("tab");
  const tab: TabValue = qTab && TAB_META.some((t) => t.value === qTab) ? (qTab as TabValue) : "admins";

  const refreshOverview = React.useCallback(async () => {
    const { ok, body } = await jsonFetch<Overview>("/api/superadmin/overview");
    if (ok) setOverview(body);
  }, []);

  React.useEffect(() => {
    void (async () => {
      setError(null);
      try {
        const meRes = await fetch("/api/auth/me");
        if (!meRes.ok) {
          setError("Your session expired. Please sign in again.");
          return;
        }
        const meBody = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role } };
        setUser(meBody.user);
        try {
          const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
          if (notifRes.ok) {
            const notifBody = (await notifRes.json()) as { unread: number };
            setUnread(notifBody.unread);
          }
        } catch {
          // Notification badge is best-effort in the local prototype.
        }
        if (meBody.user.role === "SUPERADMIN") {
          await refreshOverview();
        }
      } catch {
        setError("TechTracker could not reach the server. Check your connection and retry.");
      }
    })();
  }, [refreshOverview]);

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
        <p className="text-sm text-muted-foreground">Loading SuperAdmin console…</p>
      </main>
    );
  }

  if (user.role !== "SUPERADMIN") {
    return (
      <AppShell user={user} unreadNotifications={unread} title="SuperAdmin Console">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Executive area</AlertTitle>
          <AlertDescription>The SuperAdmin console is limited to the system owner account.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  const roleCounts = (role: Role) => overview?.usersByRole.find((r) => r.role === role)?._count.id ?? null;
  const openEscalationsCount =
    overview?.escalationsByStatus.find((e) => e.status === "OPEN")?._count.id ?? 0;

  const summaryCards = [
    { label: "SuperAdmins", value: roleCounts("SUPERADMIN") },
    { label: "Coordinators", value: roleCounts("ADMIN") },
    { label: "Students", value: roleCounts("STUDENT") },
    { label: "Batches", value: overview?.batchCount ?? null },
    { label: "Inspections", value: overview?.inspectionCount ?? null },
    { label: "Open escalations", value: overview ? openEscalationsCount : null },
    { label: "Unread alerts", value: overview?.unreadNotifications ?? null },
  ];

  const exportOverviewCsv = async () => {
    if (!overview) {
      toast.error("Overview metrics are still loading.");
      return;
    }
    try {
      const { generateCsv } = await import("@/lib/reports-export");
      const csv = generateCsv(
        summaryCards.map((c) => ({ metric: c.label, value: c.value ?? 0 })),
      );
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
    router.replace(next === "admins" ? "/superadmin" : `/superadmin?tab=${next}`, { scroll: false });
  };

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="SuperAdmin Console"
      subtitle="Executive oversight — accounts, rules, escalations, audit, and lab configuration"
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
            <SelectTrigger className="min-h-11 w-full" aria-label="Choose SuperAdmin panel">
              <SelectValue placeholder="Choose a panel" />
            </SelectTrigger>
            <SelectContent>
              {TAB_META.map((meta) => <SelectItem key={meta.value} value={meta.value}>{meta.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        <SectionCard
          title="Executive summary"
          description="Current system totals across accounts, batches, inspections, escalations, and alerts."
          action={
            <Button type="button" variant="outline" className="min-h-11" onClick={() => void exportOverviewCsv()} disabled={!overview}>
              <FileDown className="size-4" />
              Export summary CSV
            </Button>
          }
        >
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4 xl:grid-cols-7">
            {summaryCards.map((metric) => <KeyValue key={metric.label} label={metric.label} value={metric.value ?? "—"} valueClassName="font-mono tabular-ledger" />)}
          </dl>
        </SectionCard>

        <Tabs
          value={tab}
          onValueChange={selectTab}
        >
          <TabsList className="hidden w-full max-w-full justify-start overflow-x-auto whitespace-nowrap lg:flex">
            {TAB_META.map((meta) => {
              const Icon = meta.icon;
              return (
                <TabsTrigger key={meta.value} value={meta.value} className="min-h-11 shrink-0 px-3">
                  <Icon className="size-4" />
                  {meta.label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        <section aria-label="Subsystem workspace" className="rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
          {tab === "admins" && <AdminsPanel onMutate={refreshOverview} />}
          {tab === "config" && <ConfigPanel />}
          {tab === "batches" && <BatchesPanel />}
          {tab === "escalations" && <EscalationsPanel onMutate={refreshOverview} />}
          {tab === "audit" && <AuditPanel />}
          {tab === "rooms" && <RoomsPanel />}
          {tab === "alerts" && <AlertsPanel overview={overview} />}
          {tab === "live-duty" && <LiveDutyPanel role="SUPERADMIN" />}
        </section>
      </div>
    </AppShell>
  );
}

export default function SuperAdminPage() {
  return (
    <React.Suspense
      fallback={
        <main className="flex min-h-screen items-center justify-center p-8">
          <p className="text-sm text-muted-foreground">Loading SuperAdmin console…</p>
        </main>
      }
    >
      <SuperAdminContent />
    </React.Suspense>
  );
}
