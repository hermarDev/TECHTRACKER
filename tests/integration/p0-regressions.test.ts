import "dotenv/config";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { buildUniquePng } from "./png-fixture";

/**
 * P0 regression tests: outbox removal, session revocation, file authorization,
 * inspection scoping, coordinator boundaries, and duplicate time-in handling.
 */
const BASE = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const RUN = Date.now().toString(36);
const PASSWORD = "P0Regress@2026";
const prisma = new PrismaClient();
let caseNumber = 0;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);
const PNG_ALT = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function uniquePhoto(label: string, base: Buffer = PNG): Buffer {
  // Vary pixel data in IDAT because server-side metadata stripping removes tEXt chunks.
  const variant = base === PNG ? "primary" : "alt";
  return buildUniquePng(`${RUN}-${label}-${caseNumber}-${variant}`);
}

function nextRun() {
  caseNumber += 1;
  return `${RUN}-${caseNumber}`;
}

async function api(
  pathname: string,
  init: RequestInit = {},
  cookie?: string
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(`${BASE}${pathname}`, { ...init, headers, redirect: "manual" });
}

async function jsonBody(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

function sessionCookieOf(res: Response): string {
  const raw = res.headers.get("set-cookie") ?? "";
  const match = raw.match(/techtracker_session=([^;]+)/);
  expect(match).not.toBeNull();
  return `techtracker_session=${match![1]}`;
}

async function createVerifiedStudent(label: string) {
  const run = nextRun();
  const email = `p0-${label}-${run}@test.aclc.edu.ph`;
  const register = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      fullName: `P0 ${label} Student`,
      email,
      studentIdNo: `P0-${label}-${run}`,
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
  return (await jsonBody(register)).user as { id: string; email: string };
}

async function login(email: string, password = PASSWORD): Promise<string> {
  const res = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  expect(res.status).toBe(200);
  return sessionCookieOf(res);
}

async function batchA() {
  const batch = await prisma.batch.findFirst({ where: { name: "BSIT-4A Batch 2026-1" } });
  expect(batch).not.toBeNull();
  return batch!;
}

beforeEach(() => {
  caseNumber += 1;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("P0 F2 session revocation", () => {
  it("rejects a session cookie after logout", async () => {
    const student = await createVerifiedStudent("logout");
    const cookie = await login(student.email);
    expect((await api("/api/auth/me", {}, cookie)).status).toBe(200);

    expect((await api("/api/auth/logout", { method: "POST" }, cookie)).status).toBe(200);
    expect((await api("/api/auth/me", {}, cookie)).status).toBe(401);
  });

  it("rejects a session cookie after a password reset", async () => {
    const student = await createVerifiedStudent("reset");
    const cookie = await login(student.email);
    const forgot = await api("/api/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email: student.email }),
    });
    expect(forgot.status).toBe(200);
    const queued = await prisma.emailOutbox.findFirst({
      where: { toEmail: student.email, category: "PASSWORD_RESET" },
      orderBy: { createdAt: "desc" },
    });
    const token = queued?.body.match(/token=([a-f0-9]+)/)?.[1];
    const reset = await api("/api/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({
        token,
        password: "P0FreshPass2026",
        confirmPassword: "P0FreshPass2026",
      }),
    });
    expect(reset.status).toBe(200);
    expect((await api("/api/auth/me", {}, cookie)).status).toBe(401);
  });
});

describe("P0 F3 file authorization", () => {
  it("does not serve another student's attendance photo", async () => {
    const owner = await createVerifiedStudent("file-owner");
    const stranger = await createVerifiedStudent("file-stranger");
    const batch = await batchA();
    const key = `attendance/p0-${RUN}-${caseNumber}.png`;
    const filePath = path.join(process.cwd(), ".storage", key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, PNG);
    await prisma.attendanceLog.create({
      data: {
        studentId: owner.id,
        batchId: batch.id,
        shiftDate: new Date(),
        timeIn: new Date(),
        timeOut: new Date(),
        photoInKey: key,
        status: "APPROVED",
        recordedMinutes: 480,
        creditedMinutes: 480,
      },
    });

    const ownerCookie = await login(owner.email);
    const strangerCookie = await login(stranger.email);
    const ownerRes = await api(`/api/files/${key}`, {}, ownerCookie);
    expect(ownerRes.status).toBe(200);
    const strangerRes = await api(`/api/files/${key}`, {}, strangerCookie);
    expect(strangerRes.status).toBe(404);
  });
});

