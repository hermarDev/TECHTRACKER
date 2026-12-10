"use client";

import * as React from "react";
import Link from "next/link";
import { CircleAlert } from "lucide-react";

import { AppShell } from "@/components/shell/AppShell";
import { AuditLogView } from "@/components/shell/AuditLogView";
import { SectionCard } from "@/components/shell/SectionCard";
import { buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useWorkspaceSession } from "@/lib/workspace-session";

export default function AdminLogsPage() {
  const { user, error: authError } = useWorkspaceSession();

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <div className="grid max-w-md gap-3 rounded-xl border border-border bg-card p-6 shadow-xs">
          {authError ? (
            <>
              <p className="text-sm text-destructive">{authError}</p>
              <Link href="/login" className={buttonVariants({ size: "sm" })}>Sign in</Link>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Loading activity logs…</p>
          )}
        </div>
      </main>
    );
  }

  if (user.role === "STUDENT") {
    return (
      <AppShell user={user} title="Activity Logs">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Technical Staff area</AlertTitle>
          <AlertDescription>Activity logs are available to administrators only.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  return (
    <AppShell
      user={user}
      title="Activity Logs"
      subtitle="Search role-scoped changes across tasks, inspections, and administration"
    >
      <SectionCard
        title="Audit trail"
        description="Search role-scoped changes across tasks, inspections, and administration"
        contentClassName="space-y-4"
      >
        <AuditLogView
          endpoint="/api/admin/audit"
          exportEndpoint="/api/admin/audit/export"
          caption="Activity log entries matching the current filters"
          exportFilename={`techtracker-activity-logs-${new Date().toISOString().slice(0, 10)}.csv`}
          exportLabel="Export filtered CSV"
        />
      </SectionCard>
    </AppShell>
  );
}
