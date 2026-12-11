"use client";

import * as React from "react";
import { ChevronRight } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  type DraftItem,
  type RoomUnit,
  type UnitFilter,
  getUnitStatusLabel,
  isUnitMissingRemarks,
} from "./types";

export interface WorkstationNavProps {
  units: RoomUnit[];
  visibleUnits: RoomUnit[];
  selectedUnitId: string | null;
  filter: UnitFilter;
  counts: {
    total: number;
    unreviewed: number;
    flagged: number;
    incomplete: number;
  };
  itemFor: (unit: RoomUnit) => DraftItem;
  changedUnitIds: ReadonlySet<string>;
  onFilterChange: (filter: UnitFilter) => void;
  onSelectUnit: (unitId: string) => void;
}

function tileToneClass(item: DraftItem, selected: boolean): string {
  if (selected) {
    return "border-primary bg-primary/8 ring-1 ring-primary/30";
  }
  if (!item.reviewed || item.condition === null) {
    return "border-border bg-card hover:bg-muted/50";
  }
  if (item.condition === "NEEDS_REPAIR") {
    return "border-destructive/45 bg-destructive/5 hover:bg-destructive/10";
  }
  if (item.condition === "NEEDS_MAINTENANCE") {
    return "border-warning-surface/50 bg-warning-surface/8 hover:bg-warning-surface/12";
  }
  return "border-success-surface/40 bg-success-surface/5 hover:bg-success-surface/10";
}

function statusTextClass(item: DraftItem): string {
  if (!item.reviewed || item.condition === null) return "text-muted-foreground";
  if (isUnitMissingRemarks(item)) return "font-medium text-warning";
  if (item.condition === "NEEDS_REPAIR") return "font-medium text-destructive";
  if (item.condition === "NEEDS_MAINTENANCE") return "font-medium text-warning";
  return "font-medium text-success";
}

