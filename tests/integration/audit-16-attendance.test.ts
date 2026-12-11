import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const prisma = new PrismaClient();
const scheduleFields = { label: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: 15 };
let batchId: string;
let passwordHash: string;
let coordinatorCookie: string;

async function login(email: string) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.160" },
    body: JSON.stringify({ email, password: "TechTrack@2026" }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie).toMatch(/^techtracker_session=/);
  return cookie!;
}

async function studentFixture() {
  const student = await prisma.user.create({
    data: {
      email: `audit-16-${randomUUID()}@test.aclc.edu.ph`,
      passwordHash,
      fullName: "Audit 16 Attendance Student",
      status: "ACTIVE",
      batchId,
    },
  });
  return { studentId: student.id, cookie: await login(student.email) };
}

async function punch(cookie: string, fields: Record<string, string>) {
  const photo = await sharp(randomBytes(12), { raw: { width: 2, height: 2, channels: 3 } })
    .png()
    .toBuffer();
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  body.set("photo", new Blob([new Uint8Array(photo)], { type: "image/png" }), "punch.png");
  return fetch(`${BASE}/api/attendance`, { method: "POST", headers: { cookie }, body });
}

async function currentDuty(cookie: string) {
  const response = await fetch(`${BASE}/api/attendance/current-duty`, { headers: { cookie } });
  expect(response.status).toBe(200);
  return response.json();
}

beforeAll(async () => {
  const coordinator = await prisma.user.findUniqueOrThrow({
    where: { email: "coordinator@aclc-mandaue.edu.ph" },
  });
  const batch = await prisma.batch.create({
    data: {
      name: `Audit 16 Attendance ${randomUUID()}`,
      section: "Audit 16",
      academicYear: "2026-2027",
      technicalStaffId: coordinator.id,
    },
  });
  batchId = batch.id;
  passwordHash = coordinator.passwordHash;
  coordinatorCookie = await login(coordinator.email);
});

afterAll(async () => {
  try {
    if (batchId) {
      await prisma.$transaction([
        prisma.escalationCase.deleteMany({ where: { student: { batchId } } }),
        prisma.user.deleteMany({ where: { batchId } }),
        prisma.batch.delete({ where: { id: batchId } }),
      ]);
    }
  } finally {
    await prisma.$disconnect();
  }
});

