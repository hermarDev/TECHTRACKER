"use client";

import * as React from "react";
import { usePathname } from "next/navigation";
import type { Role } from "@/lib/types";

export const FORCE_PASSWORD_CHANGE_PATH = "/profile?forcePasswordChange=1";
export const INACTIVE_SESSION_PATH = "/login?session=inactive";

export const WORKSPACE_PATH_RE =
  /^\/(admin|student|superadmin|dashboard|attendance|tasks|inspections|messages|notifications|records)(\/|$)/;

export interface WorkspaceUser {
  id: string;
  fullName: string;
  email: string;
  role: Role;
  status?: string;
  mustChangePassword?: boolean;
  studentIdNo?: string | null;
  section?: string | null;
  program?: string | null;
  batchId?: string | null;
  requiredHours?: number;
  preOjtCompleted?: boolean;
  batch?: { id: string; name: string; section: string } | null;
}

export type SessionLoadResult =
  | { ok: true; user: WorkspaceUser }
  | { ok: false; status: number; error: string };

export interface SessionAdapter {
  fetchMe(signal?: AbortSignal): Promise<SessionLoadResult>;
}

export const httpSessionAdapter: SessionAdapter = {
  async fetchMe(signal?: AbortSignal): Promise<SessionLoadResult> {
    const response = await fetch("/api/auth/me", {
      cache: "no-store",
      signal,
    });
    const body = (await response.json().catch(() => ({}))) as {
      user?: WorkspaceUser;
      error?: string;
    };
    if (!response.ok || !body.user) {
      return {
        ok: false,
        status: response.status,
        error: body.error ?? "Your session expired. Please sign in again.",
      };
    }
    return { ok: true, user: body.user };
  },
};

export type SessionGate =
  | { kind: "public" }
  | { kind: "loading" }
  | { kind: "unauthenticated"; error: string }
  | { kind: "redirect"; to: string }
  | { kind: "inactive"; user: WorkspaceUser }
  | { kind: "ready"; user: WorkspaceUser };

export function evaluateSessionGate(
  pathname: string,
  result: SessionLoadResult | null,
): SessionGate {
  if (!WORKSPACE_PATH_RE.test(pathname)) return { kind: "public" };
  if (result === null) return { kind: "loading" };
  if (!result.ok) {
    if (result.status === 401) {
      return { kind: "redirect", to: INACTIVE_SESSION_PATH };
    }
    return { kind: "unauthenticated", error: result.error };
  }
  if (result.user.status && result.user.status !== "ACTIVE") {
    return { kind: "inactive", user: result.user };
  }
  if (result.user.mustChangePassword === true) {
    return { kind: "redirect", to: FORCE_PASSWORD_CHANGE_PATH };
  }
  return { kind: "ready", user: result.user };
}

export interface WorkspaceSessionValue {
  gate: SessionGate;
  user: WorkspaceUser | null;
  loading: boolean;
  error: string | null;
  unreadCount: number;
  setUnreadCount: React.Dispatch<React.SetStateAction<number>>;
  refreshSession: () => Promise<WorkspaceUser | null>;
  clearSession: () => void;
}

const WorkspaceSessionContext = React.createContext<WorkspaceSessionValue | null>(null);

export function WorkspaceSessionProvider({
  children,
  adapter = httpSessionAdapter,
}: {
  children: React.ReactNode;
  adapter?: SessionAdapter;
}) {
  const pathname = usePathname();
  const isWorkspace = WORKSPACE_PATH_RE.test(pathname);
  const [result, setResult] = React.useState<SessionLoadResult | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const inFlightRef = React.useRef<{
    controller: AbortController;
    task: Promise<WorkspaceUser | null>;
  } | null>(null);

  const loadSession = React.useCallback(
    async (): Promise<WorkspaceUser | null> => {
      if (inFlightRef.current) return inFlightRef.current.task;
      const controller = new AbortController();
      const task = Promise.resolve().then(async () => {
        try {
          const next = await adapter.fetchMe(controller.signal);
          if (controller.signal.aborted) return null;
          setResult(next);
          return next.ok ? next.user : null;
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
            return null;
          }
          const fallback: SessionLoadResult = {
            ok: false,
            status: 0,
            error: "Session could not be verified.",
          };
          setResult(fallback);
          return null;
        } finally {
          if (inFlightRef.current?.controller === controller) {
            inFlightRef.current = null;
          }
        }
      });
      inFlightRef.current = { controller, task };
      return task;
    },
    [adapter],
  );

  React.useEffect(() => {
    if (!isWorkspace || result?.ok) return;
    void loadSession();
  }, [isWorkspace, result?.ok, loadSession]);

  const gate = React.useMemo(
    () => evaluateSessionGate(pathname, result),
    [pathname, result],
  );

  React.useEffect(() => {
    if (gate.kind === "redirect") {
      // Reset the cached session before the password change flow.
      window.location.replace(gate.to);
    } else if (gate.kind === "inactive") {
      // Reset the cached session so a subsequent sign-in loads the new user.
      window.location.replace(INACTIVE_SESSION_PATH);
    }
  }, [gate]);

  const clearSession = React.useCallback(() => {
    inFlightRef.current?.controller.abort();
    inFlightRef.current = null;
    setResult(null);
    setUnreadCount(0);
  }, []);

  const refreshSession = React.useCallback(async () => {
    setRefreshing(true);
    try {
      return await loadSession();
    } finally {
      setRefreshing(false);
    }
  }, [loadSession]);

  const loading = refreshing || (isWorkspace && result === null);

  const value = React.useMemo<WorkspaceSessionValue>(
    () => ({
      gate,
      user: result?.ok ? result.user : null,
      loading,
      error: result && !result.ok ? result.error : null,
      unreadCount: gate.kind === "ready" ? unreadCount : 0,
      setUnreadCount,
      refreshSession,
      clearSession,
    }),
    [gate, result, loading, unreadCount, refreshSession, clearSession],
  );

  const showChecking =
    gate.kind === "loading" || gate.kind === "redirect" || gate.kind === "inactive";

  return (
    <WorkspaceSessionContext.Provider value={value}>
      {showChecking ? (
        <main className="grid min-h-screen place-items-center p-4" role="status">
          Checking your session…
        </main>
      ) : (
        children
      )}
    </WorkspaceSessionContext.Provider>
  );
}

export function useOptionalWorkspaceSession(): WorkspaceSessionValue | null {
  return React.useContext(WorkspaceSessionContext);
}

export function useWorkspaceSession(): WorkspaceSessionValue {
  const ctx = React.useContext(WorkspaceSessionContext);
  if (!ctx) {
    throw new Error("useWorkspaceSession must be used inside WorkspaceSessionProvider");
  }
  return ctx;
}
