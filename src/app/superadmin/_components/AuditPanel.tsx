"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { FileDown, ScrollText } from "lucide-react";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AuditRow } from "./types";
import { jsonFetch, formatDateTime } from "./api";

export function AuditPanel() {
  const [rows, setRows] = React.useState<AuditRow[]>([]);
  const [entityTypes, setEntityTypes] = React.useState<string[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [actionFilter, setActionFilter] = React.useState("");
  const [debouncedActionFilter, setDebouncedActionFilter] = React.useState("");
  const [entityFilter, setEntityFilter] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState("");
  const [detail, setDetail] = React.useState<AuditRow | null>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search);
      setDebouncedActionFilter(actionFilter);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [search, actionFilter]);

  const load = React.useCallback(async (targetPage: number, targetSize: number, signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
    if (debouncedActionFilter.trim()) params.set("action", debouncedActionFilter.trim());
    if (entityFilter) params.set("entityType", entityFilter);
    try {
      const { ok, body } = await jsonFetch<{
        data: AuditRow[];
        total: number;
        entityTypes: string[];
      }>(`/api/superadmin/audit?${params}`, { signal });
      if (!ok) {
        setLoadError(body.error ?? "The audit log could not be loaded.");
        return;
      }
      setRows(body.data ?? []);
      setTotal(body.total ?? 0);
      if (body.entityTypes) setEntityTypes(body.entityTypes);
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setLoadError("The audit log could not be loaded. Check your connection and retry.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [debouncedActionFilter, debouncedSearch, entityFilter]);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(page, pageSize, controller.signal), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load, page, pageSize]);

  const exportCsv = async () => {
    setExporting(true);
    setExportError("");
    const params = new URLSearchParams();
    if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
    if (debouncedActionFilter.trim()) params.set("action", debouncedActionFilter.trim());
    if (entityFilter) params.set("entityType", entityFilter);
    try {
      const response = await fetch(`/api/superadmin/audit/export${params.size ? `?${params}` : ""}`, { cache: "no-store" });
      if (!response.ok) {
        const message = await response.text();
        let reason = "The audit export could not be downloaded.";
        try {
          const body = JSON.parse(message) as { error?: string };
          if (body.error) reason = body.error;
        } catch {
          if (message.trim()) reason = message;
        }
        throw new Error(reason);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "techtracker-audit-log.csv";
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Audit log exported.");
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : "The audit export could not be downloaded.");
    } finally {
      setExporting(false);
    }
  };

  const entityOptions = entityTypes.map((type) => ({
    value: type,
    label: type.toLowerCase().replace(/_/g, " "),
  }));
  const columns: ResponsiveTableColumn<AuditRow>[] = [
    {
      key: "actor",
      header: "Actor",
      rowHeader: true,
      render: (row) => (
        <Button
          type="button"
          variant="ghost"
          className="h-auto min-h-11 min-w-0 max-w-full justify-start whitespace-normal p-2 text-left"
          onClick={() => setDetail(row)}
        >
          <span className="min-w-0 break-words">
            <span className="block font-medium">{row.actor?.fullName ?? "System"}</span>
            <span className="block text-xs font-normal text-muted-foreground">{row.actor?.role ?? "—"}</span>
          </span>
        </Button>
      ),
    },
    { key: "when", header: "When", render: (row) => <span className="tabular-ledger">{formatDateTime(row.createdAt)}</span> },
    { key: "action", header: "Action", render: (row) => <span className="break-words font-mono text-xs">{row.action}</span> },
    { key: "entity", header: "Entity", render: (row) => <span className="break-words">{row.entityType}</span> },
    { key: "entity-id", header: "Entity ID", render: (row) => <span className="break-all font-mono text-xs">{row.entityId}</span> },
  ];

  const filtered = Boolean(search.trim() || actionFilter.trim() || entityFilter);

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <ScrollText className="size-4 text-muted-foreground" />
        Full system audit trail
      </h3>

      <DataTableToolbar
        search={search}
        onSearchChange={(value) => {
          setPage(1);
          setSearch(value);
        }}
        searchPlaceholder="Search action, entity, or actor"
        searchLabel="Search audit entries by action, entity, or actor"
        filters={(
          <>
            <div className="grid min-w-0 gap-1">
              <Label htmlFor="audit-action-filter" className="sr-only">Filter by action</Label>
              <Input
                id="audit-action-filter"
                value={actionFilter}
                onChange={(event) => {
                  setPage(1);
                  setActionFilter(event.target.value);
                }}
                placeholder="Action code"
                className="min-h-11 w-full sm:w-48"
              />
            </div>
            <Select
              items={[{ value: "ALL", label: "All entity types" }, ...entityOptions]}
              value={entityFilter || "ALL"}
              onValueChange={(value) => {
                setPage(1);
                setEntityFilter(value === "ALL" ? "" : (value ?? ""));
              }}
            >
              <SelectTrigger size="sm" className="min-h-11 w-full sm:w-48" aria-label="Filter by entity type">
                <SelectValue placeholder="All entity types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All entity types</SelectItem>
                {entityOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </>
        )}
        actions={(
          <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => void exportCsv()} disabled={exporting}>
            <FileDown className="size-4" aria-hidden="true" />
            {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        )}
      />

      {exportError && <p role="alert" className="break-words text-sm text-destructive">{exportError}</p>}
      {loadError && rows.length > 0 && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
      {loading && rows.length === 0 ? (
        <EmptyState kind="loading" title="Loading audit entries" />
      ) : loadError && rows.length === 0 ? (
        <EmptyState
          kind="error"
          title="The audit log could not be loaded"
          description={loadError}
          action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void load(page, pageSize)}>Retry</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState kind={filtered ? "filtered" : "empty"} title={filtered ? "No audit entries match these filters" : "No audit entries yet"} />
      ) : (
        <ResponsiveTable caption="Full system audit entries" columns={columns} rows={rows} getRowKey={(row) => row.id} />
      )}
      <div className="min-w-0 max-w-full">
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

      <Dialog open={detail !== null} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Audit event details</DialogTitle>
            <DialogDescription>Full event identifier and recorded details.</DialogDescription>
          </DialogHeader>
          {detail && (
            <div className="grid min-w-0 gap-4">
              <dl className="grid min-w-0 gap-3 rounded-xl border border-border p-4 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">Action</dt>
                  <dd className="break-words font-mono text-sm">{detail.action}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">Entity type</dt>
                  <dd className="break-words">{detail.entityType}</dd>
                </div>
                <div className="min-w-0 sm:col-span-2">
                  <dt className="text-xs font-medium text-muted-foreground">Entity ID</dt>
                  <dd className="break-all font-mono text-xs">{detail.entityId}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">Actor</dt>
                  <dd className="break-words">{detail.actor?.fullName ?? "System"} · {detail.actor?.role ?? "—"}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs font-medium text-muted-foreground">Recorded</dt>
                  <dd className="tabular-ledger">{formatDateTime(detail.createdAt)}</dd>
                </div>
              </dl>
              <div className="grid min-w-0 gap-1.5">
                <h3 className="text-sm font-semibold">Details JSON</h3>
                <pre role="region" aria-label="Formatted audit event details JSON" tabIndex={0} className="max-h-80 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs">{JSON.stringify(detail.details ?? {}, null, 2) ?? "{}"}</pre>
              </div>
            </div>
          )}
          <div className="flex justify-end">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setDetail(null)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
