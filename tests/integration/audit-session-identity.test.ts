import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";

/**
 * Regression: /api/auth/me must serve the current database identity, not the
 * fullName/email captured in the session JWT at login.
 */
const BASE = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const RUN = Date.now().toString(36);
const PASSWORD = "AuditSession@2026";
const prisma = new PrismaClient();

async function api(pathname: string, init: RequestInit = {}, cookie?: string) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(`${BASE}${pathname}`, { ...init, headers, redirect: "manual" });
}

async function jsonOf(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function cookieOf(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  const match = raw.match(/techtracker_session=([^;]+)/);
  expect(match).not.toBeNull();
  return `techtracker_session=${match![1]}`;
}

async function createVerifiedStudent() {
  const email = `audit-session-${RUN}@test.aclc.edu.ph`;
  const register = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      fullName: "Audit Session Student",
      email,
      studentIdNo: `AUDIT-SESSION-${RUN}`,
      program: "BSIT",
      section: "BSIT-4A",
      password: PASSWORD,
      confirmPassword: PASSWORD,
    }),
  });
  expect(register.status).toBe(201);
  const queued = await prisma.emailOutbox.findFirst({
    where: { toEmail: email, category: "VERIFICATION" },
    orderBy: { createdAt: "desc" },
  });
  const token = queued?.body.match(/token=([a-f0-9]+)/)?.[1];
  expect(token).toBeTruthy();
  const verify = await api("/api/auth/verify", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
  expect(verify.status).toBe(200);
  return (await jsonOf(register)).user as { id: string; email: string; fullName: string };
}

describe("session identity", () => {
  it("serves current DB fullName and email from /api/auth/me after identity changes", async () => {
    const student = await createVerifiedStudent();
    const login = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: student.email, password: PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = cookieOf(login);

    const before = (await jsonOf(await api("/api/auth/me", {}, cookie))).user as Record<
      string,
      unknown
    >;
    expect(before).toMatchObject({ fullName: student.fullName, email: student.email });

    const updatedName = `Updated Session ${RUN}`;
    const update = await api(
      "/api/profile",
      { method: "PUT", body: JSON.stringify({ fullName: updatedName }) },
      cookie
    );
    expect(update.status).toBe(200);

    const updatedEmail = `audit-session-updated-${RUN}@test.aclc.edu.ph`;
    await prisma.user.update({
      where: { id: student.id },
      data: { email: updatedEmail },
    });

    const profile = (await jsonOf(await api("/api/profile", {}, cookie))).user as Record<
      string,
      unknown
    >;
    const me = (await jsonOf(await api("/api/auth/me", {}, cookie))).user as Record<
      string,
      unknown
    >;

    expect(profile).toMatchObject({ fullName: updatedName, email: updatedEmail });
    expect(me).toMatchObject({ fullName: updatedName, email: updatedEmail });
    expect(me.fullName).toBe(profile.fullName);
    expect(me.email).toBe(profile.email);
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});
