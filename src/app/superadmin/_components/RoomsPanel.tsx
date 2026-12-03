"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Laptop, MoreHorizontal, Pencil, Plus } from "lucide-react";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { EmptyState } from "@/components/shell/EmptyState";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Room, RoomUnit } from "./types";
import { jsonFetch } from "@/lib/paginated-resource";
import { formatMandaueDateTime } from "@/lib/time";
import { AddWorkstationsDialog } from "./AddWorkstationsDialog";

function conditionCounts(room: Room) {
  return {
    functioning: room.units.filter((unit) => unit.condition === "FUNCTIONING").length,
    flagged: room.units.filter((unit) => unit.condition !== "FUNCTIONING").length,
  };
}

export function RoomsPanel() {
  const [rooms, setRooms] = React.useState<Room[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [search, setSearch] = React.useState("");
  const [buildingFilter, setBuildingFilter] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(15);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createDraft, setCreateDraft] = React.useState({ name: "", building: "", capacity: "40" });
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createFieldErrors, setCreateFieldErrors] = React.useState({ name: "", building: "", capacity: "" });
  const [editFieldErrors, setEditFieldErrors] = React.useState({ name: "", capacity: "" });
  const [busy, setBusy] = React.useState(false);
  const [editingRoom, setEditingRoom] = React.useState<Room | null>(null);
  const [editDraft, setEditDraft] = React.useState({ name: "", building: "", capacity: "40", isActive: true });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [detailRoom, setDetailRoom] = React.useState<Room | null>(null);
  const [addingWorkstationsRoom, setAddingWorkstationsRoom] = React.useState<Room | null>(null);
  const [editUnit, setEditUnit] = React.useState<{ room: Room; unit: RoomUnit } | null>(null);
  const [unitDraft, setUnitDraft] = React.useState({ unitCode: "", specs: "", condition: "FUNCTIONING", conditionReason: "" });
  const [unitCodeError, setUnitCodeError] = React.useState("");
  const [unitConditionReasonError, setUnitConditionReasonError] = React.useState("");
  const [unitError, setUnitError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const { ok, body } = await jsonFetch<{ rooms: Room[] }>("/api/superadmin/rooms");
      if (!ok) {
        setError(body.error ?? "Lab rooms could not be loaded.");
        return;
      }
      setRooms(body.rooms ?? []);
    } catch {
      setError("Lab rooms could not be loaded. Check your connection and retry.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const openConfigureRoom = (room: Room) => {
    setDetailRoom(null);
    setEditingRoom(room);
    setEditDraft({
      name: room.name,
      building: room.building,
      capacity: String(room.capacity),
      isActive: room.isActive,
    });
    setEditError(null);
  };

  const createRoom = async () => {
    const fieldErrors = {
      name: createDraft.name.trim().length < 2 ? "Room name must be at least 2 characters." : "",
      building: createDraft.building.trim() ? "" : "Building is required.",
      capacity: "",
    };
    const capacity = Number(createDraft.capacity);
    if (!Number.isInteger(capacity) || capacity < 1) fieldErrors.capacity = "Capacity must be a positive whole number.";
    setCreateFieldErrors(fieldErrors);
    if (fieldErrors.name || fieldErrors.building || fieldErrors.capacity) return;

    setBusy(true);
    setCreateError(null);
    try {
      const { ok, body } = await jsonFetch<{ room: Room }>("/api/superadmin/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: createDraft.name.trim(),
          building: createDraft.building.trim(),
          capacity,
        }),
      });
      if (!ok) {
        setCreateError(body.error ?? "The room could not be created.");
        return;
      }
      toast.success(`Lab room ${createDraft.name.trim()} created.`);
      setCreateFieldErrors({ name: "", building: "", capacity: "" });
      setCreateOpen(false);
      setCreateDraft({ name: "", building: "", capacity: "40" });
      await load();
    } catch {
      setCreateError("The room could not be created. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const saveRoom = async () => {
    if (!editingRoom) return;
    const fieldErrors = {
      name: editDraft.name.trim().length < 2 ? "Room name must be at least 2 characters." : "",
      capacity: "",
    };
    const capacity = Number(editDraft.capacity);
    if (!Number.isInteger(capacity) || capacity < 1) fieldErrors.capacity = "Capacity must be a positive whole number.";
    setEditFieldErrors(fieldErrors);
    if (fieldErrors.name || fieldErrors.capacity) return;

    setBusy(true);
    setEditError(null);
    try {
      const { ok, body } = await jsonFetch<{ room: Room }>("/api/superadmin/rooms", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roomId: editingRoom.id,
          name: editDraft.name.trim(),
          building: editDraft.building.trim(),
          capacity,
          isActive: editDraft.isActive,
        }),
      });
      if (!ok) {
        setEditError(body.error ?? "The room could not be updated.");
        return;
      }
      toast.success(`Lab room ${editDraft.name.trim()} saved.`);
      setEditFieldErrors({ name: "", capacity: "" });
      setEditingRoom(null);
      await load();
    } catch {
      setEditError("The room could not be updated. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const openConfigureUnit = (room: Room, unit: RoomUnit) => {
    setDetailRoom(null);
    setEditUnit({ room, unit });
    setUnitDraft({ unitCode: unit.unitCode, specs: unit.specs, condition: unit.condition, conditionReason: "" });
    setUnitCodeError("");
    setUnitConditionReasonError("");
    setUnitError(null);
  };

  const saveUnit = async () => {
    if (!editUnit) return;
    if (!unitDraft.unitCode.trim()) {
      setUnitCodeError("Unit code is required.");
      return;
    }
    const conditionChanged = unitDraft.condition !== editUnit.unit.condition;
    if (conditionChanged && !unitDraft.conditionReason.trim()) {
      setUnitConditionReasonError("Enter a reason for changing this unit's condition.");
      return;
    }
    setUnitCodeError("");
    setUnitConditionReasonError("");
    setBusy(true);
    setUnitError(null);
    try {
      const { ok, body } = await jsonFetch<{ unit: RoomUnit }>("/api/superadmin/rooms", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unitId: editUnit.unit.id,
          unitCode: unitDraft.unitCode.trim(),
          specs: unitDraft.specs.trim() || undefined,
          condition: unitDraft.condition,
          ...(conditionChanged ? { reason: unitDraft.conditionReason.trim() } : {}),
        }),
      });
      if (!ok) {
        setUnitError(body.error ?? "The unit could not be updated.");
        return;
      }
      toast.success(`Unit ${unitDraft.unitCode.trim()} configuration saved.`);
      setEditUnit(null);
      await load();
    } catch {
      setUnitError("The unit could not be updated. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const buildings = [...new Set(rooms.map((room) => room.building).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filteredRooms = rooms.filter((room) => {
    const matchesSearch = !normalizedSearch || room.name.toLocaleLowerCase().includes(normalizedSearch) || room.building.toLocaleLowerCase().includes(normalizedSearch);
    const matchesBuilding = !buildingFilter || room.building === buildingFilter;
    const matchesStatus = !statusFilter || (statusFilter === "ACTIVE" ? room.isActive : !room.isActive);
    return matchesSearch && matchesBuilding && matchesStatus;
  });
  const totalPages = Math.max(1, Math.ceil(filteredRooms.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageRooms = filteredRooms.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  const roomColumns: ResponsiveTableColumn<Room>[] = [
    {
      key: "room",
      header: "Room",
      rowHeader: true,
      render: (room) => (
        <div className="min-w-0 break-words">
          <span className="block font-medium">{room.name}</span>
          <span className="block text-xs font-normal text-muted-foreground">{room.units.length} workstations</span>
        </div>
      ),
    },
    { key: "building", header: "Building", render: (room) => <span className="break-words">{room.building}</span> },
    {
      key: "workstations",
      header: "Workstations",
      render: (room) => {
        const counts = conditionCounts(room);
        return <span className="tabular-ledger">{room.units.length} total · {counts.functioning} functioning · {counts.flagged} flagged</span>;
      },
    },
    { key: "capacity", header: "Capacity", render: (room) => <span className="tabular-ledger">{room.capacity}</span> },
    { key: "status", header: "Status", render: (room) => <StatusBadge status={room.isActive ? "ACTIVE" : "DEACTIVATED"} /> },
    {
      key: "actions",
      header: "Actions",
      render: (room) => {
        const remainingCapacity = Math.max(0, room.capacity - room.units.length);
        return (
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setDetailRoom(room)}>
                View units
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={remainingCapacity === 0}
                title={remainingCapacity === 0 ? "This room is at full capacity." : undefined}
                aria-label={remainingCapacity === 0 ? "Add units unavailable; room is at full capacity" : "Add units to " + room.name}
                onClick={() => setAddingWorkstationsRoom(room)}
              >
                <Plus className="size-4" aria-hidden="true" />
                Add units
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-transparent text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 lg:min-h-9 lg:min-w-9"
                  aria-label={"More actions for " + room.name}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => openConfigureRoom(room)}>
                    <Pencil className="size-4" aria-hidden="true" />
                    Edit room
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            {remainingCapacity === 0 && (
              <p role="status" className="text-xs text-muted-foreground">Room is full. Edit its capacity before adding workstations.</p>
            )}
          </div>
        );
      },
    },
  ];

  const unitColumns: ResponsiveTableColumn<RoomUnit>[] = [
    { key: "code", header: "Workstation", rowHeader: true, render: (unit) => <span className="break-all font-mono text-xs tabular-ledger">{unit.unitCode}</span> },
    { key: "specs", header: "Specifications", render: (unit) => <span className="break-words">{unit.specs || "—"}</span> },
    { key: "condition", header: "Condition", render: (unit) => <StatusBadge status={unit.condition} /> },
    { key: "inspection", header: "Last inspected", render: (unit) => <span className="tabular-ledger">{formatMandaueDateTime(unit.lastInspectedAt)}</span> },
    {
      key: "actions",
      header: "Actions",
      render: (unit) => (
        <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={() => detailRoom && openConfigureUnit(detailRoom, unit)}>
          <Pencil className="size-4" aria-hidden="true" />Configure unit
        </Button>
      ),
    },
  ];

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <Laptop className="size-4 text-muted-foreground" />
          Lab room directory
        </h3>
      </div>

      <DataTableToolbar
        search={search}
        onSearchChange={(value) => {
          setPage(1);
          setSearch(value);
        }}
        searchPlaceholder="Search rooms or buildings"
        searchLabel="Search lab rooms by name or building"
        filters={(
          <>
            <Select
              items={[{ value: "ALL", label: "All buildings" }, ...buildings.map((building) => ({ value: building, label: building }))]}
              value={buildingFilter || "ALL"}
              onValueChange={(value) => {
                setPage(1);
                setBuildingFilter(value === "ALL" ? "" : (value ?? ""));
              }}
            >
              <SelectTrigger size="sm" className="min-h-11 w-full sm:w-44" aria-label="Filter by building">
                <SelectValue placeholder="All buildings" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All buildings</SelectItem>
                {buildings.map((building) => <SelectItem key={building} value={building}>{building}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select
              items={[
                { value: "ALL", label: "All statuses" },
                { value: "ACTIVE", label: "Active" },
                { value: "INACTIVE", label: "Inactive" },
              ]}
              value={statusFilter || "ALL"}
              onValueChange={(value) => {
                setPage(1);
                setStatusFilter(value === "ALL" ? "" : (value ?? ""));
              }}
            >
              <SelectTrigger size="sm" className="min-h-11 w-full sm:w-36" aria-label="Filter by room status">
                <SelectValue placeholder="All statuses" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All statuses</SelectItem>
                <SelectItem value="ACTIVE">Active</SelectItem>
                <SelectItem value="INACTIVE">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </>
        )}
        actions={(
          <Button type="button" className="min-h-11" onClick={() => {
            setCreateOpen(true);
            setCreateError(null);
          }}>
            <Plus className="size-4" aria-hidden="true" />
            New room
          </Button>
        )}
      />

      {error && rooms.length > 0 && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {loading && rooms.length === 0 ? (
        <EmptyState kind="loading" title="Loading lab rooms" />
      ) : error && rooms.length === 0 ? (
        <EmptyState
          kind="error"
          title="Lab rooms could not be loaded"
          description={error}
          action={<Button type="button" variant="outline" className="min-h-11" onClick={() => void load()}>Retry</Button>}
        />
      ) : filteredRooms.length === 0 ? (
        <EmptyState
          kind={search || buildingFilter || statusFilter ? "filtered" : "empty"}
          title={search || buildingFilter || statusFilter ? "No rooms match these filters" : "No lab rooms configured"}
          description={search || buildingFilter || statusFilter ? "Change or clear the room filters." : "Create a room to add workstations and track their condition."}
        />
      ) : (
        <ResponsiveTable caption="Lab room directory" columns={roomColumns} rows={pageRooms} getRowKey={(room) => room.id} />
      )}
      <div className="min-w-0 max-w-full">
        <DataTablePagination
          page={currentPage}
          pageSize={pageSize}
          total={filteredRooms.length}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPage(1);
            setPageSize(size);
          }}
        />
      </div>

      <Dialog open={detailRoom !== null} onOpenChange={(open) => !open && setDetailRoom(null)}>
        <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>{detailRoom?.name ?? "Room workstations"}</DialogTitle>
            <DialogDescription>
              {detailRoom ? `${detailRoom.building} · ${detailRoom.units.length} of ${detailRoom.capacity} workstations registered` : "Workstation inventory."}
            </DialogDescription>
          </DialogHeader>
          {detailRoom && (
            <div className="grid min-w-0 gap-3">
              <div className="flex flex-wrap gap-3 text-sm">
                <span><span className="tabular-ledger">{conditionCounts(detailRoom).functioning}</span> functioning</span>
                <span><span className="tabular-ledger">{conditionCounts(detailRoom).flagged}</span> flagged for maintenance or repair</span>
              </div>
              <ResponsiveTable
                caption={`${detailRoom.name} workstations`}
                columns={unitColumns}
                rows={detailRoom.units}
                getRowKey={(unit) => unit.id}
                emptyState={<EmptyState kind="empty" title="No workstations in this room" description="Use Add units on the room row to register workstations." />}
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {addingWorkstationsRoom && (
        <AddWorkstationsDialog
          key={addingWorkstationsRoom.id}
          open={true}
          room={addingWorkstationsRoom}
          rooms={rooms}
          onOpenChange={(open) => !open && setAddingWorkstationsRoom(null)}
          onCreated={() => void load()}
        />
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New lab room</DialogTitle>
            <DialogDescription>Set up the room and its workstation capacity.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput id="room-name" label="Room name" value={createDraft.name} onChange={(event) => setCreateDraft((draft) => ({ ...draft, name: event.target.value }))} error={createFieldErrors.name} />
            <FloatingInput id="room-building" label="Building" value={createDraft.building} onChange={(event) => setCreateDraft((draft) => ({ ...draft, building: event.target.value }))} error={createFieldErrors.building} />
            <FloatingInput id="room-capacity" label="Capacity" type="number" min={1} value={createDraft.capacity} onChange={(event) => setCreateDraft((draft) => ({ ...draft, capacity: event.target.value }))} className="min-h-11 tabular-ledger" error={createFieldErrors.capacity} />
            {createError && <Alert variant="destructive" className="border-destructive/40 bg-destructive/10"><CircleAlert /><AlertTitle>Cannot create room</AlertTitle><AlertDescription>{createError}</AlertDescription></Alert>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="button" className="min-h-11" onClick={() => void createRoom()} disabled={busy}>{busy ? "Creating…" : "Create room"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editingRoom !== null} onOpenChange={(open) => !open && setEditingRoom(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit room</DialogTitle>
            <DialogDescription>Update the room name, building, capacity, or inspection status.</DialogDescription>
          </DialogHeader>
          {editingRoom && (
            <div className="grid gap-3">
              <FloatingInput id="edit-room-name" label="Room name" value={editDraft.name} onChange={(event) => setEditDraft((draft) => ({ ...draft, name: event.target.value }))} error={editFieldErrors.name} />
              <FloatingInput id="edit-room-building" label="Building" value={editDraft.building} onChange={(event) => setEditDraft((draft) => ({ ...draft, building: event.target.value }))} />
              <FloatingInput id="edit-room-capacity" label="Capacity" type="number" min={1} value={editDraft.capacity} onChange={(event) => setEditDraft((draft) => ({ ...draft, capacity: event.target.value }))} className="min-h-11 tabular-ledger" error={editFieldErrors.capacity} />
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={editDraft.isActive} onCheckedChange={(checked) => setEditDraft((draft) => ({ ...draft, isActive: checked === true }))} />
                Room is active for inspection
              </label>
              {editError && <Alert variant="destructive" className="border-destructive/40 bg-destructive/10"><CircleAlert /><AlertTitle>Cannot save room</AlertTitle><AlertDescription>{editError}</AlertDescription></Alert>}
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditingRoom(null)}>Cancel</Button>
                <Button type="button" className="min-h-11" onClick={() => void saveRoom()} disabled={busy}>{busy ? "Saving…" : "Save room"}</Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={editUnit !== null} onOpenChange={(open) => !open && setEditUnit(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Configure unit</DialogTitle>
            <DialogDescription>{editUnit ? `${editUnit.room.name} · ${editUnit.unit.unitCode}` : "Update workstation details."}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput id="unit-code" label="Workstation code" value={unitDraft.unitCode} onChange={(event) => setUnitDraft((draft) => ({ ...draft, unitCode: event.target.value }))} className="min-h-11 tabular-ledger" error={unitCodeError} />
            <FloatingInput id="unit-specs" label="Specifications" value={unitDraft.specs} onChange={(event) => setUnitDraft((draft) => ({ ...draft, specs: event.target.value }))} />
            <div className="grid gap-1.5">
              <Label htmlFor="unit-condition">Condition</Label>
              <Select
                items={[
                  { value: "FUNCTIONING", label: "Functioning" },
                  { value: "NEEDS_MAINTENANCE", label: "Needs maintenance" },
                  { value: "NEEDS_REPAIR", label: "Needs repair" },
                ]}
                value={unitDraft.condition}
                onValueChange={(value) => {
                  setUnitDraft((draft) => ({ ...draft, condition: value ?? "", conditionReason: value === editUnit?.unit.condition ? "" : draft.conditionReason }));
                  setUnitConditionReasonError("");
                }}
              >
                <SelectTrigger id="unit-condition" className="min-h-11 w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="FUNCTIONING">Functioning</SelectItem>
                  <SelectItem value="NEEDS_MAINTENANCE">Needs maintenance</SelectItem>
                  <SelectItem value="NEEDS_REPAIR">Needs repair</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {editUnit && unitDraft.condition !== editUnit.unit.condition && (
              <div className="grid gap-1.5">
                <Label htmlFor="unit-condition-reason">Reason for condition change (required)</Label>
                <Textarea
                  id="unit-condition-reason"
                  value={unitDraft.conditionReason}
                  onChange={(event) => {
                    setUnitDraft((draft) => ({ ...draft, conditionReason: event.target.value }));
                    setUnitConditionReasonError("");
                  }}
                  maxLength={500}
                  className="min-h-24"
                  aria-invalid={Boolean(unitConditionReasonError)}
                  aria-describedby={unitConditionReasonError ? "unit-condition-reason-error" : undefined}
                />
                {unitConditionReasonError && <p id="unit-condition-reason-error" className="text-sm text-destructive">{unitConditionReasonError}</p>}
              </div>
            )}
            {unitError && <Alert variant="destructive" className="border-destructive/40 bg-destructive/10"><CircleAlert /><AlertTitle>Cannot save workstation</AlertTitle><AlertDescription>{unitError}</AlertDescription></Alert>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditUnit(null)}>Cancel</Button>
              <Button type="button" className="min-h-11" onClick={() => void saveUnit()} disabled={busy}>{busy ? "Saving…" : "Save workstation"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
