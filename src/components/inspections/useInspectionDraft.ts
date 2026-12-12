"use client";

import * as React from "react";
import {
  deleteDraftPhoto,
  deleteDraftPhotos,
  readDraftPhotos,
  writeDraftPhoto,
} from "@/lib/inspection-draft-photos";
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
  const [photos, setPhotos] = React.useState<Record<string, File>>({});
  const [unsavedPhotoIds, setUnsavedPhotoIds] = React.useState<Set<string>>(() => new Set());
  const [restoredScope, setRestoredScope] = React.useState<{ key: string | null } | null>(null);
  const scopeRef = React.useRef<{ key: string | null } | null>(null);
  const [photoStorageError, setPhotoStorageError] = React.useState<string | null>(null);
  const [saveStatus, setSaveStatus] = React.useState<DraftSaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = React.useState<number | null>(null);
  const [isDirty, setIsDirty] = React.useState(false);

  React.useLayoutEffect(() => {
    const scope = { key: storageKey };
    scopeRef.current = scope;
    return () => { scopeRef.current = null; };
  }, [storageKey]);

  // Reload draft whenever userId or roomId changes (strict account + room isolation)
  React.useEffect(() => {
    const scope = scopeRef.current;
    let active = true;
    const restore = async () => {
      let next = createEmptyDraft();
      let restoredPhotos: Record<string, File> = {};
      let storageError: string | null = null;
      if (storageKey) {
        try {
          const raw = window.localStorage.getItem(storageKey);
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<InspectionDraft>;
            next = {
              sessionId: parsed.sessionId ?? next.sessionId,
              summaryNote: parsed.summaryNote ?? "",
              items: parsed.items ?? {},
              updatedAt: parsed.updatedAt,
            };
          }
        } catch {
          storageError = "Draft details could not be read from this browser. Check browser storage and reload.";
        }
        try {
          restoredPhotos = await readDraftPhotos(storageKey);
        } catch {
          storageError = "Draft photos could not be read from this browser. Check browser storage and reload.";
        }
      }
      if (!active || !scope || scopeRef.current !== scope) return;
      const hasEntries = Boolean(next.summaryNote.trim()) ||
        Object.keys(next.items).length > 0 || Object.keys(restoredPhotos).length > 0;
      draftRef.current = { storageKey, draft: next };
      setDraft(next);
      setPhotos(restoredPhotos);
      setPhotoStorageError(storageError);
      setLastSavedAt(next.updatedAt ?? null);
      setSaveStatus(hasEntries ? "restored" : "idle");
      setIsDirty(hasEntries);
      setRestoredScope(scope);
    };
    const timer = window.setTimeout(() => void restore(), 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [storageKey]);

  const updateDraft = React.useCallback(
    (updater: (prev: InspectionDraft) => InspectionDraft) => {
      if (scopeRef.current?.key !== storageKey || draftRef.current.storageKey !== storageKey) return;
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

  const savePhoto = async (unitId: string, file: File) => {
    const scope = scopeRef.current;
    if (!storageKey || scope?.key !== storageKey) return false;
    setPhotos((current) => ({ ...current, [unitId]: file }));
    setIsDirty(true);
    try {
      await writeDraftPhoto(storageKey, unitId, file);
      if (scopeRef.current !== scope) return false;
      setUnsavedPhotoIds((current) => {
        const next = new Set(current);
        next.delete(unitId);
        return next;
      });
      return true;
    } catch {
      if (scopeRef.current === scope) setUnsavedPhotoIds((current) => new Set(current).add(unitId));
      return false;
    }
  };

  const removePhoto = async (unitId: string) => {
    const scope = scopeRef.current;
    if (!storageKey || scope?.key !== storageKey) return false;
    try {
      await deleteDraftPhoto(storageKey, unitId);
      if (scopeRef.current !== scope) return false;
      setUnsavedPhotoIds((current) => {
        const next = new Set(current);
        next.delete(unitId);
        return next;
      });
      setPhotos((current) => {
        const next = { ...current };
        delete next[unitId];
        return next;
      });
      return true;
    } catch {
      return false;
    }
  };

  const clearDraft = async () => {
    const scope = scopeRef.current;
    if (!scope || scope.key !== storageKey) return false;
    if (storageKey) {
      try {
        await deleteDraftPhotos(storageKey);
        window.localStorage.removeItem(storageKey);
      } catch {
        if (scopeRef.current === scope) {
          setPhotoStorageError("Could not clear the saved draft. Check browser storage and retry clearing it.");
        }
        return false;
      }
    }
    if (scopeRef.current !== scope) return false;
    const next = createEmptyDraft();
    draftRef.current = { storageKey, draft: next };
    setDraft(next);
    setPhotos({});
    setUnsavedPhotoIds(new Set());
    setPhotoStorageError(null);
    setSaveStatus("idle");
    setLastSavedAt(null);
    setIsDirty(false);
    return true;
  };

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
    photos,
    ready: restoredScope?.key === storageKey,
    savePhoto,
    removePhoto,
    unsavedPhotoIds,
    photoStorageError,
    updateDraft,
    clearDraft,
    saveStatus,
    lastSavedAt,
    isDirty,
  };
}
