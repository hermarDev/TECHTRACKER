"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { FileDown, ScrollText, Search } from "lucide-react";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button } from "@/components/ui/button";
import type { AuditRow } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 5 — Full System Audit Search & Export
// ============================================================================

export function AuditPanel() {
  const [rows, setRows] = React.useState<AuditRow[]>([]);
  const [entityTypes, setEntityTypes] = React.useState<string[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [actionFilter, setActionFilter] = React.useState("");
  const [entityFilter, setEntityFilter] = React.useState("");
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState("");

  const load = React.useCallback(async (targetPage: number, targetSize: number) => {
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (search.trim()) params.set("search", search.trim());
    if (actionFilter.trim()) params.set("action", actionFilter.trim());
    if (entityFilter) params.set("entityType", entityFilter);
    const { ok, body } = await jsonFetch<{
      data: AuditRow[];
      total: number;
      entityTypes: string[];
    }>(`/api/superadmin/audit?${params}`);
    if (!ok) {
      toast.error(body.error ?? "The audit log could not be loaded.");
      return;
    }
    setRows(body.data ?? []);
    setTotal(body.total ?? 0);
    if (body.entityTypes) setEntityTypes(body.entityTypes);
  }, [search, actionFilter, entityFilter]);

  React.useEffect(() => {
    const loadData = async () => {
      void load(page, pageSize);
    };
    loadData();
  }, [load, page, pageSize]);

  const exportCsv = async () => {
    setExporting(true);
    setExportError("");
    try {
      const collected: AuditRow[] = [];
      const maxPages = 20;
      let expectedTotal: number | null = null;
      for (let p = 1; p <= maxPages; p++) {
        const params = new URLSearchParams({ page: String(p), pageSize: "50" });
        if (search.trim()) params.set("search", search.trim());
        if (actionFilter.trim()) params.set("action", actionFilter.trim());
        if (entityFilter) params.set("entityType", entityFilter);
        const { ok, body } = await jsonFetch<{ data: AuditRow[]; total: number }>(`/api/superadmin/audit?${params}`);
        if (!ok) {
          const reason = typeof body.error === "string" ? ` ${body.error}` : "";
          throw new Error(`The audit export could not load page ${p}.${reason}`);
        }
        if (!Array.isArray(body.data) || !Number.isSafeInteger(body.total) || body.total < 0) {
          throw new Error(`The audit export received an invalid response on page ${p}.`);
        }
        if (expectedTotal !== null && body.total !== expectedTotal) {
          throw new Error("The audit log changed while it was being exported. Please try again.");
        }
        expectedTotal = body.total;
        if (body.data.length === 0 && collected.length < expectedTotal) {
          throw new Error(`The audit export stopped early on page ${p}. Please try again.`);
        }
        collected.push(...body.data);
        if (collected.length >= expectedTotal) break;
        if (p === maxPages) {
          throw new Error("The audit export reached the 1,000-row limit. Narrow the filters and try again.");
        }
      }
      if (collected.length === 0) {
        setExportError("There are no audit rows to export with the current filters.");
        return;
      }
      const flat = collected.map((row) => ({
        createdAt: row.createdAt,
        actor: row.actor?.fullName ?? "",
        actorRole: row.actor?.role ?? "",
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        details: JSON.stringify(row.details ?? {}),
      }));
      const { generateCsv } = await import("@/lib/reports-export");
      const csv = generateCsv(flat);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `techtracker-audit-log.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success(`Audit log exported — ${flat.length} rows.`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "The audit export could not be generated.");
    } finally {
      setExporting(false);
    }
  };

  const entityOptions = entityTypes.map((type) => ({
    value: type,
    label: type.toLowerCase().replace(/_/g, " "),
  }));
  const columns: ResponsiveTableColumn<AuditRow>[] = [
    { key: "when", header: "When", render: (row) => <span className="tabular-ledger">{formatDateTime(row.createdAt)}</span> },
    { key: "actor", header: "Actor", rowHeader: true, render: (row) => <div><p>{row.actor?.fullName ?? "System"}</p><p className="text-xs text-muted-foreground">{row.actor?.role ?? "—"}</p></div> },
    { key: "action", header: "Action", render: (row) => <span className="font-mono text-xs">{row.action}</span> },
    { key: "entity", header: "Entity", render: (row) => row.entityType },
    { key: "entity-id", header: "Entity ID", render: (row) => <span className="break-all font-mono text-xs">{row.entityId}</span> },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <ScrollText className="size-4 text-muted-foreground" />
          Full system audit trail
        </h3>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs text-muted-foreground [&>span]:min-w-0 [&>span]:max-w-full [&_input]:min-w-0 [&_input]:max-w-full [&_select]:min-w-0 [&_select]:max-w-full">
          <span className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2" />
            <input
              aria-label="Search audit log"
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search action, entity, or actor..."
              className="min-h-11 w-full rounded-md border border-input bg-background pl-7 pr-2 text-xs"
            />
          </span>
          <input
            aria-label="Filter by action"
            value={actionFilter}
            onChange={(e) => {
              setPage(1);
              setActionFilter(e.target.value);
            }}
            placeholder="Filter action (e.g. ADMIN_CREATED)"
            className="min-h-11 w-full rounded-md border border-input bg-background px-2 text-xs"
          />
          <Select
            items={[{ value: "ALL", label: "All entity types" }, ...entityOptions]}
            value={entityFilter || "ALL"}
            onValueChange={(value) => {
              setPage(1);
              setEntityFilter(value === "ALL" ? "" : (value ?? ""));
            }}
          >
            <SelectTrigger size="sm" className="min-h-11 w-44" aria-label="Filter by entity type">
              <SelectValue placeholder="All entity types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All entity types</SelectItem>
              {entityOptions.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => void exportCsv()} disabled={exporting}>
            <FileDown className="size-4" />
            {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        </div>
      </div>

      {exportError && <p role="alert" className="break-words text-sm text-destructive">{exportError}</p>}

      {rows.length === 0 ? (
        <EmptyState kind={search || actionFilter || entityFilter ? "filtered" : "empty"} title={search || actionFilter || entityFilter ? "No audit entries match these filters" : "No audit entries yet"} />
      ) : (
        <ResponsiveTable caption="Full system audit entries" columns={columns} rows={rows} getRowKey={(row) => row.id} />
      )}
      <div className="min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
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
      </div>
    </div>
  );
}

// ============================================================================
