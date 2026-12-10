import { RefreshCw } from "lucide-react";
import { EmptyState } from "@/components/shell/EmptyState";
import { formatMandaueDateTime } from "@/lib/time";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { conversationLabel, initials } from "./messageFormatting";
import type { Conversation, useMessages } from "./useMessages";

function conversationPreview(conversation: Conversation): string {
  const last = conversation.messages[0];
  return last ? last.body : "No messages yet.";
}

type ConversationListProps = {
  messages: Pick<ReturnType<typeof useMessages>,
    | "conversationTotal"
    | "conversations"
    | "isConversationLoading"
    | "isRefreshing"
    | "mobileInboxCollapsed"
    | "refreshInbox"
    | "selectedId"
    | "setConversationPage"
    | "setMobileInboxCollapsed"
    | "setSelectedId"
    | "setThreadError"
    | "threadRef"
  >;
  me: NonNullable<ReturnType<typeof useMessages>["me"]>;
};

export function ConversationList({ messages, me }: ConversationListProps) {
  const {
    conversationTotal,
    conversations,
    isConversationLoading,
    isRefreshing,
    mobileInboxCollapsed,
    refreshInbox,
    selectedId,
    setConversationPage,
    setMobileInboxCollapsed,
    setSelectedId,
    setThreadError,
    threadRef,
  } = messages;

  return (
    <section aria-label="Conversations" className="flex min-h-0 w-full min-w-0 flex-col rounded-xl border border-border bg-card shadow-xs">
      {mobileInboxCollapsed && (
        <div className="flex min-h-14 items-center justify-between gap-3 px-4 lg:hidden">
          <h2 className="text-sm font-semibold">Conversations</h2>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            aria-controls="conversations-panel"
            aria-expanded={false}
            onClick={() => setMobileInboxCollapsed(false)}
          >
            Show
          </Button>
        </div>
      )}
      <div
        id="conversations-panel"
        className={mobileInboxCollapsed ? "hidden min-h-0 flex-1 flex-col lg:flex" : "flex min-h-0 flex-1 flex-col"}
      >
        <div className="border-b border-border px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Conversations</h2>
            <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={isRefreshing || isConversationLoading} onClick={() => void refreshInbox()}>
              <RefreshCw className={isRefreshing ? "size-4 animate-spin" : "size-4"} />
              {isRefreshing ? "Refreshing…" : "Refresh"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground tabular-ledger">
            {conversations.length} thread{conversations.length === 1 ? "" : "s"}
          </p>
        </div>
        {conversations.length === 0 ? (
          <EmptyState
            kind="empty"
            title="No conversations yet"
            description={me.role === "STUDENT"
              ? "Start a direct message with your Technical Staff contact or the Technical Head."
              : "Use “New Conversation” to start one."}
            className="px-4 py-6"
          />
        ) : (
          <ul className="max-h-48 flex-1 divide-y divide-border overflow-y-auto lg:max-h-none">
            {conversations.map((conversation) => (
              <li key={conversation.id}>
                <button
                  type="button"
                  aria-current={selectedId === conversation.id ? "true" : undefined}
                  onClick={() => {
                    setThreadError(null);
                    setSelectedId(conversation.id);
                    if (window.matchMedia("(max-width: 1023px)").matches) {
                      setMobileInboxCollapsed(true);
                      threadRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
                    }
                  }}
                  className={`w-full px-4 py-3 text-left transition-colors hover:bg-muted ${
                    selectedId === conversation.id ? "bg-muted" : ""
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Avatar className="size-8">
                        <AvatarFallback>
                          {initials(conversationLabel(conversation, me.id))}
                        </AvatarFallback>
                      </Avatar>
                      <p className="truncate text-sm font-medium">
                        {conversationLabel(conversation, me.id)}
                      </p>
                    </div>
                    <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
                      {conversation.type === "BATCH" ? "Batch" : "Direct"}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {conversationPreview(conversation)}
                  </p>
                  <p className="mt-0.5 text-xs tabular-ledger text-muted-foreground">
                    {formatMandaueDateTime(conversation.updatedAt)}
                  </p>
                </button>
              </li>
            ))}
          </ul>
        )}
        {conversations.length > 0 && conversations.length < conversationTotal && (
          <button
            type="button"
            disabled={isConversationLoading}
            onClick={() => setConversationPage((prev) => prev + 1)}
            className="min-h-11 w-full shrink-0 border-t border-border px-4 py-3 text-left text-xs text-muted-foreground hover:underline disabled:opacity-60"
          >
            Load older conversations
          </button>
        )}
      </div>
    </section>
  );
}
