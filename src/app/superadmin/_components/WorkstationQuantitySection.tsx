import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MAX_WORKSTATIONS_PER_ADD } from "./useAddWorkstations";
import type { useAddWorkstations } from "./useAddWorkstations";

type WorkstationQuantitySectionProps = {
  draft: Pick<ReturnType<typeof useAddWorkstations>,
    | "busy"
    | "capacity"
    | "displayRemaining"
    | "maxQuantity"
    | "progressValue"
    | "projectedCount"
    | "quantity"
    | "remainingCapacity"
    | "setQuantity"
  >;
};

export function WorkstationQuantitySection({ draft }: WorkstationQuantitySectionProps) {
  const {
    busy,
    capacity,
    displayRemaining,
    maxQuantity,
    progressValue,
    projectedCount,
    quantity,
    remainingCapacity,
    setQuantity,
  } = draft;

  return (
    <section aria-labelledby="workstation-quantity-heading" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="workstation-quantity-heading" className="font-medium">How many workstations?</h2>
          <p className="text-sm text-muted-foreground">Choose a quantity before reviewing IDs or hardware.</p>
        </div>
        <div className="flex min-h-11 items-center gap-2 rounded-lg border border-border p-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11"
            aria-label="Decrease quantity"
            disabled={quantity <= 0 || busy}
            onClick={() => setQuantity(quantity - 1)}
          >
            <Minus className="size-4" aria-hidden="true" />
          </Button>
          <Input
            aria-label="Number of workstations"
            type="number"
            inputMode="numeric"
            min={0}
            max={maxQuantity}
            value={quantity}
            disabled={busy}
            onChange={(event) => setQuantity(Number(event.target.value || 0))}
            className="h-11 w-16 border-0 px-1 text-center font-mono tabular-ledger shadow-none focus-visible:ring-0"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11"
            aria-label="Increase quantity"
            disabled={quantity >= maxQuantity || busy}
            onClick={() => setQuantity(quantity + 1)}
          >
            <Plus className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Quick quantity presets">
        {[1, 10, 20, 30, 40].map((preset) => (
          <Button
            key={preset}
            type="button"
            variant={quantity === preset ? "secondary" : "outline"}
            className="min-h-11 min-w-11 px-3"
            aria-pressed={quantity === preset}
            disabled={preset > maxQuantity || busy}
            onClick={() => setQuantity(preset)}
          >
            {preset}
          </Button>
        ))}
        {remainingCapacity > 0 && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={maxQuantity === 0 || quantity === maxQuantity || busy}
            onClick={() => setQuantity(maxQuantity)}
          >
            Fill remaining
          </Button>
        )}
      </div>

      <div className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
          <span className="font-medium tabular-ledger">{projectedCount} / {capacity} workstations</span>
          <span className="text-muted-foreground">{displayRemaining}</span>
        </div>
        <div
          role="progressbar"
          aria-label="Projected room capacity"
          aria-valuemin={0}
          aria-valuemax={capacity}
          aria-valuenow={Math.min(projectedCount, capacity)}
          className="h-2 overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: progressValue + "%" }}
          />
        </div>
        {remainingCapacity > MAX_WORKSTATIONS_PER_ADD && (
          <p className="text-xs text-muted-foreground">Add up to {MAX_WORKSTATIONS_PER_ADD} workstations per batch.</p>
        )}
      </div>
    </section>
  );
}
