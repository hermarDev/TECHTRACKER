import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { afterAll, describe, expect, it } from "vitest";

const db = new PrismaClient();
const baseUrl = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = "Issue55Test@2026";
const passwordHash = hashSync(password, 4);
const run = randomUUID().slice(0, 8);
const clientAddress = `2001:db8:55::${run.slice(0, 4)}:${run.slice(4)}`;

const createdUserIds: string[] = [];
const createdBatchIds: string[] = [];

function api(path: string, cookie?: string, method = "GET", body?: object | FormData, ip = clientAddress) {
  const headers = new Headers({ "x-forwarded-for": ip });
  if (cookie) headers.set("cookie", cookie);
  if (body && !(body instanceof FormData)) headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined,
    redirect: "manual",
  });
}

async function login(email: string) {
  const res = await api("/api/auth/login", undefined, "POST", { email, password });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie");
  expect(cookie).toBeTruthy();
  return cookie!;
}

async function createUser(label: string, role: "STUDENT" | "ADMIN" | "SUPERADMIN", batchId?: string) {
  const user = await db.user.create({
    data: {
      email: `i55-${label}-${run}@test.aclc.edu.ph`,
      fullName: `Issue 55 ${label}`,
      studentIdNo: role === "STUDENT" ? `I55-${label}-${run}` : null,
      passwordHash,
      role,
      status: "ACTIVE",
      batchId: batchId ?? null,
    },
  });
  createdUserIds.push(user.id);
  return user;
}

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
  await db.message.deleteMany({ where: { senderId: { in: createdUserIds } } });
  await db.conversation.deleteMany({ where: { batchId: { in: createdBatchIds } } });
  await db.attendanceLog.deleteMany({ where: { studentId: { in: createdUserIds } } });
  await db.batch.deleteMany({ where: { id: { in: createdBatchIds } } });
  await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
  await db.$disconnect();
});

