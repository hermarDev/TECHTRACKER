"use client";

import { Check, ChevronDown, CircleAlert, Minus, Pencil, Plus, X } from "lucide-react";
import { StickyActionBar } from "@/components/shell/StickyActionBar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  HARDWARE_FIELDS,
  MAX_SPEC_LENGTH,
  MAX_WORKSTATIONS_PER_ADD,
  loadProfiles,
  useAddWorkstations,
  type Props,
} from "./useAddWorkstations";

export function AddWorkstationsDialog(props: Props) {
  const {
    activeProfileDescription,
    adjustToCapacity,
    allSelected,
    applyProfileToSelected,
    busy,
    capacity,
    copyFromRoom,
    copyPattern,
    copyRoomId,
    copyableRooms,
    customizeHardwareOpen,
    displayRemaining,
    handleOpenChange,
    handlePaddingChange,
    handlePrefixChange,
    handleStartNumberChange,
    hardwareFields,
    idsStatus,
    localProfiles,
    maxQuantity,
    missingCopySource,
    namingError,
    open,
    padWidth,
    plannedUnits,
    prefix,
    profileCreationOpen,
    profileName,
    profileSaveError,
    progressValue,
    projectedCount,
    quantity,
    remainingCapacity,
    removeSelected,
    room,
    saveProfile,
    selectProfile,
    selectedProfileId,
    selectedSummary,
    selectedUnits,
    setCustomizeHardwareOpen,
    setLocalProfiles,
    setProfileCreationOpen,
    setProfileName,
    setProfileSaveError,
    setQuantity,
    setSelectedUnits,
    setShowAdvancedNaming,
    showAdvancedNaming,
    specsLength,
    startNumber,
    submissionError,
    submit,
    suggestNextAvailableIds,
    suggestingIds,
    toggleWorkstation,
    tooLongCodes,
    updateHardwareField,
  } = useAddWorkstations(props);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[92dvh] min-w-0 flex-col gap-0 overflow-hidden sm:max-w-4xl max-sm:fixed max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0 max-sm:p-0"
      >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close add workstations dialog"
          className="absolute right-2 top-[calc(env(safe-area-inset-top)+0.5rem)] min-h-11 min-w-11 max-sm:right-[calc(env(safe-area-inset-right)+0.5rem)]"
          disabled={busy || suggestingIds}
          onClick={() => handleOpenChange(false)}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
        <DialogHeader className="shrink-0 border-b border-border px-4 py-4 pr-14 sm:px-6 max-sm:pl-[calc(env(safe-area-inset-left)+1rem)] max-sm:pr-[calc(env(safe-area-inset-right)+3.5rem)] max-sm:pt-[calc(env(safe-area-inset-top)+1rem)]">
          <DialogTitle className="text-lg">Add workstations</DialogTitle>
          <DialogDescription className="break-words">
            {room.name} · {room.building} · {room.units.length} of {room.capacity} registered
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 pb-36 sm:px-6 sm:pb-6 max-sm:pl-[calc(env(safe-area-inset-left)+1rem)] max-sm:pr-[calc(env(safe-area-inset-right)+1rem)]">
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

            <section aria-labelledby="hardware-profile-heading" className="mt-5 grid min-w-0 gap-3 border-t border-border pt-4">
              <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <div className="grid min-w-0 gap-1.5">
                  <Label id="hardware-profile-heading" htmlFor="hardware-profile">Hardware profile</Label>
                  <Select value={selectedProfileId} onValueChange={(value) => value && selectProfile(value)}>
                    <SelectTrigger id="hardware-profile" className="min-h-11 w-full min-w-0" onFocus={() => setLocalProfiles(loadProfiles())}>
                      <SelectValue placeholder="Choose a profile" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard Lab PC · Core i5 · 16 GB · 512 GB SSD</SelectItem>
                      <SelectItem value="programming">Programming Lab PC · Core i7 · 32 GB · 1 TB SSD</SelectItem>
                      <SelectItem value="none">No specifications</SelectItem>
                      <SelectItem value="custom">Custom hardware</SelectItem>
                      {localProfiles.map((profile) => (
                        <SelectItem key={profile.id} value={"saved:" + profile.id}>{profile.name}</SelectItem>
                      ))}
                      <SelectItem value="copy-room" disabled={copyableRooms.length === 0}>Copy from existing room</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  disabled={busy}
                  onClick={() => {
                    setProfileCreationOpen((value) => !value);
                    setCustomizeHardwareOpen(true);
                    setProfileSaveError("");
                  }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  Create profile
                </Button>
              </div>
              <p className="break-words text-sm text-muted-foreground">{activeProfileDescription}</p>

              {selectedProfileId === "copy-room" && (
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="copy-workstation-room">Room to copy from</Label>
                  {copyableRooms.length > 0 ? (
                    <Select value={copyRoomId} onValueChange={(value) => value && copyFromRoom(value)}>
                      <SelectTrigger id="copy-workstation-room" className="min-h-11 w-full min-w-0">
                        <SelectValue placeholder="Choose a room" />
                      </SelectTrigger>
                      <SelectContent>
                        {copyableRooms.map((copyRoom) => (
                          <SelectItem key={copyRoom.id} value={copyRoom.id}>
                            {copyRoom.name} · {copyRoom.units.length} workstations
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-sm text-muted-foreground">No other room has workstations to copy.</p>
                  )}
                </div>
              )}

              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 justify-start px-2"
                  aria-expanded={customizeHardwareOpen}
                  aria-controls="custom-hardware-fields"
                  disabled={busy}
                  onClick={() => setCustomizeHardwareOpen((value) => !value)}
                >
                  <ChevronDown className={"size-4 transition-transform " + (customizeHardwareOpen ? "rotate-180" : "")} aria-hidden="true" />
                  Customize hardware
                </Button>
                <span className={specsLength > MAX_SPEC_LENGTH ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {specsLength} / {MAX_SPEC_LENGTH} characters
                </span>
              </div>
              {specsLength > MAX_SPEC_LENGTH && (
                <p role="alert" className="text-sm text-destructive">Keep combined workstation specifications within 200 characters.</p>
              )}

              {customizeHardwareOpen && (
                <fieldset id="custom-hardware-fields" className="grid min-w-0 gap-3 rounded-xl border border-border p-3">
                  <legend className="px-1 text-sm font-medium">Workstation specifications</legend>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {HARDWARE_FIELDS.map(({ key, label }) => (
                      <div key={key} className="grid min-w-0 gap-1.5">
                        <Label htmlFor={"hardware-" + key}>{label}</Label>
                        <Input
                          id={"hardware-" + key}
                          value={hardwareFields[key]}
                          maxLength={MAX_SPEC_LENGTH}
                          disabled={busy}
                          onChange={(event) => updateHardwareField(key, event.target.value)}
                          className="min-h-11 min-w-0"
                        />
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">Combined specifications apply to new workstations when this profile is applied.</p>
                </fieldset>
              )}

              {profileCreationOpen && (
                <div className="grid min-w-0 gap-3 rounded-xl border border-border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                  <div className="grid min-w-0 gap-1.5">
                    <Label htmlFor="new-workstation-profile-name">Profile name</Label>
                    <Input
                      id="new-workstation-profile-name"
                      value={profileName}
                      maxLength={40}
                      disabled={busy}
                      onChange={(event) => {
                        setProfileName(event.target.value);
                        setProfileSaveError("");
                      }}
                      className="min-h-11 min-w-0"
                    />
                    {profileSaveError && <p role="alert" className="text-sm text-destructive">{profileSaveError}</p>}
                  </div>
                  <Button type="button" className="min-h-11 w-full sm:w-auto" disabled={busy} onClick={saveProfile}>Save profile</Button>
                </div>
              )}
            </section>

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
                          (selected ? "border-primary bg-selected text-selected-foreground" : "border-border bg-card hover:bg-muted")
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

            {submissionError && (
              <Alert variant="destructive" role="alert" className="mt-5 min-w-0 border-destructive/40 bg-destructive-fill">
                <CircleAlert aria-hidden="true" />
                <AlertTitle>
                  {submissionError.kind === "duplicate"
                    ? "Duplicate workstation ID"
                    : submissionError.kind === "capacity"
                      ? "Room capacity exceeded"
                      : "Submission failed"}
                </AlertTitle>
                <AlertDescription className="grid min-w-0 gap-3">
                  <span className="break-words">{submissionError.message}</span>
                  {submissionError.kind === "duplicate" && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-fit"
                      disabled={suggestingIds || busy || quantity < 1}
                      onClick={() => void suggestNextAvailableIds()}
                    >
                      {suggestingIds ? "Finding IDs…" : "Suggest next available IDs"}
                    </Button>
                  )}
                  {submissionError.kind === "capacity" && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-fit"
                      disabled={busy || quantity === Math.min(submissionError.remainingCapacity, MAX_WORKSTATIONS_PER_ADD)}
                      onClick={adjustToCapacity}
                    >
                      Adjust quantity to {Math.min(submissionError.remainingCapacity, MAX_WORKSTATIONS_PER_ADD)}
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}
          </div>

          <StickyActionBar
            className="!bottom-0 !z-[60] !bg-card"
            contentClassName="grid max-w-4xl grid-cols-2 gap-2 sm:flex sm:justify-end"
          >
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              className="min-h-11"
              disabled={busy || quantity < 1 || maxQuantity < 1 || tooLongCodes || specsLength > MAX_SPEC_LENGTH || Boolean(namingError) || missingCopySource}
            >
              {busy
                ? "Adding workstations…"
                : "Add " + quantity + (quantity === 1 ? " workstation" : " workstations")}
            </Button>
          </StickyActionBar>
        </form>
      </DialogContent>
    </Dialog>
  );
}
