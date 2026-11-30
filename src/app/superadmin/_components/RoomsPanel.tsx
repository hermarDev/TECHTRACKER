"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Laptop, Pencil, Plus } from "lucide-react";
import { DataTablePagination } from "@/components/shell/DataTablePagination";
import { DataTableToolbar } from "@/components/shell/DataTableToolbar";
import { EmptyState } from "@/components/shell/EmptyState";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { KeyValue } from "@/components/shell/KeyValue";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { Room, RoomUnit } from "./types";
import { jsonFetch, formatDateTime } from "./api";

function parseUnitLines(text: string): { unitCode: string; specs?: string }[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const [code, ...rest] = line.split("::");
      const spec = rest.join("::").trim();
      return { unitCode: code.trim(), ...(spec ? { specs: spec } : {}) };
    });
}

function UnitRangeGenerator({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [prefix, setPrefix] = React.useState("PC-");
  const [start, setStart] = React.useState("1");
  const [end, setEnd] = React.useState("30");
  const [error, setError] = React.useState("");

  const generate = () => {
    const first = Number(start);
    const last = Number(end);
    if (!prefix.trim() || !/^\d+$/.test(start) || !/^\d+$/.test(end) || last < first) {
      setError("Enter a prefix and a valid start-to-end range.");
      return;
    }
    if (last - first + 1 > 500) {
      setError("Generate no more than 500 units at a time.");
      return;
    }
    const codes = Array.from({ length: last - first + 1 }, (_, index) => `${prefix.trim()}${first + index}`);
    if (codes.some((code) => code.length > 40)) {
      setError("Generated unit codes must be 40 characters or fewer.");
      return;
    }
    const existingCodes = new Set(parseUnitLines(value).map((unit) => unit.unitCode.toLowerCase()));
    const duplicate = codes.find((code) => existingCodes.has(code.toLowerCase()));
    if (duplicate) {
      setError(`${duplicate} already appears in the unit list.`);
      return;
    }
    onChange([value.trimEnd(), ...codes].filter(Boolean).join("\n"));
    setError("");
  };

  return (
    <fieldset className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <legend className="px-1 text-xs font-medium">Generate a unit range</legend>
      <div className="grid min-w-0 grid-cols-3 gap-2">
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${idPrefix}-prefix`} className="text-xs">Prefix</Label>
          <Input id={`${idPrefix}-prefix`} value={prefix} onChange={(event) => setPrefix(event.target.value)} maxLength={36} className="min-h-11 min-w-0 px-2" />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${idPrefix}-start`} className="text-xs">Start</Label>
          <Input id={`${idPrefix}-start`} type="number" min={0} max={999999999} value={start} onChange={(event) => setStart(event.target.value)} className="min-h-11 min-w-0 px-2" />
        </div>
        <div className="grid min-w-0 gap-1">
          <Label htmlFor={`${idPrefix}-end`} className="text-xs">End</Label>
          <Input id={`${idPrefix}-end`} type="number" min={0} max={999999999} value={end} onChange={(event) => setEnd(event.target.value)} className="min-h-11 min-w-0 px-2" />
        </div>
      </div>
      <Button type="button" variant="outline" className="min-h-11 w-full" onClick={generate}>Generate range</Button>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </fieldset>
  );
}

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
  const [createDraft, setCreateDraft] = React.useState({ name: "", building: "", capacity: "40", unitLines: "" });
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createFieldErrors, setCreateFieldErrors] = React.useState({ name: "", building: "", capacity: "" });
  const [editFieldErrors, setEditFieldErrors] = React.useState({ name: "", capacity: "" });
  const [busy, setBusy] = React.useState(false);
  const [editingRoom, setEditingRoom] = React.useState<Room | null>(null);
  const [editDraft, setEditDraft] = React.useState({ name: "", building: "", capacity: "40", isActive: true, unitLines: "" });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [detailRoom, setDetailRoom] = React.useState<Room | null>(null);
  const [detailTab, setDetailTab] = React.useState("workstations");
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
      unitLines: "",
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

    const units = parseUnitLines(createDraft.unitLines);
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
          units: units.length > 0 ? units : undefined,
        }),
      });
      if (!ok) {
        setCreateError(body.error ?? "The room could not be created.");
        return;
      }
      toast.success(`Lab room ${createDraft.name.trim()} created with ${units.length || "no"} unit(s).`);
      setCreateFieldErrors({ name: "", building: "", capacity: "" });
      setCreateOpen(false);
      setCreateDraft({ name: "", building: "", capacity: "40", unitLines: "" });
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
    const newUnits = parseUnitLines(editDraft.unitLines);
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
          ...(newUnits.length > 0 ? { newUnits } : {}),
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
        <Button
          type="button"
          variant="ghost"
          className="h-auto min-h-11 min-w-0 max-w-full justify-start whitespace-normal p-2 text-left"
          onClick={() => {
            setDetailRoom(room);
            setDetailTab("workstations");
          }}
        >
          <span className="min-w-0 break-words">
            <span className="block font-medium">{room.name}</span>
            <span className="block text-xs font-normal text-muted-foreground">{room.units.length} workstations</span>
          </span>
        </Button>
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
      render: (room) => (
        <div className="flex flex-wrap gap-1.5">
          <Button type="button" variant="outline" size="sm" className="min-h-11 sm:min-h-9" onClick={() => {
            setDetailRoom(room);
            setDetailTab("workstations");
          }}>View details</Button>
          <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-9" onClick={() => openConfigureRoom(room)}>
            <Pencil className="size-4" aria-hidden="true" />Configure
          </Button>
        </div>
      ),
    },
  ];

  const unitColumns: ResponsiveTableColumn<RoomUnit>[] = [
    { key: "code", header: "Workstation", rowHeader: true, render: (unit) => <span className="break-all font-mono text-xs tabular-ledger">{unit.unitCode}</span> },
    { key: "specs", header: "Specifications", render: (unit) => <span className="break-words">{unit.specs || "—"}</span> },
    { key: "condition", header: "Condition", render: (unit) => <StatusBadge status={unit.condition} /> },
    { key: "inspection", header: "Last inspected", render: (unit) => <span className="tabular-ledger">{formatDateTime(unit.lastInspectedAt)}</span> },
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
            <DialogTitle>{detailRoom?.name ?? "Room details"}</DialogTitle>
            <DialogDescription>
              {detailRoom ? `${detailRoom.building} · capacity ${detailRoom.capacity} · ${detailRoom.units.length} workstations` : "Room configuration and workstation inventory."}
            </DialogDescription>
          </DialogHeader>
          {detailRoom && (
            <Tabs value={detailTab} onValueChange={setDetailTab} className="min-w-0">
              <TabsList className="grid h-auto w-full grid-cols-2 sm:w-fit">
                <TabsTrigger value="workstations" className="min-h-11">Workstations</TabsTrigger>
                <TabsTrigger value="settings" className="min-h-11">Settings</TabsTrigger>
              </TabsList>
              <TabsContent value="workstations" className="mt-4 min-w-0">
                <div className="mb-3 flex flex-wrap gap-3 text-sm">
                  <span><span className="tabular-ledger">{conditionCounts(detailRoom).functioning}</span> functioning</span>
                  <span><span className="tabular-ledger">{conditionCounts(detailRoom).flagged}</span> flagged for maintenance or repair</span>
                </div>
                <ResponsiveTable
                  caption={`${detailRoom.name} workstations`}
                  columns={unitColumns}
                  rows={detailRoom.units}
                  getRowKey={(unit) => unit.id}
                  emptyState={<EmptyState kind="empty" title="No workstations in this room" description="Configure the room to add workstation codes or generate a range." />}
                />
              </TabsContent>
              <TabsContent value="settings" className="mt-4 min-w-0">
                <dl className="grid min-w-0 gap-4 rounded-xl border border-border p-4 sm:grid-cols-2">
                  <KeyValue label="Room name" value={detailRoom.name} />
                  <KeyValue label="Building" value={detailRoom.building} />
                  <KeyValue label="Capacity" value={<span className="tabular-ledger">{detailRoom.capacity}</span>} />
                  <KeyValue label="Status" value={<StatusBadge status={detailRoom.isActive ? "ACTIVE" : "DEACTIVATED"} />} />
                  <KeyValue label="Workstations" value={<span className="tabular-ledger">{detailRoom.units.length}</span>} />
                </dl>
                <div className="mt-4 flex justify-end">
                  <Button type="button" variant="outline" className="min-h-11" onClick={() => openConfigureRoom(detailRoom)}>
                    <Pencil className="size-4" aria-hidden="true" />
                    Configure room
                  </Button>
                </div>
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New lab room</DialogTitle>
            <DialogDescription>Enter one workstation code per line, optionally “CODE :: specs”, or generate a range.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput id="room-name" label="Room name" value={createDraft.name} onChange={(event) => setCreateDraft((draft) => ({ ...draft, name: event.target.value }))} error={createFieldErrors.name} />
            <FloatingInput id="room-building" label="Building" value={createDraft.building} onChange={(event) => setCreateDraft((draft) => ({ ...draft, building: event.target.value }))} error={createFieldErrors.building} />
            <FloatingInput id="room-capacity" label="Capacity" type="number" min={1} value={createDraft.capacity} onChange={(event) => setCreateDraft((draft) => ({ ...draft, capacity: event.target.value }))} className="min-h-11 tabular-ledger" error={createFieldErrors.capacity} />
            <div className="grid gap-1.5">
              <Label htmlFor="room-units">Workstation codes (one per line)</Label>
              <Textarea id="room-units" value={createDraft.unitLines} onChange={(event) => setCreateDraft((draft) => ({ ...draft, unitLines: event.target.value }))} className="min-h-28 font-mono text-xs" placeholder={"PC-01 :: Core i5, 16GB\nPC-02"} />
              <UnitRangeGenerator idPrefix="create-unit-range" value={createDraft.unitLines} onChange={(unitLines) => setCreateDraft((draft) => ({ ...draft, unitLines }))} />
            </div>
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
            <DialogTitle>Configure lab room</DialogTitle>
            <DialogDescription>Update the room, activation, or add workstations by code or range.</DialogDescription>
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
              <div className="grid gap-1.5">
                <Label htmlFor="edit-room-units">Add workstations (one per line)</Label>
                <Textarea id="edit-room-units" value={editDraft.unitLines} onChange={(event) => setEditDraft((draft) => ({ ...draft, unitLines: event.target.value }))} className="min-h-20 font-mono text-xs" placeholder="PC-41 :: Core i7, 16GB" />
                <UnitRangeGenerator idPrefix="edit-unit-range" value={editDraft.unitLines} onChange={(unitLines) => setEditDraft((draft) => ({ ...draft, unitLines }))} />
              </div>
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
