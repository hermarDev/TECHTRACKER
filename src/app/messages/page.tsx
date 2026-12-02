/* Authenticated and local preview images bypass the Next image optimizer. */
/* eslint-disable @next/next/no-img-element */
"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CircleAlert,
  Layers,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  Send,
  UserRound,
} from "lucide-react";
import type { Role } from "@/lib/types";

import { AppShell } from "@/components/shell/AppShell";
import { EmptyState } from "@/components/shell/EmptyState";
import { useDraftForm } from "@/hooks/useDraftForm";
import { isActiveAccountStatus, mergePageById, mergeThreadMessages } from "@/lib/ux/workflow";
import { formatMandaueDateTime } from "@/lib/time";
import { Button, buttonVariants } from "@/components/ui/button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { InlineError } from "@/components/shell/InlineError";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // Charter: <= 5 MB uploads
const ACCEPTED_UPLOAD_MIMES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

type Me = { id: string; fullName: string; email: string; role: Role; status?: string };
type ConversationMessage = {
  id: string;
  body: string;
  senderId: string;
  sender?: { fullName: string };
  attachmentKey: string | null;
  attachmentName: string | null;
  attachmentSize: number | null;
  createdAt: string;
};
type Conversation = {
  id: string;
  title: string | null;
  type: "DIRECT" | "BATCH";
  updatedAt: string;
  batch: { id: string; name: string; section: string } | null;
  members: { user?: { id: string; fullName: string; email: string; role: string } }[];
  messages: ConversationMessage[];
};
type ThreadHistory = {
  messages: ConversationMessage[];
  hasMore: boolean;
  nextCursor: string | null;
};
type ThreadHistoryResponse = {
  conversationId: string;
  items: ConversationMessage[];
  hasMore: boolean;
  nextCursor: string | null;
};
type AdminBatch = { id: string; name: string; section: string };
type MessageContact = { id: string; fullName: string; email: string; role: Role };

