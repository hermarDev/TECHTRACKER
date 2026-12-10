import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BASE = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const PASSWORD = "TechTrack@2026";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const prisma = new PrismaClient();

function uniquePng(): Buffer {
  const data = Buffer.from(`Note\0${randomUUID()}`);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const chunk = Buffer.concat([length, Buffer.from("tEXt"), data, Buffer.alloc(4)]);
  return Buffer.concat([PNG.subarray(0, PNG.length - 12), chunk, PNG.subarray(PNG.length - 12)]);
}

let technicalStaffId: string;
let coordinatorCookie: string;
let otherCoordinatorId: string;
let otherCoordinatorCookie: string;
let passwordHash: string;

const batchIds: string[] = [];
const scheduleIds: string[] = [];
const studentIds: string[] = [];
const technicalStaffIds: string[] = [];
const attendanceIds: string[] = [];
const taskIds: string[] = [];

function manilaDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(date);
}

async function login(email: string) {
  const response = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
    },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie).toMatch(/^techtracker_session=/);
  return cookie!;
}

async function api(pathname: string, init: RequestInit = {}, cookie?: string) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  if (typeof init.body === "string" && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return fetch(`${BASE}${pathname}`, { ...init, headers });
}

async function createBatch(label: string, ownerId: string) {
  const batch = await prisma.batch.create({
    data: {
      name: `Audit attendance ${label} ${randomUUID()}`,
      section: `ATT-${randomUUID().slice(0, 8)}`,
      academicYear: "2026-2027",
      isActive: true,
      technicalStaffId: ownerId,
    },
  });
  batchIds.push(batch.id);
  return batch;
}

async function createStudent(label: string, batchId: string) {
  const student = await prisma.user.create({
    data: {
      email: `audit-${randomUUID().slice(0, 8)}@test.aclc.edu.ph`,
      passwordHash,
      fullName: `Audit Attendance ${label}`,
      status: "ACTIVE",
      batchId,
    },
  });
  studentIds.push(student.id);
  return student;
}

async function createSchedule(
  batchId: string,
  label: string,
  startTime = "08:00",
  endTime = "12:00",
) {
  const schedule = await prisma.schedule.create({
    data: { batchId, label, startTime, endTime, graceMinutes: 15, isActive: true },
  });
  scheduleIds.push(schedule.id);
  return schedule;
}

async function createOpenShift(
  studentId: string,
  batchId: string,
  scheduleId: string,
  shiftDate: Date,
) {
  const attendance = await prisma.attendanceLog.create({
    data: {
      studentId,
      batchId,
      scheduleId,
      shiftDate,
      timeIn: shiftDate,
      photoInKey: "attendance/seed-timein.png",
      status: "PENDING",
    },
  });
  attendanceIds.push(attendance.id);
  return attendance;
}

async function punchTimeIn(cookie: string, scheduleId: string, shiftDate: string) {
  const photo = uniquePng();
  const body = new FormData();
  body.set("action", "TIME_IN");
  body.set("scheduleId", scheduleId);
  body.set("shiftDate", shiftDate);
  body.set("photo", new Blob([new Uint8Array(photo)], { type: "image/png" }), "punch.png");
  return fetch(`${BASE}/api/attendance`, {
    method: "POST",
    headers: { cookie },
    body,
  });
}

beforeAll(async () => {
  const coordinator = await prisma.user.findUniqueOrThrow({
    where: { email: "coordinator@aclc-mandaue.edu.ph" },
  });
  const otherCoordinator = await prisma.user.findUniqueOrThrow({
    where: { email: "techstaff@aclc-mandaue.edu.ph" },
  });
  technicalStaffId = coordinator.id;
  otherCoordinatorId = otherCoordinator.id;
  passwordHash = coordinator.passwordHash;
  coordinatorCookie = await login(coordinator.email);
  otherCoordinatorCookie = await login(otherCoordinator.email);
});

afterAll(async () => {
  try {
    if (attendanceIds.length) {
      await prisma.attendanceLog.deleteMany({ where: { id: { in: attendanceIds } } });
    }
    if (taskIds.length) {
      await prisma.taskAssignment.deleteMany({ where: { taskId: { in: taskIds } } });
      await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    }
    if (scheduleIds.length) {
      await prisma.schedule.deleteMany({ where: { id: { in: scheduleIds } } });
    }
    if (studentIds.length) {
      await prisma.user.deleteMany({ where: { id: { in: studentIds } } });
    }
    if (batchIds.length) {
      await prisma.batch.deleteMany({ where: { id: { in: batchIds } } });
    }
    if (technicalStaffIds.length) {
      await prisma.user.deleteMany({ where: { id: { in: technicalStaffIds } } });
    }
  } finally {
    await prisma.$disconnect();
  }
});

