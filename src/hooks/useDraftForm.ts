"use client";

import * as React from "react";

export function useDraftForm<T extends Record<string, unknown>>(
  storageKey: string | null,
  initialValue: T
) {
  const [values, setValues] = React.useState<T>(initialValue);
  const [isDirty, setIsDirty] = React.useState(false);
  const [restoredDraft, setRestoredDraft] = React.useState(false);
  const initialValueRef = React.useRef(initialValue);

  React.useEffect(() => {
    initialValueRef.current = initialValue;
  }, [initialValue]);

  React.useEffect(() => {
    let active = true;
    setValues(initialValueRef.current);
    setIsDirty(false);
    setRestoredDraft(false);
    const timer = window.setTimeout(() => {
      if (!active || !storageKey) return;
      try {
        const raw = window.localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<T>;
          setValues({ ...initialValueRef.current, ...parsed });
          setRestoredDraft(true);
          setIsDirty(true);
        }
      } catch {
        // Ignore corrupt or blocked localStorage
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [storageKey]);

  const updateValues = React.useCallback(
    (updater: Partial<T> | ((prev: T) => T)) => {
      setValues((prev) => {
        const next =
          typeof updater === "function" ? updater(prev) : { ...prev, ...updater };
        if (storageKey) {
          try {
            window.localStorage.setItem(storageKey, JSON.stringify(next));
          } catch {
            // Ignore quota errors
          }
        }
        return next;
      });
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
    setIsDirty(false);
    setRestoredDraft(false);
    setValues(initialValueRef.current);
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
    values,
    setValues: updateValues,
    isDirty,
    restoredDraft,
    clearDraft,
    resetAll: () => {
      clearDraft();
      setValues(initialValue);
    },
  };
}
