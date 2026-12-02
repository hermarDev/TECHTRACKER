import type { Conversation } from "./useMessages";

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function conversationLabel(conversation: Conversation, meId: string): string {
  if (conversation.title) return conversation.title;
  const others = conversation.members
    .filter((m) => m.user && m.user.id !== meId)
    .map((m) => m.user?.fullName || "Former member");
  return others.length > 0 ? others.join(", ") : "Conversation";
}