describe("attendance schedule scoping", () => {
  it("limits GET /api/attendance schedules to the caller's Coordinator Scope", async () => {
    const ownBatch = await createBatch("scope-own", technicalStaffId);
    const otherBatch = await createBatch("scope-other", otherCoordinatorId);
    const ownSchedule = await createSchedule(ownBatch.id, `Own ${randomUUID()}`);
    const otherSchedule = await createSchedule(otherBatch.id, `Other ${randomUUID()}`);

    const ownResponse = await api("/api/attendance", {}, coordinatorCookie);
    expect(ownResponse.status).toBe(200);
    const ownBody = (await ownResponse.json()) as {
      schedules: Array<{ id: string }>;
    };
    const ownIds = ownBody.schedules.map((schedule) => schedule.id);
    expect(ownIds).toContain(ownSchedule.id);
    expect(ownIds).not.toContain(otherSchedule.id);

    const otherResponse = await api("/api/attendance", {}, otherCoordinatorCookie);
    expect(otherResponse.status).toBe(200);
    const otherBody = (await otherResponse.json()) as {
      schedules: Array<{ id: string }>;
    };
    const otherIds = otherBody.schedules.map((schedule) => schedule.id);
    expect(otherIds).toContain(otherSchedule.id);
    expect(otherIds).not.toContain(ownSchedule.id);
  });
});

describe("live-duty filtered summary", () => {
  it("derives summary counts from the same filtered set as items", async () => {
    const isolatedCoordinator = await prisma.user.create({
      data: {
        email: `audit-live-duty-${randomUUID()}@test.aclc.edu.ph`,
        passwordHash,
        fullName: "Audit Live Duty Coordinator",
        role: "ADMIN",
        status: "ACTIVE",
      },
    });
    technicalStaffIds.push(isolatedCoordinator.id);
    const isolatedCookie = await login(isolatedCoordinator.email);
    const batch = await createBatch("live-duty", isolatedCoordinator.id);
    const activeStudent = await createStudent("live-active", batch.id);
    const idleStudent = await createStudent("live-idle", batch.id);
    const priorStudent = await createStudent("live-prior", batch.id);
    const activeLabel = `Active ${randomUUID()}`;
    const idleLabel = `Idle ${randomUUID()}`;
    const priorLabel = `Prior ${randomUUID()}`;
    const activeSchedule = await createSchedule(batch.id, activeLabel);
    const idleSchedule = await createSchedule(batch.id, idleLabel);
    const priorSchedule = await createSchedule(batch.id, priorLabel);

    const today = manilaDay();
    const priorDay = manilaDay(new Date(Date.now() - 86_400_000));
    await createOpenShift(activeStudent.id, batch.id, activeSchedule.id, new Date(`${today}T08:00:00.000Z`));
    await createOpenShift(idleStudent.id, batch.id, idleSchedule.id, new Date(`${today}T09:00:00.000Z`));
    await createOpenShift(priorStudent.id, batch.id, priorSchedule.id, new Date(`${priorDay}T08:00:00.000Z`));

    const task = await prisma.task.create({
      data: {
        title: `Live duty task ${randomUUID()}`,
        instructions: "Filtered summary regression fixture",
        deadline: new Date("2026-12-31T00:00:00.000Z"),
        batchId: batch.id,
        createdById: technicalStaffId,
        targetLab: "Lab 1",
      },
    });
    taskIds.push(task.id);
    await prisma.taskAssignment.create({
      data: { taskId: task.id, studentId: activeStudent.id, status: "IN_PROGRESS" },
    });

    const scheduleResponse = await api(
      `/api/admin/live-duty?scheduleLabel=${encodeURIComponent(activeLabel)}`,
      {},
      isolatedCookie,
    );
    expect(scheduleResponse.status).toBe(200);
    const scheduleBody = (await scheduleResponse.json()) as {
      summary: {
        onDutyTotal: number;
        priorDayOpenCount: number;
        activeTodayCount: number;
        idleCount: number;
        bySchedule: Array<{ label: string; count: number }>;
      };
      items: Array<{ student: { id: string } }>;
    };
    expect(scheduleBody.items.map((item) => item.student.id)).toEqual([activeStudent.id]);
    expect(scheduleBody.summary).toMatchObject({
      onDutyTotal: 1,
      priorDayOpenCount: 0,
      activeTodayCount: 1,
      idleCount: 0,
    });
    expect(scheduleBody.summary.bySchedule).toEqual([{ label: activeLabel, count: 1 }]);

    const idleResponse = await api("/api/admin/live-duty?idleOnly=true", {}, isolatedCookie);
    expect(idleResponse.status).toBe(200);
    const idleBody = (await idleResponse.json()) as {
      summary: {
        onDutyTotal: number;
        priorDayOpenCount: number;
        activeTodayCount: number;
        idleCount: number;
        bySchedule: Array<{ label: string; count: number }>;
      };
      items: Array<{ student: { id: string } }>;
    };
    expect(idleBody.items.map((item) => item.student.id).sort()).toEqual(
      [idleStudent.id, priorStudent.id].sort(),
    );
    expect(idleBody.summary).toMatchObject({
      onDutyTotal: 2,
      priorDayOpenCount: 1,
      activeTodayCount: 1,
      idleCount: 2,
    });
    expect(idleBody.summary.bySchedule).toEqual(
      expect.arrayContaining([
        { label: idleLabel, count: 1 },
        { label: priorLabel, count: 1 },
      ]),
    );
    expect(idleBody.summary.bySchedule).toHaveLength(2);

    const priorResponse = await api("/api/admin/live-duty?scope=prior", {}, isolatedCookie);
    expect(priorResponse.status).toBe(200);
    const priorBody = (await priorResponse.json()) as {
      summary: { onDutyTotal: number; priorDayOpenCount: number; activeTodayCount: number };
      items: Array<{ student: { id: string } }>;
    };
    expect(priorBody.items.map((item) => item.student.id)).toEqual([priorStudent.id]);
    expect(priorBody.summary).toMatchObject({
      onDutyTotal: 1,
      priorDayOpenCount: 1,
      activeTodayCount: 0,
    });
  });
});