describe("P0 F4 inspection scoping and review guard", () => {
  it("lists only assigned rooms and blocks another coordinator's review", async () => {
    await prisma.systemConfig.upsert({
      where: { id: "singleton" },
      update: { allowOpenLabInspections: false },
      create: { id: "singleton", allowOpenLabInspections: false },
    });
    try {
    const student = await createVerifiedStudent("insp");
    const other = await createVerifiedStudent("insp-other");
    const adminA = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const adminB = await prisma.user.findUniqueOrThrow({
      where: { email: "techstaff@aclc-mandaue.edu.ph" },
    });
    const roomA = await prisma.labRoom.create({
      data: {
        name: `P0 Room A ${RUN}-${caseNumber}`,
        building: "P0",
        assignedAdminId: adminA.id,
        assignedStudentId: student.id,
      },
    });
    const roomB = await prisma.labRoom.create({
      data: {
        name: `P0 Room B ${RUN}-${caseNumber}`,
        building: "P0",
        assignedAdminId: adminB.id,
        assignedStudentId: other.id,
      },
    });
    const inspA = await prisma.inspection.create({
      data: { roomId: roomA.id, inspectorId: student.id, status: "SUBMITTED" },
    });
    const inspB = await prisma.inspection.create({
      data: { roomId: roomB.id, inspectorId: student.id, status: "SUBMITTED" },
    });

    const studentCookie = await login(student.email);
    const list = await api("/api/inspections?pageSize=50", {}, studentCookie);
    expect(list.status).toBe(200);
    const listed = ((await jsonBody(list)).data as Array<{ id: string }>).map((row) => row.id);
    expect(listed).toContain(inspA.id);
    expect(listed).not.toContain(inspB.id);

    const adminBCookie = await login("techstaff@aclc-mandaue.edu.ph", "TechTrack@2026");
    const crossReview = await api(`/api/inspections/${inspA.id}/review`, { method: "POST" }, adminBCookie);
    expect(crossReview.status).toBe(403);

    const adminACookie = await login("coordinator@aclc-mandaue.edu.ph", "TechTrack@2026");
    expect((await api(`/api/inspections/${inspA.id}/review`, { method: "POST" }, adminACookie)).status).toBe(200);
    expect((await api(`/api/inspections/${inspA.id}/review`, { method: "POST" }, adminACookie)).status).toBe(409);
    } finally {
      await prisma.systemConfig.update({
        where: { id: "singleton" },
        data: { allowOpenLabInspections: true },
      });
    }
  });
});

describe("P0 F5 coordinator boundaries", () => {
  it("rejects an ADMIN reassigning a batch to another coordinator", async () => {
    const adminA = await prisma.user.findUniqueOrThrow({
      where: { email: "coordinator@aclc-mandaue.edu.ph" },
    });
    const adminB = await prisma.user.findUniqueOrThrow({
      where: { email: "techstaff@aclc-mandaue.edu.ph" },
    });
    const batch = await prisma.batch.findUniqueOrThrow({
      where: { name: "BSIT-4A Batch 2026-1" },
    });
    const cookie = await login(adminA.email, "TechTrack@2026");
    const res = await api(
      `/api/admin/batches/${batch.id}`,
      { method: "PATCH", body: JSON.stringify({ technicalStaffId: adminB.id }) },
      cookie
    );
    expect(res.status).toBe(403);
  });
});

