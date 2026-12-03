import { ChevronDown, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MAX_SPEC_LENGTH, HARDWARE_FIELDS, loadProfiles } from "./useAddWorkstations";
import type { useAddWorkstations } from "./useAddWorkstations";

type WorkstationHardwareSectionProps = {
  draft: Pick<ReturnType<typeof useAddWorkstations>,
    | "activeProfileDescription"
    | "busy"
    | "copyFromRoom"
    | "copyRoomId"
    | "copyableRooms"
    | "customizeHardwareOpen"
    | "hardwareFields"
    | "localProfiles"
    | "profileCreationOpen"
    | "profileName"
    | "profileSaveError"
    | "saveProfile"
    | "selectProfile"
    | "selectedProfileId"
    | "setCustomizeHardwareOpen"
    | "setLocalProfiles"
    | "setProfileCreationOpen"
    | "setProfileName"
    | "setProfileSaveError"
    | "specsLength"
    | "updateHardwareField"
  >;
};

export function WorkstationHardwareSection({ draft }: WorkstationHardwareSectionProps) {
  const {
    activeProfileDescription,
    busy,
    copyFromRoom,
    copyRoomId,
    copyableRooms,
    customizeHardwareOpen,
    hardwareFields,
    localProfiles,
    profileCreationOpen,
    profileName,
    profileSaveError,
    saveProfile,
    selectProfile,
    selectedProfileId,
    setCustomizeHardwareOpen,
    setLocalProfiles,
    setProfileCreationOpen,
    setProfileName,
    setProfileSaveError,
    specsLength,
    updateHardwareField,
  } = draft;

  return (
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
  );
}
