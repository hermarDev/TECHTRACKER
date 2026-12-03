"use client";

import * as React from "react";
import { toast } from "sonner";
import { FileDown, ScrollText } from "lucide-react";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { EmptyState } from "@/components/shell/EmptyState";
import { KeyValue } from "@/components/shell/KeyValue";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatMandaueDateTime } from "@/lib/time";
import { downloadCsvFromEndpoint, usePaginatedResource } from "@/lib/paginated-resource";

export interface AuditLogRow {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: unknown;
  createdAt: string;
  actor: { fullName: string; email: string; role: string } | null;
}

interface AuditLogResponse {
  data: AuditLogRow[];
  total: number;
  entityTypes?: string[];
  error?: string;
}

export function AuditLogView({
  endpoint,
  exportEndpoint,
  heading,
  caption,
  exportFilename,
  exportLabel = "Export CSV",
}: {
  endpoint: string;
  exportEndpoint: string;
  heading?: string;
  caption: string;
  exportFilename: string;
  exportLabel?: string;
}) {
  const [exporting, setExporting] = React.useState(false);
  const [exportError, setExportError] = React.useState("");
  const [detail, setDetail] = React.useState<AuditLogRow | null>(null);

  const {
    rows,
    response,
    page,
    pageSize,
    total,
    filters,
    debouncedFilters,
    loading,
    error,
    setPage,
    setPageSize,
    setFilter,
    reload,
  } = usePaginatedResource<
    AuditLogRow,
    { search: string; action: string; entityType: string },
    AuditLogResponse
  >({
    endpoint,
    initialFilters: { search: "", action: "", entityType: "" },
    fallbackError: "The audit log could not be loaded.",
  });

  const entityTypes = React.useMemo(
    () => (Array.isArray(response?.entityTypes) ? response.entityTypes : []),
    [response],
  );

  const exportCsv = async () => {
    setExporting(true);
    setExportError("");
    const params = new URLSearchParams();
    if (debouncedFilters.search.trim()) params.set("search", debouncedFilters.search.trim());
    if (debouncedFilters.action.trim()) params.set("action", debouncedFilters.action.trim());
    if (debouncedFilters.entityType) params.set("entityType", debouncedFilters.entityType);
    const url = `${exportEndpoint}${params.size ? `?${params.toString()}` : ""}`;
    try {
      await downloadCsvFromEndpoint(url, exportFilename, "The audit export could not be downloaded.");
      toast.success("Audit log exported.");
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : "The audit export could not be downloaded.";
      setExportError(msg);
      toast.error(msg);
    } finally {
      setExporting(false);
    }
  };

  const entityOptions = entityTypes.map((type) => ({
    value: type,
    label: type.toLowerCase().replace(/_/g, " "),
  }));

  const columns: ResponsiveTableColumn<AuditLogRow>[] = [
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
    {
      key: "when",
      header: "When",
      render: (row) => (
        <span className="whitespace-nowrap tabular-ledger">
          {row.createdAt ? formatMandaueDateTime(row.createdAt) : "—"}
        </span>
      ),
    },
    { key: "action", header: "Action", render: (row) => <span className="break-words font-mono text-xs">{row.action}</span> },
    { key: "entity", header: "Entity", render: (row) => <span className="break-words">{row.entityType}</span> },
    { key: "entity-id", header: "Entity ID", render: (row) => <span className="break-all font-mono text-xs">{row.entityId}</span> },
  ];

  const filtered = Boolean(filters.search.trim() || filters.action.trim() || filters.entityType);

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      {heading && (
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <ScrollText aria-hidden="true" className="size-4 text-muted-foreground" />
          {heading}
        </h2>
      )}

      <search aria-label="Activity log filters">
        <DataTableToolbar
          search={filters.search}
          onSearchChange={(value) => setFilter("search", value)}
          searchPlaceholder="Search action, entity, or actor"
          searchLabel="Search audit entries by action, entity, or actor"
          filters={(
            <>
              <div className="grid min-w-0 gap-1">
                <Label htmlFor="audit-action-filter" className="text-xs">Action code</Label>
                <Input
                  id="audit-action-filter"
                  value={filters.action}
                  onChange={(event) => setFilter("action", event.target.value)}
                  placeholder="Exact action, e.g. TASK_ASSIGNED"
                  className="min-h-11 w-full sm:w-48"
                />
              </div>
              <Select
                items={[{ value: "ALL", label: "All entity types" }, ...entityOptions]}
                value={filters.entityType || "ALL"}
                onValueChange={(value) => setFilter("entityType", value === "ALL" ? "" : (value ?? ""))}
              >
                <SelectTrigger size="sm" className="min-h-11 w-full sm:w-48" aria-label="Filter by entity type">
                  <SelectValue placeholder="All entity types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All entity types</SelectItem>
                  {entityOptions.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </>
          )}
          actions={(
            <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={() => void exportCsv()} disabled={exporting}>
              <FileDown className="size-4" aria-hidden="true" />
              {exporting ? "Exporting…" : exportLabel}
            </Button>
          )}
        />
      </search>

      {exportError && <p role="alert" className="break-words text-sm text-destructive">{exportError}</p>}
      {error && rows.length > 0 && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {loading && rows.length === 0 ? (
        <EmptyState kind="loading" title="Loading audit entries" />
      ) : error && rows.length === 0 ? (
        <EmptyState
          kind="error"
          title="The audit log could not be loaded"
          description={error}
          action={<Button type="button" variant="outline" className="min-h-11" onClick={reload}>Retry</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState kind={filtered ? "filtered" : "empty"} title={filtered ? "No audit entries match these filters" : "No audit entries yet"} />
      ) : (
        <ResponsiveTable caption={caption} columns={columns} rows={rows} getRowKey={(row) => row.id} />
      )}

      <div className="min-w-0 max-w-full">
        <DataTablePagination
          page={page}
          pageSize={pageSize}
          total={total}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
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
                <KeyValue label="Action" value={detail.action} valueClassName="font-mono" />
                <KeyValue label="Entity type" value={detail.entityType} />
                <KeyValue
                  label="Entity ID"
                  value={detail.entityId}
                  className="sm:col-span-2"
                  valueClassName="break-all font-mono text-xs"
                />
                <KeyValue
                  label="Actor"
                  value={`${detail.actor?.fullName ?? "System"} · ${detail.actor?.role ?? "—"}`}
                />
                <KeyValue
                  label="Recorded"
                  value={detail.createdAt ? formatMandaueDateTime(detail.createdAt) : "—"}
                  valueClassName="tabular-ledger"
                />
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
