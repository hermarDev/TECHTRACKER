import { describe, expect, it } from "vitest";
import {
  evaluateSessionGate,
  FORCE_PASSWORD_CHANGE_PATH,
  INACTIVE_SESSION_PATH,
  type SessionAdapter,
  type SessionLoadResult,
  type WorkspaceUser,
} from "@/lib/workspace-session";

const activeUser: WorkspaceUser = {
  id: "u-1",
  fullName: "Juan Dela Cruz",
  email: "juan@aclc.edu.ph",
  role: "STUDENT",
  status: "ACTIVE",
  mustChangePassword: false,
};

describe("WorkspaceSession gate evaluation", () => {
  it("skips session gating on public routes", () => {
    expect(evaluateSessionGate("/login", null)).toEqual({ kind: "public" });
    expect(evaluateSessionGate("/register", null)).toEqual({ kind: "public" });
  });

  it("returns loading until the session adapter resolves", () => {
    expect(evaluateSessionGate("/student", null)).toEqual({ kind: "loading" });
  });

  it("loads the session and redirects on a signed-out records reload", () => {
    expect(evaluateSessionGate("/records", null)).toEqual({ kind: "loading" });
    expect(evaluateSessionGate("/records", { ok: false, status: 401, error: "Session expired." }))
      .toEqual({ kind: "redirect", to: INACTIVE_SESSION_PATH });
    expect(evaluateSessionGate("/records", { ok: true, user: activeUser }))
      .toEqual({ kind: "ready", user: activeUser });
  });

  it("handles unauthenticated, forced password change, inactive, and ready states", () => {
    expect(
      evaluateSessionGate("/admin/logs", {
        ok: false,
        status: 500,
        error: "Session could not be verified.",
      }),
    ).toEqual({ kind: "unauthenticated", error: "Session could not be verified." });

    expect(
      evaluateSessionGate("/admin/attendance", {
        ok: false,
        status: 401,
        error: "Session expired.",
      }),
    ).toEqual({ kind: "redirect", to: INACTIVE_SESSION_PATH });

    expect(
      evaluateSessionGate("/student", {
        ok: true,
        user: { ...activeUser, mustChangePassword: true },
      }),
    ).toEqual({ kind: "redirect", to: FORCE_PASSWORD_CHANGE_PATH });

    const suspended: WorkspaceUser = { ...activeUser, status: "SUSPENDED" };
    expect(
      evaluateSessionGate("/attendance", { ok: true, user: suspended }),
    ).toEqual({ kind: "inactive", user: suspended });

    expect(
      evaluateSessionGate("/tasks", { ok: true, user: activeUser }),
    ).toEqual({ kind: "ready", user: activeUser });
  });

  it("supports an in-memory SessionAdapter at the seam", async () => {
    const memoryAdapter: SessionAdapter = {
      async fetchMe(): Promise<SessionLoadResult> {
        return { ok: true, user: activeUser };
      },
    };
    const result = await memoryAdapter.fetchMe();
    expect(evaluateSessionGate("/student", result)).toEqual({
      kind: "ready",
      user: activeUser,
    });
  });

  it("blocks inactive accounts even when a password change is required", () => {
    const user = { ...activeUser, status: "SUSPENDED", mustChangePassword: true };

    expect(evaluateSessionGate("/notifications", { ok: true, user })).toEqual({
      kind: "inactive",
      user,
    });
    expect(evaluateSessionGate(new URL(INACTIVE_SESSION_PATH, "https://techtracker.invalid").pathname, {
      ok: true,
      user,
    })).toEqual({ kind: "public" });
  });
});
