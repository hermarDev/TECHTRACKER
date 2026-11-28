"use client";

import * as React from "react";
import Link from "next/link";
import { Activity, CircleAlert, FileDown, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AppShell } from "@/components/shell/AppShell";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Role } from "@/lib/types";

type User = { id: string; fullName: string; email: string; role: Role };
type AuditRow = {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  details: unknown;
  createdAt: string;
  actor: { fullName: string; email: string; role: string } | null;
};
type AuditResponse = {
  data: AuditRow[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  entityTypes: string[];
  error?: string;
};

function formatDateTime(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp)
    ? new Date(timestamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
    : "—";
}

function addFilters(
  params: URLSearchParams,
  filters: { search: string; entityType: string; action: string },
) {
  if (filters.search) params.set("search", filters.search);
  if (filters.entityType) params.set("entityType", filters.entityType);
  if (filters.action) params.set("action", filters.action);
}

export default function AdminLogsPage() {
  const [user, setUser] = React.useState<User | null>(null);
  const [authError, setAuthError] = React.useState<string | null>(null);
  const [rows, setRows] = React.useState<AuditRow[]>([]);
  const [entityTypes, setEntityTypes] = React.useState<string[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [entityType, setEntityType] = React.useState("");
  const [action, setAction] = React.useState("");
  const [isLoading, setIsLoading] = React.useState(true);
  const [isExporting, setIsExporting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/me", { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Your session expired. Please sign in again.");
        return response.json() as Promise<{ user: User }>;
      })
      .then((body) => { if (!controller.signal.aborted) setUser(body.user); })
      .catch((requestError: unknown) => {
        if (requestError instanceof Error && requestError.name === "AbortError") return;
        setAuthError(requestError instanceof Error ? requestError.message : "Account could not be loaded.");
      });
    return () => controller.abort();
  }, []);

  React.useEffect(() => {
    if (!user || user.role === "STUDENT") return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        addFilters(params, { search: search.trim(), entityType, action: action.trim() });
        const response = await fetch(`/api/admin/audit?${params}`, { signal: controller.signal });
        const body = await response.json().catch(() => ({})) as AuditResponse;
        if (!response.ok) throw new Error(body.error ?? "The activity log could not be loaded.");
        if (controller.signal.aborted) return;
        setRows(body.data ?? []);
        setEntityTypes(body.entityTypes ?? []);
        setPage(body.page ?? page);
        setPageSize(body.pageSize ?? pageSize);
        setTotal(body.total ?? 0);
      } catch (requestError) {
        if (!controller.signal.aborted) {
          const message = requestError instanceof Error ? requestError.message : "The activity log could not be loaded.";
          setError(message);
        }
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [user, page, pageSize, search, entityType, action]);

  const exportCsv = async () => {
    const filters = { search: search.trim(), entityType, action: action.trim() };
    setIsExporting(true);
    try {
      const collected: AuditRow[] = [];
      const exportPageSize = 50;
      let totalPages = 1;
      for (let currentPage = 1; currentPage <= totalPages; currentPage += 1) {
        const params = new URLSearchParams({ page: String(currentPage), pageSize: String(exportPageSize) });
        addFilters(params, filters);
        const response = await fetch(`/api/admin/audit?${params}`);
        const body = await response.json().catch(() => ({})) as AuditResponse;
        if (!response.ok) throw new Error(body.error ?? "The filtered logs could not be exported.");
        if (currentPage === 1) totalPages = Math.max(1, body.totalPages ?? Math.ceil((body.total ?? 0) / exportPageSize));
        if (!body.data?.length) break;
        collected.push(...body.data);
      }
      if (collected.length === 0) {
        toast.error("There are no activity logs to export with the current filters.");
        return;
      }
      const csvRows = collected.map((row) => ({
        createdAt: row.createdAt,
        actor: row.actor?.fullName ?? "System",
        actorEmail: row.actor?.email ?? "",
        actorRole: row.actor?.role ?? "",
        action: row.action,
        entityType: row.entityType,
        entityId: row.entityId,
        details: JSON.stringify(row.details ?? {}),
      }));
      const { generateCsv } = await import("@/lib/reports-export");
      const blob = new Blob([generateCsv(csvRows)], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `techtracker-activity-logs-${new Date().toISOString().slice(0, 10)}.csv`;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success(`Exported ${csvRows.length} filtered activity logs.`);
    } catch (exportError) {
      toast.error(exportError instanceof Error ? exportError.message : "The filtered logs could not be exported.");
    } finally {
      setIsExporting(false);
    }
  };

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
          <AlertTitle>Coordinator area</AlertTitle>
          <AlertDescription>Activity logs are available to administrators only.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  return (
    <AppShell
      user={user}
      title="Activity Logs"
      subtitle="Search role-scoped changes across tasks, inspections, and administration."
    >
      <section aria-labelledby="activity-log-heading" className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="activity-log-heading" className="flex items-center gap-2 text-base font-semibold">
            <Activity className="size-4 text-muted-foreground" aria-hidden="true" />
            Audit trail
          </h2>
        </div>
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Activity log problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <search aria-label="Activity log filters">
          <DataTableToolbar
            search={search}
            onSearchChange={(value) => { setPage(1); setSearch(value); }}
            searchPlaceholder="Search action, entity, or actor..."
            filters={(
              <>
                <label className="grid min-w-40 gap-1 text-xs text-muted-foreground">
                  Action
                  <input
                    type="text"
                    value={action}
                    onChange={(event) => { setPage(1); setAction(event.target.value); }}
                    placeholder="Exact action, e.g. TASK_ASSIGNED"
                    className="h-10 min-h-10 rounded-lg border border-input/70 bg-background px-3 text-sm text-foreground"
                  />
                </label>
                <Select
                  items={[
                    { value: "ALL", label: "All entity types" },
                    ...entityTypes.map((type) => ({ value: type, label: type.toLowerCase().replace(/_/g, " ") })),
                  ]}
                  value={entityType || "ALL"}
                  onValueChange={(value) => { setPage(1); setEntityType(value === "ALL" ? "" : (value ?? "")); }}
                >
                  <SelectTrigger size="sm" className="w-44" aria-label="Filter by entity type">
                    <SelectValue placeholder="All entity types" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All entity types</SelectItem>
                    {entityTypes.map((type) => (
                      <SelectItem key={type} value={type}>{type.toLowerCase().replace(/_/g, " ")}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
            actions={(
              <Button type="button" variant="outline" onClick={() => void exportCsv()} disabled={isExporting}>
                {isExporting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <FileDown className="size-4" aria-hidden="true" />}
                {isExporting ? "Exporting…" : "Export filtered CSV"}
              </Button>
            )}
          />
        </search>

        {isLoading ? (
          <div className="flex items-center justify-center py-10" role="status" aria-label="Loading activity logs">
            <Loader2 className="size-7 animate-spin text-muted-foreground" aria-hidden="true" />
          </div>
        ) : (
          <>
            <div className="min-w-0 overflow-x-auto">
              <Table>
                <caption className="sr-only">Activity log entries matching the current filters</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">When</TableHead>
                    <TableHead scope="col">Actor</TableHead>
                    <TableHead scope="col">Action</TableHead>
                    <TableHead scope="col">Entity</TableHead>
                    <TableHead scope="col">Entity ID</TableHead>
                    <TableHead scope="col">Details</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap tabular-ledger">{formatDateTime(row.createdAt)}</TableCell>
                      <TableCell>
                        <p className="font-medium">{row.actor?.fullName ?? "System"}</p>
                        <p className="text-xs text-muted-foreground">{row.actor?.role ?? "—"}</p>
                      </TableCell>
                      <TableCell className="font-mono text-xs">{row.action}</TableCell>
                      <TableCell>{row.entityType}</TableCell>
                      <TableCell className="max-w-48 break-all font-mono text-xs">{row.entityId}</TableCell>
                      <TableCell className="max-w-md break-words text-xs text-muted-foreground">
                        {JSON.stringify(row.details ?? {})}
                      </TableCell>
                    </TableRow>
                  ))}
                  {rows.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-sm text-muted-foreground">
                        No activity logs matched the current filters.
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <DataTablePagination
              page={page}
              pageSize={pageSize}
              total={total}
              onPageChange={setPage}
              onPageSizeChange={(size) => { setPage(1); setPageSize(size); }}
            />
          </>
        )}
      </section>
    </AppShell>
  );
}
