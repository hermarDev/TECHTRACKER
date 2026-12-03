/* Authenticated and local preview images bypass the Next image optimizer. */
/* eslint-disable @next/next/no-img-element */
import { Loader2, Paperclip, Send } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import { formatMandaueDateTime } from "@/lib/time";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/shell/InlineError";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { conversationLabel, initials } from "./messageFormatting";
import type { useMessages } from "./useMessages";

function isImageAttachment(name: string | null): boolean {
  return Boolean(name && /\.(jpe?g|png|webp)$/i.test(name));
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

type MessageThreadProps = {
  messages: Pick<ReturnType<typeof useMessages>,
    | "attachment"
    | "attachmentError"
    | "composer"
    | "composerError"
    | "isLoadingOlderMessages"
    | "isThreadLoading"
    | "loadOlderMessages"
    | "mobileInboxCollapsed"
    | "refreshThread"
    | "selected"
    | "selectedHistory"
    | "sendToExisting"
    | "sending"
    | "setAttachment"
    | "setAttachmentError"
    | "setComposerError"
    | "setMobileInboxCollapsed"
    | "setPreviewImage"
    | "threadError"
    | "threadMessages"
    | "threadRef"
    | "threadScrollRef"
  >;
  me: NonNullable<ReturnType<typeof useMessages>["me"]>;
};

export function MessageThread({ messages, me }: MessageThreadProps) {
  const {
    attachment,
    attachmentError,
    composer,
    composerError,
    isLoadingOlderMessages,
    isThreadLoading,
    loadOlderMessages,
    mobileInboxCollapsed,
    refreshThread,
    selected,
    selectedHistory,
    sendToExisting,
    sending,
    setAttachment,
    setAttachmentError,
    setComposerError,
    setMobileInboxCollapsed,
    setPreviewImage,
    threadError,
    threadMessages,
    threadRef,
    threadScrollRef,
  } = messages;

  return (
    <section ref={threadRef} aria-label="Message thread" className="flex h-[calc(100dvh-15rem)] min-h-0 w-full min-w-0 flex-col rounded-xl border border-border bg-card shadow-xs lg:h-full">
      {!selected ? (
        <div className="flex flex-1 items-center justify-center p-6">
          <p className="text-sm text-muted-foreground">Select a conversation to read the thread.</p>
        </div>
      ) : (
        <>
          <div className="shrink-0 border-b border-border px-4 py-3">
            <div className="flex items-start gap-3">
              {mobileInboxCollapsed && (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0 px-3 lg:hidden"
                  aria-controls="conversations-panel"
                  aria-expanded={false}
                  onClick={() => setMobileInboxCollapsed(false)}
                >
                  Conversations
                </Button>
              )}
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold">{conversationLabel(selected, me.id)}</h2>
                <p className="text-xs text-muted-foreground">
                  {selected.type === "BATCH" && selected.batch
                    ? `Batch thread · ${selected.batch.name} (${selected.batch.section})`
                    : `${selected.members.length} participant${selected.members.length === 1 ? "" : "s"}`}
                </p>
              </div>
            </div>
          </div>

          <ol ref={threadScrollRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
            {selectedHistory?.hasMore && selectedHistory.nextCursor && (
              <li className="flex justify-center">
                <Button type="button" variant="outline" className="min-h-11" disabled={isLoadingOlderMessages} onClick={() => void loadOlderMessages()}>
                  {isLoadingOlderMessages && <Loader2 className="size-4 animate-spin" />}
                  {isLoadingOlderMessages ? "Loading older messages…" : "Load older messages"}
                </Button>
              </li>
            )}
            {threadError && (
              <li>
                <div role="alert" className="grid gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                  <p>{threadError}</p>
                  <Button type="button" variant="outline" className="min-h-11 w-fit" onClick={() => void refreshThread(selected.id)}>Retry message history</Button>
                </div>
              </li>
            )}
            {isThreadLoading && threadMessages.length === 0 && (
              <li className="text-sm text-muted-foreground" role="status">Loading messages…</li>
            )}
            {threadMessages.length === 0 && !isThreadLoading && !threadError && (
              <li><EmptyState kind="empty" title="No messages in this thread yet" /></li>
            )}
            {threadMessages.map((message) => {
              const own = message.senderId === me.id;
              return (
                <li key={message.id} className={own ? "flex justify-end" : "flex justify-start"}>
                  <div
                    className={`max-w-[85%] rounded-xl border p-4 ${
                      own ? "border-primary/25 bg-primary/10" : "border-border bg-muted/40"
                    }`}
                  >
                    <div className="mb-1 flex items-center gap-2">
                      <Avatar className="size-6">
                        <AvatarFallback className="text-[10px]">
                          {initials(own ? me.fullName : (message.sender?.fullName ?? "Deleted user"))}
                        </AvatarFallback>
                      </Avatar>
                      <p className="text-xs font-medium text-muted-foreground">
                        {own ? "You" : (message.sender?.fullName ?? "Deleted user")}
                        <span className="ml-2 tabular-ledger">{formatMandaueDateTime(message.createdAt)}</span>
                      </p>
                    </div>
                    <p className="mt-1 text-sm whitespace-pre-wrap">{message.body}</p>
                    {message.attachmentKey && isImageAttachment(message.attachmentName) && (
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewImage({
                            src: `/api/files/${message.attachmentKey}`,
                            name: message.attachmentName ?? "Image attachment",
                          })
                        }
                        aria-label={`Preview ${message.attachmentName ?? "image attachment"}`}
                        className="mt-2 block min-h-11 min-w-11 w-fit cursor-zoom-in rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <img
                          src={`/api/files/${message.attachmentKey}`}
                          alt={message.attachmentName ?? "Image attachment"}
                          className="max-h-40 max-w-full rounded-lg border border-border object-cover"
                        />
                      </button>
                    )}
                    {message.attachmentKey && (
                      <a
                        href={`/api/files/${message.attachmentKey}`}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-2 inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-background px-2 py-1 text-xs hover:bg-muted"
                      >
                        <Paperclip className="size-4" />
                        <span className="max-w-48 truncate">{message.attachmentName ?? "Attachment"}</span>
                        {message.attachmentSize != null && (
                          <span className="text-muted-foreground tabular-ledger">
                            {formatBytes(message.attachmentSize)}
                          </span>
                        )}
                      </a>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="border-t border-border p-4">
            <div className="flex items-end gap-2 rounded-lg border border-input bg-background p-2">
              <label className="inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
                <Paperclip className="size-4" />
                <span className="sr-only">Attach file (≤ 5 MB)</span>
                <input
                  type="file"
                  className="sr-only"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  onChange={(e) => {
                    setAttachment(e.target.files?.[0] ?? null);
                    setAttachmentError("");
                    e.target.value = "";
                  }}
                  aria-invalid={Boolean(attachmentError)}
                  aria-describedby={attachmentError ? "attachment-error" : undefined}
                />
              </label>
              <Textarea
                id="composer-body"
                rows={2}
                placeholder="Write a message..."
                value={composer.values.body}
                onChange={(e) => {
                  composer.setValues({ body: e.target.value });
                  setComposerError("");
                }}
                className="min-h-11 flex-1 resize-none border-0 bg-transparent p-1.5 shadow-none focus-visible:ring-0"
                aria-label="Message"
                aria-invalid={Boolean(composerError)}
                aria-describedby={composerError ? "composer-error" : undefined}
              />
              <Button
                type="button"
                size="icon"
                onClick={() => void sendToExisting()}
                disabled={sending}
                aria-label="Send message"
                className="min-h-11 min-w-11 shrink-0 rounded-lg"
              >
                <Send className="size-4" />
              </Button>
            </div>
            {composerError && <InlineError message={composerError} id="composer-error" />}
            {attachmentError && <InlineError message={attachmentError} id="attachment-error" />}
            {attachment && (
              <button
                type="button"
                className="mt-1 inline-flex min-h-11 min-w-11 items-center text-xs text-muted-foreground underline underline-offset-2"
                onClick={() => setAttachment(null)}
              >
                Remove selected attachment
              </button>
            )}
            {composer.isDirty && (
              <p className="mt-1 text-xs text-muted-foreground">Draft preserved locally on this device.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
