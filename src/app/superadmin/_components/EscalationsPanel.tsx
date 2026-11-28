"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Gavel } from "lucide-react";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { EmptyState } from "@/components/shell/EmptyState";
import { InlineError } from "@/components/shell/InlineError";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { EscalationRow } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 4 — Flagged Attendance & Escalation Rulings
// ============================================================================

const RULING_STATUSES = ["OPEN", "APPROVED", "UPHELD", "DISMISSED"] as const;
const RULING_STATUS_LABELS = {
  OPEN: "Open cases",
  APPROVED: "Approved",
  UPHELD: "Upheld",
  DISMISSED: "Dismissed",
} as const;

export function EscalationsPanel({ onMutate }: { onMutate?: () => void }) {
  const [rows, setRows] = React.useState<EscalationRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [statusFilter, setStatusFilter] = React.useState<string>("OPEN");
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [ruling, setRuling] = React.useState<EscalationRow | null>(null);
  const [rulingStatus, setRulingStatus] = React.useState<string>("APPROVED");
  const [rulingNote, setRulingNote] = React.useState("");
  const [rulingNoteError, setRulingNoteError] = React.useState("");
  const [rulingError, setRulingError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async (targetPage: number, targetSize: number) => {
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (statusFilter) params.set("status", statusFilter);
    if (sourceFilter) params.set("sourceType", sourceFilter);
    const { ok, body } = await jsonFetch<{ data: EscalationRow[]; total: number }>(
      `/api/superadmin/escalations?${params}`,
    );
    if (!ok) {
      toast.error(body.error ?? "Escalation cases could not be loaded.");
      return;
    }
    setRows(body.data ?? []);
    setTotal(body.total ?? 0);
  }, [statusFilter, sourceFilter]);

  React.useEffect(() => {
    const loadData = async () => {
      void load(page, pageSize);
    };
    loadData();
  }, [load, page, pageSize]);

  const submitRuling = async () => {
    if (!ruling) return;
    if (rulingNote.trim().length === 0) {
      setRulingNoteError("A written ruling note is mandatory.");
      return;
    }
    setRulingNoteError("");
    setBusy(true);
    setRulingError(null);
    const { ok, body } = await jsonFetch<{ escalation: EscalationRow }>("/api/superadmin/escalations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ escalationId: ruling.id, status: rulingStatus, rulingNote: rulingNote.trim() }),
    });
    setBusy(false);
    if (!ok) {
      setRulingError(body.error ?? "The ruling could not be recorded.");
      return;
    }
    toast.success(`Escalation ruled ${rulingStatus.toLowerCase()} and propagated to the linked record.`);
    setRuling(null);
    setRulingNote("");
    void load(page, pageSize);
    onMutate?.();
  };

  const columns: ResponsiveTableColumn<EscalationRow>[] = [
    { key: "case", header: "Case", rowHeader: true, render: (row) => <div><p className="font-medium">{row.summary}</p><p className="text-xs text-muted-foreground">{row.sourceType === "ATTENDANCE" ? "Attendance escalation" : "Task review escalation"}</p></div> },
    { key: "student", header: "Student", render: (row) => <div><p>{row.student.fullName}</p><p className="font-mono text-xs tabular-ledger text-muted-foreground">{row.student.studentIdNo ?? "—"}</p></div> },
    { key: "raised-by", header: "Raised by", render: (row) => row.raisedBy?.fullName ?? "—" },
    { key: "filed", header: "Filed", render: (row) => <span className="tabular-ledger">{formatDateTime(row.createdAt)}</span> },
    { key: "status", header: "Status", render: (row) => <StatusBadge status={row.status} /> },
    {
      key: "action",
      header: "Action",
      render: (row) => row.status === "OPEN" ? (
        <Button type="button" size="sm" className="min-h-11 sm:min-h-9" onClick={() => {
          setRuling(row);
          setRulingStatus("APPROVED");
          setRulingNote("");
          setRulingError(null);
        }}>
          <Gavel className="size-4" />Rule on case
        </Button>
      ) : (
        <span className="text-xs text-muted-foreground">{row.rulingNote ? `“${row.rulingNote.slice(0, 48)}${row.rulingNote.length > 48 ? "…" : ""}”` : "—"}</span>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <Gavel className="size-4 text-muted-foreground" />
          Flagged attendance & escalation rulings
        </h3>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs text-muted-foreground [&>span]:min-w-0 [&>span]:max-w-full [&_input]:min-w-0 [&_input]:max-w-full [&_select]:min-w-0 [&_select]:max-w-full">
          <Select
            items={RULING_STATUSES.map((status) => ({ value: status, label: RULING_STATUS_LABELS[status] }))}
            value={statusFilter}
            onValueChange={(value) => {
              setPage(1);
              setStatusFilter(value ?? "");
            }}
          >
            <SelectTrigger size="sm" className="min-h-11 w-36" aria-label="Filter by ruling status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RULING_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {RULING_STATUS_LABELS[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            items={[
              { value: "ALL", label: "All sources" },
              { value: "ATTENDANCE", label: "Attendance" },
              { value: "TASK_REVIEW", label: "Task review" },
            ]}
            value={sourceFilter || "ALL"}
            onValueChange={(value) => {
              setPage(1);
              setSourceFilter(value === "ALL" ? "" : (value ?? ""));
            }}
          >
            <SelectTrigger size="sm" className="min-h-11 w-36" aria-label="Filter by escalation source">
              <SelectValue placeholder="All sources" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All sources</SelectItem>
              <SelectItem value="ATTENDANCE">Attendance</SelectItem>
              <SelectItem value="TASK_REVIEW">Task review</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState kind="filtered" title="No escalation cases match these filters" />
      ) : (
        <ResponsiveTable caption="Escalation cases and rulings" columns={columns} rows={rows} getRowKey={(row) => row.id} />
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

      <Dialog open={ruling !== null} onOpenChange={(open) => !open && setRuling(null)}>
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Escalation ruling</DialogTitle>
            <DialogDescription>
              The ruling propagates to the flagged attendance log or task assignment and notifies the student
              and the raising coordinator.
            </DialogDescription>
          </DialogHeader>
          {ruling && (
            <div className="grid gap-3">
              <div className="grid gap-1 rounded-lg border border-border bg-muted/30 p-3 text-sm">
                <p className="font-medium">{ruling.summary}</p>
                <p className="text-xs text-muted-foreground">{ruling.policyDetails}</p>
                <p className="text-xs text-muted-foreground">
                  Student: {ruling.student.fullName} ({ruling.student.studentIdNo ?? "—"})
                </p>
              </div>
              <fieldset className="grid gap-2">
                <legend className="text-sm font-medium">Ruling</legend>
                {(["APPROVED", "UPHELD", "DISMISSED"] as const).map((option) => (
                  <label key={option} className="flex min-h-11 items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="ruling-status"
                      value={option}
                      checked={rulingStatus === option}
                      onChange={() => setRulingStatus(option)}
                    />
                    {option === "APPROVED"
                      ? "Approved — student favour, credited hours restored"
                      : option === "UPHELD"
                        ? "Upheld — original irregularity stands with credit adjustment"
                        : "Dismissed — coordinator decision confirmed"}
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-1.5">
                <Label htmlFor="ruling-note">Ruling note (mandatory)</Label>
                <Textarea
                  id="ruling-note"
                  value={rulingNote}
                  onChange={(e) => {
                    setRulingNote(e.target.value);
                    setRulingNoteError("");
                  }}
                  placeholder="Written basis for this ruling"
                  className="min-h-24"
                  aria-invalid={Boolean(rulingNoteError)}
                  aria-describedby={rulingNoteError ? "ruling-note-error" : undefined}
                />
                {rulingNoteError && <InlineError message={rulingNoteError} id="ruling-note-error" />}
              </div>
              {rulingError && (
                <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                  <CircleAlert />
                  <AlertTitle>Cannot record ruling</AlertTitle>
                  <AlertDescription>{rulingError}</AlertDescription>
                </Alert>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setRuling(null)}>
                  Cancel
                </Button>
                <Button type="button" className="min-h-11" onClick={() => void submitRuling()} disabled={busy}>
                  <Gavel className="size-4" />
                  {busy ? "Recording…" : "Record ruling"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

    </div>
  );
}

// ============================================================================
