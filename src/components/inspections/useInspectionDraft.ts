"use client";

import * as React from "react";
import { type InspectionDraft, getDraftStorageKey } from "./types";

export type DraftSaveStatus = "idle" | "saved" | "restored" | "screen-only";

function createEmptyDraft(): InspectionDraft {
  return {
    sessionId:
      typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
            byte.toString(16).padStart(2, "0")
          ).join(""),
    summaryNote: "",
    items: {},
  };
}

export function useInspectionDraft(userId: string | null, roomId: string) {
  const storageKey = userId ? getDraftStorageKey(userId, roomId) : null;
  const [draft, setDraft] = React.useState<InspectionDraft>(() => createEmptyDraft());
  const draftRef = React.useRef({ storageKey, draft });
  const [saveStatus, setSaveStatus] = React.useState<DraftSaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = React.useState<number | null>(null);
  const [isDirty, setIsDirty] = React.useState(false);

  // Reload draft whenever userId or roomId changes (strict account + room isolation)
  React.useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      const replaceDraft = (next: InspectionDraft) => {
        draftRef.current = { storageKey, draft: next };
        setDraft(next);
      };
      if (!storageKey) {
        replaceDraft(createEmptyDraft());
        setSaveStatus("idle");
        setLastSavedAt(null);
        setIsDirty(false);
        return;
      }
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<InspectionDraft>;
          const hasEntries =
            Boolean(parsed.summaryNote?.trim()) ||
            Object.keys(parsed.items ?? {}).length > 0;
          replaceDraft({
            sessionId: parsed.sessionId ?? createEmptyDraft().sessionId,
            summaryNote: parsed.summaryNote ?? "",
            items: parsed.items ?? {},
            updatedAt: parsed.updatedAt,
          });
          setLastSavedAt(parsed.updatedAt ?? null);
          setSaveStatus(hasEntries ? "restored" : "idle");
          setIsDirty(hasEntries);
          return;
        }
      } catch {
        // Ignore corrupt or blocked localStorage
      }
      replaceDraft(createEmptyDraft());
      setSaveStatus("idle");
      setLastSavedAt(null);
      setIsDirty(false);
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [storageKey]);

  const updateDraft = React.useCallback(
    (updater: (prev: InspectionDraft) => InspectionDraft) => {
      if (draftRef.current.storageKey !== storageKey) return;
      const now = Date.now();
      const next = { ...updater(draftRef.current.draft), updatedAt: now };
      draftRef.current = { storageKey, draft: next };
      setDraft(next);
      let saved = false;
      if (storageKey) {
        try {
          window.localStorage.setItem(storageKey, JSON.stringify(next));
          saved = true;
        } catch {
          // The draft remains available in memory.
        }
      }
      if (saved) setLastSavedAt(now);
      setSaveStatus(saved ? "saved" : "screen-only");
      setIsDirty(true);
    },
    [storageKey]
  );

  const clearDraft = React.useCallback(() => {
    if (storageKey) {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Ignore
      }
    }
    const next = createEmptyDraft();
    draftRef.current = { storageKey, draft: next };
    setDraft(next);
    setSaveStatus("idle");
    setLastSavedAt(null);
    setIsDirty(false);
  }, [storageKey]);

  React.useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  return {
    draft,
    updateDraft,
    clearDraft,
    saveStatus,
    lastSavedAt,
    isDirty,
  };
}
