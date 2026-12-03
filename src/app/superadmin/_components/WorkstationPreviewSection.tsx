import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_SPEC_LENGTH } from "./useAddWorkstations";
import type { useAddWorkstations } from "./useAddWorkstations";

type WorkstationPreviewSectionProps = {
  draft: Pick<ReturnType<typeof useAddWorkstations>,
    | "allSelected"
    | "applyProfileToSelected"
    | "busy"
    | "copyPattern"
    | "plannedUnits"
    | "quantity"
    | "removeSelected"
    | "selectedProfileId"
    | "selectedUnits"
    | "setSelectedUnits"
    | "specsLength"
    | "toggleWorkstation"
  >;
};

export function WorkstationPreviewSection({ draft }: WorkstationPreviewSectionProps) {
  const {
    allSelected,
    applyProfileToSelected,
    busy,
    copyPattern,
    plannedUnits,
    quantity,
    removeSelected,
    selectedProfileId,
    selectedUnits,
    setSelectedUnits,
    specsLength,
    toggleWorkstation,
  } = draft;

  return (
    <section aria-labelledby="workstation-preview-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="workstation-preview-heading" className="font-medium">Workstation preview</h2>
          <p className="text-sm text-muted-foreground">
            {quantity} {quantity === 1 ? "workstation" : "workstations"} · IDs only
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={quantity === 0 || busy}
            aria-pressed={allSelected}
            onClick={() => setSelectedUnits(allSelected ? new Set() : new Set(plannedUnits.map((_, index) => index)))}
          >
            {allSelected ? "Clear selection" : "Select all"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={selectedUnits.size === 0 || busy || specsLength > MAX_SPEC_LENGTH || (selectedProfileId === "copy-room" && copyPattern.length === 0)}
            onClick={applyProfileToSelected}
          >
            Apply profile{selectedUnits.size > 0 ? " to " + selectedUnits.size + " selected" : ""}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={selectedUnits.size === 0 || busy}
            onClick={removeSelected}
          >
            Remove{selectedUnits.size > 0 ? " " + selectedUnits.size : ""}
          </Button>
        </div>
      </div>
      {quantity > 0 ? (
        <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {plannedUnits.map((unit, index) => {
            const selected = selectedUnits.has(index);
            return (
              <button
                key={index}
                type="button"
                aria-pressed={selected}
                aria-label={(selected ? "Deselect " : "Select ") + unit.unitCode}
                onClick={() => toggleWorkstation(index)}
                className={
                  "flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left font-mono text-xs tabular-ledger outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 " +
                  (selected ? "border-primary bg-primary/10 text-foreground" : "border-border bg-card hover:bg-muted")
                }
              >
                <span className="min-w-0 break-all">{unit.unitCode}</span>
                {selected && <Check className="size-4 shrink-0 text-primary" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="rounded-lg border border-dashed border-border px-3 py-5 text-center text-sm text-muted-foreground">
          No workstations selected. Increase the quantity to add a preview.
        </p>
      )}
    </section>
  );
}