describe("Audit 16 attendance", () => {
  it("caps a late Time-Out at the scheduled hours without adding grace", async () => {
    const { studentId, cookie } = await studentFixture();
    const schedule = await prisma.schedule.create({ data: { ...scheduleFields, batchId } });
    // A previous date puts Time-Out beyond grace regardless of the test runner's clock.
    const yesterday = new Date(Date.now() - 86_400_000);
    const manilaDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(yesterday);
    const shiftDate = new Date(`${manilaDay}T00:00:00.000Z`);
    const log = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        scheduleId: schedule.id,
        shiftDate,
        timeIn: shiftDate,
        photoInKey: "attendance/seed-timein.png",
      },
    });

    const response = await punch(cookie, { action: "TIME_OUT", attendanceId: log.id });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      attendance: { id: log.id, recordedHours: 4, isIrregular: true },
    });
  });

  it.each(["ESCALATED", "REJECTED"])("allows a same-day Time-In after an open punch is %s", async (status) => {
    const { cookie, studentId } = await studentFixture();
    const schedule = await prisma.schedule.create({ data: { ...scheduleFields, batchId } });
    const { shiftDate } = await currentDuty(cookie);
    const timeIn = { action: "TIME_IN", shiftDate, scheduleId: schedule.id };
    const first = await punch(cookie, timeIn);
    expect(first.status).toBe(201);
    const { attendance } = await first.json();
    const escalation = status === "ESCALATED";
    const transition = await fetch(
      `${BASE}/api/attendance/${attendance.id}/${escalation ? "escalate" : "review"}`,
      {
        method: "POST",
        headers: { cookie: coordinatorCookie, "content-type": "application/json" },
        body: JSON.stringify(escalation
          ? { summary: "Needs coordinator review", policyDetails: "Open punch dispute" }
          : { status, remarks: "Rejected open punch" }),
      },
    );
    expect(transition.status).toBe(escalation ? 201 : 200);
    expect(await currentDuty(cookie)).toMatchObject({ openSession: null, canTimeIn: true, canTimeOut: false });

    const replacement = await punch(cookie, timeIn);
    expect(replacement.status).toBe(201);
    const { receipt } = await replacement.json();
    expect(receipt.id).not.toBe(attendance.id);
    expect(await currentDuty(cookie)).toMatchObject({
      openSession: { id: receipt.id, scheduleId: schedule.id, shiftDate },
      canTimeIn: false,
      canTimeOut: true,
    });
    const liveDuty = await fetch(`${BASE}/api/admin/live-duty`, {
      headers: { cookie: coordinatorCookie },
    });
    expect(liveDuty.status).toBe(200);
    const { items }: { items: { attendanceId: string; student: { id: string } }[] } = await liveDuty.json();
    expect(items.filter((item) => item.student.id === studentId)).toMatchObject([
      { attendanceId: receipt.id },
    ]);
    expect((await punch(cookie, timeIn)).status).toBe(409);
    expect(await prisma.attendanceLog.findMany({ where: { studentId, timeOut: null } })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: attendance.id, status }),
        expect.objectContaining({ id: receipt.id, status: "PENDING" }),
      ]),
    );
  });

  it("includes an inactive schedule's metadata on a historical attendance page", async () => {
    const { studentId, cookie } = await studentFixture();
    const schedule = await prisma.schedule.create({
      data: { ...scheduleFields, batchId, isActive: false },
    });
    const log = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        scheduleId: schedule.id,
        shiftDate: new Date("2026-11-26T00:00:00.000Z"),
        timeIn: new Date("2026-11-26T00:00:00.000Z"),
        timeOut: new Date("2026-11-26T04:00:00.000Z"),
        photoInKey: "attendance/seed-timein.png",
      },
    });

    const response = await fetch(`${BASE}/api/attendance?pageSize=1`, { headers: { cookie } });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.items).toMatchObject([{
      id: log.id,
      scheduleId: schedule.id,
      schedule: {
        id: schedule.id,
        ...scheduleFields,
        batchId,
        isActive: false,
        createdAt: expect.any(String),
      },
    }]);
    expect(Date.parse(result.items[0].schedule.createdAt)).toBe(schedule.createdAt.getTime());
    expect(result.schedules).not.toContainEqual(expect.objectContaining({ id: schedule.id }));
  });

  it("atomically approves qualifying selected shifts and rejects 409 when any shift is open or irregular", async () => {
    const { studentId } = await studentFixture();
    const cleanA = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        shiftDate: new Date("2026-11-20T00:00:00.000Z"),
        timeIn: new Date("2026-11-20T00:00:00.000Z"),
        timeOut: new Date("2026-11-20T04:00:00.000Z"),
        recordedMinutes: 240,
        photoInKey: "attendance/a.png",
      },
    });
    const openShift = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        shiftDate: new Date("2026-11-21T00:00:00.000Z"),
        timeIn: new Date("2026-11-21T00:00:00.000Z"),
        timeOut: null,
        photoInKey: "attendance/open.png",
      },
    });
    const irregularShift = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        shiftDate: new Date("2026-11-22T00:00:00.000Z"),
        timeIn: new Date("2026-11-22T00:00:00.000Z"),
        timeOut: new Date("2026-11-22T02:00:00.000Z"),
        recordedMinutes: 120,
        isIrregular: true,
        photoInKey: "attendance/irr.png",
      },
    });

    const conflictRes = await fetch(`${BASE}/api/admin/attendance/approve-selected`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: coordinatorCookie },
      body: JSON.stringify({ ids: [cleanA.id, openShift.id, irregularShift.id] }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = await conflictRes.json();
    expect(conflictBody.nonQualifying).toHaveLength(2);
    // All-or-nothing: cleanA must remain PENDING
    const cleanAfterConflict = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: cleanA.id } });
    expect(cleanAfterConflict.status).toBe("PENDING");

    const okRes = await fetch(`${BASE}/api/admin/attendance/approve-selected`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: coordinatorCookie },
      body: JSON.stringify({ ids: [cleanA.id] }),
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ approvedCount: 1, ids: [cleanA.id] });
    const cleanAfterOk = await prisma.attendanceLog.findUniqueOrThrow({ where: { id: cleanA.id } });
    expect(cleanAfterOk.status).toBe("APPROVED");
    expect(cleanAfterOk.creditedMinutes).toBe(240);
  });

  it("exposes student completion eligibility on GET /api/attendance per ADR 0003", async () => {
    const { studentId, cookie } = await studentFixture();
    await prisma.user.update({ where: { id: studentId }, data: { requiredHours: 2 } });
    const shift = await prisma.attendanceLog.create({
      data: {
        studentId,
        batchId,
        shiftDate: new Date("2026-11-23T00:00:00.000Z"),
        timeIn: new Date("2026-11-23T00:00:00.000Z"),
        timeOut: new Date("2026-11-23T02:00:00.000Z"),
        recordedMinutes: 120,
        creditedMinutes: 120,
        status: "APPROVED",
        photoInKey: "attendance/done.png",
      },
    });
    const res = await fetch(`${BASE}/api/attendance?pageSize=5`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = await res.json();
    const row = data.items.find((item: { id: string }) => item.id === shift.id);
    expect(row.student).toMatchObject({
      creditedMinutes: 120,
      requiredMinutes: 120,
      accreditationEligible: true,
    });
  });
});
