import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { useAddWorkstations } from "./useAddWorkstations";

type WorkstationIdsSectionProps = {
  draft: Pick<ReturnType<typeof useAddWorkstations>,
    | "busy"
    | "handlePaddingChange"
    | "handlePrefixChange"
    | "handleStartNumberChange"
    | "idsStatus"
    | "namingError"
    | "padWidth"
    | "prefix"
    | "selectedSummary"
    | "setShowAdvancedNaming"
    | "showAdvancedNaming"
    | "startNumber"
    | "tooLongCodes"
  >;
};

export function WorkstationIdsSection({ draft }: WorkstationIdsSectionProps) {
  const {
    busy,
    handlePaddingChange,
    handlePrefixChange,
    handleStartNumberChange,
    idsStatus,
    namingError,
    padWidth,
    prefix,
    selectedSummary,
    setShowAdvancedNaming,
    showAdvancedNaming,
    startNumber,
    tooLongCodes,
  } = draft;

  return (
    <section aria-labelledby="workstation-ids-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="workstation-ids-heading" className="font-medium">Automatic workstation IDs</h2>
          <p className="mt-1 break-all font-mono text-sm tabular-ledger" aria-live="polite">
            {selectedSummary}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 shrink-0"
          aria-expanded={showAdvancedNaming}
          aria-controls="advanced-workstation-naming"
          disabled={busy}
          onClick={() => setShowAdvancedNaming((value) => !value)}
        >
          <Pencil className="size-4" aria-hidden="true" />
          {showAdvancedNaming ? "Done" : "Edit"}
        </Button>
      </div>
      {idsStatus && <p role="status" className="break-words text-xs text-muted-foreground">{idsStatus}</p>}
      {showAdvancedNaming && (
        <fieldset id="advanced-workstation-naming" className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
          <legend className="px-1 text-sm font-medium">Advanced naming</legend>
          <div className="grid min-w-0 gap-3 sm:grid-cols-3">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="workstation-prefix">Prefix</Label>
              <Input
                id="workstation-prefix"
                value={prefix}
                maxLength={36}
                disabled={busy}
                onChange={(event) => handlePrefixChange(event.target.value)}
                className="min-h-11 min-w-0"
                aria-invalid={Boolean(namingError)}
                aria-describedby={namingError ? "workstation-naming-error" : undefined}
              />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="workstation-start">Start number</Label>
              <Input
                id="workstation-start"
                type="number"
                inputMode="numeric"
                min={0}
                max={999999999}
                value={startNumber}
                disabled={busy}
                onChange={(event) => handleStartNumberChange(event.target.value)}
                className="min-h-11 min-w-0 tabular-ledger"
                aria-invalid={Boolean(namingError)}
                aria-describedby={namingError ? "workstation-naming-error" : undefined}
              />
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="workstation-padding">Padding width</Label>
              <Input
                id="workstation-padding"
                type="number"
                inputMode="numeric"
                min={1}
                max={12}
                value={padWidth}
                disabled={busy}
                onChange={(event) => handlePaddingChange(event.target.value)}
                className="min-h-11 min-w-0 tabular-ledger"
                aria-invalid={Boolean(namingError)}
                aria-describedby={namingError ? "workstation-naming-error" : undefined}
              />
            </div>
          </div>
        </fieldset>
      )}
      {namingError && <p id="workstation-naming-error" role="alert" className="text-sm text-destructive">{namingError}</p>}
      {tooLongCodes && !namingError && <p role="alert" className="text-sm text-destructive">Generated workstation IDs must be 40 characters or fewer.</p>}
    </section>
  );
}
