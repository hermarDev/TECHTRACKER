"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, ClipboardList, FileDown, FileText, Search, Wrench } from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { ConfirmDialog } from "@/components/shell/ConfirmDialog";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { formatMandaueDateTime } from "@/lib/time";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

type RoomUnit = { id: string; unitCode: string; condition: string };
type Room = { id: string; name: string; building: string; isAssigned?: boolean; units: RoomUnit[] };
type InspectionRow = {
  id: string;
  roomId: string;
  status: string;
  createdAt: string;
  summaryNote: string | null;
  room: { name: string; building: string };
  inspector: { fullName: string };
  items: { condition: string; remarks: string | null; photoKey: string | null }[];
};

function withPhotoCount(rows: InspectionRow[]): number {
  return rows.filter((row) => row.items.some((i) => Boolean(i.photoKey))).length;
}

function InspectionsContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [user, setUser] = React.useState<{ id: string; fullName: string; email: string; role: Role; status?: string } | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [rooms, setRooms] = React.useState<Room[]>([]);
  const [allowOpenLabInspections, setAllowOpenLabInspections] = React.useState(false);
  const [rows, setRows] = React.useState<InspectionRow[]>([]);
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [total, setTotal] = React.useState(0);
  const [statusFilter, setStatusFilter] = React.useState(() => {
    const status = searchParams.get("status") ?? "";
    return ["SUBMITTED", "REVIEWED"].includes(status) ? status : "";
  });
  const [error, setError] = React.useState<string | null>(null);
  const [queueError, setQueueError] = React.useState<string | null>(null);
  const [isLoadingInspections, setIsLoadingInspections] = React.useState(true);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [reviewTarget, setReviewTarget] = React.useState<InspectionRow | null>(null);
  const [roomSearch, setRoomSearch] = React.useState("");
  const [roomScope, setRoomScope] = React.useState<"ALL" | "ASSIGNED" | "OPEN">("ALL");
  const [buildingFilter, setBuildingFilter] = React.useState("ALL");
  const [roomPage, setRoomPage] = React.useState(1);
  const [roomPageSize, setRoomPageSize] = React.useState(15);
  const [inspectionSearch, setInspectionSearch] = React.useState("");
  const visibleInspections = rows;

  const assignedRooms = React.useMemo(
    () => user?.role === "STUDENT" ? rooms.filter((room) => room.isAssigned !== false) : [],
    [rooms, user?.role],
  );
  const directoryRooms = React.useMemo(
    () => user?.role === "STUDENT" ? rooms.filter((room) => room.isAssigned === false) : rooms,
    [rooms, user?.role],
  );
  const buildingOptions = React.useMemo(
    () => Array.from(new Set(directoryRooms.map((room) => room.building))).sort((a, b) => a.localeCompare(b)),
    [directoryRooms],
  );
  const filteredRooms = React.useMemo(() => {
    const query = roomSearch.trim().toLowerCase();
    return directoryRooms
      .filter((room) => {
        if (user?.role !== "STUDENT" && roomScope === "ASSIGNED" && room.isAssigned === false) return false;
        if (user?.role !== "STUDENT" && roomScope === "OPEN" && room.isAssigned !== false) return false;
        if (buildingFilter !== "ALL" && room.building !== buildingFilter) return false;
        if (!query) return true;
        return (
          room.name.toLowerCase().includes(query) ||
          room.building.toLowerCase().includes(query)
        );
      })
      .sort((a, b) => {
        const assignedDiff = Number(b.isAssigned !== false) - Number(a.isAssigned !== false);
        if (assignedDiff !== 0) return assignedDiff;
        const unitDiff = Number(b.units.length > 0) - Number(a.units.length > 0);
        if (unitDiff !== 0) return unitDiff;
        return a.name.localeCompare(b.name);
      });
  }, [directoryRooms, roomSearch, roomScope, buildingFilter, user?.role]);

  const visibleRooms = React.useMemo(
    () => filteredRooms.slice((roomPage - 1) * roomPageSize, roomPage * roomPageSize),
    [filteredRooms, roomPage, roomPageSize],
  );

  const canReview = user !== null && user.role !== "STUDENT";

  const load = React.useCallback(async () => {
    setError(null);
    try {
      const meRes = await fetch("/api/auth/me");
      if (meRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!meRes.ok) throw new Error("Your account could not be verified.");
      const me = (await meRes.json()) as { user: { id: string; fullName: string; email: string; role: Role; status?: string } };
      if (!isActiveAccountStatus(me.user.status)) {
        router.replace("/login?session=inactive");
        return;
      }
      setUser(me.user);
      const roomsRes = await fetch("/api/inspections/rooms");
      if (roomsRes.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!roomsRes.ok) {
        setError("Laboratory rooms could not be loaded. Please retry.");
      } else {
        const body = (await roomsRes.json()) as { rooms: Room[]; allowOpenLabInspections?: boolean };
        setRooms(body.rooms ?? []);
        setAllowOpenLabInspections(body.allowOpenLabInspections === true);
      }
      try {
        const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
        if (notifRes.ok) {
          const notifBody = (await notifRes.json()) as { unread: number };
          setUnread(notifBody.unread);
        }
      } catch {
        // Notification badge is best-effort in the local prototype.
      }
    } catch {
      setError("TechTracker could not reach the server. Check your connection and retry.");
    }
  }, [router]);

  const loadInspections = React.useCallback(
    async (targetPage: number, targetSize: number, status: string, search: string) => {
      setIsLoadingInspections(true);
      setQueueError(null);
      const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
      if (status) params.set("status", status);
      if (search.trim()) params.set("search", search.trim());
      try {
        const res = await fetch("/api/inspections?" + params.toString());
        if (res.status === 401) {
          router.replace("/login?session=inactive");
          return;
        }
        if (!res.ok) throw new Error("Could not load the inspection queue. Please retry.");
        const body = (await res.json()) as {
          data: InspectionRow[];
          page: number;
          pageSize: number;
          total: number;
        };
        setRows(body.data);
        setPage(body.page);
        setPageSize(body.pageSize);
        setTotal(body.total);
      } catch (cause) {
        setQueueError(cause instanceof Error ? cause.message : "Could not load the inspection queue.");
      } finally {
        setIsLoadingInspections(false);
      }
    },
    [router],
  );

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

  React.useEffect(() => {
    if (!user) return;
    const timer = window.setTimeout(() => {
      void loadInspections(page, pageSize, statusFilter, inspectionSearch);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [loadInspections, page, pageSize, statusFilter, inspectionSearch, user]);

  const review = async (id: string) => {
    setBusyId(id);
    try {
      const res = await fetch(`/api/inspections/${id}/review`, { method: "POST" });
      const body = (await res.json()) as { error?: string };
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!res.ok) {
        toast.error(body.error ?? "Review could not be recorded.");
        return;
      }
      toast.success("Inspection marked as Reviewed.");
      await loadInspections(page, pageSize, statusFilter, inspectionSearch);
    } catch {
      toast.error("Review could not be recorded. Check your connection and retry.");
    } finally {
      setBusyId(null);
    }
  };

  if (!user) {
    if (error) {
      return (
        <main className="mx-auto grid min-h-screen max-w-lg content-center gap-4 px-4 py-10">
          <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">{error}</div>
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>
            Retry loading lab inspections
          </Button>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading lab inspections…</p>
      </main>
    );
  }

  return (
    <AppShell
      user={user}
      unreadNotifications={unread}
      title="Lab Audit"
      subtitle="Room-by-unit condition audits — Functioning, Needs Maintenance, Needs Repair"
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        {error && (
          <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
            <CircleAlert />
            <AlertTitle>Connection problem</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {user.role === "STUDENT" && (
          <section aria-labelledby="assigned-rooms-heading" className="grid min-w-0 gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="assigned-rooms-heading" className="text-base font-semibold">Assigned to you</h2>
              <p className="text-xs text-muted-foreground">{assignedRooms.length} assigned room{assignedRooms.length === 1 ? "" : "s"}</p>
            </div>
            {assignedRooms.length === 0 ? (
              <p className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">No lab room is currently assigned to your account.</p>
            ) : (
              <ul className="grid min-w-0 gap-2">
                {assignedRooms.map((room) => {
                  const functioning = room.units.filter((unit) => unit.condition === "FUNCTIONING").length;
                  const maintenance = room.units.filter((unit) => unit.condition === "NEEDS_MAINTENANCE").length;
                  const repair = room.units.filter((unit) => unit.condition === "NEEDS_REPAIR").length;
                  return (
                    <li key={room.id} className="min-w-0">
                      <Link href={`/inspections/${room.id}`} className="grid min-h-20 min-w-0 gap-3 rounded-xl border border-primary/25 bg-card p-4 shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                        <div className="min-w-0">
                          <p className="font-semibold">{room.name}</p>
                          <p className="text-sm text-muted-foreground">{room.building} · {room.units.length} units</p>
                          <p className="mt-1 text-xs text-muted-foreground">{functioning} functioning · {maintenance} maintenance · {repair} repair</p>
                        </div>
                        <span className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border px-3 text-sm font-medium">
                          <Wrench className="size-4" aria-hidden="true" />Open checklist
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}

        {/* 09W — Recent inspection submissions (prioritized first for reviewers) */}
        <section aria-labelledby="recent-heading" className={`rounded-xl border border-border bg-card p-5 shadow-xs lg:p-6 ${canReview ? "order-1" : "order-2"}`}>
          <div className="flex flex-wrap items-center justify-between gap-3 [&>label]:min-w-0 [&>label]:max-w-full [&_select]:min-w-0 [&_select]:max-w-full">
            <h2 id="recent-heading" className="text-base font-semibold">
              Recent inspections
            </h2>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="relative min-w-0 flex-1 sm:w-64 sm:flex-none">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  value={inspectionSearch}
                  onChange={(event) => {
                    setPage(1);
                    setInspectionSearch(event.target.value);
                  }}
                  placeholder="Search by room, building, or inspector"
                  aria-label="Search inspections by room, building, or inspector"
                  className="min-h-11 pl-9"
                />
              </div>
              <span className="text-xs text-muted-foreground">Status</span>
              <Select
                items={[
                  { value: "ALL", label: "All statuses" },
                  { value: "SUBMITTED", label: "Submitted" },
                  { value: "REVIEWED", label: "Reviewed" },
                ]}
                value={statusFilter || "ALL"}
                onValueChange={(value) => {
                  setPage(1);
                  setStatusFilter(value === "ALL" ? "" : (value ?? ""));
                }}
              >
                <SelectTrigger className="min-h-11 w-36" aria-label="Filter by status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All statuses</SelectItem>
                  <SelectItem value="SUBMITTED">Submitted</SelectItem>
                  <SelectItem value="REVIEWED">Reviewed</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {queueError ? (
            <div role="alert" className="grid justify-items-center gap-3 py-12 text-center">
              <p className="text-sm text-destructive">{queueError}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void loadInspections(page, pageSize, statusFilter, inspectionSearch)}>
                Retry loading inspections
              </Button>
            </div>
          ) : isLoadingInspections ? (
            <p className="py-12 text-center text-sm text-muted-foreground" role="status">Loading inspections…</p>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <ClipboardList className="size-8 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium">
                {inspectionSearch.trim()
                  ? "No inspections match your search."
                  : statusFilter
                    ? "No inspections match the selected status."
                    : "No inspections recorded yet"}
              </p>
              <p className="text-sm text-muted-foreground">
                {inspectionSearch.trim() || statusFilter
                  ? "Change or clear the filters to see more inspections."
                  : "Open a room checklist below to submit the first audit."}
              </p>
            </div>
          ) : (
            <div className="mt-4 min-w-0 space-y-3">
              <ResponsiveTable
                caption="Recent inspections"
                rows={visibleInspections}
                getRowKey={(row) => row.id}
                columns={[
                  { key: "room", header: "Room", rowHeader: true, render: (row) => <span className="font-medium">{row.room.name}<span className="block text-xs font-normal text-muted-foreground">{row.room.building}</span></span> },
                  { key: "inspector", header: "Inspector", render: (row) => row.inspector.fullName },
                  { key: "units", header: "Units flagged", render: (row) => {
                    const flagged = row.items.filter((item) => item.condition !== "FUNCTIONING").length;
                    return <><span className="tabular-ledger">{flagged}</span><span className="text-muted-foreground"> of </span><span className="tabular-ledger">{row.items.length}</span></>;
                  } },
                  { key: "submitted", header: "Submitted", render: (row) => <span className="tabular-ledger">{formatMandaueDateTime(row.createdAt)}</span> },
                  { key: "status", header: "Status", render: (row) => <StatusBadge status={row.status} /> },
                  { key: "actions", header: "Actions", render: (row) => (
                    <div className="flex flex-wrap items-center gap-1.5 md:justify-end">
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" className="min-h-11" aria-label={`Export inspection for ${row.room.name}`} />}>
                          <FileDown className="size-4" /> Export
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem render={<a href={`/api/inspections/${row.id}/export?format=csv`} download />}>
                            <FileDown className="size-4" /> CSV
                          </DropdownMenuItem>
                          <DropdownMenuItem render={<a href={`/api/inspections/${row.id}/export?format=pdf`} download />}>
                            <FileText className="size-4" /> PDF
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      {canReview && row.status === "SUBMITTED" && (
                        <Button type="button" size="sm" className="min-h-11" disabled={busyId === row.id} onClick={() => setReviewTarget(row)}>
                          <CheckCircle2 className="size-4" />
                          {busyId === row.id ? "Marking…" : "Admin Review"}
                        </Button>
                      )}
                    </div>
                  ) },
                ] satisfies ResponsiveTableColumn<InspectionRow>[]}
                emptyState={<p className="py-8 text-center text-sm text-muted-foreground">No inspections match the current filters.</p>}
              />

              <div className="mt-3 min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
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
          )}
          {visibleInspections.length > 0 && withPhotoCount(visibleInspections) > 0 && (
            <p className="mt-2 text-xs text-muted-foreground">
              {withPhotoCount(visibleInspections)} submission{withPhotoCount(visibleInspections) === 1 ? "" : "s"} include photo evidence.
            </p>
          )}
        </section>
        {/* 09W — Room selection, sorted A–Z by the API */}
        <section aria-labelledby="rooms-heading" className={`grid min-w-0 gap-3 ${canReview ? "order-2" : "order-1"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="rooms-heading" className="text-base font-semibold">Browse laboratory rooms</h2>
            <p className="text-xs text-muted-foreground">{directoryRooms.length} active room{directoryRooms.length === 1 ? "" : "s"}</p>
          </div>
          {allowOpenLabInspections && user.role !== "STUDENT" && <p className="text-xs text-muted-foreground" role="status">Open lab inspections are enabled for all active rooms.</p>}
          {rooms.length > 0 && (
            <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,auto)_auto]">
              <div className="relative min-w-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input value={roomSearch} onChange={(event) => { setRoomPage(1); setRoomSearch(event.target.value); }} placeholder="Search room or building…" aria-label="Search laboratory rooms" className="min-h-11 pl-9" />
              </div>
              <Select items={[{ value: "ALL", label: "All buildings" }, ...buildingOptions.map((building) => ({ value: building, label: building }))]} value={buildingFilter} onValueChange={(value) => { setRoomPage(1); setBuildingFilter(value ?? "ALL"); }}>
                <SelectTrigger className="min-h-11 w-full sm:w-48" aria-label="Filter by building"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="ALL">All buildings</SelectItem>{buildingOptions.map((building) => <SelectItem key={building} value={building}>{building}</SelectItem>)}</SelectContent>
              </Select>
              {allowOpenLabInspections && user.role !== "STUDENT" && (
                <div className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-card p-1" role="group" aria-label="Filter rooms by assignment">
                  {(["ALL", "ASSIGNED", "OPEN"] as const).map((scope) => <Button key={scope} type="button" size="sm" variant={roomScope === scope ? "secondary" : "ghost"} aria-pressed={roomScope === scope} className="min-h-11 px-3 text-xs" onClick={() => { setRoomPage(1); setRoomScope(scope); }}>{scope === "ALL" ? "All" : scope === "ASSIGNED" ? "Assigned" : "Open Lab"}</Button>)}
                </div>
              )}
            </div>
          )}
          {filteredRooms.length === 0 ? (
            <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground shadow-xs">{directoryRooms.length === 0 ? "No other laboratory rooms are available to browse." : "No laboratory rooms match your current search or filter."}</p>
          ) : (
            <>
              <ul className="divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                {visibleRooms.map((room) => {
                  const functioning = room.units.filter((unit) => unit.condition === "FUNCTIONING").length;
                  const maintenance = room.units.filter((unit) => unit.condition === "NEEDS_MAINTENANCE").length;
                  const repair = room.units.filter((unit) => unit.condition === "NEEDS_REPAIR").length;
                  return (
                    <li key={room.id} className="min-w-0">
                      <Link href={`/inspections/${room.id}`} className="grid min-h-20 min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-muted/40">
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{room.name}</span>
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">{room.building} · {room.units.length} units</span>
                          <span className="mt-1 block text-xs text-muted-foreground">{functioning} functioning · {maintenance} maintenance · {repair} repair</span>
                        </span>
                        <span className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap text-sm font-medium text-primary">Open checklist <Wrench className="size-4" aria-hidden="true" /></span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              <div className="min-w-0 max-w-full [&_div]:flex-wrap [&_button]:max-w-full [&_button]:whitespace-normal">
                <DataTablePagination page={roomPage} pageSize={roomPageSize} total={filteredRooms.length} onPageChange={setRoomPage} onPageSizeChange={(size) => { setRoomPage(1); setRoomPageSize(size); }} />
              </div>
            </>
          )}
        </section>

      </div>
      <ConfirmDialog
        open={reviewTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReviewTarget(null);
        }}
        title="Mark inspection as reviewed?"
        description={
          reviewTarget
            ? `Inspection for ${reviewTarget.room.name} by ${reviewTarget.inspector.fullName} will be locked as Reviewed.`
            : ""
        }
        confirmLabel="Mark as reviewed"
        cancelLabel="Cancel"
        busy={reviewTarget !== null && busyId === reviewTarget.id}
        onConfirm={async () => {
          if (!reviewTarget) return;
          await review(reviewTarget.id);
          setReviewTarget(null);
        }}
      />
    </AppShell>
  );
}

export default function InspectionsPage() {
  return (
    <React.Suspense fallback={<main className="p-6 text-sm text-muted-foreground">Loading lab inspections…</main>}>
      <InspectionsContent />
    </React.Suspense>
  );
}