describe("A3 Manila shift day storage", () => {
  it("stores an RFC3339 punch on the local calendar day", async () => {
    const student = await createVerifiedStudent("shift-day");
    const batch = await batchA();
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
    const schedule = await prisma.schedule.findFirstOrThrow({
      where: { batchId: batch.id },
    });
    const cookie = await login(student.email);

    const manilaDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
    const form = new FormData();
    form.set("action", "TIME_IN");
    form.set("scheduleId", schedule.id);
    form.set("shiftDate", new Date(`${manilaDate}T00:30:00+08:00`).toISOString());
    form.set("photo", new Blob([new Uint8Array(uniquePhoto("a3-time-in"))], { type: "image/png" }), "shift.png");
    const punched = await api("/api/attendance", { method: "POST", body: form }, cookie);
    expect(punched.status).toBe(201);

    const stored = await prisma.attendanceLog.findFirstOrThrow({
      where: { studentId: student.id, timeOut: null },
      orderBy: { createdAt: "desc" },
    });
    expect(stored.shiftDate.toISOString().slice(0, 10)).toBe(manilaDate);

    const previousDay = await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date(new Date(`${manilaDate}T00:00:00Z`).getTime() - 24 * 60 * 60 * 1000),
        timeIn: new Date(new Date(`${manilaDate}T00:00:00Z`).getTime() - 16 * 60 * 60 * 1000),
        photoInKey: "attendance/a3-previous.png",
      },
    });
    expect(previousDay.id).toBeTruthy();
  });
});

