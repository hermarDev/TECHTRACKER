import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, describe, expect, it } from "vitest";

/**
 * P1 regression tests: live Pre-OJT completion, review state guards,
 * transactional registration, report validation, notification counts,
 * rate limiting and conversation pagination.
 */
const BASE = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const RUN = Date.now().toString(36);
const PASSWORD = "P1Regress@2026";
const DEMO_PASSWORD = "TechTrack@2026";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const prisma = new PrismaClient();
let caseNumber = 0;

type TestConfigOverrides = {
  allowStudentSelfTasks?: boolean;
  autoAcceptSelfTasks?: boolean;
  requireSelfTaskEvidence?: boolean;
  requireActiveShiftForUnassigned?: boolean;
  allowOpenLabInspections?: boolean;
  taskCategories?: Prisma.InputJsonValue;
  taskTemplates?: Prisma.InputJsonValue;
};

function nextRun() {
  caseNumber += 1;
  return `${RUN}-${caseNumber}`;
}

async function api(pathname: string, init: RequestInit = {}, cookie?: string, ip?: string) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (ip) headers.set("x-forwarded-for", ip);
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

async function createVerifiedStudent(label: string) {
  const run = nextRun();
  const email = `p1-${label}-${run}@test.aclc.edu.ph`;
  const register = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      fullName: `P1 ${label} Student`,
      email,
      studentIdNo: `P1-${label}-${run}`,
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
  return (await jsonOf(register)).user as { id: string; email: string };
}

const loginCookieCache = new Map<string, string>();

async function login(email: string, password = PASSWORD) {
  const key = `${email}:${password}`;
  const cached = loginCookieCache.get(key);
  if (cached) return cached;
  const res = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  loginCookieCache.set(key, cookie);
  return cookie;
}

async function withConfig(overrides: TestConfigOverrides, run: () => Promise<void>) {
  const previous = await prisma.systemConfig.findUnique({ where: { id: "singleton" } });
  await prisma.systemConfig.upsert({
    where: { id: "singleton" },
    update: overrides,
    create: { id: "singleton", ...overrides },
  });
  try {
    await run();
  } finally {
    if (!previous) {
      await prisma.systemConfig.deleteMany({ where: { id: "singleton" } });
    } else {
      const restore: TestConfigOverrides = {};
      if ("allowStudentSelfTasks" in overrides) restore.allowStudentSelfTasks = previous.allowStudentSelfTasks;
      if ("autoAcceptSelfTasks" in overrides) restore.autoAcceptSelfTasks = previous.autoAcceptSelfTasks;
      if ("requireSelfTaskEvidence" in overrides) restore.requireSelfTaskEvidence = previous.requireSelfTaskEvidence;
      if ("requireActiveShiftForUnassigned" in overrides) restore.requireActiveShiftForUnassigned = previous.requireActiveShiftForUnassigned;
      if ("allowOpenLabInspections" in overrides) restore.allowOpenLabInspections = previous.allowOpenLabInspections;
      if ("taskCategories" in overrides) restore.taskCategories = previous.taskCategories as Prisma.InputJsonValue;
      if ("taskTemplates" in overrides) restore.taskTemplates = previous.taskTemplates as Prisma.InputJsonValue;
      await prisma.systemConfig.update({ where: { id: "singleton" }, data: restore });
    }
  }
}

async function batchA() {
  return prisma.batch.findFirstOrThrow({ where: { name: "BSIT-4A Batch 2026-1" } });
}

async function createLiveDutyShift(studentId: string, batchId: string, label: string) {
  const schedule = await prisma.schedule.create({
    data: { batchId, label, startTime: "08:00", endTime: "23:59", graceMinutes: 15 },
  });
  const attendance = await prisma.attendanceLog.create({
    data: {
      studentId,
      batchId,
      scheduleId: schedule.id,
      shiftDate: todayManilaStart(),
      timeIn: new Date(),
      photoInKey: `attendance/${RUN}/${studentId}.png`,
    },
  });
  return { scheduleId: schedule.id, attendanceId: attendance.id };
}

function todayManilaStart() {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
  return new Date(`${day}T00:00:00.000Z`);
}

function selfTaskForm(input: {
  title: string;
  category: string;
  summary?: string;
  targetLab?: string;
  teammateIds?: string[];
}) {
  const form = new FormData();
  form.set("title", input.title);
  form.set("category", input.category);
  form.set("summary", input.summary ?? "Completed the technical task.");
  if (input.targetLab) form.set("targetLab", input.targetLab);
  if (input.teammateIds) form.set("teammateIds", JSON.stringify(input.teammateIds));
  return form;
}

afterAll(async () => {
  await prisma.$disconnect();
});

describe("P1 F10 live Pre-OJT completion", () => {
  it("has no cached completion columns and derives the API field from live data", async () => {
    const schema = await fs.readFile(new URL("../../prisma/schema.prisma", import.meta.url), "utf8");
    expect(schema).not.toMatch(/^\s*preOjtCompleted\s/m);
    expect(schema).not.toMatch(/^\s*preOjtCompletedAt\s/m);
    const student = await createVerifiedStudent("preojt");
    const cookie = await login(student.email);
    const me = await api("/api/auth/me", {}, cookie);
    expect(((await jsonOf(me)).user as Record<string, unknown>).preOjtCompleted).toBe(false);
    const denied = await api(
      `/api/attendance/accreditation-pdf?studentId=${student.id}`,
      {},
      cookie
    );
    expect(denied.status).toBe(409);

    const batch = await prisma.batch.findFirstOrThrow({
      where: { name: "BSIT-4A Batch 2026-1" },
    });
    await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date("2026-11-01T08:00:00Z"),
        timeIn: new Date("2026-11-01T08:00:00Z"),
        timeOut: new Date("2026-11-01T18:00:00Z"),
        photoInKey: "attendance/p1.png",
        status: "APPROVED",
        recordedMinutes: 600,
        creditedMinutes: 6000,
      },
    });
    const meAfter = await api("/api/auth/me", {}, cookie);
    expect(((await jsonOf(meAfter)).user as Record<string, unknown>).preOjtCompleted).toBe(true);
    const allowed = await api(
      `/api/attendance/accreditation-pdf?studentId=${student.id}`,
      {},
      cookie
    );
    expect(allowed.status).toBe(200);
  });
});