describe("completed shift date comparison", () => {
  it("matches completedScheduleIds and duplicate Time-In by Manila calendar date", async () => {
    const batch = await createBatch("completed-date", technicalStaffId);
    const student = await createStudent("completed-date", batch.id);
    const schedule = await createSchedule(batch.id, `Completed ${randomUUID()}`);
    const studentCookie = await login(student.email);

    const dutyResponse = await api("/api/attendance/current-duty", {}, studentCookie);
    expect(dutyResponse.status).toBe(200);
    const duty = (await dutyResponse.json()) as { shiftDate: string };

    const storedShiftDate = new Date(`${duty.shiftDate}T12:34:56.000Z`);
    const attendance = await prisma.attendanceLog.create({
      data: {
        studentId: student.id,
        batchId: batch.id,
        scheduleId: schedule.id,
        shiftDate: storedShiftDate,
        timeIn: storedShiftDate,
        timeOut: new Date(storedShiftDate.getTime() + 4 * 3_600_000),
        photoInKey: "attendance/seed-timein.png",
        status: "APPROVED",
        recordedMinutes: 240,
        creditedMinutes: 240,
      },
    });
    attendanceIds.push(attendance.id);

    const completedResponse = await api("/api/attendance/current-duty", {}, studentCookie);
    expect(completedResponse.status).toBe(200);
    const completed = (await completedResponse.json()) as {
      completedScheduleIds: string[];
      canTimeIn: boolean;
    };
    expect(completed.completedScheduleIds).toContain(schedule.id);
    expect(completed.canTimeIn).toBe(false);

    const duplicate = await punchTimeIn(
      studentCookie,
      schedule.id,
      new Date(`${duty.shiftDate}T00:30:00+08:00`).toISOString(),
    );
    expect(duplicate.status).toBe(409);
  });
});

describe("batch schedule time validation", () => {
  it("rejects malformed and overnight times on create and update", async () => {
    const invalidRanges = [
      { startTime: "8:00", endTime: "12:00" },
      { startTime: "08:00", endTime: "12:60" },
      { startTime: "24:00", endTime: "25:00" },
      { startTime: "08:00", endTime: "08:00" },
      { startTime: "22:00", endTime: "06:00" },
    ];
    for (const [index, times] of invalidRanges.entries()) {
      const response = await api(
        "/api/admin/batches",
        {
          method: "POST",
          body: JSON.stringify({
            batch: {
              name: `Audit invalid schedule ${index} ${randomUUID()}`,
              section: "BSIT-4A",
              academicYear: "2026-2027",
            },
            schedule: { label: "Morning", ...times, graceMinutes: 15 },
          }),
        },
        coordinatorCookie,
      );
      expect(response.status).toBe(400);
    }

    const validResponse = await api(
      "/api/admin/batches",
      {
        method: "POST",
        body: JSON.stringify({
          batch: {
            name: `Audit valid schedule ${randomUUID()}`,
            section: "BSIT-4A",
            academicYear: "2026-2027",
          },
          schedule: {
            label: "Morning",
            startTime: "08:00",
            endTime: "12:00",
            graceMinutes: 15,
          },
        }),
      },
      coordinatorCookie,
    );
    expect(validResponse.status).toBe(201);
    const validBody = (await validResponse.json()) as { batch: { id: string } };
    batchIds.push(validBody.batch.id);

    for (const schedule of [
      { startTime: "bad", endTime: "12:00" },
      { startTime: "22:00", endTime: "06:00" },
    ]) {
      const response = await api(
        `/api/admin/batches/${validBody.batch.id}`,
        { method: "PATCH", body: JSON.stringify({ schedule }) },
        coordinatorCookie,
      );
      expect(response.status).toBe(400);
    }
  });
});