describe("A8 fresh-database schema", () => {
  it("has the partial unique index for open attendance shifts", async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'AttendanceLog' AND indexname = 'AttendanceLog_one_open_per_student_day'
    `;
    expect(rows).toHaveLength(1);
  });
});

describe("P0 F8 duplicate simultaneous time-ins", () => {
  it("rejects duplicate concurrent Time-In and repeated Time-Out requests", async () => {
    const student = await createVerifiedStudent("timein");
    const batch = await batchA();
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
    const schedule = await prisma.schedule.findFirstOrThrow({
      where: { batchId: batch.id, startTime: "08:00" },
    });
    const cookie = await login(student.email);
    const shiftDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());

    const submit = (photo: Buffer) => {
      const form = new FormData();
      form.set("action", "TIME_IN");
      form.set("scheduleId", schedule.id);
      form.set("shiftDate", shiftDate);
      form.set("photo", new Blob([new Uint8Array(photo)], { type: "image/png" }), "p0.png");
      return api("/api/attendance", { method: "POST", body: form }, cookie);
    };

    const responses = await Promise.all([
      submit(uniquePhoto("f8-time-in-a")),
      submit(uniquePhoto("f8-time-in-b")),
    ]);
    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 409]);
    const open = await prisma.attendanceLog.count({
      where: { studentId: student.id, timeOut: null },
    });
    expect(open).toBe(1);

    const acceptedResponse = responses.find((res) => res.status === 201);
    expect(acceptedResponse).toBeDefined();
    const acceptedBody = await jsonBody(acceptedResponse!);
    const attendanceId = (acceptedBody.receipt as { id: string }).id;
    expect(attendanceId).toBeTruthy();

    const timeOut = (photo: Buffer) => {
      const form = new FormData();
      form.set("action", "TIME_OUT");
      form.set("attendanceId", attendanceId);
      form.set("photo", new Blob([new Uint8Array(photo)], { type: "image/png" }), "p0-time-out.png");
      return api("/api/attendance", { method: "POST", body: form }, cookie);
    };

    expect((await timeOut(uniquePhoto("f8-time-out-a", PNG_ALT))).status).toBe(200);
    expect((await timeOut(uniquePhoto("f8-time-out-b", PNG_ALT))).status).toBe(409);
    expect(await prisma.attendanceLog.count({ where: { studentId: student.id, timeOut: null } })).toBe(0);
  });
});

describe("C1 attendance photo integrity", () => {
  it("stores SHA-256 hashes and rejects reused Time-In and Time-Out photos with 400", async () => {
    const student = await createVerifiedStudent("photo-integrity");
    const batch = await batchA();
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
    const schedules = await prisma.schedule.findMany({
      where: { batchId: batch.id, isActive: true },
      orderBy: { label: "asc" },
    });
    expect(schedules.length).toBeGreaterThan(0);
    const schedule = schedules[0];
    const cookie = await login(student.email);
    const initialDuty = await api("/api/attendance/current-duty", { method: "GET" }, cookie);
    expect(initialDuty.status).toBe(200);
    const shiftDate = (await jsonBody(initialDuty)).shiftDate as string;
    const timeInPhoto = uniquePhoto("c1-time-in");
    const timeOutPhoto = uniquePhoto("c1-time-out", PNG_ALT);
    const submit = (
      action: "TIME_IN" | "TIME_OUT",
      photo: Buffer,
      attendanceId?: string,
      scheduleId = schedule.id
    ) => {
      const form = new FormData();
      form.set("action", action);
      form.set("photo", new Blob([new Uint8Array(photo)], { type: "image/png" }), `${action.toLowerCase()}.png`);
      if (action === "TIME_IN") {
        form.set("scheduleId", scheduleId);
        form.set("shiftDate", shiftDate);
      }
      if (attendanceId) form.set("attendanceId", attendanceId);
      return api("/api/attendance", { method: "POST", body: form }, cookie);
    };

    const timeIn = await submit("TIME_IN", timeInPhoto);
    expect(timeIn.status).toBe(201);
    const timeInBody = await jsonBody(timeIn);
    const attendanceId = (timeInBody.receipt as { id: string }).id;
    const storedIn = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: attendanceId } });
    expect(storedIn.photoInHash).toBe(createHash("sha256").update(timeInPhoto).digest("hex"));

    const reusedTimeInPhoto = await submit("TIME_OUT", timeInPhoto, attendanceId);
    expect(reusedTimeInPhoto.status).toBe(400);
    expect((await jsonBody(reusedTimeInPhoto)).error).toBe(
      "This photo was already used for an earlier Duty Shift. Take a fresh photo."
    );

    expect((await submit("TIME_OUT", timeOutPhoto, attendanceId)).status).toBe(200);
    const storedOut = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: attendanceId } });
    expect(storedOut.photoOutHash).toBe(createHash("sha256").update(timeOutPhoto).digest("hex"));
    expect((await submit("TIME_IN", timeOutPhoto)).status).toBe(400);

    for (const [index, remainingSchedule] of schedules.slice(1).entries()) {
      const extraTimeIn = uniquePhoto(`c1-extra-in-${index}`);
      const extraPunch = await submit("TIME_IN", extraTimeIn, undefined, remainingSchedule.id);
      expect(extraPunch.status).toBe(201);
      const extraAttendanceId = ((await jsonBody(extraPunch)).receipt as { id: string }).id;
      const extraTimeOut = uniquePhoto(`c1-extra-out-${index}`, PNG_ALT);
      expect((await submit("TIME_OUT", extraTimeOut, extraAttendanceId)).status).toBe(200);
    }

    const dutyRes = await api("/api/attendance/current-duty", { method: "GET" }, cookie);
    expect(dutyRes.status).toBe(200);
    const dutyBody = await jsonBody(dutyRes);
    expect(dutyBody).toMatchObject({
      creditedHours: expect.any(Number),
      pendingHours: expect.any(Number),
      allTasksAccepted: true,
    });
    expect(dutyBody.canTimeIn).toBe(false);
    expect(dutyBody.completedScheduleIds).toEqual(expect.arrayContaining(schedules.map(({ id }) => id)));

    const freshThirdPng = uniquePhoto("c1-repeat-shift");
    const repeatSameShift = await submit("TIME_IN", freshThirdPng, undefined, schedule.id);
    expect(repeatSameShift.status).toBe(409);
  });

  it("auto-approves clean completed shifts on Time-Out when enabled", async () => {
    const previousConfig = await prisma.systemConfig.upsert({
      where: { id: "singleton" },
      update: {},
      create: { id: "singleton" },
    });
    const student = await createVerifiedStudent("auto-approve");
    const batch = await batchA();
    await prisma.user.update({ where: { id: student.id }, data: { batchId: batch.id } });
    const now = Date.now();
    const log = await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        shiftDate: new Date(now - 60 * 60 * 1000),
        timeIn: new Date(now - 60 * 60 * 1000),
        photoInKey: "attendance/c1-auto-approve-in.png",
        isIrregular: false,
      },
    });
    await prisma.systemConfig.update({
      where: { id: "singleton" },
      data: { autoApproveCleanAttendance: true },
    });

    try {
      const form = new FormData();
      form.set("action", "TIME_OUT");
      form.set("attendanceId", log.id);
      form.set("photo", new Blob([new Uint8Array(uniquePhoto("c1-auto-out"))], { type: "image/png" }), "auto-approve-out.png");
      const response = await api("/api/attendance", { method: "POST", body: form }, await login(student.email));
      expect(response.status).toBe(200);

      const stored = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: log.id } });
      expect(stored.status).toBe("APPROVED");
      expect(stored.recordedMinutes).toBeGreaterThan(0);
      expect(stored.creditedMinutes).toBeGreaterThan(0);
      expect(stored.reviewedAt).not.toBeNull();
      expect(stored.reviewerRemarks).toBe("Auto-approved: clean scheduled shift");
      expect(await prisma.auditLog.findFirst({
        where: { action: "AUTO_APPROVED_CLEAN", entityType: "AttendanceLog", entityId: log.id },
      })).not.toBeNull();
    } finally {
      await prisma.systemConfig.update({
        where: { id: "singleton" },
        data: { autoApproveCleanAttendance: previousConfig.autoApproveCleanAttendance },
      });
    }
  });

  it("batch-approves only clean completed attendance in the coordinator's batches", async () => {
    const adminA = await prisma.user.findUniqueOrThrow({ where: { email: "coordinator@aclc-mandaue.edu.ph" } });
    const adminB = await prisma.user.findUniqueOrThrow({ where: { email: "techstaff@aclc-mandaue.edu.ph" } });
    const batchA = await prisma.batch.create({
      data: { name: `C1 clean A ${nextRun()}`, section: "C1-A", academicYear: "2026", technicalStaffId: adminA.id },
    });
    const batchB = await prisma.batch.create({
      data: { name: `C1 clean B ${nextRun()}`, section: "C1-B", academicYear: "2026", technicalStaffId: adminB.id },
    });
    const studentA = await createVerifiedStudent("clean-scope-a");
    const studentB = await createVerifiedStudent("clean-scope-b");
    await prisma.user.update({ where: { id: studentA.id }, data: { batchId: batchA.id } });
    await prisma.user.update({ where: { id: studentB.id }, data: { batchId: batchB.id } });
    const now = Date.now();
    const createLog = (studentId: string, batchId: string, shiftOffset: number, options: { irregular?: boolean; open?: boolean } = {}) =>
      prisma.attendanceLog.create({
        data: {
          studentId,
          batchId,
          shiftDate: new Date(now - shiftOffset * 24 * 60 * 60 * 1000),
          timeIn: new Date(now - 2 * 60 * 60 * 1000),
          timeOut: options.open ? null : new Date(now - 60 * 60 * 1000),
          photoInKey: `attendance/c1-clean-${nextRun()}.png`,
          recordedMinutes: 60,
          isIrregular: options.irregular ?? false,
        },
      });
    const clean = await createLog(studentA.id, batchA.id, 1);
    const irregular = await createLog(studentA.id, batchA.id, 2, { irregular: true });
    const open = await createLog(studentA.id, batchA.id, 3, { open: true });
    const otherCoordinator = await createLog(studentB.id, batchB.id, 1);
    const eligibleBefore = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM "AttendanceLog" a JOIN "Batch" b ON b.batch_id = a."batchId"
      WHERE b.technical_staff_id = ${adminA.id}
        AND a.status = 'PENDING' AND a."timeOut" IS NOT NULL AND a."isIrregular" = false
    `;

    const response = await api(
      "/api/admin/attendance/approve-clean",
      { method: "POST" },
      await login(adminA.email, "TechTrack@2026")
    );
    expect(response.status).toBe(200);
    expect(await jsonBody(response)).toEqual({ approvedCount: Number(eligibleBefore[0].count) });
    const results = await prisma.attendanceLog.findMany({
      where: { id: { in: [clean.id, irregular.id, open.id, otherCoordinator.id] } },
    });
    const byId = new Map(results.map((row) => [row.id, row]));
    expect(byId.get(clean.id)?.status).toBe("APPROVED");
    expect(byId.get(clean.id)?.reviewerId).toBe(adminA.id);
    expect(byId.get(clean.id)?.reviewerRemarks).toBe("Batch-approved: clean scheduled shift");
    expect(byId.get(clean.id)?.creditedMinutes).toBe(60);
    expect(byId.get(irregular.id)?.status).toBe("PENDING");
    expect(byId.get(open.id)?.status).toBe("PENDING");
    expect(byId.get(otherCoordinator.id)?.status).toBe("PENDING");
    expect(await prisma.auditLog.findFirst({
      where: { actorId: adminA.id, action: "APPROVE_CLEAN_BATCH", entityType: "AttendanceLogBatch" },
    })).not.toBeNull();
  });

  it("strips PNG tEXt/iTXt/eXIf metadata on upload and rejects zip-bomb XLSX imports", async () => {
    const { deflateRawSync } = await import("node:zlib");
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: "coordinator@aclc-mandaue.edu.ph" } });
    const adminCookie = await login(admin.email, "TechTrack@2026");

    // 1. Upload a PNG containing tEXt metadata and verify /api/files strips it.
    const cleanPng = buildUniquePng(`meta-check-${nextRun()}`);
    const textPayload = Buffer.from("Comment\0SECRET_GPS_COORDS");
    const textLen = Buffer.alloc(4);
    textLen.writeUInt32BE(textPayload.length, 0);
    const textChunk = Buffer.concat([textLen, Buffer.from("tEXt"), textPayload, Buffer.alloc(4)]);
    const dirtyPng = Buffer.concat([
      cleanPng.subarray(0, cleanPng.length - 12),
      textChunk,
      cleanPng.subarray(cleanPng.length - 12),
    ]);
    const uploadForm = new FormData();
    uploadForm.set("category", "messages");
    uploadForm.set("file", new Blob([new Uint8Array(dirtyPng)], { type: "image/png" }), "meta.png");
    const uploadRes = await api("/api/uploads", { method: "POST", body: uploadForm }, adminCookie);
    expect(uploadRes.status).toBe(200);
    const uploadJson = await jsonBody(uploadRes);
    const key = (uploadJson.file as { key: string }).key;
    const fileRes = await api(`/api/files/${key}`, {}, adminCookie);
    expect(fileRes.status).toBe(200);
    const storedBytes = Buffer.from(await fileRes.arrayBuffer());
    expect(storedBytes.includes(Buffer.from("SECRET_GPS_COORDS"))).toBe(false);
    expect(storedBytes.includes(Buffer.from("tEXt"))).toBe(false);

    // 2. Upload a small compressed ZIP whose decompressed size exceeds 16 MiB.
    const rawBomb = Buffer.alloc(17 * 1024 * 1024, 0x41);
    const compressed = deflateRawSync(rawBomb);
    const nameBuf = Buffer.from("xl/sharedStrings.xml");
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBomb.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBomb.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);

    const centralOffset = localHeader.length + nameBuf.length + compressed.length;
    const centralSize = centralHeader.length + nameBuf.length;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);

    const zipBomb = Buffer.concat([localHeader, nameBuf, compressed, centralHeader, nameBuf, eocd]);
    const importForm = new FormData();
    importForm.set("previewOnly", "true");
    importForm.set(
      "file",
      new Blob([new Uint8Array(zipBomb)], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      "bomb.xlsx"
    );
    const importRes = await api("/api/admin/students/import", { method: "POST", body: importForm }, adminCookie);
    expect(importRes.status).toBe(400);
    const importJson = await jsonBody(importRes);
    expect(String(importJson.error ?? "")).toContain("decompressed size limit");
  });
});