describe("P1 F11 login rate limiting", () => {
  it("returns 429 after 20 login attempts from one IP for one email", async () => {
    const email = `p1-burst-${nextRun()}@test.aclc.edu.ph`;
    const ip = `198.51.100.${caseNumber % 200 + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 21; i++) {
      const res = await api(
        "/api/auth/login",
        {
          method: "POST",
          body: JSON.stringify({ email, password: "WrongPassword1" }),
        },
        undefined,
        ip
      );
      statuses.push(res.status);
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(1);
    expect(statuses[20]).toBe(429);
  });
});

describe("P1 F12 review state guards", () => {
  it("rejects reviewing an already-approved attendance record", async () => {
    const student = await createVerifiedStudent("att-review");
    const batch = await prisma.batch.findFirstOrThrow({
      where: { name: "BSIT-4A Batch 2026-1" },
    });
    const log = await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date("2026-11-02T08:00:00Z"),
        timeIn: new Date("2026-11-02T08:00:00Z"),
        timeOut: new Date("2026-11-02T17:00:00Z"),
        photoInKey: "attendance/p1.png",
        status: "APPROVED",
        recordedMinutes: 540,
        creditedMinutes: 540,
      },
    });
    const cookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const res = await api(
      `/api/attendance/${log.id}/review`,
      { method: "POST", body: JSON.stringify({ status: "APPROVED" }) },
      cookie
    );
    expect(res.status).toBe(409);
  });

  it("requires assignmentId and preserves acceptedAt on task re-review", async () => {
    const student = await createVerifiedStudent("task-review");
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const task = await prisma.task.create({
      data: {
        title: `P1 task ${RUN}`,
        instructions: "Review state guard",
        deadline: new Date("2026-12-31T00:00:00Z"),
        createdById: admin.id,
      },
    });
    const acceptedAt = new Date("2026-11-20T10:00:00Z");
    const assignment = await prisma.taskAssignment.create({
      data: {
        taskId: task.id,
        studentId: student.id,
        status: "SUBMITTED",
        acceptedAt,
      },
    });
    const cookie = await login(admin.email, DEMO_PASSWORD);
    const missing = await api(
      `/api/tasks/${task.id}/review`,
      { method: "POST", body: JSON.stringify({ status: "RETURNED", studentRemark: "Try again" }) },
      cookie
    );
    expect(missing.status).toBe(400);

    const returned = await api(
      `/api/tasks/${task.id}/review`,
      { method: "POST", body: JSON.stringify({ assignmentId: assignment.id, status: "RETURNED", studentRemark: "Try again" }) },
      cookie
    );
    expect(returned.status).toBe(200);
    const after = await prisma.taskAssignment.findUniqueOrThrow({ where: { id: assignment.id } });
    expect(after.acceptedAt?.toISOString()).toBe(acceptedAt.toISOString());
    const second = await api(
      `/api/tasks/${task.id}/review`,
      { method: "POST", body: JSON.stringify({ assignmentId: assignment.id, status: "ACCEPTED" }) },
      cookie
    );
    expect(second.status).toBe(409);
  });
});

describe("A4 long punch hours", () => {
  it("caps and flags a time-out hours after the scheduled shift", async () => {
    const student = await createVerifiedStudent("long-punch");
    const batch = await prisma.batch.findFirstOrThrow({
      where: { name: "BSIT-4A Batch 2026-1" },
    });
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
    const schedule = await prisma.schedule.findFirstOrThrow({
      where: { batchId: batch.id, startTime: "08:00" },
    });
    const log = await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        scheduleId: schedule.id,
        shiftDate: new Date("2026-11-20T00:00:00Z"),
        timeIn: new Date("2026-11-20T08:00:00Z"),
        photoInKey: "attendance/a4.png",
      },
    });
    const cookie = await login(student.email);
    const form = new FormData();
    form.set("action", "TIME_OUT");
    form.set("attendanceId", log.id);
    form.set("photo", new Blob([PNG], { type: "image/png" }), "out.png");
    const res = await api("/api/attendance", { method: "POST", body: form }, cookie);
    expect(res.status).toBe(200);
    const stored = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: log.id } });
    expect(stored.recordedMinutes).toBeLessThanOrEqual(270);
    expect(stored.isIrregular).toBe(true);
  });
});

describe("A6 failed task submit leaves no file", () => {
  it("rejects an accepted assignment before writing attachments", async () => {
    const student = await createVerifiedStudent("orphan");
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const task = await prisma.task.create({
      data: {
        title: `A6 task ${RUN}`,
        instructions: "Orphan check",
        deadline: new Date("2026-12-31T00:00:00Z"),
        createdById: admin.id,
      },
    });
    await prisma.taskAssignment.create({
      data: { taskId: task.id, studentId: student.id, status: "ACCEPTED" },
    });
    const dir = path.join(process.cwd(), ".storage", "tasks");
    const before = await fs.readdir(dir).catch(() => []);
    const cookie = await login(student.email);
    const form = new FormData();
    form.set("summary", "Late submission");
    form.set("attachments", new Blob([PNG], { type: "image/png" }), "late.png");
    const res = await api(
      `/api/tasks/${task.id}/submit`,
      { method: "POST", body: form },
      cookie
    );
    expect(res.status).toBe(409);
    const after = await fs.readdir(dir).catch(() => []);
    expect(after.length).toBe(before.length);
  });

  it("validates the completion summary before saving attachments", async () => {
    const student = await createVerifiedStudent("missing-summary");
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const task = await prisma.task.create({
      data: {
        title: `A6 summary task ${RUN}`,
        instructions: "Summary validation",
        deadline: new Date("2026-12-31T00:00:00Z"),
        createdById: admin.id,
      },
    });
    await prisma.taskAssignment.create({
      data: { taskId: task.id, studentId: student.id, status: "IN_PROGRESS" },
    });
    const dir = path.join(process.cwd(), ".storage", "tasks");
    const before = await fs.readdir(dir).catch(() => []);
    const cookie = await login(student.email);
    const form = new FormData();
    form.set("attachments", new Blob([PNG], { type: "image/png" }), "missing-summary.png");
    const res = await api(
      `/api/tasks/${task.id}/submit`,
      { method: "POST", body: form },
      cookie
    );
    expect(res.status).toBe(400);
    expect((await fs.readdir(dir).catch(() => [])).length).toBe(before.length);
  });
});

describe("student roster preview", () => {
  it("parses a preview without importing student records", async () => {
    const cookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const csv = "fullName,email,studentIdNo,program,section\nPreview Student,preview-only@test.aclc.edu.ph,PREVIEW-ONLY,BSIT,BSIT-4A";
    const form = new FormData();
    form.set("file", new Blob([csv], { type: "text/csv" }), "preview.csv");
    form.set("previewOnly", "true");
    const response = await api("/api/admin/students/import", { method: "POST", body: form }, cookie);
    expect(response.status).toBe(200);
    expect((await jsonOf(response)).rows).toEqual([
      expect.objectContaining({
        fullName: "Preview Student",
        email: "preview-only@test.aclc.edu.ph",
        studentIdNo: "PREVIEW-ONLY",
      }),
    ]);
    expect(await prisma.user.findUnique({ where: { email: "preview-only@test.aclc.edu.ph" } })).toBeNull();
  });
});

describe("student roster import verification", () => {
  it("creates a pending account for a blank-password row and activates it via the queued link", async () => {
    const run = nextRun();
    const email = `p1-import-blank-${run}@test.aclc.edu.ph`;
    const studentIdNo = `P1-IMPORT-BLANK-${run}`;
    const batch = await batchA();
    const cookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const csv = `fullName,email,studentIdNo,program,section,password\nImported Student,${email},${studentIdNo},BSIT,BSIT-4A,`;
    const form = new FormData();
    form.set("file", new Blob([csv], { type: "text/csv" }), "blank-password.csv");
    form.set("previewOnly", "false");
    form.set("batchId", batch.id);

    const imported = await api("/api/admin/students/import", { method: "POST", body: form }, cookie);
    expect(imported.status).toBe(200);
    expect(await jsonOf(imported)).toMatchObject({ summary: { created: 1 } });

    const student = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(student.status).toBe("PENDING_VERIFICATION");
    expect(student.verificationToken).toBeTruthy();
    const outbox = await prisma.emailOutbox.findFirstOrThrow({
      where: { toEmail: email, category: "VERIFICATION" },
      orderBy: { createdAt: "desc" },
    });
    expect(outbox.body).toContain("/verify?token=");
    const token = outbox.body.match(/\/verify\?token=([a-f0-9]+)/i)?.[1];
    expect(token).toBeTruthy();

    const getRedirect = await api(`/api/auth/verify?token=${encodeURIComponent(token!)}`);
    expect(getRedirect.status).toBe(307);
    expect(getRedirect.headers.get("location")).toContain("/verify?token=");
    const stillPending = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stillPending.status).toBe("PENDING_VERIFICATION");

    const verified = await api("/api/auth/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(verified.status).toBe(200);
    const activated = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(activated.status).toBe("ACTIVE");
    expect(activated.verificationToken).toBeNull();
  });
});

describe("A12 inspection unit scope", () => {
  it("rejects a unit from another room", async () => {
    const student = await createVerifiedStudent("unit-scope");
    const roomA = await prisma.labRoom.create({
      data: { name: `A12-A ${RUN}`, building: "A12", assignedStudentId: student.id },
    });
    const roomB = await prisma.labRoom.create({
      data: { name: `A12-B ${RUN}`, building: "A12", isActive: false },
    });
    const unitB = await prisma.computerUnit.create({
      data: { roomId: roomB.id, unitCode: `A12-${RUN}` },
    });
    const cookie = await login(student.email);
    const res = await api(
      "/api/inspections",
      {
        method: "POST",
        body: JSON.stringify({
          roomId: roomA.id,
          items: [{ unitId: unitB.id, condition: "FUNCTIONING" }],
        }),
      },
      cookie
    );
    expect(res.status).toBe(409);
    expect(await jsonOf(res)).toMatchObject({
      rosterChanges: [{ unitId: unitB.id, unitCode: null, kind: "extra" }],
    });
  });
});

describe("A5 attachment ownership", () => {
  it("rejects a message attachment key owned by another student", async () => {
    const owner = await createVerifiedStudent("file-owner");
    const stranger = await createVerifiedStudent("file-stranger");
    const cookie = await login(stranger.email);
    const res = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          body: "Look at this",
          attachmentKey: `uploads/${owner.id}/stolen.png`,
        }),
      },
      cookie
    );
    expect(res.status).toBe(400);
  });

  it("rejects an inspection photo key owned by another student", async () => {
    const owner = await createVerifiedStudent("insp-owner");
    const stranger = await createVerifiedStudent("insp-stranger");
    const room = await prisma.labRoom.create({
      data: {
        name: `A5 Room ${RUN}`,
        building: "A5",
        assignedStudentId: stranger.id,
      },
    });
    const unit = await prisma.computerUnit.create({
      data: { roomId: room.id, unitCode: `A5-${RUN}` },
    });
    const cookie = await login(stranger.email);
    const res = await api(
      "/api/inspections",
      {
        method: "POST",
        body: JSON.stringify({
          roomId: room.id,
          items: [
            {
              unitId: unit.id,
              condition: "FUNCTIONING",
              photoKey: `uploads/${owner.id}/stolen.png`,
            },
          ],
        }),
      },
      cookie
    );
    expect(res.status).toBe(400);
  });
});

describe("upload response contract", () => {
  it("sends an uploaded attachment in a message and serves the file", async () => {
    const student = await createVerifiedStudent("upload-message");
    const cookie = await login(student.email);
    const recipient = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
      select: { id: true, email: true },
    });
    const conversation = await prisma.conversation.create({
      data: { type: "DIRECT", title: `Upload message ${RUN}` },
    });
    await prisma.conversationMember.createMany({
      data: [student.id, recipient.id].map((userId) => ({
        conversationId: conversation.id,
        userId,
      })),
    });
    const recipientCookie = await login(recipient.email, DEMO_PASSWORD);

    let uploadedKey: string | undefined;
    try {
      const form = new FormData();
      form.set("file", new Blob([new Uint8Array(PNG)], { type: "image/png" }), "message.png");
      const upload = await api("/api/uploads", { method: "POST", body: form }, cookie);
      expect(upload.status).toBe(200);
      const uploadBody = await jsonOf(upload);
      const file = uploadBody.file as
        | { key: string; name: string; mime: string; size: number }
        | undefined;
      uploadedKey = file?.key ?? (uploadBody.key as string | undefined);
      expect(file).toMatchObject({
        key: expect.stringMatching(new RegExp(`^uploads/${student.id}/[^/]+\\.png$`)),
        name: "message.png",
        mime: "image/png",
        size: PNG.length,
      });
      if (!file) return;

      const message = await api(
        "/api/messages",
        {
          method: "POST",
          body: JSON.stringify({
            conversationId: conversation.id,
            body: "Photo attached",
            attachmentKey: file.key,
            attachmentName: file.name,
            attachmentMime: file.mime,
            attachmentSize: file.size,
          }),
        },
        cookie
      );
      expect(message.status).toBe(201);
      expect((await jsonOf(message)).message).toMatchObject({
        attachmentKey: file.key,
        attachmentName: file.name,
        attachmentMime: file.mime,
        attachmentSize: file.size,
      });

      const downloaded = await api(`/api/files/${file.key}`, {}, recipientCookie);
      expect(downloaded.status).toBe(200);
      expect(downloaded.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(PNG);
    } finally {
      if (uploadedKey) {
        await fs.rm(
          path.join(process.cwd(), ".storage", "uploads", student.id, path.basename(uploadedKey)),
          { force: true }
        );
      }
    }
  });
});

describe("P1 F14 transactional registration", () => {
  it("commits user, verification outbox entry and audit log together", async () => {
    const email = `p1-tx-${nextRun()}@test.aclc.edu.ph`;
    const res = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        fullName: "Transactional Student",
        email,
        studentIdNo: `P1-TX-${RUN}`,
        program: "BSIT",
        section: "4A",
        password: PASSWORD,
        confirmPassword: PASSWORD,
      }),
    });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    const outbox = await prisma.emailOutbox.findFirst({
      where: { toEmail: email, category: "VERIFICATION" },
    });
    const audit = await prisma.auditLog.findFirst({
      where: { action: "AUTH_REGISTER", entityId: user.id },
    });
    expect(outbox?.body).toContain("/verify?token=");
    expect(audit).not.toBeNull();
  });
});

describe("P1 F15 report and notification validation", () => {
  it("returns 400 for invalid report dates and 409 for duplicate batch names", async () => {
    const cookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const badDate = await api(
      "/api/admin/reports?type=attendance&dateFrom=not-a-date",
      {},
      cookie
    );
    expect(badDate.status).toBe(400);

    const duplicate = await api(
      "/api/admin/batches",
      {
        method: "POST",
        body: JSON.stringify({
          name: "BSIT-4A Batch 2026-1",
          section: "BSIT-4A",
          academicYear: "2026-2027",
        }),
      },
      cookie
    );
    expect(duplicate.status).toBe(409);
  });

  it("reports only notifications actually marked read", async () => {
    const student = await createVerifiedStudent("notif");
    await prisma.notification.create({
      data: { userId: student.id, type: "SYSTEM_ALERT", title: "P1", body: "P1 notice" },
    });
    const cookie = await login(student.email);
    const res = await api(
      "/api/notifications",
      { method: "PATCH", body: JSON.stringify({ ids: ["bogus-notification-id"] }) },
      cookie
    );
    expect(res.status).toBe(200);
    expect(await jsonOf(res)).toMatchObject({ markedRead: 0 });
  });
});

describe("P1 F16 conversation pagination", () => {
  it("returns page-sized conversation windows and a total count", async () => {
    const student = await createVerifiedStudent("convs");
    for (let i = 0; i < 7; i++) {
      const conv = await prisma.conversation.create({
        data: { type: "DIRECT", title: `P1 thread ${i} ${RUN}` },
      });
      await prisma.conversationMember.create({
        data: { conversationId: conv.id, userId: student.id },
      });
    }
    const cookie = await login(student.email);
    const first = await api("/api/messages?page=1&pageSize=5", {}, cookie);
    expect(first.status).toBe(200);
    const firstBody = await jsonOf(first);
    expect(firstBody.total).toBe(7);
    expect((firstBody.conversations as unknown[]).length).toBe(5);

    const second = await api("/api/messages?page=2&pageSize=5", {}, cookie);
    const secondBody = await jsonOf(second);
    expect((secondBody.conversations as unknown[]).length).toBe(2);
  });
});

describe("batch chat membership", () => {
  it("uses current students in list and send responses without writing on GET", async () => {
    const current = await createVerifiedStudent("chat-current");
    const former = await createVerifiedStudent("chat-former");
    const coordinator = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const batch = await prisma.batch.create({
      data: {
        name: `P1 Batch Chat ${RUN}`,
        section: `P1-CHAT-${RUN}`,
        academicYear: "2026-2027",
        technicalStaffId: coordinator.id,
      },
    });
    try {
      await prisma.user.update({ where: { id: current.id }, data: { batchId: batch.id } });
      const conversation = await prisma.conversation.create({
        data: {
          type: "BATCH",
          batchId: batch.id,
          members: { create: [{ userId: coordinator.id }, { userId: former.id }] },
        },
      });
      const cookie = await login(current.email);
      const list = await api("/api/messages", {}, cookie);
      expect(list.status).toBe(200);
      type Chat = { id: string; members: Array<{ userId: string }> };
      const { conversations } = (await jsonOf(list)) as { conversations: Chat[] };
      const memberIds = [current.id, coordinator.id].sort();
      const listed = conversations.find(({ id }) => id === conversation.id);
      expect(listed?.members.map(({ userId }) => userId).sort()).toEqual(memberIds);
      expect(await prisma.conversationMember.count({
        where: { conversationId: conversation.id, userId: current.id },
      })).toBe(0);

      const sent = await api("/api/messages", {
        method: "POST",
        body: JSON.stringify({ conversationId: conversation.id, body: "Hello batch" }),
      }, cookie);
      expect(sent.status).toBe(201);
      const response = (await jsonOf(sent)) as { conversation: Chat };
      expect(response.conversation.members.map(({ userId }) => userId).sort()).toEqual(memberIds);
    } finally {
      await prisma.conversation.deleteMany({ where: { batchId: batch.id } });
      await prisma.user.deleteMany({ where: { id: { in: [current.id, former.id] } } });
      await prisma.batch.delete({ where: { id: batch.id } });
    }
  });
});

describe("C2 message-history cursor pagination", () => {
  it("pages a member's thread newest-first with stable cursors and a 50-message cap", async () => {
    const student = await createVerifiedStudent("msg-cursor");
    const conversation = await prisma.conversation.create({
      data: { type: "DIRECT", title: `Cursor thread ${RUN}` },
    });
    await prisma.conversationMember.create({
      data: { conversationId: conversation.id, userId: student.id },
    });
    const start = Date.UTC(2026, 10, 1);
    await prisma.message.createMany({
      data: Array.from({ length: 53 }, (_, index) => ({
        conversationId: conversation.id,
        senderId: student.id,
        body: `cursor-message-${index}`,
        createdAt: new Date(start + index * 1_000),
      })),
    });

    const cookie = await login(student.email);
    const defaultPage = await api(`/api/messages?conversationId=${conversation.id}`, {}, cookie);
    expect(defaultPage.status).toBe(200);
    const first = await jsonOf(defaultPage);
    expect(first).toMatchObject({ conversationId: conversation.id, hasMore: true });
    expect((first.items as Array<{ body: string }>)).toHaveLength(25);
    expect((first.items as Array<{ body: string }>)[0].body).toBe("cursor-message-52");
    expect((first.items as Array<{ body: string }>)[24].body).toBe("cursor-message-28");
    expect(typeof first.nextCursor).toBe("string");

    const before = encodeURIComponent(first.nextCursor as string);
    const nextResponse = await api(
      `/api/messages?conversationId=${conversation.id}&before=${before}&pageSize=25`,
      {},
      cookie
    );
    expect(nextResponse.status).toBe(200);
    const second = await jsonOf(nextResponse);
    expect((second.items as Array<{ body: string }>)).toHaveLength(25);
    expect((second.items as Array<{ body: string }>)[0].body).toBe("cursor-message-27");
    expect((second.items as Array<{ body: string }>)[24].body).toBe("cursor-message-3");
    expect(second.hasMore).toBe(true);

    const finalResponse = await api(
      `/api/messages?conversationId=${conversation.id}&before=${encodeURIComponent(second.nextCursor as string)}`,
      {},
      cookie
    );
    const finalPage = await jsonOf(finalResponse);
    expect((finalPage.items as Array<{ body: string }>).map((item) => item.body)).toEqual([
      "cursor-message-2",
      "cursor-message-1",
      "cursor-message-0",
    ]);
    expect(finalPage).toMatchObject({ hasMore: false, nextCursor: null });

    const capped = await api(
      `/api/messages?conversationId=${conversation.id}&pageSize=100`,
      {},
      cookie
    );
    expect(((await jsonOf(capped)).items as unknown[])).toHaveLength(50);
  });

  it("keeps role and conversation membership checks on history requests", async () => {
    const member = await createVerifiedStudent("msg-member");
    const outsider = await createVerifiedStudent("msg-outsider");
    const conversation = await prisma.conversation.create({
      data: { type: "DIRECT", title: `Membership cursor ${RUN}` },
    });
    await prisma.conversationMember.create({
      data: { conversationId: conversation.id, userId: member.id },
    });

    const outsiderCookie = await login(outsider.email);
    const forbiddenMember = await api(
      `/api/messages?conversationId=${conversation.id}`,
      {},
      outsiderCookie
    );
    expect(forbiddenMember.status).toBe(403);

    const superadminCookie = await login("superadmin@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const forbiddenRole = await api(
      `/api/messages?conversationId=${conversation.id}`,
      {},
      superadminCookie
    );
    expect(forbiddenRole.status).toBe(403);

    const memberCookie = await login(member.email);
    const invalidCursor = await api(
      `/api/messages?conversationId=${conversation.id}&before=bad-cursor`,
      {},
      memberCookie
    );
    expect(invalidCursor.status).toBe(400);
    const invalidPageSize = await api(
      `/api/messages?conversationId=${conversation.id}&pageSize=0`,
      {},
      memberCookie
    );
    expect(invalidPageSize.status).toBe(400);
  });
});

describe("Message contacts and student-to-staff chat", () => {
  it("returns a student's batch coordinator, same-batch peers, and active SuperAdmins", async () => {
    const student = await createVerifiedStudent("msg-contacts");
    const otherStudent = await createVerifiedStudent("msg-contact-other");
    const outsideStudent = await createVerifiedStudent("msg-contact-outside");
    const batch = await batchA();
    await prisma.user.updateMany({
      where: { id: { in: [student.id, otherStudent.id] } },
      data: { batchId: batch.id },
    });
    const inactiveSuperadmin = await prisma.user.create({
      data: {
        email: `p1-msg-inactive-superadmin-${RUN}@test.aclc.edu.ph`,
        passwordHash: "unused",
        fullName: `P1 Inactive SuperAdmin ${RUN}`,
        role: "SUPERADMIN",
        status: "SUSPENDED",
      },
    });
    const superadmins = await prisma.user.findMany({
      where: { role: "SUPERADMIN", status: "ACTIVE", id: { not: student.id } },
      select: { id: true },
    });

    const cookie = await login(student.email);
    const response = await api("/api/messages/contacts", {}, cookie);
    expect(response.status).toBe(200);
    const contacts = (await jsonOf(response)).contacts as Array<{
      id: string;
      fullName: string;
      email: string;
      role: string;
    }>;
    const contactIds = contacts.map((contact) => contact.id);
    expect(contactIds).toContain(batch.technicalStaffId);
    expect(contactIds).toContain(otherStudent.id);
    for (const { id } of superadmins) {
      expect(contactIds).toContain(id);
    }
    expect(contactIds).not.toContain(student.id);
    expect(contactIds).not.toContain(outsideStudent.id);
    expect(contactIds).not.toContain(inactiveSuperadmin.id);
    const priority: Record<string, number> = { SUPERADMIN: 0, ADMIN: 1, STUDENT: 2 };
    const priorities = contacts.map(({ role }) => priority[role]);
    expect(priorities).toEqual([...priorities].sort((a, b) => a - b));
  });

  it("sends to Admins and SuperAdmins with 201, reuses one-to-one thread, and rejects inactive recipients", async () => {
    const student = await createVerifiedStudent("msg-staff-send");
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const superadmin = await prisma.user.findUniqueOrThrow({
      where: { email: "superadmin@aclc-mandaue.edu.ph" },
    });
    const inactiveSuperadmin = await prisma.user.create({
      data: {
        email: `p1-msg-inactive-sa-send-${RUN}@test.aclc.edu.ph`,
        passwordHash: "unused",
        fullName: `P1 Inactive SA Send ${RUN}`,
        role: "SUPERADMIN",
        status: "SUSPENDED",
      },
    });
    const cookie = await login(student.email);

    const firstResponse = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "DIRECT",
          recipientIds: [admin.id, admin.id],
          body: "Message 1 to staff",
        }),
      },
      cookie,
    );
    expect(firstResponse.status).toBe(201);
    const first = await jsonOf(firstResponse);
    const firstConversation = first.conversation as { id: string; members: unknown[] };
    expect(firstConversation.members).toHaveLength(2);

    const secondResponse = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "DIRECT",
          recipientIds: [admin.id],
          body: "Follow-up 1 to staff",
        }),
      },
      cookie,
    );
    expect(secondResponse.status).toBe(201);
    const second = await jsonOf(secondResponse);
    expect((second.conversation as { id: string }).id).toBe(firstConversation.id);
    expect(await prisma.message.count({ where: { conversationId: firstConversation.id } })).toBe(2);

    const superadminResponse = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "DIRECT",
          recipientIds: [superadmin.id],
          body: "Message to SuperAdmin",
        }),
      },
      cookie,
    );
    expect(superadminResponse.status).toBe(201);

    const blockedResponse = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "DIRECT",
          recipientIds: [inactiveSuperadmin.id],
          body: "Blocked message to inactive SuperAdmin",
        }),
      },
      cookie,
    );
    expect([403, 404]).toContain(blockedResponse.status);
  });

  it("returns an Admin's coordinated students and active staff including SuperAdmins", async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const superadmin = await prisma.user.findUniqueOrThrow({
      where: { email: "superadmin@aclc-mandaue.edu.ph" },
    });
    const batch = await batchA();
    const student = await createVerifiedStudent("msg-admin-contact");
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });

    const otherAdmin = await prisma.user.create({
      data: {
        email: `p1-msg-other-admin-${RUN}@test.aclc.edu.ph`,
        passwordHash: "unused",
        fullName: `P1 Other Admin ${RUN}`,
        role: "ADMIN",
        status: "ACTIVE",
      },
    });
    const otherBatch = await prisma.batch.create({
      data: {
        name: `P1 Other Batch ${RUN}`,
        section: `P1-${RUN}`,
        academicYear: "2026-2027",
        technicalStaffId: otherAdmin.id,
      },
    });
    const outsideStudent = await prisma.user.create({
      data: {
        email: `p1-msg-outside-student-${RUN}@test.aclc.edu.ph`,
        passwordHash: "unused",
        fullName: `P1 Outside Student ${RUN}`,
        role: "STUDENT",
        status: "ACTIVE",
        studentIdNo: `P1-OUTSIDE-${RUN}`,
        batchId: otherBatch.id,
      },
    });

    const cookie = await login(admin.email, DEMO_PASSWORD);
    const response = await api("/api/messages/contacts", {}, cookie);
    expect(response.status).toBe(200);
    const contacts = (await jsonOf(response)).contacts as Array<{ id: string; role: string }>;
    const contactIds = contacts.map(({ id }) => id);
    expect(contactIds).toContain(student.id);
    expect(contactIds).toContain(otherAdmin.id);
    expect(contactIds).toContain(superadmin.id);
    expect(contactIds).not.toContain(admin.id);
    expect(contactIds).not.toContain(outsideStudent.id);
  });

  it("allows SuperAdmin to list all active users and send DIRECT and BATCH messages", async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const superadmin = await prisma.user.findUniqueOrThrow({
      where: { email: "superadmin@aclc-mandaue.edu.ph" },
    });
    const batch = await batchA();
    const student = await createVerifiedStudent("msg-sa-target");
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });

    const saCookie = await login(superadmin.email, DEMO_PASSWORD);
    const contactsRes = await api("/api/messages/contacts", {}, saCookie);
    expect(contactsRes.status).toBe(200);
    const contacts = (await jsonOf(contactsRes)).contacts as Array<{ id: string }>;
    const contactIds = contacts.map(({ id }) => id);
    expect(contactIds).toContain(admin.id);
    expect(contactIds).toContain(student.id);
    expect(contactIds).not.toContain(superadmin.id);

    const directRes = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "DIRECT",
          recipientIds: [student.id],
          body: "SuperAdmin direct message",
        }),
      },
      saCookie,
    );
    expect(directRes.status).toBe(201);

    const batchRes = await api(
      "/api/messages",
      {
        method: "POST",
        body: JSON.stringify({
          type: "BATCH",
          batchId: batch.id,
          body: "SuperAdmin batch announcement",
        }),
      },
      saCookie,
    );
    expect(batchRes.status).toBe(201);
  });
});

describe("E2E S1 task resubmission version increment", () => {
  it("increments TaskSubmission.version from 1 to 2 on resubmission", async () => {
    const student = await createVerifiedStudent("resubmit-ver");
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const task = await prisma.task.create({
      data: {
        title: `P1 Resubmit ${RUN}`,
        instructions: "Verify version increment",
        deadline: new Date("2026-12-31T00:00:00Z"),
        createdById: admin.id,
      },
    });
    const assignment = await prisma.taskAssignment.create({
      data: { taskId: task.id, studentId: student.id, status: "IN_PROGRESS" },
    });

    const studentCookie = await login(student.email);
    const form1 = new FormData();
    form1.set("summary", "First submission");
    form1.set("attachments", new Blob([PNG], { type: "image/png" }), "v1.png");
    const sub1 = await api(`/api/tasks/${task.id}/submit`, { method: "POST", body: form1 }, studentCookie);
    expect(sub1.status).toBe(201);

    const adminCookie = await login(admin.email, DEMO_PASSWORD);
    const ret = await api(
      `/api/tasks/${task.id}/review`,
      {
        method: "POST",
        body: JSON.stringify({ assignmentId: assignment.id, status: "RETURNED", studentRemark: "Revise" }),
      },
      adminCookie
    );
    expect(ret.status).toBe(200);

    const form2 = new FormData();
    form2.set("summary", "Second submission");
    form2.set("attachments", new Blob([PNG], { type: "image/png" }), "v2.png");
    const sub2 = await api(`/api/tasks/${task.id}/submit`, { method: "POST", body: form2 }, studentCookie);
    expect(sub2.status).toBe(201);

    const detail = await api(`/api/tasks/${task.id}`, {}, studentCookie);
    expect(detail.status).toBe(200);
    const body = (await jsonOf(detail)) as {
      task: { assignments: Array<{ submissions: Array<{ version: number }> }> };
    };
    const versions = body.task.assignments[0].submissions.map((s) => s.version).sort((a, b) => a - b);
    expect(versions).toEqual([1, 2]);
  });
});

describe("E2E A1 attendance search by studentId", () => {
  it("matches attendance records by studentId as well as fullName", async () => {
    const student = await createVerifiedStudent("att-search");
    const userRow = await prisma.user.findUniqueOrThrow({ where: { id: student.id } });
    const batch = await prisma.batch.findFirstOrThrow({
      where: { name: "BSIT-4A Batch 2026-1" },
    });
    await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date("2026-11-21T00:00:00Z"),
        timeIn: new Date("2026-11-21T08:00:00Z"),
        photoInKey: "attendance/a1.png",
        status: "PENDING",
      },
    });
    const adminCookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
    const res = await api(
      `/api/attendance?search=${encodeURIComponent(userRow.studentIdNo!)}`,
      {},
      adminCookie
    );
    expect(res.status).toBe(200);
    const body = (await jsonOf(res)) as {
      total: number;
      items: Array<{ student: { studentIdNo: string | null } }>;
    };
    expect(body.total).toBeGreaterThanOrEqual(1);
    expect(body.items.some((row) => row.student.studentIdNo === userRow.studentIdNo)).toBe(true);
  });
});

describe("P1 unassigned student tasks", () => {
  it("creates solo and group tasks with auto-accept, origin and notifications", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      autoAcceptSelfTasks: true,
      requireActiveShiftForUnassigned: false,
      requireSelfTaskEvidence: false,
    }, async () => {
      const batch = await batchA();
      const coordinator = await prisma.user.findUniqueOrThrow({
        where: { email: "coordinator@aclc-mandaue.edu.ph" },
      });
      const logger = await createVerifiedStudent("self-task-logger");
      const teammate = await createVerifiedStudent("self-task-teammate");
      await prisma.user.update({ where: { id: logger.id }, data: { batchId: batch.id } });
      await prisma.user.update({ where: { id: teammate.id }, data: { batchId: batch.id } });
      const loggerCookie = await login(logger.email);

      const soloRes = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({ title: `Solo ${RUN}`, category: `Solo ${RUN}` }),
      }, loggerCookie);
      expect(soloRes.status).toBe(201);
      const soloTask = (await jsonOf(soloRes)).task as {
        id: string;
        origin: string;
        assignments: Array<{ studentId: string; status: string }>;
      };
      expect(soloTask.origin).toBe("UNASSIGNED");
      expect(soloTask.assignments).toHaveLength(1);
      expect(soloTask.assignments[0]).toMatchObject({ studentId: logger.id, status: "ACCEPTED" });
      expect(await prisma.notification.count({
        where: { userId: coordinator.id, link: `/admin/tasks/${soloTask.id}` },
      })).toBe(1);

      const groupRes = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({
          title: `Group ${RUN}`,
          category: `Group ${RUN}`,
          teammateIds: [teammate.id, teammate.id, logger.id],
        }),
      }, loggerCookie);
      expect(groupRes.status).toBe(201);
      const groupTask = (await jsonOf(groupRes)).task as {
        id: string;
        origin: string;
        assignments: Array<{ studentId: string; status: string }>;
      };
      expect(groupTask.origin).toBe("UNASSIGNED");
      expect(groupTask.assignments).toHaveLength(2);
      expect(groupTask.assignments.find((assignment) => assignment.studentId === logger.id)?.status).toBe("ACCEPTED");
      expect(groupTask.assignments.find((assignment) => assignment.studentId === teammate.id)?.status).toBe("ASSIGNED");
      expect(await prisma.notification.count({
        where: { userId: teammate.id, link: `/tasks/${groupTask.id}` },
      })).toBe(1);
      expect(await prisma.auditLog.findFirst({
        where: { action: "UNASSIGNED_TASK_LOGGED", entityId: groupTask.id },
      })).not.toBeNull();

      const batchmates = await api("/api/tasks/batchmates", {}, loggerCookie);
      expect((await jsonOf(batchmates)).batchmates).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: teammate.id, onDuty: false }),
      ]));
    });
  });

  it("lets the batch coordinator download self-task evidence", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      autoAcceptSelfTasks: true,
      requireActiveShiftForUnassigned: false,
      requireSelfTaskEvidence: false,
    }, async () => {
      const batch = await batchA();
      const student = await createVerifiedStudent("self-task-attachment");
      await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });

      const form = selfTaskForm({ title: `Attachment ${RUN}`, category: `Attachment ${RUN}` });
      form.set("attachments", new Blob([PNG], { type: "image/png" }), "evidence.png");
      const created = await api("/api/tasks/self", { method: "POST", body: form }, await login(student.email));
      expect(created.status).toBe(201);
      const task = (await jsonOf(created)).task as { id: string };
      const submission = await prisma.taskSubmission.findFirstOrThrow({
        where: { assignment: { taskId: task.id, studentId: student.id } },
        select: { attachmentKeys: true },
      });
      const [key] = submission.attachmentKeys as string[];
      expect(key).toBeTruthy();

      const coordinator = await prisma.user.findUniqueOrThrow({
        where: { id: batch.technicalStaffId! },
        select: { email: true },
      });
      const downloaded = await api(`/api/files/${key}`, {}, await login(coordinator.email, DEMO_PASSWORD));
      expect(downloaded.status).toBe(200);
      expect((await downloaded.arrayBuffer()).byteLength).toBeGreaterThan(0);
    });
  });

  it("rejects a logger or teammate without an active shift when required", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      requireActiveShiftForUnassigned: true,
      requireSelfTaskEvidence: false,
    }, async () => {
      const batch = await batchA();
      const logger = await createVerifiedStudent("self-task-off-duty");
      const teammate = await createVerifiedStudent("self-task-teammate-off-duty");
      await prisma.user.update({ where: { id: logger.id }, data: { batchId: batch.id } });
      await prisma.user.update({ where: { id: teammate.id }, data: { batchId: batch.id } });
      const loggerCookie = await login(logger.email);
      const loggerDenied = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({ title: `Off duty ${RUN}`, category: `Off duty ${RUN}` }),
      }, loggerCookie);
      expect(loggerDenied.status).toBe(403);

      const openShift = await prisma.attendanceLog.create({
        data: {
          studentId: logger.id,
          batchId: batch.id,
          shiftDate: todayManilaStart(),
          timeIn: new Date(),
          photoInKey: `attendance/p1-self-task-${RUN}.png`,
        },
      });
      const teammateDenied = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({
          title: `Teammate off duty ${RUN}`,
          category: `Teammate off duty ${RUN}`,
          teammateIds: [teammate.id],
        }),
      }, loggerCookie);
      expect(teammateDenied.status).toBe(403);

      await prisma.attendanceLog.update({
        where: { id: openShift.id },
        data: { status: "REJECTED" },
      });
      const rejectedShiftDenied = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({ title: `Rejected shift ${RUN}`, category: `Rejected shift ${RUN}` }),
      }, loggerCookie);
      expect(rejectedShiftDenied.status).toBe(403);
      const batchmates = await api("/api/tasks/batchmates", {}, await login(teammate.email));
      const batchmateRows = (await jsonOf(batchmates)).batchmates as Array<{ id: string; onDuty: boolean }>;
      expect(batchmateRows.find((row) => row.id === logger.id)?.onDuty).toBe(false);
    });
  });

  it("lets tagged students confirm or decline in one request", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      autoAcceptSelfTasks: true,
      requireActiveShiftForUnassigned: false,
      requireSelfTaskEvidence: false,
    }, async () => {
      const batch = await batchA();
      const logger = await createVerifiedStudent("self-task-confirm-logger");
      const teammate = await createVerifiedStudent("self-task-confirm-teammate");
      await prisma.user.update({ where: { id: logger.id }, data: { batchId: batch.id } });
      await prisma.user.update({ where: { id: teammate.id }, data: { batchId: batch.id } });
      const loggerCookie = await login(logger.email);
      const teammateCookie = await login(teammate.email);

      const confirmTaskRes = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({ title: `Confirm ${RUN}`, category: `Confirm ${RUN}`, teammateIds: [teammate.id] }),
      }, loggerCookie);
      expect(confirmTaskRes.status).toBe(201);
      const confirmTask = (await jsonOf(confirmTaskRes)).task as { id: string };
      const confirmed = await api(`/api/tasks/${confirmTask.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ action: "CONFIRM" }),
      }, teammateCookie);
      expect(confirmed.status).toBe(200);
      expect((await prisma.taskAssignment.findFirstOrThrow({
        where: { taskId: confirmTask.id, studentId: teammate.id },
      })).status).toBe("ACCEPTED");

      const declineTaskRes = await api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({ title: `Decline ${RUN}`, category: `Decline ${RUN}`, teammateIds: [teammate.id] }),
      }, loggerCookie);
      expect(declineTaskRes.status).toBe(201);
      const declineTask = (await jsonOf(declineTaskRes)).task as { id: string };
      const declined = await api(`/api/tasks/${declineTask.id}/confirm`, {
        method: "POST",
        body: JSON.stringify({ action: "DECLINE" }),
      }, teammateCookie);
      expect(declined.status).toBe(200);
      expect(await jsonOf(declined)).toMatchObject({ declined: true });
      expect(await prisma.taskAssignment.findFirst({
        where: { taskId: declineTask.id, studentId: teammate.id },
      })).toBeNull();
    });
  });

  it("blocks duplicate unassigned tasks for the same batch, category and lab", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      requireActiveShiftForUnassigned: false,
      requireSelfTaskEvidence: false,
    }, async () => {
      const batch = await batchA();
      const student = await createVerifiedStudent("self-task-cooldown");
      await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
      const cookie = await login(student.email);
      const request = () => api("/api/tasks/self", {
        method: "POST",
        body: selfTaskForm({
          title: `Cooldown ${RUN}`,
          category: `Cooldown ${RUN}`,
          targetLab: `Lab ${RUN}`,
        }),
      }, cookie);
      expect((await request()).status).toBe(201);
      expect((await request()).status).toBe(409);
    });
  });
});

