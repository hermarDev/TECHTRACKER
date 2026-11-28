"use client";

import * as React from "react";
import { CircleAlert, Layers } from "lucide-react";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { BatchRow } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 3 — Batch & Schedule Inspection (read-only executive view)
// ============================================================================

export function BatchesPanel() {
  const [rows, setRows] = React.useState<BatchRow[]>([]);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    void (async () => {
      const { ok, body } = await jsonFetch<{ data: BatchRow[] }>("/api/admin/batches?page=1&pageSize=50");
      if (!ok) {
        setError(body.error ?? "Batches could not be loaded.");
        return;
      }
      setRows(body.data ?? []);
    })();
  }, []);

  const columns: ResponsiveTableColumn<BatchRow>[] = [
    { key: "batch", header: "Batch", rowHeader: true, render: (batch) => batch.name },
    { key: "section", header: "Section", render: (batch) => batch.section },
    { key: "year", header: "Academic year", render: (batch) => <span className="tabular-ledger">{batch.academicYear}</span> },
    { key: "coordinator", header: "Coordinator", render: (batch) => batch.coordinator?.fullName ?? "—" },
    { key: "students", header: "Students", render: (batch) => <span className="tabular-ledger">{batch.students.length}</span> },
    { key: "status", header: "Status", render: (batch) => <StatusBadge status={batch.isActive ? "ACTIVE" : "DEACTIVATED"} /> },
    { key: "created", header: "Created", render: (batch) => <span className="tabular-ledger">{formatDateTime(batch.createdAt)}</span> },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <Layers className="size-4 text-muted-foreground" />
        Batch & schedule inspection (all batches, A–Z roster of record)
      </h3>
      {error && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Batches unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {rows.length === 0 ? (
        <EmptyState kind="empty" title="No batches exist yet" />
      ) : (
        <ResponsiveTable caption="All duty batches" columns={columns} rows={rows} getRowKey={(batch) => batch.id} />
      )}
      <p className="text-xs text-muted-foreground">
        Scheduling edits remain with the coordinating admin in Batch & Schedule Management; this console view is
        read-only.
      </p>
    </div>
  );
}

// ============================================================================
