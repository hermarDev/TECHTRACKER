"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, KeyRound, Pencil, Plus, Power, Search, UserCog } from "lucide-react";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { EmptyState } from "@/components/shell/EmptyState";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { PasswordInput } from "@/components/shell/PasswordInput";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { AdminRow } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 1 — Admin CRUD / Toggle
// ============================================================================

export function AdminsPanel({ onMutate }: { onMutate?: () => void }) {
  const [rows, setRows] = React.useState<AdminRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createDraft, setCreateDraft] = React.useState({ fullName: "", email: "", password: "", phone: "" });
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createFieldErrors, setCreateFieldErrors] = React.useState({ fullName: "", email: "", password: "" });
  const [createBusy, setCreateBusy] = React.useState(false);
  const [editing, setEditing] = React.useState<AdminRow | null>(null);
  const [pendingToggle, setPendingToggle] = React.useState<AdminRow | null>(null);
  const [toggleBusy, setToggleBusy] = React.useState(false);
  const [editDraft, setEditDraft] = React.useState({ fullName: "", email: "", phone: "" });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editFieldErrors, setEditFieldErrors] = React.useState({ fullName: "" });
  const [editBusy, setEditBusy] = React.useState(false);

  const load = React.useCallback(async (targetPage: number, targetSize: number) => {
    const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
    if (search.trim()) params.set("search", search.trim());
    if (statusFilter) params.set("status", statusFilter);
    const { ok, body } = await jsonFetch<{ data: AdminRow[]; total: number }>(`/api/superadmin/admins?${params}`);
    if (!ok) {
      toast.error(body.error ?? "Admin accounts could not be loaded.");
      return;
    }
    setRows(body.data ?? []);
    setTotal(body.total ?? 0);
  }, [search, statusFilter]);

  React.useEffect(() => {
    const loadData = async () => {
      void load(page, pageSize);
    };
    loadData();
  }, [load, page, pageSize]);

  const createAdmin = async () => {
    const fieldErrors = {
      fullName: createDraft.fullName.trim().length < 2 ? "Full name must be at least 2 characters." : "",
      email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(createDraft.email.trim()) ? "" : "Enter a valid email address.",
      password: createDraft.password.length < 8 ? "Password must be at least 8 characters." : "",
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
      setCreateError(body.error ?? "The admin account could not be created.");
      return;
    }
    toast.success(`Admin account for ${createDraft.fullName.trim()} created.`);
    setCreateFieldErrors({ fullName: "", email: "", password: "" });
    setCreateOpen(false);
    setCreateDraft({ fullName: "", email: "", password: "", phone: "" });
    void load(page, pageSize);
    onMutate?.();
  };

  const saveEdit = async () => {
    if (!editing) return;
    const fullNameError = editDraft.fullName.trim().length < 2 ? "Full name must be at least 2 characters." : "";
    setEditFieldErrors({ fullName: fullNameError });
    if (fullNameError) return;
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
      setEditError(body.error ?? "The admin account could not be updated.");
      return;
    }
    toast.success("Admin account details saved.");
    setEditFieldErrors({ fullName: "" });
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
    { key: "admin", header: "Admin", rowHeader: true, render: (admin) => <div><p className="font-medium">{admin.fullName}</p><p className="text-xs text-muted-foreground">{admin.email}</p></div> },
    { key: "batches", header: "Batches", render: (admin) => <span className="tabular-ledger">{admin.coordinatedBatches}</span> },
    { key: "rooms", header: "Rooms", render: (admin) => <span className="tabular-ledger">{admin.assignedRooms}</span> },
    { key: "status", header: "Status", render: (admin) => <StatusBadge status={admin.status} /> },
    { key: "since", header: "Since", render: (admin) => <span className="tabular-ledger">{formatDateTime(admin.createdAt)}</span> },
    {
      key: "actions",
      header: "Actions",
      render: (admin) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={() => {
            setEditing(admin);
            setEditDraft({ fullName: admin.fullName, email: admin.email, phone: admin.phone ?? "" });
            setEditError(null);
          }}>
            <Pencil className="size-4" />Edit
          </Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-9" onClick={() => setPendingToggle(admin)}>
            <Power className="size-4" />{admin.status === "ACTIVE" ? "Deactivate" : "Activate"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <UserCog className="size-4 text-muted-foreground" />
          Coordinator (Admin) accounts
        </h3>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs text-muted-foreground [&>span]:min-w-0 [&>span]:max-w-full [&_input]:min-w-0 [&_input]:max-w-full [&_select]:min-w-0 [&_select]:max-w-full">
          <span className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2" />
            <input
              aria-label="Search admins"
              value={search}
              onChange={(e) => {
                setPage(1);
                setSearch(e.target.value);
              }}
              placeholder="Search name or email..."
              className="min-h-11 w-full rounded-md border border-input bg-background pl-7 pr-2 text-xs"
            />
          </span>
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
            <SelectTrigger size="sm" className="min-h-11 w-36" aria-label="Filter admin status">
              <SelectValue placeholder="All statuses" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ALL">All statuses</SelectItem>
              <SelectItem value="ACTIVE">Active</SelectItem>
              <SelectItem value="DEACTIVATED">Deactivated</SelectItem>
            </SelectContent>
          </Select>
          <Button type="button" size="sm" className="min-h-11" onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" />
            New Admin
          </Button>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState kind={search || statusFilter ? "filtered" : "empty"} title={search || statusFilter ? "No admin accounts match these filters" : "No coordinator accounts"} />
      ) : (
        <ResponsiveTable caption="Coordinator admin accounts" rows={rows} columns={columns} getRowKey={(admin) => admin.id} />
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

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Create admin account</DialogTitle>
            <DialogDescription>Coordinator accounts sign in with the credentials defined here.</DialogDescription>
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
                {createBusy ? "Creating…" : "Create admin"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit admin account</DialogTitle>
            <DialogDescription>Status toggling is a separate action from the account list.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="edit-admin-name"
              label="Full name"
              value={editDraft.fullName}
              onChange={(e) => setEditDraft((d) => ({ ...d, fullName: e.target.value }))}
              error={editFieldErrors.fullName}
            />
            <FloatingInput
              id="edit-admin-email"
              label="Email"
              type="email"
              value={editDraft.email}
              onChange={(e) => setEditDraft((d) => ({ ...d, email: e.target.value }))}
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
            ? "This coordinator will immediately lose access to TechTracker until reactivated."
            : "This coordinator will regain access to TechTracker."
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
    </div>
  );
}

// ============================================================================