describe("P1 task options and open inspections", () => {
  it("allows an ADMIN to update task categories and templates", async () => {
    const previous = await prisma.systemConfig.findUnique({ where: { id: "singleton" } });
    try {
      const adminCookie = await login("coordinator@aclc-mandaue.edu.ph", DEMO_PASSWORD);
      const taskCategories = [`P1 ${RUN}`];
      const taskTemplates = [{ title: `Template ${RUN}`, category: taskCategories[0], instructions: "Check equipment and report defects." }];
      const res = await api("/api/config/task-options", {
        method: "PATCH",
        body: JSON.stringify({ taskCategories, taskTemplates }),
      }, adminCookie);
      expect(res.status).toBe(200);
      expect(await jsonOf(res)).toMatchObject({ taskCategories, taskTemplates });
      expect(await prisma.auditLog.findFirst({
        where: { action: "TASK_OPTIONS_UPDATED", entityType: "SystemConfig", entityId: "singleton" },
      })).not.toBeNull();
    } finally {
      if (previous) {
        await prisma.systemConfig.update({
          where: { id: "singleton" },
          data: {
            taskCategories: previous.taskCategories as Prisma.InputJsonValue,
            taskTemplates: previous.taskTemplates as Prisma.InputJsonValue,
          },
        });
      } else {
        await prisma.systemConfig.deleteMany({ where: { id: "singleton" } });
      }
    }
  });

  it("lets a student inspect a non-assigned active room when open inspection is enabled", async () => {
    await withConfig({ allowOpenLabInspections: true }, async () => {
      const student = await createVerifiedStudent("open-inspection");
      const room = await prisma.labRoom.create({
        data: { name: `P1 Open Room ${RUN}`, building: "P1" },
      });
      const unit = await prisma.computerUnit.create({
        data: { roomId: room.id, unitCode: `P1-OPEN-${RUN}` },
      });
      const cookie = await login(student.email);
      const roomsRes = await api("/api/inspections/rooms", {}, cookie);
      expect(roomsRes.status).toBe(200);
      const roomsBody = (await jsonOf(roomsRes)) as {
        allowOpenLabInspections: boolean;
        rooms: Array<{ id: string; isAssigned: boolean }>;
      };
      expect(roomsBody.allowOpenLabInspections).toBe(true);
      expect(roomsBody.rooms).toContainEqual(expect.objectContaining({ id: room.id, isAssigned: false }));

      const inspection = await api("/api/inspections", {
        method: "POST",
        body: JSON.stringify({ roomId: room.id, items: [{ unitId: unit.id, condition: "FUNCTIONING" }] }),
      }, cookie);
      expect(inspection.status).toBe(201);
    });
  });
});