function contactRoleLabel(role: Role): string {
  if (role === "SUPERADMIN") return "SuperAdmin";
  if (role === "ADMIN") return "Admin";
  return "Student";
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function isImageAttachment(name: string | null): boolean {
  return Boolean(name && /\.(jpe?g|png|webp)$/i.test(name));
}

function formatBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

function conversationLabel(conversation: Conversation, meId: string): string {
  if (conversation.title) return conversation.title;
  const others = conversation.members
    .filter((m) => m.user && m.user.id !== meId)
    .map((m) => m.user?.fullName || "Former member");
  return others.length > 0 ? others.join(", ") : "Conversation";
}

function conversationPreview(conversation: Conversation): string {
  const last = conversation.messages[0];
  return last ? last.body : "No messages yet.";
}

export default function MessagesPage() {
  const router = useRouter();
  const [me, setMe] = React.useState<Me | null>(null);
  const [unread, setUnread] = React.useState(0);
  const [conversations, setConversations] = React.useState<Conversation[]>([]);
  const [threadHistoryById, setThreadHistoryById] = React.useState<Record<string, ThreadHistory>>({});
  const [conversationTotal, setConversationTotal] = React.useState(0);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [conversationPage, setConversationPage] = React.useState(1);
  const [conversationRefreshKey, setConversationRefreshKey] = React.useState(0);
  const [mobileInboxCollapsed, setMobileInboxCollapsed] = React.useState(false);
  const threadRef = React.useRef<HTMLElement>(null);
  const threadScrollRef = React.useRef<HTMLOListElement>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [isConversationLoading, setIsConversationLoading] = React.useState(true);
  const [isRefreshing, setIsRefreshing] = React.useState(false);
  const [isRefreshingThread, setIsRefreshingThread] = React.useState(false);
  const [isLoadingOlderMessages, setIsLoadingOlderMessages] = React.useState(false);
  const [threadError, setThreadError] = React.useState<string | null>(null);
  const [sending, setSending] = React.useState(false);
  const [attachment, setAttachment] = React.useState<File | null>(null);
  const [composerError, setComposerError] = React.useState("");
  const [attachmentError, setAttachmentError] = React.useState("");
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [pickerMode, setPickerMode] = React.useState<"BATCH" | "DIRECT">("BATCH");
  const [pickerBody, setPickerBody] = React.useState("");
  const [pickerBatches, setPickerBatches] = React.useState<AdminBatch[]>([]);
  const [pickerContacts, setPickerContacts] = React.useState<MessageContact[]>([]);
  const [pickerContactSearch, setPickerContactSearch] = React.useState("");
  const [pickerBatchId, setPickerBatchId] = React.useState("");
  const [pickerRecipientIds, setPickerRecipientIds] = React.useState<string[]>([]);
  const [pickerError, setPickerError] = React.useState<string | null>(null);
  const [pickerFieldErrors, setPickerFieldErrors] = React.useState({
    body: "",
    batch: "",
    recipients: "",
  });
  const [pickerSending, setPickerSending] = React.useState(false);
  const [previewImage, setPreviewImage] = React.useState<{ src: string; name: string } | null>(null);
  const handledStudentDeepLinkRef = React.useRef(false);

  const role = me?.role;
  const canAnnounceToBatches = role === "ADMIN" || role === "SUPERADMIN";
  const effectivePickerMode = role === "STUDENT" ? "DIRECT" : pickerMode;

  const load = React.useCallback(async (targetPage = conversationPage) => {
    setError(null);
    setIsConversationLoading(true);
    try {
      const meRes = await fetch("/api/auth/me");
      if (!meRes.ok) {
        setError("Your session expired. Please sign in again.");
        router.replace("/login?session=inactive");
        return;
      }
      const meBody = (await meRes.json()) as { user: Me };
      if (!isActiveAccountStatus(meBody.user.status)) {
        router.replace("/login?session=inactive");
        return;
      }
      setMe(meBody.user);
      if (meBody.user.role === "STUDENT") setPickerMode("DIRECT");
      if (meBody.user.role === "SUPERADMIN") {
        setUnread(0);
        setConversations([]);
        setConversationTotal(0);
        setSelectedId(null);
        setThreadHistoryById({});
        return;
      }
      try {
        const notifRes = await fetch("/api/notifications?page=1&pageSize=50");
        if (notifRes.ok) {
          const notifBody = (await notifRes.json()) as { unread: number };
          setUnread(notifBody.unread);
        }
      } catch {
        // Notification badge is best-effort in the local prototype.
      }
      const params = new URLSearchParams({ page: String(targetPage), pageSize: "5" });
      const res = await fetch("/api/messages?" + params.toString());
      if (res.status === 401) {
        router.replace("/login?session=inactive");
        return;
      }
      if (!res.ok) {
        const body = (await res.json()) as { error?: string };
        setError(body.error ?? "Conversations could not be loaded.");
        return;
      }
      const body = (await res.json()) as {
        conversations: Conversation[];
        total?: number;
      };
      const conversationTotal = body.total ?? body.conversations.length;
      let linkedConversation: Conversation | undefined;
      if (!handledStudentDeepLinkRef.current) {
        const studentId = new URLSearchParams(window.location.search).get("studentId");
        if (!studentId || !["ADMIN", "SUPERADMIN"].includes(meBody.user.role)) {
          handledStudentDeepLinkRef.current = true;
        } else {
          const findDirectConversation = (items: Conversation[]) =>
            items.find((conversation) =>
              conversation.type === "DIRECT" && conversation.members.some((member) => member.user?.id === studentId),
            );
          linkedConversation = findDirectConversation(body.conversations);
          for (let page = 1; !linkedConversation && page <= Math.ceil(conversationTotal / 50); page += 1) {
            const pageParams = new URLSearchParams({ page: String(page), pageSize: "50" });
            const pageResponse = await fetch(`/api/messages?${pageParams}`);
            if (!pageResponse.ok) throw new Error("Conversations could not be loaded.");
            const pageBody = (await pageResponse.json()) as { conversations: Conversation[] };
            linkedConversation = findDirectConversation(pageBody.conversations);
          }
          handledStudentDeepLinkRef.current = true;
          if (linkedConversation) {
            setSelectedId(linkedConversation.id);
          } else {
            setPickerMode("DIRECT");
            setPickerRecipientIds([studentId]);
            setPickerOpen(true);
          }
        }
      }
      setConversationTotal(conversationTotal);
      setConversations((current) => {
        const merged = mergePageById(current, body.conversations, targetPage);
        return linkedConversation && !merged.some((item) => item.id === linkedConversation?.id)
          ? [...merged, linkedConversation]
          : merged;
      });
      setThreadError(null);
      setSelectedId((current) => linkedConversation?.id ?? current ?? body.conversations[0]?.id ?? null);
    } catch {
      setError("TechTracker could not reach the server. Check your connection and retry.");
    } finally {
      setIsConversationLoading(false);
    }
  }, [conversationPage, router]);

  React.useEffect(() => {
    const loadData = async () => {
      void load();
    };
    loadData();
  }, [conversationRefreshKey, load]);

  const readThreadPage = React.useCallback(
    async (conversationId: string, before?: string, signal?: AbortSignal) => {
      const params = new URLSearchParams({ conversationId, pageSize: "25" });
      if (before) params.set("before", before);
      const response = await fetch("/api/messages?" + params.toString(), { signal });
      if (response.status === 401) {
        router.replace("/login?session=inactive");
        throw new Error("Your session expired. Please sign in again.");
      }
      const body = (await response.json().catch(() => ({}))) as Partial<ThreadHistoryResponse> & { error?: string };
      if (!response.ok || body.conversationId !== conversationId || !Array.isArray(body.items)) {
        throw new Error(body.error ?? "Message history could not be loaded.");
      }
      return body as ThreadHistoryResponse;
    },
    [router],
  );

  React.useEffect(() => {
    if (!selectedId || !me) return;
    const controller = new AbortController();
    let active = true;
    void readThreadPage(selectedId, undefined, controller.signal)
      .then((body) => {
        if (!active) return;
        setThreadHistoryById((current) => ({
          ...current,
          [selectedId]: {
            messages: body.items.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
            hasMore: body.hasMore === true,
            nextCursor: body.nextCursor ?? null,
          },
        }));
        window.requestAnimationFrame(() => {
          const list = threadScrollRef.current;
          if (list) list.scrollTop = list.scrollHeight;
        });
      })
      .catch((cause: unknown) => {
        if (active && !(cause instanceof Error && cause.name === "AbortError")) {
          setThreadError(cause instanceof Error ? cause.message : "Message history could not be loaded.");
        }
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [me, readThreadPage, selectedId]);

  const refreshThread = React.useCallback(
    async (conversationId: string) => {
      setIsRefreshingThread(true);
      setThreadError(null);
      try {
        const body = await readThreadPage(conversationId);
        setThreadHistoryById((current) => {
          const existing = current[conversationId];
          return {
            ...current,
            [conversationId]: {
              messages: mergeThreadMessages(existing?.messages ?? [], body.items),
              hasMore: body.hasMore || existing?.hasMore === true,
              nextCursor: existing?.nextCursor ?? body.nextCursor ?? null,
            },
          };
        });
      } catch (cause) {
        setThreadError(cause instanceof Error ? cause.message : "Message history could not be loaded.");
      } finally {
        setIsRefreshingThread(false);
      }
    },
    [readThreadPage],
  );

  const refreshInbox = async () => {
    setIsRefreshing(true);
    try {
      await load();
      if (selectedId) await refreshThread(selectedId);
    } finally {
      setIsRefreshing(false);
    }
  };

  const selected = conversations.find((c) => c.id === selectedId) ?? null;
  const composer = useDraftForm<{ body: string }>(
    `techtracker-message-draft-${selectedId ?? "none"}`,
    { body: "" },
  );

  // ---- Load role-scoped messaging contacts and staff batch options ----
  React.useEffect(() => {
    if (!pickerOpen || !role || (effectivePickerMode === "BATCH" && !canAnnounceToBatches)) return;
    let active = true;
    void (async () => {
      try {
        if (effectivePickerMode === "BATCH") {
          const res = await fetch("/api/admin/batches?page=1&pageSize=50");
          if (!res.ok) throw new Error("Batch directory could not be loaded.");
          const body = (await res.json()) as { data: AdminBatch[] };
          if (active) setPickerBatches(body.data);
        } else {
          const res = await fetch("/api/messages/contacts");
          if (!res.ok) throw new Error("Contact directory could not be loaded.");
          const body = (await res.json()) as { contacts: MessageContact[] };
          if (active) setPickerContacts(body.contacts);
        }
      } catch (cause) {
        if (active) setPickerError(cause instanceof Error ? cause.message : "Recipient directory could not be loaded.");
      }
    })();
    return () => { active = false; };
  }, [canAnnounceToBatches, effectivePickerMode, pickerOpen, role]);

  const sendToExisting = async () => {
    if (!selected) return;
    const bodyText = composer.values.body.trim();
    if (!bodyText) {
      setComposerError("Write a message before sending.");
      return;
    }
    setComposerError("");
    setAttachmentError("");
    setSending(true);
    try {
      let uploaded: { key: string; name: string; mime: string; size: number } | null = null;
      if (attachment) {
        if (attachment.size > MAX_UPLOAD_BYTES) {
          setAttachmentError("Attachments must be 5 MB or smaller.");
          return;
        }
        if (!ACCEPTED_UPLOAD_MIMES.includes(attachment.type)) {
          setAttachmentError("Attachments must be a JPEG, PNG, WEBP image or PDF.");
          return;
        }
        setAttachmentError("");
        const formData = new FormData();
        formData.set("file", attachment);
        formData.set("category", "messages");
        const uploadRes = await fetch("/api/uploads", { method: "POST", body: formData });
        const uploadBody = (await uploadRes.json()) as {
          file?: { key: string; name: string; mime: string; size: number };
          error?: string;
        };
        if (!uploadRes.ok || !uploadBody.file) {
          toast.error(uploadBody.error ?? "Attachment upload failed.");
          return;
        }
        uploaded = uploadBody.file;
      }
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: selected.id,
          body: bodyText,
          attachmentKey: uploaded?.key ?? null,
          attachmentName: uploaded?.name ?? null,
          attachmentMime: uploaded?.mime ?? null,
          attachmentSize: uploaded?.size ?? null,
        }),
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        toast.error(payload.error ?? "Message could not be sent.");
        return;
      }
      toast.success("Message sent.");
      composer.clearDraft();
      setAttachment(null);
      await load();
      await refreshThread(selected.id);
    } catch {
      toast.error("Message could not be sent. Check your connection and retry.");
    } finally {
      setSending(false);
    }
  };

  // ---- New Conversation picker (forward-compatible with POST /api/messages) ----
  const sendNewConversation = async () => {
    const bodyText = pickerBody.trim();
    const mode = me?.role === "STUDENT" ? "DIRECT" : pickerMode;
    const errors = {
      body: bodyText ? "" : "Write the first message before sending.",
      batch: mode === "BATCH" && !pickerBatchId ? "Select a batch to message." : "",
      recipients:
        mode === "DIRECT" && pickerRecipientIds.length === 0
          ? "Select at least one recipient."
          : "",
    };
    setPickerFieldErrors(errors);
    if (errors.body || errors.batch || errors.recipients) return;
    setPickerError(null);
    setPickerSending(true);
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: mode,
          ...(mode === "BATCH" ? { batchId: pickerBatchId } : { recipientIds: pickerRecipientIds }),
          body: bodyText,
        }),
      });
      const payload = (await res.json()) as { error?: string; conversation?: { id: string } };
      if (!res.ok) {
        setPickerError(
          payload.error ??
            "The message server could not create the thread. New conversation threads must be registered server-side.",
        );
        toast.error(payload.error ?? "New conversation could not be started.");
        return;
      }
      toast.success("New conversation started.");
      setPickerOpen(false);
      setPickerBody("");
      setPickerBatchId("");
      setPickerRecipientIds([]);
      setPickerContactSearch("");
      if (payload.conversation?.id) {
        setThreadError(null);
        setSelectedId(payload.conversation.id);
      }
      setConversations([]);
      setConversationPage(1);
      setConversationRefreshKey((current) => current + 1);
    } catch {
      setPickerError("The message server could not be reached. Try again.");
    } finally {
      setPickerSending(false);
    }
  };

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

  const selectedHistory = selected ? threadHistoryById[selected.id] : undefined;
  const contactSearch = pickerContactSearch.trim().toLowerCase();
  const filteredPickerContacts = pickerContacts.filter((contact) =>
    [contact.fullName, contact.email, contact.role, contactRoleLabel(contact.role)]
      .some((value) => value.toLowerCase().includes(contactSearch)),
  );
  const isThreadLoading = isRefreshingThread || Boolean(selected && !selectedHistory && !threadError);
  const threadMessages = selected
    ? selectedHistory?.messages ?? [...selected.messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    : [];

  const loadOlderMessages = async () => {
    if (!selected || !selectedHistory?.nextCursor || isLoadingOlderMessages) return;
    const conversationId = selected.id;
    const list = threadScrollRef.current;
    const previousTop = list?.scrollTop ?? 0;
    const previousHeight = list?.scrollHeight ?? 0;
    setIsLoadingOlderMessages(true);
    setThreadError(null);
    try {
      const body = await readThreadPage(conversationId, selectedHistory.nextCursor);
      setThreadHistoryById((current) => {
        const existing = current[conversationId];
        return {
          ...current,
          [conversationId]: {
            messages: mergeThreadMessages(body.items, existing?.messages ?? []),
            hasMore: body.hasMore,
            nextCursor: body.nextCursor ?? null,
          },
        };
      });
      window.requestAnimationFrame(() => {
        const currentList = threadScrollRef.current;
        if (currentList) {
          currentList.scrollTop = previousTop + currentList.scrollHeight - previousHeight;
        }
      });
    } catch (cause) {
      setThreadError(cause instanceof Error ? cause.message : "Older messages could not be loaded.");
    } finally {
      setIsLoadingOlderMessages(false);
    }
  };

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
                  ? "Start a direct message with your coordinator or a SuperAdmin."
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

        {/* Thread */}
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
      </div>

      {/* New Conversation picker */}
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-lg max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{effectivePickerMode === "DIRECT" ? "New Direct Message" : "New Conversation"}</DialogTitle>
            <DialogDescription>
              {me.role === "STUDENT"
                ? "Message your batchmates, Admin, or any SuperAdmin directly."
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

      <Dialog open={Boolean(previewImage)} onOpenChange={(open) => { if (!open) setPreviewImage(null); }}>
        <DialogContent className="sm:max-w-3xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="truncate">{previewImage?.name ?? "Image preview"}</DialogTitle>
          </DialogHeader>
          {previewImage && (
            <img
              src={previewImage.src}
              alt={previewImage.name}
              className="max-h-[70dvh] w-full rounded-lg border border-border object-contain bg-muted/30"
            />
          )}
          <div className="flex justify-end">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setPreviewImage(null)}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