function FilterTabs({
  filter,
  counts,
  onFilterChange,
}: Pick<WorkstationNavProps, "filter" | "counts" | "onFilterChange">) {
  const tabs: { key: UnitFilter; label: string; count: number }[] = [
    { key: "ALL", label: "All", count: counts.total },
    { key: "UNREVIEWED", label: "Unreviewed", count: counts.unreviewed },
    { key: "FLAGGED", label: "Flagged", count: counts.flagged },
    { key: "INCOMPLETE", label: "Incomplete", count: counts.incomplete },
  ];

  return (
    <div
      role="group"
      aria-label="Filter workstation units"
      className="flex flex-wrap gap-1.5"
    >
      {tabs.map((tab) => {
        const active = filter === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            aria-pressed={active}
            onClick={() => onFilterChange(tab.key)}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-8 lg:min-w-0 ${
              active
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <span>{tab.label}</span>
            <span
              className={`font-mono tabular-ledger text-[11px] ${
                active ? "text-primary-foreground/90" : "text-muted-foreground"
              }`}
            >
              {tab.count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function UnitGridList({
  units,
  visibleUnits,
  selectedUnitId,
  itemFor,
  changedUnitIds,
  onSelectUnit,
  onResetFilter,
}: {
  units: RoomUnit[];
  visibleUnits: RoomUnit[];
  selectedUnitId: string | null;
  itemFor: (unit: RoomUnit) => DraftItem;
  changedUnitIds: ReadonlySet<string>;
  onSelectUnit: (unitId: string) => void;
  onResetFilter: () => void;
}) {
  if (units.length === 0) {
    return (
      <EmptyState
        kind="empty"
        title="No workstation units are configured"
        description="Units configured for this room will appear here."
        className="mt-3"
      />
    );
  }
  if (visibleUnits.length === 0) {
    return (
      <div className="mt-3 grid gap-2 rounded-lg border border-border bg-muted/30 p-4 text-center">
        <p className="text-sm font-medium text-foreground">No units match this filter</p>
        <p className="text-xs text-muted-foreground">Switch back to All to inspect remaining units.</p>
        <button
          type="button"
          onClick={onResetFilter}
          className="mx-auto min-h-11 rounded-md px-3 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-8"
        >
          Show all units
        </button>
      </div>
    );
  }

  return (
    <div
      className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-2"
      data-testid="unit-grid"
    >
      {visibleUnits.map((unit) => {
        const item = itemFor(unit);
        const status = getUnitStatusLabel(item);
        const selected = selectedUnitId === unit.id;
        const changed = changedUnitIds.has(unit.id);
        return (
          <button
            key={unit.id}
            type="button"
            data-testid="unit-grid-item"
            aria-label={`${unit.unitCode}, ${status}${changed ? ", Roster changed" : ""}`}
            aria-pressed={selected}
            onClick={() => onSelectUnit(unit.id)}
            className={`flex min-h-14 min-w-0 flex-col items-start justify-center gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${tileToneClass(
              item,
              selected
            )} ${changed ? "outline-2 outline-warning" : ""}`}
          >
            <span className="font-mono text-sm font-semibold tabular-ledger break-all text-foreground">
              {unit.unitCode}
            </span>
            <span className={`text-xs ${statusTextClass(item)}`}>{status}</span>
            {changed && <span className="text-xs font-medium text-warning">Roster changed</span>}
          </button>
        );
      })}
    </div>
  );
}

export function WorkstationNav({
  units,
  visibleUnits,
  selectedUnitId,
  filter,
  counts,
  itemFor,
  changedUnitIds,
  onFilterChange,
  onSelectUnit,
}: WorkstationNavProps) {
  const [sheetOpen, setSheetOpen] = React.useState(false);

  return (
    <>
      {/* Mobile / narrow tablet compact strip (< xl) */}
      <div className="grid grid-cols-1 gap-2 xl:hidden" data-testid="mobile-unit-nav">
        <div className="flex items-center gap-2">
          <div
            className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-1"
            role="listbox"
            aria-label="Workstation quick switcher"
          >
            {(visibleUnits.length > 0 ? visibleUnits : units).map((unit) => {
              const item = itemFor(unit);
              const selected = selectedUnitId === unit.id;
              const changed = changedUnitIds.has(unit.id);
              const status = getUnitStatusLabel(item);
              return (
                <button
                  key={unit.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  aria-label={`${unit.unitCode}, ${status}${changed ? ", Roster changed" : ""}`}
                  onClick={() => onSelectUnit(unit.id)}
                  className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border px-3 font-mono text-xs font-semibold tabular-ledger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected
                      ? "border-primary bg-primary text-primary-foreground"
                      : item.condition === "NEEDS_REPAIR" && item.reviewed
                        ? "border-destructive/50 bg-destructive/10 text-destructive"
                        : item.condition === "NEEDS_MAINTENANCE" && item.reviewed
                          ? "border-warning-surface/50 bg-warning-surface/10 text-warning"
                          : item.reviewed
                            ? "border-success-surface/40 bg-success-surface/10 text-success"
                            : "border-border bg-card text-foreground"
                  } ${changed ? "outline-2 -outline-offset-2 outline-warning" : ""}`}
                >
                  {unit.unitCode}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            All units
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent side="bottom" className="max-h-[82vh] overflow-y-auto rounded-t-xl p-4">
            <SheetHeader className="p-0 pb-3 text-left">
              <SheetTitle>Workstations ({units.length})</SheetTitle>
              <SheetDescription>
                Filter and select any workstation without losing your draft.
              </SheetDescription>
            </SheetHeader>
            <FilterTabs
              filter={filter}
              counts={counts}
              onFilterChange={onFilterChange}
            />
            <UnitGridList
              units={units}
              visibleUnits={visibleUnits}
              selectedUnitId={selectedUnitId}
              itemFor={itemFor}
              changedUnitIds={changedUnitIds}
              onSelectUnit={(id) => {
                onSelectUnit(id);
                setSheetOpen(false);
              }}
              onResetFilter={() => onFilterChange("ALL")}
            />
          </SheetContent>
        </Sheet>
      </div>

      {/* Desktop two-panel left navigation (xl+) */}
      <aside
        aria-label="Workstation navigation"
        className="hidden min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs xl:block"
      >
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-foreground">Workstations</h2>
          <span className="text-xs text-muted-foreground tabular-ledger">
            {visibleUnits.length} shown
          </span>
        </div>
        <FilterTabs
          filter={filter}
          counts={counts}
          onFilterChange={onFilterChange}
        />
        <div className="max-h-[calc(100vh-20rem)] overflow-y-auto pr-0.5">
          <UnitGridList
            units={units}
            visibleUnits={visibleUnits}
            selectedUnitId={selectedUnitId}
            itemFor={itemFor}
            changedUnitIds={changedUnitIds}
            onSelectUnit={onSelectUnit}
            onResetFilter={() => onFilterChange("ALL")}
          />
        </div>
      </aside>
    </>
  );
}