describe("P1 admin audit scoping", () => {
  it("shows own and coordinated-batch student logs only", async () => {
    const adminA = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const adminB = await prisma.user.findUniqueOrThrow({
      where: { email: "techstaff@aclc-mandaue.edu.ph" },
    });
    const ownBatch = await batchA();
    const otherBatch = await prisma.batch.create({
      data: {
        name: `P1 Audit Batch ${RUN}`,
        section: "P1-Audit",
        academicYear: "2026-2027",
        technicalStaffId: adminB.id,
      },
    });
    try {
      const coordinatedStudent = await createVerifiedStudent("audit-coordinated");
      const otherStudent = await createVerifiedStudent("audit-other-coordinator");
      const unrelatedStudent = await createVerifiedStudent("audit-unrelated");
      await prisma.user.update({ where: { id: coordinatedStudent.id }, data: { batchId: ownBatch.id } });
      await prisma.user.update({ where: { id: otherStudent.id }, data: { batchId: otherBatch.id } });
      const tag = `P1-AUDIT-${RUN}-${nextRun()}`;
      await prisma.auditLog.createMany({
        data: [
          { actorId: adminA.id, action: "P1_AUDIT_SCOPE", entityType: "P1Audit", entityId: `${tag}-own`, details: {} },
          { actorId: coordinatedStudent.id, action: "P1_AUDIT_SCOPE", entityType: "P1Audit", entityId: `${tag}-coordinated`, details: {} },
          { actorId: otherStudent.id, action: "P1_AUDIT_SCOPE", entityType: "P1Audit", entityId: `${tag}-other-coordinator`, details: {} },
          { actorId: unrelatedStudent.id, action: "P1_AUDIT_SCOPE", entityType: "P1Audit", entityId: `${tag}-unrelated`, details: {} },
        ],
      });
      const adminCookie = await login(adminA.email, DEMO_PASSWORD);
      const res = await api(`/api/admin/audit?search=${encodeURIComponent(tag)}&pageSize=50`, {}, adminCookie);
      expect(res.status).toBe(200);
      const body = (await jsonOf(res)) as { data: Array<{ entityId: string }>; entityTypes: string[] };
      const entityIds = body.data.map((row) => row.entityId);
      expect(entityIds).toContain(`${tag}-own`);
      expect(entityIds).toContain(`${tag}-coordinated`);
      expect(entityIds).not.toContain(`${tag}-other-coordinator`);
      expect(entityIds).not.toContain(`${tag}-unrelated`);
      expect(body.entityTypes).toContain("P1Audit");
    } finally {
      await prisma.user.updateMany({ where: { batchId: otherBatch.id }, data: { batchId: null } });
      await prisma.batch.delete({ where: { id: otherBatch.id } });
    }
  });
});

