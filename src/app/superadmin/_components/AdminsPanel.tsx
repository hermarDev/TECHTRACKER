"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, KeyRound, Pencil, Plus, Power, UserCog } from "lucide-react";
import { ResetPasswordDialog } from "@/components/shell/ResetPasswordDialog";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { PasswordInput } from "@/components/shell/PasswordInput";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AdminRow } from "./types";
import { jsonFetch } from "@/lib/paginated-resource";
import { formatMandaueDateTime } from "@/lib/time";

// Subsystem 1 — Admin CRUD / Toggle
// ============================================================================

export function AdminsPanel({ onMutate }: { onMutate?: () => void }) {
  const [rows, setRows] = React.useState<AdminRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createDraft, setCreateDraft] = React.useState({ fullName: "", email: "", password: "", phone: "" });
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createFieldErrors, setCreateFieldErrors] = React.useState({ fullName: "", email: "", password: "" });
  const [createBusy, setCreateBusy] = React.useState(false);
  const [resetTarget, setResetTarget] = React.useState<AdminRow | null>(null);
  const [editing, setEditing] = React.useState<AdminRow | null>(null);
  const [pendingToggle, setPendingToggle] = React.useState<AdminRow | null>(null);
  const [toggleBusy, setToggleBusy] = React.useState(false);
  const [editDraft, setEditDraft] = React.useState({ fullName: "", email: "", phone: "" });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editFieldErrors, setEditFieldErrors] = React.useState({ fullName: "", email: "" });
  const [editBusy, setEditBusy] = React.useState(false);
  const [detail, setDetail] = React.useState<AdminRow | null>(null);

  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timer);
  }, [search]);

  const load = React.useCallback(async (targetPage: number, targetSize: number, signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(null);
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
    if (statusFilter) params.set("status", statusFilter);
    try {
      const { ok, body } = await jsonFetch<{ data: AdminRow[]; total: number }>(`/api/superadmin/admins?${params}`, { signal });
      if (!ok) {
        setLoadError(body.error ?? "Technical Staff accounts could not be loaded.");
        return;
      }
      setRows(body.data ?? []);
      setTotal(body.total ?? 0);
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setLoadError("Technical Staff accounts could not be loaded. Check your connection and retry.");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [debouncedSearch, statusFilter]);

  React.useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => void load(page, pageSize, controller.signal), 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load, page, pageSize]);

  const createAdmin = async () => {
    const fieldErrors = {
      fullName: createDraft.fullName.trim().length < 2 ? "Full name must be at least 2 characters." : "",
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(createDraft.email.trim()) ? "" : "Enter a valid email address.",
      password: [...createDraft.password].length < 8 || new TextEncoder().encode(createDraft.password).length > 72
        ? "Use at least 8 characters and no more than 72 UTF-8 bytes."
        : "",
    };
    setCreateFieldErrors(fieldErrors);
    if (fieldErrors.fullName || fieldErrors.email || fieldErrors.password) return;
    setCreateBusy(true);
    setCreateError(null);
    const { ok, body } = await jsonFetch<{ admin: AdminRow }>("/api/superadmin/admins", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fullName: createDraft.fullName.trim(),
        email: createDraft.email.trim(),
        password: createDraft.password,
        phone: createDraft.phone.trim() || null,
      }),
    });
    setCreateBusy(false);
    if (!ok) {
      setCreateError(body.error ?? "The Technical Staff account could not be created.");
      return;
    }
    toast.success(`Technical Staff account for ${createDraft.fullName.trim()} created.`);
    setCreateFieldErrors({ fullName: "", email: "", password: "" });
    setCreateOpen(false);
    setCreateDraft({ fullName: "", email: "", password: "", phone: "" });
    void load(page, pageSize);
    onMutate?.();
  };

  const saveEdit = async () => {
    if (!editing) return;
    const fieldErrors = {
      fullName: editDraft.fullName.trim().length < 2 ? "Full name must be at least 2 characters." : "",
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(editDraft.email.trim()) ? "" : "Enter a valid email address.",
    };
    setEditFieldErrors(fieldErrors);
    if (fieldErrors.fullName || fieldErrors.email) return;
    setEditBusy(true);
    setEditError(null);
    const { ok, body } = await jsonFetch<{ admin: AdminRow }>("/api/superadmin/admins", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        adminId: editing.id,
        fullName: editDraft.fullName.trim(),
        email: editDraft.email.trim(),
        phone: editDraft.phone.trim() || null,
      }),
    });
    setEditBusy(false);
    if (!ok) {
      setEditError(body.error ?? "The Technical Staff account could not be updated.");
      return;
    }
    toast.success("Technical Staff account details saved.");
    setEditFieldErrors({ fullName: "", email: "" });
    setEditing(null);
    void load(page, pageSize);
  };

  const toggleStatus = async (admin: AdminRow) => {
    const next = admin.status === "ACTIVE" ? "DEACTIVATED" : "ACTIVE";
    const { ok, body } = await jsonFetch<{ admin: AdminRow }>("/api/superadmin/admins", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ adminId: admin.id, status: next }),
    });
    if (!ok) {
      toast.error(body.error ?? "The status change could not be recorded.");
      return;
    }
    toast.success(`${admin.fullName} is now ${next === "ACTIVE" ? "active" : "deactivated"}.`);
    void load(page, pageSize);
    onMutate?.();
  };

  const columns: ResponsiveTableColumn<AdminRow>[] = [
    { key: "admin", header: "Technical Staff", rowHeader: true, render: (admin) => (
      <Button
        type="button"
        variant="ghost"
        className="h-auto min-h-11 min-w-0 max-w-full justify-start whitespace-normal p-2 text-left"
        onClick={() => setDetail(admin)}
      >
        <span className="min-w-0 break-words">
          <span className="block font-medium">{admin.fullName}</span>
          <span className="block break-all text-xs font-normal text-muted-foreground">{admin.email}</span>
        </span>
      </Button>
    ) },
    { key: "batches", header: "Batches", render: (admin) => <span className="tabular-ledger">{admin.coordinatedBatches}</span> },
    { key: "rooms", header: "Rooms", render: (admin) => <span className="tabular-ledger">{admin.assignedRooms}</span> },
    { key: "status", header: "Status", render: (admin) => <StatusBadge status={admin.status} /> },
    { key: "since", header: "Since", render: (admin) => <span className="tabular-ledger">{formatMandaueDateTime(admin.createdAt)}</span> },
    {
      key: "actions",
      header: "Actions",
      render: (admin) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="min-h-11 lg:min-h-9" onClick={() => {
            setEditing(admin);
            setEditDraft({ fullName: admin.fullName, email: admin.email, phone: admin.phone ?? "" });
            setEditError(null);
          }}>
            <Pencil className="size-4" />Edit
          </Button>
          <Button type="button" variant="outline" size="sm" className="min-h-11 lg:min-h-9" onClick={() => setResetTarget(admin)}>
            Reset password
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 lg:min-h-9" onClick={() => setPendingToggle(admin)}>
            <Power className="size-4" />{admin.status === "ACTIVE" ? "Deactivate" : "Activate"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <UserCog className="size-4 text-muted-foreground" />
          Technical Staff accounts
        </h2>
      </div>

      <DataTableToolbar
        search={search}
        onSearchChange={(value) => {
          setPage(1);
          setSearch(value);
        }}
        searchPlaceholder="Search name or email"
        searchLabel="Search Technical Staff by name or email"
        filters={(
          <Select
            items={[
              { value: "ALL", label: "All statuses" },
              { value: "ACTIVE", label: "Active" },
              { value: "DEACTIVATED", label: "Deactivated" },
            ]}
            value={statusFilter || "ALL"}
            onValueChange={(value) => {
              setPage(1);
              setStatusFilter(value === "ALL" ? "" : (value ?? ""));
            }}
          >
            <SelectTrigger size="sm" className="min-h-11 w-full sm:w-36" aria-label="Filter Technical Staff status">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All statuses</SelectItem>
              <SelectItem value="ACTIVE">Active</SelectItem>
              <SelectItem value="DEACTIVATED">Deactivated</SelectItem>
            </SelectContent>
          </Select>
        )}
        actions={(
          <Button type="button" size="sm" className="min-h-11" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New Technical Staff
          </Button>
        )}
      />

      {loadError && rows.length > 0 && <p role="alert" className="text-sm text-destructive">{loadError}</p>}
      {loading && rows.length === 0 ? (
        <EmptyState kind="loading" title="Loading Technical Staff accounts" />
      ) : loadError && rows.length === 0 ? (
        <EmptyState
          kind="error"
          title="Technical Staff accounts could not be loaded"
          description={loadError}
          action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void load(page, pageSize)}>Retry</Button>}
        />
      ) : rows.length === 0 ? (
        <EmptyState kind={search || statusFilter ? "filtered" : "empty"} title={search || statusFilter ? "No Technical Staff accounts match these filters" : "No Technical Staff accounts"} />
      ) : (
        <ResponsiveTable caption="Technical Staff accounts" rows={rows} columns={columns} getRowKey={(admin) => admin.id} />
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

      {resetTarget && <ResetPasswordDialog target={resetTarget} onClose={() => setResetTarget(null)} />}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create Technical Staff account</DialogTitle>
            <DialogDescription>Technical Staff accounts sign in with the credentials defined here.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="admin-fullname"
              label="Full name"
              value={createDraft.fullName}
              onChange={(e) => setCreateDraft((d) => ({ ...d, fullName: e.target.value }))}
              error={createFieldErrors.fullName}
            />
            <FloatingInput
              id="admin-email"
              label="Email"
              type="email"
              value={createDraft.email}
              onChange={(e) => setCreateDraft((d) => ({ ...d, email: e.target.value }))}
              error={createFieldErrors.email}
            />
            <PasswordInput
              id="admin-password"
              autoComplete="new-password"
              label="Temporary password"
              value={createDraft.password}
              onChange={(e) => setCreateDraft((d) => ({ ...d, password: e.target.value }))}
              error={createFieldErrors.password}
            />
            <FloatingInput
              id="admin-phone"
              label="Phone (optional)"
              value={createDraft.phone}
              onChange={(e) => setCreateDraft((d) => ({ ...d, phone: e.target.value }))}
            />
            {createError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot create account</AlertTitle>
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void createAdmin()} disabled={createBusy}>
                <KeyRound className="size-4" />
                {createBusy ? "Creating…" : "Create Technical Staff"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Technical Staff account</DialogTitle>
            <DialogDescription>Status toggling is a separate action from the account list.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="edit-admin-name"
              label="Full name"
              value={editDraft.fullName}
              onChange={(e) => {
                setEditDraft((d) => ({ ...d, fullName: e.target.value }));
                setEditFieldErrors((current) => ({ ...current, fullName: "" }));
              }}
              error={editFieldErrors.fullName}
            />
            <FloatingInput
              id="edit-admin-email"
              label="Email"
              type="email"
              value={editDraft.email}
              onChange={(e) => {
                setEditDraft((d) => ({ ...d, email: e.target.value }));
                setEditFieldErrors((current) => ({ ...current, email: "" }));
              }}
              error={editFieldErrors.email}
            />
            <FloatingInput
              id="edit-admin-phone"
              label="Phone"
              value={editDraft.phone}
              onChange={(e) => setEditDraft((d) => ({ ...d, phone: e.target.value }))}
            />
            {editError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot save account</AlertTitle>
                <AlertDescription>{editError}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void saveEdit()} disabled={editBusy}>
                {editBusy ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pendingToggle !== null}
        onOpenChange={(open) => {
          if (!open) setPendingToggle(null);
        }}
        title={
          pendingToggle
            ? `${pendingToggle.status === "ACTIVE" ? "Deactivate" : "Reactivate"} ${pendingToggle.fullName}?`
            : ""
        }
        description={
          pendingToggle?.status === "ACTIVE"
            ? `This Technical Staff member will immediately lose access to TechTracker. Affects ${pendingToggle.coordinatedBatches} ${pendingToggle.coordinatedBatches === 1 ? "batch" : "batches"} and ${pendingToggle.assignedRooms} ${pendingToggle.assignedRooms === 1 ? "room" : "rooms"}.`
            : "This Technical Staff member will regain access to TechTracker."
        }
        confirmLabel={pendingToggle?.status === "ACTIVE" ? "Deactivate account" : "Reactivate account"}
        cancelLabel={pendingToggle?.status === "ACTIVE" ? "Keep active" : "Cancel"}
        variant={pendingToggle?.status === "ACTIVE" ? "destructive" : "default"}
        busy={toggleBusy}
        onConfirm={async () => {
          if (!pendingToggle) return;
          setToggleBusy(true);
          try {
            await toggleStatus(pendingToggle);
          } finally {
            setToggleBusy(false);
            setPendingToggle(null);
          }
        }}
      />

      <Dialog open={detail !== null} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Technical Staff details</DialogTitle>
            <DialogDescription>Account scope and status for this technical staff member.</DialogDescription>
          </DialogHeader>
          {detail && (
            <dl className="grid min-w-0 gap-3 rounded-xl border border-border p-4 text-sm sm:grid-cols-2">
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-xs font-medium text-muted-foreground">Name</dt>
                <dd className="break-words font-medium">{detail.fullName}</dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-xs font-medium text-muted-foreground">Email</dt>
                <dd className="break-all">{detail.email}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">Phone</dt>
                <dd className="break-words">{detail.phone ?? "—"}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">Status</dt>
                <dd><StatusBadge status={detail.status} /></dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">Assigned batches</dt>
                <dd className="tabular-ledger">{detail.coordinatedBatches}</dd>
              </div>
              <div className="min-w-0">
                <dt className="text-xs font-medium text-muted-foreground">Assigned rooms</dt>
                <dd className="tabular-ledger">{detail.assignedRooms}</dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-xs font-medium text-muted-foreground">Account created</dt>
                <dd className="tabular-ledger">{formatMandaueDateTime(detail.createdAt)}</dd>
              </div>
            </dl>
          )}
          <div className="flex justify-end">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setDetail(null)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ============================================================================
