import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CircleAlert, Layers, UserRound } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import { Button } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { InlineError } from "@/components/shell/InlineError";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { Role } from "@/lib/types";
import type { useMessages } from "./useMessages";

function contactRoleLabel(role: Role): string {
  if (role === "SUPERADMIN") return "Technical Head";
  if (role === "ADMIN") return "Technical Staff";
  return "Student";
}

type NewConversationDialogProps = {
  messages: Pick<ReturnType<typeof useMessages>,
    | "canAnnounceToBatches"
    | "effectivePickerMode"
    | "pickerBatchId"
    | "pickerBatches"
    | "pickerBody"
    | "pickerContacts"
    | "pickerContactSearch"
    | "pickerError"
    | "pickerFieldErrors"
    | "pickerOpen"
    | "pickerRecipientIds"
    | "pickerSending"
    | "sendNewConversation"
    | "setPickerBatchId"
    | "setPickerBody"
    | "setPickerContactSearch"
    | "setPickerFieldErrors"
    | "setPickerMode"
    | "setPickerOpen"
    | "setPickerRecipientIds"
  >;
  me: NonNullable<ReturnType<typeof useMessages>["me"]>;
};

export function NewConversationDialog({ messages, me }: NewConversationDialogProps) {
  const {
    canAnnounceToBatches,
    effectivePickerMode,
    pickerBatchId,
    pickerBatches,
    pickerBody,
    pickerContacts,
    pickerContactSearch,
    pickerError,
    pickerFieldErrors,
    pickerOpen,
    pickerRecipientIds,
    pickerSending,
    sendNewConversation,
    setPickerBatchId,
    setPickerBody,
    setPickerContactSearch,
    setPickerFieldErrors,
    setPickerMode,
    setPickerOpen,
    setPickerRecipientIds,
  } = messages;
  const contactSearch = pickerContactSearch.trim().toLowerCase();
  const filteredPickerContacts = pickerContacts.filter((contact) =>
    [contact.fullName, contact.email, contact.role, contactRoleLabel(contact.role)]
      .some((value) => value.toLowerCase().includes(contactSearch)),
  );

  return (
    <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
      <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{effectivePickerMode === "DIRECT" ? "New Direct Message" : "New Conversation"}</DialogTitle>
          <DialogDescription>
            {me.role === "STUDENT"
              ? "Message your batchmates, Technical Staff, or the Technical Head directly."
              : "Message eligible contacts directly or send a batch announcement."}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
            {canAnnounceToBatches && (
            <div className="grid gap-2">
              <Label htmlFor="picker-mode">Recipients</Label>
              <Select
                items={[
                  { value: "BATCH", label: "Batch announcement" },
                  { value: "DIRECT", label: "Direct message" },
                ]}
                value={effectivePickerMode}
                onValueChange={(value) => setPickerMode(value === "BATCH" ? "BATCH" : "DIRECT")}
              >
                <SelectTrigger id="picker-mode" className="min-h-11 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="BATCH">Batch announcement</SelectItem>
                  <SelectItem value="DIRECT">Direct message</SelectItem>
                </SelectContent>
              </Select>
            </div>
            )}

            {effectivePickerMode === "BATCH" ? (
              <div className="grid gap-2">
                <Label htmlFor="picker-batch">Duty batch</Label>
                <Select
                  items={[
                    { value: "NONE", label: "Select a batch" },
                    ...pickerBatches.map((batch) => ({
                      value: batch.id,
                      label: `${batch.name} (${batch.section})`,
                    })),
                  ]}
                  value={pickerBatchId || "NONE"}
                  onValueChange={(value) => {
                    setPickerBatchId(value === "NONE" ? "" : (value ?? ""));
                    setPickerFieldErrors((old) => ({ ...old, batch: "" }));
                  }}
                >
                  <SelectTrigger
                    id="picker-batch"
                    className="min-h-11 w-full"
                    aria-invalid={Boolean(pickerFieldErrors.batch)}
                    aria-describedby={pickerFieldErrors.batch ? "picker-batch-error" : undefined}
                  >
                    <SelectValue placeholder="Select a batch" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="NONE">Select a batch</SelectItem>
                    {pickerBatches.map((batch) => (
                      <SelectItem key={batch.id} value={batch.id}>
                        {batch.name} ({batch.section})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {pickerFieldErrors.batch && (
                  <InlineError message={pickerFieldErrors.batch} id="picker-batch-error" />
                )}
              </div>
            ) : (
              <div className="grid gap-2">
                <search className="grid gap-2">
                  <Label htmlFor="picker-contact-search">Search contacts</Label>
                  <Input
                    id="picker-contact-search"
                    name="contactSearch"
                    type="search"
                    value={pickerContactSearch}
                    onChange={(event) => setPickerContactSearch(event.target.value)}
                    placeholder="Name, email, or role"
                    className="min-h-11"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </search>
                <fieldset className="grid max-h-48 gap-2 overflow-y-auto rounded-md border border-input p-2">
                  <legend className="px-1 text-xs text-muted-foreground">Recipients</legend>
                  {filteredPickerContacts.length === 0 && (
                    <EmptyState
                      kind={contactSearch ? "filtered" : "empty"}
                      title={contactSearch ? "No contacts match your search" : "No eligible contacts available"}
                      className="p-2"
                    />
                  )}
                  {filteredPickerContacts.map((contact) => (
                    <label key={contact.id} className="flex min-h-11 min-w-0 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="recipientIds"
                        value={contact.id}
                        checked={pickerRecipientIds.includes(contact.id)}
                        onChange={(event) => {
                          setPickerRecipientIds((current) =>
                            event.target.checked
                              ? [...current, contact.id]
                              : current.filter((id) => id !== contact.id),
                          );
                          setPickerFieldErrors((old) => ({ ...old, recipients: "" }));
                        }}
                        className="size-4 shrink-0 accent-[var(--primary)]"
                      />
                      <UserRound className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{contact.fullName}</span>
                        <span className="block truncate text-xs text-muted-foreground">{contact.email}</span>
                      </span>
                      <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {contactRoleLabel(contact.role)}
                      </span>
                    </label>
                  ))}
                </fieldset>
              </div>
            )}
            {pickerFieldErrors.recipients && (
              <InlineError message={pickerFieldErrors.recipients} id="picker-recipients-error" />
            )}

            <div className="grid gap-2">
              <Label htmlFor="picker-body">First message</Label>
              <Textarea
                id="picker-body"
                placeholder="Write the first message..."
                value={pickerBody}
                onChange={(e) => {
                  setPickerBody(e.target.value);
                  setPickerFieldErrors((old) => ({ ...old, body: "" }));
                }}
                className="min-h-20"
                aria-invalid={Boolean(pickerFieldErrors.body)}
                aria-describedby={pickerFieldErrors.body ? "picker-body-error" : undefined}
              />
              {pickerFieldErrors.body && (
                <InlineError message={pickerFieldErrors.body} id="picker-body-error" />
              )}
            </div>

            {pickerError && (
              <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
                <CircleAlert />
                <AlertTitle>Cannot start conversation</AlertTitle>
                <AlertDescription>{pickerError}</AlertDescription>
              </Alert>
            )}

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setPickerOpen(false)}>
                Cancel
              </Button>
              <Button type="button" className="min-h-11" onClick={() => void sendNewConversation()} disabled={pickerSending}>
                <Layers className="size-4" />
                {pickerSending ? "Starting…" : "Start conversation"}
              </Button>
            </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