describe("Live duty status", () => {
  it("returns 403 to students", async () => {
    const student = await createVerifiedStudent("live-duty-forbidden");
    const cookie = await login(student.email);
    const response = await api("/api/admin/live-duty", {}, cookie);
    expect(response.status).toBe(403);
  });

  it("scopes Admin rows, includes active work, counts schedules, and applies filters", async () => {
    const passwordSource = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const adminB = await prisma.user.findUniqueOrThrow({
      where: { email: "techstaff@aclc-mandaue.edu.ph" },
    });
    const batchIds: string[] = [];
    const studentIds: string[] = [];
    const attendanceIds: string[] = [];
    const scheduleIds: string[] = [];
    const taskIds: string[] = [];
    let testAdminId: string | null = null;

    try {
      const testAdmin = await prisma.user.create({
        data: {
          email: `p1-live-duty-admin-${RUN}@test.aclc.edu.ph`,
          passwordHash: passwordSource.passwordHash,
          fullName: `P1 Live Duty Admin ${RUN}`,
          role: "ADMIN",
          status: "ACTIVE",
        },
      });
      testAdminId = testAdmin.id;
      const ownBatch = await prisma.batch.create({
        data: {
          name: `P1 Live Duty Admin ${RUN}`,
          section: `P1-LD-${RUN}`,
          academicYear: "2026-2027",
          isActive: true,
          technicalStaffId: testAdmin.id,
        },
      });
      batchIds.push(ownBatch.id);
      const otherBatch = await prisma.batch.create({
        data: {
          name: `P1 Live Duty Other ${RUN}`,
          section: `P1-OTHER-${RUN}`,
          academicYear: "2026-2027",
          isActive: true,
          technicalStaffId: adminB.id,
        },
      });
      batchIds.push(otherBatch.id);

      const activeStudent = await createVerifiedStudent("live-duty-active");
      const idleStudent = await createVerifiedStudent("live-duty-idle");
      const otherStudent = await createVerifiedStudent("live-duty-other-batch");
      studentIds.push(activeStudent.id, idleStudent.id, otherStudent.id);
      await prisma.user.updateMany({
        where: { id: { in: [activeStudent.id, idleStudent.id] } },
        data: { batchId: ownBatch.id },
      });
      await prisma.user.update({ where: { id: otherStudent.id }, data: { batchId: otherBatch.id } });

      const activeLabel = `P1-Morning-${RUN}`;
      const idleLabel = `P1-Evening-${RUN}`;
      const otherLabel = `P1-Other-${RUN}`;
      const activeShift = await createLiveDutyShift(activeStudent.id, ownBatch.id, activeLabel);
      const idleShift = await createLiveDutyShift(idleStudent.id, ownBatch.id, idleLabel);
      const otherShift = await createLiveDutyShift(otherStudent.id, otherBatch.id, otherLabel);
      attendanceIds.push(activeShift.attendanceId, idleShift.attendanceId, otherShift.attendanceId);
      scheduleIds.push(activeShift.scheduleId, idleShift.scheduleId, otherShift.scheduleId);

      const task = await prisma.task.create({
        data: {
          title: `P1 Live Duty Task ${RUN}`,
          instructions: "Current work regression fixture",
          deadline: new Date("2026-12-31T00:00:00Z"),
          batchId: ownBatch.id,
          createdById: testAdmin.id,
          targetLab: "Lab 1",
        },
      });
      taskIds.push(task.id);
      await prisma.taskAssignment.create({
        data: { taskId: task.id, studentId: activeStudent.id, status: "IN_PROGRESS" },
      });

      const cookie = await login(testAdmin.email, DEMO_PASSWORD);
      const response = await api("/api/admin/live-duty", {}, cookie);
      expect(response.status).toBe(200);
      const body = (await jsonOf(response)) as {
        summary: {
          onDutyTotal: number;
          expectedActiveStudents: number;
          idleCount: number;
          bySchedule: Array<{ label: string; count: number }>;
        };
        items: Array<{
          attendanceId: string;
          student: { id: string };
          activeTask: { id: string; status: string; targetLab: string | null } | null;
        }>;
      };
      expect(body.summary).toMatchObject({ onDutyTotal: 2, expectedActiveStudents: 2, idleCount: 1 });
      expect(body.summary.bySchedule).toContainEqual({ label: activeLabel, count: 1 });
      expect(body.summary.bySchedule).toContainEqual({ label: idleLabel, count: 1 });
      expect(body.items.map((item) => item.student.id)).toEqual(expect.arrayContaining([activeStudent.id, idleStudent.id]));
      expect(body.items.map((item) => item.student.id)).not.toContain(otherStudent.id);
      expect(body.items.find((item) => item.student.id === activeStudent.id)?.activeTask).toEqual(
        expect.objectContaining({ id: task.id, status: "IN_PROGRESS", targetLab: "Lab 1" }),
      );

      const scheduleResponse = await api(
        `/api/admin/live-duty?scheduleLabel=${encodeURIComponent(activeLabel)}`,
        {},
        cookie,
      );
      expect(scheduleResponse.status).toBe(200);
      const scheduleBody = (await jsonOf(scheduleResponse)) as { items: Array<{ student: { id: string } }> };
      expect(scheduleBody.items.map((item) => item.student.id)).toEqual([activeStudent.id]);

      const idleResponse = await api("/api/admin/live-duty?idleOnly=true", {}, cookie);
      expect(idleResponse.status).toBe(200);
      const idleBody = (await jsonOf(idleResponse)) as {
        items: Array<{ student: { id: string }; activeTask: unknown }>;
      };
      expect(idleBody.items.map((item) => item.student.id)).toEqual([idleStudent.id]);
      expect(idleBody.items.every((item) => item.activeTask === null)).toBe(true);
    } finally {
      if (taskIds.length) {
        await prisma.taskAssignment.deleteMany({ where: { taskId: { in: taskIds } } });
        await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
      }
      if (attendanceIds.length) await prisma.attendanceLog.deleteMany({ where: { id: { in: attendanceIds } } });
      if (scheduleIds.length) await prisma.schedule.deleteMany({ where: { id: { in: scheduleIds } } });
      if (studentIds.length) await prisma.user.deleteMany({ where: { id: { in: studentIds } } });
      if (batchIds.length) await prisma.batch.deleteMany({ where: { id: { in: batchIds } } });
      if (testAdminId) await prisma.user.deleteMany({ where: { id: testAdminId } });
    }
  });

  it("lets SuperAdmins see active shifts across coordinators", async () => {
    const adminB = await prisma.user.findUniqueOrThrow({
      where: { email: "techstaff@aclc-mandaue.edu.ph" },
    });
    const batch = await prisma.batch.create({
      data: {
        name: `P1 Live Duty SuperAdmin ${RUN}`,
        section: `P1-SUPER-${RUN}`,
        academicYear: "2026-2027",
        isActive: true,
        technicalStaffId: adminB.id,
      },
    });
    let studentId: string | null = null;
    let attendanceId: string | null = null;
    let scheduleId: string | null = null;

    try {
      const student = await createVerifiedStudent("live-duty-superadmin");
      studentId = student.id;
      await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
      const shift = await createLiveDutyShift(student.id, batch.id, `P1-Super-${RUN}`);
      attendanceId = shift.attendanceId;
      scheduleId = shift.scheduleId;

      const cookie = await login("superadmin@aclc-mandaue.edu.ph", DEMO_PASSWORD);
      const response = await api("/api/admin/live-duty", {}, cookie);
      expect(response.status).toBe(200);
      const body = (await jsonOf(response)) as { items: Array<{ student: { id: string }; batch: { id: string } }> };
      const item = body.items.find((row) => row.student.id === student.id);
      expect(item?.batch.id).toBe(batch.id);
    } finally {
      if (attendanceId) await prisma.attendanceLog.deleteMany({ where: { id: attendanceId } });
      if (scheduleId) await prisma.schedule.deleteMany({ where: { id: scheduleId } });
      if (studentId) await prisma.user.deleteMany({ where: { id: studentId } });
      await prisma.batch.deleteMany({ where: { id: batch.id } });
    }
  });
});
