import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { Role } from "@/lib/types";
import { useDraftForm } from "@/hooks/useDraftForm";
import { stripImageExif } from "@/lib/image-exif";
import { isActiveAccountStatus, mergePageById, mergeThreadMessages } from "@/lib/ux/workflow";
import { useWorkspaceSession } from "@/lib/workspace-session";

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

export type Conversation = {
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

export function useMessages() {
  const router = useRouter();
  const { user: sessionUser, error: sessionError } = useWorkspaceSession();
  const me = React.useMemo<Me | null>(
    () =>
      sessionUser && isActiveAccountStatus(sessionUser.status)
        ? {
            id: sessionUser.id,
            fullName: sessionUser.fullName,
            email: sessionUser.email,
            role: sessionUser.role,
            status: sessionUser.status,
          }
        : null,
    [sessionUser],
  );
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
    if (sessionError) {
      setError(sessionError);
      setIsConversationLoading(false);
      return;
    }
    if (!sessionUser) return;
    if (!isActiveAccountStatus(sessionUser.status)) {
      router.replace("/login?session=inactive");
      return;
    }
    if (sessionUser.role === "STUDENT") setPickerMode("DIRECT");
    setError(null);
    setIsConversationLoading(true);
    try {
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
        if (!studentId || !["ADMIN", "SUPERADMIN"].includes(sessionUser.role)) {
          handledStudentDeepLinkRef.current = true;
        } else {
          const findDirectConversation = (items: Conversation[]) =>
            items.find((conversation) =>
              conversation.type === "DIRECT" && conversation.members.some((member) => member.user?.id === studentId),
            );
          linkedConversation = findDirectConversation(body.conversations);
          if (!linkedConversation) {
            const lookupResponse = await fetch(
              `/api/messages?studentId=${encodeURIComponent(studentId)}`,
            );
            if (!lookupResponse.ok) throw new Error("Conversations could not be loaded.");
            const lookupBody = (await lookupResponse.json()) as { conversation?: Conversation | null };
            linkedConversation = lookupBody.conversation ?? undefined;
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
  }, [conversationPage, router, sessionError, sessionUser]);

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
    `techtracker-message-draft-${me?.id ?? "anonymous"}-${selectedId ?? "none"}`,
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
        const safeAttachment = await stripImageExif(attachment, MAX_UPLOAD_BYTES);
        const formData = new FormData();
        formData.set("file", safeAttachment);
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
      const payload = (await res.json()) as {
        error?: string;
        message?: ConversationMessage;
        conversation?: Conversation;
      };
      if (!res.ok) {
        toast.error(payload.error ?? "Message could not be sent.");
        return;
      }
      toast.success("Message sent.");
      composer.clearDraft();
      setAttachment(null);
      const sentMessage = payload.message;
      if (sentMessage) {
        setThreadHistoryById((current) => {
          const existing = current[selected.id];
          return {
            ...current,
            [selected.id]: {
              messages: mergeThreadMessages(existing?.messages ?? [], [sentMessage]),
              hasMore: existing?.hasMore ?? false,
              nextCursor: existing?.nextCursor ?? null,
            },
          };
        });
        setConversations((current) => {
          const updated = current.map((conv) =>
            conv.id === selected.id
              ? {
                  ...conv,
                  updatedAt: sentMessage.createdAt,
                  messages: [sentMessage],
                }
              : conv,
          );
          const target = updated.find((conv) => conv.id === selected.id);
          return target ? [target, ...updated.filter((conv) => conv.id !== selected.id)] : updated;
        });
      } else {
        await load();
        await refreshThread(selected.id);
      }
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

  const selectedHistory = selected ? threadHistoryById[selected.id] : undefined;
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

  return {
    attachment,
    attachmentError,
    canAnnounceToBatches,
    composer,
    composerError,
    conversationTotal,
    conversations,
    effectivePickerMode,
    error,
    isConversationLoading,
    isLoadingOlderMessages,
    isRefreshing,
    isThreadLoading,
    loadOlderMessages,
    me,
    mobileInboxCollapsed,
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
    previewImage,
    refreshInbox,
    refreshThread,
    selected,
    selectedHistory,
    selectedId,
    sendNewConversation,
    sendToExisting,
    sending,
    setAttachment,
    setAttachmentError,
    setComposerError,
    setConversationPage,
    setMobileInboxCollapsed,
    setPickerBatchId,
    setPickerBody,
    setPickerContactSearch,
    setPickerFieldErrors,
    setPickerMode,
    setPickerOpen,
    setPickerRecipientIds,
    setPreviewImage,
    setSelectedId,
    setThreadError,
    threadError,
    threadMessages,
    threadRef,
    threadScrollRef,
  };
}
