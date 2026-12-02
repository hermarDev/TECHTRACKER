"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CircleAlert, ClipboardCheck, Eye, Paperclip, Search, Wrench } from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { isActiveAccountStatus } from "@/lib/ux/workflow";
import { formatMandaueDateTime } from "@/lib/time";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { InspectionDetailSheet } from "@/components/inspections/InspectionDetailSheet";
import { summarizeInspectionFindings } from "@/components/inspections/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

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
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const selectedInspectionId = searchParams.get("inspect");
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
  const [flaggedFilter, setFlaggedFilter] = React.useState(() =>
    searchParams.get("flagged") === "true" ? "true" : "",
  );
  const [error, setError] = React.useState<string | null>(null);
  const [queueError, setQueueError] = React.useState<string | null>(null);
  const [isLoadingInspections, setIsLoadingInspections] = React.useState(true);
  const [roomSearch, setRoomSearch] = React.useState("");
  const [roomScope, setRoomScope] = React.useState<"ALL" | "ASSIGNED" | "OPEN">("ALL");
  const [buildingFilter, setBuildingFilter] = React.useState("ALL");
  const [roomPage, setRoomPage] = React.useState(1);
  const [roomPageSize, setRoomPageSize] = React.useState(15);
  const [inspectionSearch, setInspectionSearch] = React.useState("");
  const visibleInspections = rows;

  const setInspectParam = React.useCallback(
    (id: string | null) => {
      const next = new URLSearchParams(searchParams.toString());
      if (id) next.set("inspect", id);
      else next.delete("inspect");
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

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
    async (targetPage: number, targetSize: number, status: string, search: string, flagged: string) => {
      setIsLoadingInspections(true);
      setQueueError(null);
      const params = new URLSearchParams({ page: String(targetPage), pageSize: String(targetSize) });
      if (status) params.set("status", status);
      if (flagged === "true") params.set("flagged", "true");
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
      void loadInspections(page, pageSize, statusFilter, inspectionSearch, flaggedFilter);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [loadInspections, page, pageSize, statusFilter, inspectionSearch, flaggedFilter, user]);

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
              <EmptyState kind="empty" title="No lab room is currently assigned" description="Assigned laboratory rooms will appear here." />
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
              <span className="text-xs text-muted-foreground">Findings</span>
              <Select
                items={[
                  { value: "ALL", label: "All findings" },
                  { value: "FLAGGED", label: "Flagged only" },
                ]}
                value={flaggedFilter === "true" ? "FLAGGED" : "ALL"}
                onValueChange={(value) => {
                  setPage(1);
                  setFlaggedFilter(value === "FLAGGED" ? "true" : "");
                }}
              >
                <SelectTrigger className="min-h-11 w-36" aria-label="Filter by findings">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All findings</SelectItem>
                  <SelectItem value="FLAGGED">Flagged only</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {queueError ? (
            <div role="alert" className="grid justify-items-center gap-3 py-12 text-center">
              <p className="text-sm text-destructive">{queueError}</p>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void loadInspections(page, pageSize, statusFilter, inspectionSearch, flaggedFilter)}>
                Retry loading inspections
              </Button>
            </div>
          ) : isLoadingInspections ? (
            <p className="py-12 text-center text-sm text-muted-foreground" role="status">Loading inspections…</p>
          ) : rows.length === 0 ? (
            <EmptyState
              kind={inspectionSearch.trim() || statusFilter || flaggedFilter ? "filtered" : "empty"}
              title={inspectionSearch.trim()
                ? "No inspections match your search"
                : statusFilter || flaggedFilter
                  ? "No inspections match the selected filters"
                  : "No inspections recorded yet"}
              description={inspectionSearch.trim() || statusFilter || flaggedFilter
                ? "Change or clear the filters to see more inspections."
                : "Open a room checklist below to submit the first audit."}
              className="py-12"
            />
          ) : (
            <div className="mt-4 min-w-0 space-y-3">
              <ResponsiveTable
                caption="Recent inspections"
                rows={visibleInspections}
                getRowKey={(row) => row.id}
                columns={[
                  { key: "room", header: "Room", rowHeader: true, render: (row) => <span className="font-medium">{row.room.name}<span className="block text-xs font-normal text-muted-foreground">{row.room.building}</span></span> },
                  { key: "inspector", header: "Inspector", render: (row) => row.inspector.fullName },
                  {
                    key: "units",
                    header: "Findings",
                    render: (row) => {
                      const summary = summarizeInspectionFindings(row.items);
                      const hasNote = Boolean(row.summaryNote && row.summaryNote.trim().length > 0);
                      return (
                        <div className="space-y-1">
                          {summary.total === 0 ? (
                            <Badge variant="secondary">{summary.headline}</Badge>
                          ) : summary.flagged === 0 ? (
                            <span className="tabular-ledger text-foreground">{summary.headline}</span>
                          ) : (
                            <div>
                              <span className="font-medium tabular-ledger text-warning">{summary.headline}</span>
                              {summary.breakdown && (
                                <span className="block text-xs text-muted-foreground">{summary.breakdown}</span>
                              )}
                            </div>
                          )}
                          {(summary.photos > 0 || hasNote) && (
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              {summary.photos > 0 && (
                                <span className="inline-flex items-center gap-1">
                                  <Paperclip className="size-3" aria-hidden="true" />
                                  {summary.photos} photo{summary.photos === 1 ? "" : "s"}
                                </span>
                              )}
                              {hasNote && <span className="truncate max-w-44">Note: {row.summaryNote!.trim()}</span>}
                            </div>
                          )}
                        </div>
                      );
                    },
                  },
                  { key: "submitted", header: "Submitted", render: (row) => <span className="tabular-ledger">{formatMandaueDateTime(row.createdAt)}</span> },
                  { key: "status", header: "Status", render: (row) => <StatusBadge status={row.status} /> },
                  {
                    key: "actions",
                    header: "Actions",
                    align: "right",
                    render: (row) => {
                      const needsReview = canReview && row.status === "SUBMITTED";
                      return (
                        <div className="flex flex-wrap items-center gap-2 md:justify-end">
                          <Button
                            type="button"
                            variant={needsReview ? "default" : "outline"}
                            size="sm"
                            className="min-h-11"
                            onClick={() => setInspectParam(row.id)}
                          >
                            {needsReview ? (
                              <>
                                <ClipboardCheck className="size-4" aria-hidden="true" />
                                Review
                              </>
                            ) : (
                              <>
                                <Eye className="size-4" aria-hidden="true" />
                                View
                              </>
                            )}
                          </Button>
                        </div>
                      );
                    },
                  },
                ] satisfies ResponsiveTableColumn<InspectionRow>[]}
                emptyState={<EmptyState kind="filtered" title="No inspections match the current filters" />}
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
            <EmptyState
              kind={directoryRooms.length === 0 ? "empty" : "filtered"}
              title={directoryRooms.length === 0 ? "No other laboratory rooms are available" : "No laboratory rooms match your current search or filter"}
              className="rounded-xl border border-border bg-card shadow-xs"
            />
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
                        <span className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap text-sm font-medium text-primary">Open checklist <Wrench className="size-4" aria-hidden="true" /></span>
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
      <InspectionDetailSheet
        inspectionId={selectedInspectionId}
        onClose={() => setInspectParam(null)}
        onReviewed={() => void loadInspections(page, pageSize, statusFilter, inspectionSearch, flaggedFilter)}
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