describe("Issue #55 regressions", () => {
  it("GET /api/auth/verify redirects without activating; POST /api/auth/verify activates", async () => {
    const email = `i55-reg-${run}@student.aclc.edu.ph`;
    const reg = await api("/api/auth/register", undefined, "POST", {
      email,
      fullName: `Reg ${run}`,
      studentIdNo: `REG-${run}`,
      program: "BSIT",
      section: "BSIT-4A",
      password,
      confirmPassword: password,
    });
    expect(reg.status).toBe(201);
    const created = await db.user.findUniqueOrThrow({ where: { email } });
    createdUserIds.push(created.id);

    const outbox = await db.emailOutbox.findFirstOrThrow({
      where: { toEmail: email, category: "VERIFICATION" },
      orderBy: { createdAt: "desc" },
    });
    expect(outbox.body).toContain("/verify?token=");
    const token = outbox.body.match(/\/verify\?token=([a-f0-9]+)/i)?.[1];
    expect(token).toBeTruthy();

    const getRes = await api(`/api/auth/verify?token=${token}`);
    expect(getRes.status).toBe(307);
    expect(getRes.headers.get("location")).toContain(`/verify?token=${token}`);
    const stillPending = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(stillPending.status).toBe("PENDING_VERIFICATION");

    const postRes = await api("/api/auth/verify", undefined, "POST", { token });
    expect(postRes.status).toBe(200);
    const active = await db.user.findUniqueOrThrow({ where: { id: created.id } });
    expect(active.status).toBe("ACTIVE");
  });

  it("unassigned Students see Technical Staff contacts; messages trim/cap, deduplicate BATCH, and verify Evidence", async () => {
    const staff = await createUser("staff", "ADMIN");
    const head = await createUser("head", "SUPERADMIN");
    const unassigned = await createUser("unassigned", "STUDENT");
    const batch = await db.batch.create({
      data: {
        name: `I55 Batch ${run}`,
        section: "BSIT-4Z",
        academicYear: "2026-2027",
        technicalStaffId: staff.id,
      },
    });
    createdBatchIds.push(batch.id);
    const assigned = await createUser("assigned", "STUDENT", batch.id);

    const unassignedCookie = await login(unassigned.email);
    const contactsRes = await api("/api/messages/contacts", unassignedCookie);
    expect(contactsRes.status).toBe(200);
    const contactsBody = (await contactsRes.json()) as { contacts: Array<{ id: string; role: string }> };
    expect(contactsBody.contacts.some((c) => c.id === staff.id && c.role === "ADMIN")).toBe(true);

    // Whitespace-only & over-length message bodies rejected; trimmed body persisted
    const emptyRes = await api("/api/messages", unassignedCookie, "POST", {
      type: "DIRECT",
      recipientIds: [staff.id],
      body: "   \n\t  ",
    });
    expect(emptyRes.status).toBe(400);

    const tooLongRes = await api("/api/messages", unassignedCookie, "POST", {
      type: "DIRECT",
      recipientIds: [staff.id],
      body: "x".repeat(4001),
    });
    expect(tooLongRes.status).toBe(400);

    // Missing Evidence key or mismatched size rejected
    const missingFileRes = await api("/api/messages", unassignedCookie, "POST", {
      type: "DIRECT",
      recipientIds: [staff.id],
      body: "  hello staff  ",
      attachmentKey: `uploads/${unassigned.id}/does-not-exist.png`,
      attachmentSize: 123,
    });
    expect(missingFileRes.status).toBe(400);

    // Valid uploaded file succeeds
    const form = new FormData();
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    form.append("file", new Blob([pngBytes], { type: "image/png" }), "proof.png");
    const uploadRes = await api("/api/uploads", unassignedCookie, "POST", form);
    expect(uploadRes.status).toBe(200);
    const { file: uploaded } = (await uploadRes.json()) as { file: { key: string; size: number } };

    const badSizeRes = await api("/api/messages", unassignedCookie, "POST", {
      type: "DIRECT",
      recipientIds: [staff.id],
      body: "hello",
      attachmentKey: uploaded.key,
      attachmentSize: uploaded.size + 50,
    });
    expect(badSizeRes.status).toBe(400);

    const okMsgRes = await api("/api/messages", unassignedCookie, "POST", {
      type: "DIRECT",
      recipientIds: [staff.id],
      body: "  hello staff  ",
      attachmentKey: uploaded.key,
      attachmentName: "proof.png",
      attachmentMime: "image/png",
      attachmentSize: uploaded.size,
    });
    expect(okMsgRes.status).toBe(201);
    const okMsg = (await okMsgRes.json()) as { message: { body: string } };
    expect(okMsg.message.body).toBe("hello staff");

    // BATCH conversation created by Technical Head includes assigned Technical Staff & deduplicates
    const headCookie = await login(head.email);
    const b1 = await api("/api/messages", headCookie, "POST", {
      type: "BATCH",
      batchId: batch.id,
      body: "First batch notice",
    });
    expect(b1.status).toBe(201);
    const b1Body = (await b1.json()) as { conversation: { id: string; members: Array<{ userId: string }> } };
    const memberIds = b1Body.conversation.members.map((m) => m.userId);
    expect(memberIds).toContain(staff.id);
    expect(memberIds).toContain(assigned.id);

    const b2 = await api("/api/messages", headCookie, "POST", {
      type: "BATCH",
      batchId: batch.id,
      body: "Second batch notice",
    });
    expect(b2.status).toBe(201);
    const b2Body = (await b2.json()) as { conversation: { id: string } };
    expect(b2Body.conversation.id).toBe(b1Body.conversation.id);
  });

  it("exposes creditedMinutes in reports, 11 fields in SystemPolicy audit snapshot, and updatedAt on Duty Shift updates", async () => {
    const staff = await createUser("rep-staff", "ADMIN");
    const head = await createUser("rep-head", "SUPERADMIN");
    const batch = await db.batch.create({
      data: {
        name: `I55 Rep Batch ${run}`,
        section: "BSIT-4Y",
        academicYear: "2026-2027",
        technicalStaffId: staff.id,
      },
    });
    createdBatchIds.push(batch.id);
    const student = await createUser("rep-student", "STUDENT", batch.id);

    const oldUpdatedAt = new Date("2026-01-01T00:00:00Z");
    const shift = await db.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date("2026-12-10T00:00:00Z"),
        timeIn: new Date("2026-12-10T01:00:00Z"),
        timeOut: new Date("2026-12-10T01:20:00Z"),
        photoInKey: "test-in",
        status: "PENDING",
        recordedMinutes: 20,
        creditedMinutes: 0,
        updatedAt: oldUpdatedAt,
      },
    });

    const staffCookie = await login(staff.email);
    const approveRes = await api(`/api/attendance/${shift.id}/review`, staffCookie, "POST", {
      status: "APPROVED",
      remarks: "Verified",
    });
    expect(approveRes.status).toBe(200);
    const updatedShift = await db.attendanceLog.findUniqueOrThrow({ where: { id: shift.id } });
    expect(updatedShift.updatedAt.getTime()).toBeGreaterThan(oldUpdatedAt.getTime());

    const reportRes = await api(`/api/admin/reports?type=duty-hours&batchId=${batch.id}`, staffCookie);
    expect(reportRes.status).toBe(200);
    const reportBody = (await reportRes.json()) as {
      data: Array<{ recordedMinutes: number; creditedMinutes: number }>;
      batchDutyProgress: Array<{ avgCreditedMinutes: number; targetMinutes: number }>;
    };
    expect(reportBody.data[0].recordedMinutes).toBe(20);
    expect(reportBody.data[0].creditedMinutes).toBe(20);
    expect(reportBody.batchDutyProgress[0].avgCreditedMinutes).toBe(20);
    expect(reportBody.batchDutyProgress[0].targetMinutes).toBeGreaterThan(0);

    // SystemPolicy audit snapshot captures all 11 fields
    const headCookie = await login(head.email);
    const curCfgRes = await api("/api/superadmin/config", headCookie);
    const curCfg = (await curCfgRes.json()) as { config: { allowOpenLabInspections: boolean } };
    const patchCfg = await api("/api/superadmin/config", headCookie, "PATCH", {
      allowOpenLabInspections: curCfg.config.allowOpenLabInspections,
    });
    expect(patchCfg.status).toBe(200);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: "SYSTEM_CONFIG_UPDATED", actorId: head.id },
      orderBy: { createdAt: "desc" },
    });
    const previous = (audit.details as { previous?: Record<string, unknown> })?.previous ?? {};
    expect(Object.keys(previous)).toHaveLength(11);
  });
});
