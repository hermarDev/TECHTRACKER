"use client";

import Link from "next/link";
import { BellRing, ListChecks, MessageSquareOff } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { Overview } from "./types";

// Subsystem 7 — System Alerts (NO Chat)
// ============================================================================

export function AlertsPanel({ overview }: { overview: Overview | null }) {
  const openEscalations =
    overview?.escalationsByStatus.find((e) => e.status === "OPEN")?._count.id ?? null;
  return (
    <div className="grid max-w-2xl gap-4">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <BellRing className="size-4 text-muted-foreground" />
        System alerts
      </h3>
      <Alert className="border-success-surface/40 bg-success-surface/10 text-success">
        <MessageSquareOff />
        <AlertTitle>Alerts only — no chat access</AlertTitle>
        <AlertDescription>
          Per the project Charter (Sections 160 and 199), the SuperAdmin account receives system alerts and
          escalation cases only. Messaging is reserved for coordinators and students.
        </AlertDescription>
      </Alert>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <p className="text-xs text-muted-foreground">Unread alert notifications</p>
          <p className="text-2xl font-semibold tabular-ledger">{overview?.unreadNotifications ?? "—"}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <p className="text-xs text-muted-foreground">Open escalations</p>
          <p className="text-2xl font-semibold tabular-ledger">{openEscalations ?? "—"}</p>
        </div>
        <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
          <p className="text-xs text-muted-foreground">Inspections on record</p>
          <p className="text-2xl font-semibold tabular-ledger">{overview?.inspectionCount ?? "—"}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Link href="/notifications" className={`${buttonVariants()} min-h-11`}>
          <BellRing className="size-4" />
          Open notifications inbox
        </Link>
        <Link href="/admin/attendance" className={`${buttonVariants({ variant: "outline" })} min-h-11`}>
          <ListChecks className="size-4" />
          Flagged attendance queue
        </Link>
      </div>
    </div>
  );
}

// ============================================================================
