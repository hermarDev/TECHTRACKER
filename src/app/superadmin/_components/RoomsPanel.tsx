"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import { toast } from "sonner";
import { CircleAlert, Laptop, Pencil, Plus } from "lucide-react";
import { StatusBadge } from "@/components/shell/StatusBadge";
import { EmptyState } from "@/components/shell/EmptyState";
import { FloatingInput } from "@/components/shell/FloatingInput";
import { ResponsiveTable, type ResponsiveTableColumn } from "@/components/shell/ResponsiveTable";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Room, RoomUnit } from "./types";
import { jsonFetch, formatDateTime } from "./api";

// Subsystem 6 — Lab Rooms & Units A–Z Configuration
// ============================================================================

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
      <Button type="button" variant="outline" className="min-h-11 w-full" onClick={generate}>
        Generate range
      </Button>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </fieldset>
  );
}

export function RoomsPanel() {
  const [rooms, setRooms] = React.useState<Room[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createDraft, setCreateDraft] = React.useState({ name: "", building: "", capacity: "40", unitLines: "" });
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [createFieldErrors, setCreateFieldErrors] = React.useState({ name: "", building: "", capacity: "" });
  const [editFieldErrors, setEditFieldErrors] = React.useState({ name: "", capacity: "" });
  const [unitCodeError, setUnitCodeError] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [editingRoom, setEditingRoom] = React.useState<Room | null>(null);
  const [editDraft, setEditDraft] = React.useState({ name: "", building: "", capacity: "40", isActive: true, unitLines: "" });
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editUnit, setEditUnit] = React.useState<{ room: Room; unit: RoomUnit } | null>(null);
  const [unitDraft, setUnitDraft] = React.useState({ unitCode: "", specs: "", condition: "FUNCTIONING" });
  const [unitError, setUnitError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const { ok, body } = await jsonFetch<{ rooms: Room[] }>("/api/superadmin/rooms");
    if (!ok) {
      setError(body.error ?? "Lab rooms could not be loaded.");
      return;
    }
    setRooms(body.rooms ?? []);
  }, []);

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [load]);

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
    setBusy(false);
    if (!ok) {
      setCreateError(body.error ?? "The room could not be created.");
      return;
    }
    toast.success(`Lab room ${createDraft.name.trim()} created with ${units.length || "no"} unit(s).`);
    setCreateFieldErrors({ name: "", building: "", capacity: "" });
    setCreateOpen(false);
    setCreateDraft({ name: "", building: "", capacity: "40", unitLines: "" });
    void load();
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
    setBusy(false);
    if (!ok) {
      setEditError(body.error ?? "The room could not be updated.");
      return;
    }
    toast.success(`Lab room ${editDraft.name.trim()} saved.`);
    setEditFieldErrors({ name: "", capacity: "" });
    setEditingRoom(null);
    void load();
  };

  const saveUnit = async () => {
    if (!editUnit) return;
    if (!unitDraft.unitCode.trim()) {
      setUnitCodeError("Unit code is required.");
      return;
    }
    setUnitCodeError("");
    setBusy(true);
    setUnitError(null);
    const { ok, body } = await jsonFetch<{ unit: RoomUnit }>("/api/superadmin/rooms", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        unitId: editUnit.unit.id,
        unitCode: unitDraft.unitCode.trim(),
        specs: unitDraft.specs.trim() || undefined,
        condition: unitDraft.condition,
      }),
    });
    setBusy(false);
    if (!ok) {
      setUnitError(body.error ?? "The unit could not be updated.");
      return;
    }
    toast.success(`Unit ${unitDraft.unitCode.trim()} configuration saved.`);
    setUnitCodeError("");
    setEditUnit(null);
    void load();
  };

  const conditionCounts = (room: Room) => ({
    functioning: room.units.filter((u) => u.condition === "FUNCTIONING").length,
    flagged: room.units.filter((u) => u.condition !== "FUNCTIONING").length,
  });

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-base font-semibold">
          <Laptop className="size-4 text-muted-foreground" />
          Lab rooms & units (A–Z)
        </h3>
        <Button type="button" size="sm" className="min-h-11" onClick={() => setCreateOpen(true)}>
          <Plus className="size-4" />
          New Room
        </Button>
      </div>
      {error && (
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Rooms unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 min-w-0 gap-3">
        {rooms.map((room) => {
          const counts = conditionCounts(room);
          const unitColumns: ResponsiveTableColumn<RoomUnit>[] = [
            { key: "code", header: "Unit code", rowHeader: true, render: (unit) => <span className="font-mono text-xs tabular-ledger">{unit.unitCode}</span> },
            { key: "specs", header: "Specs", render: (unit) => <span className="text-xs">{unit.specs || "—"}</span> },
            { key: "condition", header: "Condition", render: (unit) => <StatusBadge status={unit.condition} /> },
            { key: "inspection", header: "Last inspected", render: (unit) => <span className="text-xs tabular-ledger">{formatDateTime(unit.lastInspectedAt)}</span> },
            {
              key: "actions",
              header: "Actions",
              render: (unit) => (
                <Button type="button" variant="ghost" size="sm" className="min-h-11 sm:min-h-9" onClick={() => {
                  setEditUnit({ room, unit });
                  setUnitDraft({ unitCode: unit.unitCode, specs: unit.specs, condition: unit.condition });
                  setUnitError(null);
                }}>
                  <Pencil className="size-4" />Edit
                </Button>
              ),
            },
          ];
          return (
            <article key={room.id} className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{room.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {room.building} · capacity <span className="tabular-ledger">{room.capacity}</span> ·{" "}
                    <span className="tabular-ledger">{room.units.length}</span> units
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={room.isActive ? "ACTIVE" : "DEACTIVATED"} />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 sm:min-h-9"
                    onClick={() => {
                      setEditingRoom(room);
                      setEditDraft({
                        name: room.name,
                        building: room.building,
                        capacity: String(room.capacity),
                        isActive: room.isActive,
                        unitLines: "",
                      });
                      setEditError(null);
                    }}
                  >
                    <Pencil className="size-4" />
                    Configure
                  </Button>
                </div>
              </div>
              {room.units.length > 0 && (
                <div className="mt-3">
                  <ResponsiveTable caption={`${room.name} unit inventory`} columns={unitColumns} rows={room.units} getRowKey={(unit) => unit.id} />
                </div>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                <span className="tabular-ledger">{counts.functioning}</span> functioning ·{" "}
                <span className="tabular-ledger">{counts.flagged}</span> flagged for maintenance or repair
              </p>
            </article>
          );
        })}
        {rooms.length === 0 && <EmptyState kind="empty" title="No lab rooms configured yet" />}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New lab room</DialogTitle>
            <DialogDescription>
              Units are created A–Z automatically. Enter one unit code per line, optionally “CODE :: specs”.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="room-name"
              label="Room name"
              value={createDraft.name}
              onChange={(e) => setCreateDraft((d) => ({ ...d, name: e.target.value }))}
              error={createFieldErrors.name}
            />
            <FloatingInput
              id="room-building"
              label="Building"
              value={createDraft.building}
              onChange={(e) => setCreateDraft((d) => ({ ...d, building: e.target.value }))}
              error={createFieldErrors.building}
            />
            <FloatingInput
              id="room-capacity"
              label="Capacity"
              type="number"
              min={1}
              value={createDraft.capacity}
              onChange={(e) => setCreateDraft((d) => ({ ...d, capacity: e.target.value }))}
              className="min-h-11 tabular-ledger"
              error={createFieldErrors.capacity}
            />
            <div className="grid gap-1.5">
              <Label htmlFor="room-units">Unit codes (one per line)</Label>
              <Textarea
                id="room-units"
                value={createDraft.unitLines}
                onChange={(e) => setCreateDraft((d) => ({ ...d, unitLines: e.target.value }))}
                className="min-h-28 font-mono text-xs"
                placeholder={"PC-01 :: Core i5, 16GB\nPC-02"}
              />
              <UnitRangeGenerator
                idPrefix="create-unit-range"
                value={createDraft.unitLines}
                onChange={(unitLines) => setCreateDraft((draft) => ({ ...draft, unitLines }))}
              />
            </div>
            {createError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot create room</AlertTitle>
                <AlertDescription>{createError}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void createRoom()} disabled={busy}>
                {busy ? "Creating…" : "Create room"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={editingRoom !== null} onOpenChange={(open) => !open && setEditingRoom(null)}>
        <DialogContent className="sm:max-w-md max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Configure lab room</DialogTitle>
            <DialogDescription>
              Update room identity, activation, or add more units (one per line, optional “CODE :: specs”).
            </DialogDescription>
          </DialogHeader>
          {editingRoom && (
            <div className="grid gap-3">
              <FloatingInput
                id="edit-room-name"
                label="Room name"
                value={editDraft.name}
                onChange={(e) => setEditDraft((d) => ({ ...d, name: e.target.value }))}
                error={editFieldErrors.name}
              />
              <FloatingInput
                id="edit-room-building"
                label="Building"
                value={editDraft.building}
                onChange={(e) => setEditDraft((d) => ({ ...d, building: e.target.value }))}
              />
              <FloatingInput
                id="edit-room-capacity"
                label="Capacity"
                type="number"
                min={1}
                value={editDraft.capacity}
                onChange={(e) => setEditDraft((d) => ({ ...d, capacity: e.target.value }))}
                className="min-h-11 tabular-ledger"
                error={editFieldErrors.capacity}
              />
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <Checkbox checked={editDraft.isActive} onCheckedChange={(checked) => setEditDraft((d) => ({ ...d, isActive: checked === true }))} />
                Room is active for inspection
              </label>
              <div className="grid gap-1.5">
                <Label htmlFor="edit-room-units">Add units (one per line)</Label>
                <Textarea
                  id="edit-room-units"
                  value={editDraft.unitLines}
                  onChange={(e) => setEditDraft((d) => ({ ...d, unitLines: e.target.value }))}
                  className="min-h-20 font-mono text-xs"
                  placeholder={"PC-41 :: Core i7, 16GB"}
                />
                <UnitRangeGenerator
                  idPrefix="edit-unit-range"
                  value={editDraft.unitLines}
                  onChange={(unitLines) => setEditDraft((draft) => ({ ...draft, unitLines }))}
                />
              </div>
              {editError && (
                <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                  <CircleAlert />
                  <AlertTitle>Cannot save room</AlertTitle>
                  <AlertDescription>{editError}</AlertDescription>
                </Alert>
              )}
              <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditingRoom(null)}>
                  Cancel
                </Button>
              <Button type="button" className="min-h-11" onClick={() => void saveRoom()} disabled={busy}>
                  {busy ? "Saving…" : "Save room"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={editUnit !== null} onOpenChange={(open) => !open && setEditUnit(null)}>
        <DialogContent className="sm:max-w-sm max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Configure unit</DialogTitle>
            <DialogDescription>
              {editUnit ? `${editUnit.room.name} · ${editUnit.unit.unitCode}` : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <FloatingInput
              id="unit-code"
              label="Unit code"
              value={unitDraft.unitCode}
              onChange={(e) => setUnitDraft((d) => ({ ...d, unitCode: e.target.value }))}
                className="min-h-11 tabular-ledger"
              error={unitCodeError}
            />
            <FloatingInput
              id="unit-specs"
              label="Specs"
              value={unitDraft.specs}
              onChange={(e) => setUnitDraft((d) => ({ ...d, specs: e.target.value }))}
            />
            <div className="grid gap-1.5">
              <Label htmlFor="unit-condition">Condition</Label>
              <Select
                items={[
                  { value: "FUNCTIONING", label: "Functioning" },
                  { value: "NEEDS_MAINTENANCE", label: "Needs Maintenance" },
                  { value: "NEEDS_REPAIR", label: "Needs Repair" },
                ]}
                value={unitDraft.condition}
                onValueChange={(value) => setUnitDraft((d) => ({ ...d, condition: value ?? "" }))}
              >
                <SelectTrigger id="unit-condition" className="min-h-11 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="FUNCTIONING">Functioning</SelectItem>
                  <SelectItem value="NEEDS_MAINTENANCE">Needs Maintenance</SelectItem>
                  <SelectItem value="NEEDS_REPAIR">Needs Repair</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {unitError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot save unit</AlertTitle>
                <AlertDescription>{unitError}</AlertDescription>
              </Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditUnit(null)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void saveUnit()} disabled={busy}>
                {busy ? "Saving…" : "Save unit"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

    </div>
  );
}

// ============================================================================
