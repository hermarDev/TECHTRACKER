"use client";

import Link from "next/link";
import { CircleAlert, MessageSquarePlus } from "lucide-react";
import { AppShell } from "@/components/shell/AppShell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useMessages } from "./_components/useMessages";
import { ConversationList } from "./_components/ConversationList";
import { MessageThread } from "./_components/MessageThread";
import { NewConversationDialog } from "./_components/NewConversationDialog";
import { AttachmentPreviewDialog } from "./_components/AttachmentPreviewDialog";

export default function MessagesPage() {
  const messages = useMessages();
  const {
    error,
    me,
    setPickerOpen,
    unread,
  } = messages;

  if (!me) {
    if (error) {
      return (
        <main className="flex min-h-screen items-center justify-center p-8">
          <div className="grid max-w-md gap-4">
            <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
              <CircleAlert />
              <AlertTitle>Session unavailable</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
            <div>
              <Link href="/login" className={`${buttonVariants({ size: "sm" })} min-h-11`}>
                Sign in
              </Link>
            </div>
          </div>
        </main>
      );
    }
    return (
      <main className="flex min-h-screen items-center justify-center p-8">
        <p className="text-sm text-muted-foreground">Loading messages…</p>
      </main>
    );
  }

  if (error) {
    return (
      <AppShell user={me} unreadNotifications={unread} title="Messages">
        <Alert variant="destructive" className="border-destructive/40 bg-destructive/10">
          <CircleAlert />
          <AlertTitle>Messages unavailable</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  if (me.role === "SUPERADMIN") {
    return (
      <AppShell user={me} unreadNotifications={unread} title="Messages">
        <Alert role="status">
          <CircleAlert />
          <AlertTitle>Messaging unavailable</AlertTitle>
          <AlertDescription>SuperAdmin accounts do not have access to conversations.</AlertDescription>
        </Alert>
      </AppShell>
    );
  }

  return (
    <AppShell
      user={me}
      unreadNotifications={unread}
      title="Messages"
      subtitle={me.role === "STUDENT"
        ? "Message your batchmates, Admin, or any SuperAdmin directly."
        : "Direct messages with students and staff, plus batch announcements."}
      actions={(
        <Button type="button" size="sm" className="min-h-11" aria-label="New Conversation" onClick={() => setPickerOpen(true)}>
          <MessageSquarePlus className="size-4" />
          <span className="hidden sm:inline">New Conversation</span>
        </Button>
      )}
    >
      <div className="grid gap-4 lg:h-[calc(100dvh-13rem)] lg:grid-cols-[minmax(280px,2fr)_minmax(0,3fr)]">
        {/* Conversation list */}
        <ConversationList messages={messages} me={me} />

        {/* Thread */}
        <MessageThread messages={messages} me={me} />
      </div>

      {/* New Conversation picker */}
      <NewConversationDialog messages={messages} me={me} />

      <AttachmentPreviewDialog messages={messages} />
    </AppShell>
  );
}
