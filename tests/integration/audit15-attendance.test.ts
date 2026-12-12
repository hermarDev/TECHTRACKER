import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient, type Role } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, expect, it } from "vitest";
import { buildUniquePng } from "./png-fixture";

const db = new PrismaClient();
const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = randomUUID();
const passwordHash = hash(password, 10);
const users: string[] = [];
const batches: string[] = [];

async function api(path: string, cookie?: string, method = "GET", body?: object) {
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body && !(body instanceof FormData)) headers.set("content-type", "application/json");
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
}

async function account(role: Role, batchId?: string) {
  const email = `audit15-a-${randomUUID()}@example.test`;
  const user = await db.user.create({
    data: { role, batchId, email, fullName: "Attendance Fixture", passwordHash: await passwordHash, status: "ACTIVE" },
  });
  users.push(user.id);
  return user;
}

async function actor(role: Role, batchId?: string) {
  const user = await account(role, batchId);
  const login = await api("/api/auth/login", undefined, "POST", { email: user.email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie).toMatch(/^techtracker_session=/);
  return { ...user, cookie: cookie! };
}

async function batch(technicalStaffId: string) {
  const group = await db.batch.create({
    data: { technicalStaffId, name: `Audit 15 ${randomUUID()}`, section: "A", academicYear: "2026-2027" },
  });
  batches.push(group.id);
  return group;
}

async function punch(cookie: string, fields: Record<string, string>) {
  const form = new FormData();
  const bytes = new Uint8Array(buildUniquePng(randomUUID()));
  form.set("photo", new Blob([bytes], { type: "image/png" }), "evidence.png");
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return api("/api/attendance", cookie, "POST", form);
}

afterAll(async () => {
  await db.notification.deleteMany({ where: { userId: { in: users } } });
  await db.attendanceLog.deleteMany({ where: { batchId: { in: batches } } });
  await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
  await db.task.deleteMany({ where: { createdById: { in: users } } });
  await db.user.updateMany({ where: { id: { in: users } }, data: { batchId: null } });
  await db.batch.deleteMany({ where: { id: { in: batches } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

it("closes Time-In for an inactive Batch while allowing existing Time-Out", async () => {
  const staff = await actor("ADMIN");
  const group = await batch(staff.id);
  const closing = await actor("STUDENT", group.id);
  const stale = await actor("STUDENT", group.id);
  const schedule = await db.schedule.create({
    data: { batchId: group.id, label: "Duty", startTime: "00:00", endTime: "23:59" },
  });
  const current = "/api/attendance/current-duty";
  const openPage = await api(current, stale.cookie);
  expect(openPage.status).toBe(200);
  const { canTimeIn, shiftDate } = await openPage.json();
  expect(canTimeIn).toBe(true);
  const timeIn = { action: "TIME_IN", scheduleId: schedule.id, shiftDate };
  const opened = await punch(closing.cookie, timeIn);
  expect(opened.status).toBe(201);
  const { receipt } = await opened.json();

  await db.batch.update({ where: { id: group.id }, data: { isActive: false } });
  const inactive = await api(current, stale.cookie);
  expect(inactive.status).toBe(200);
  expect.soft(await inactive.json()).toMatchObject({ canTimeIn: false, schedules: [] });
  expect.soft((await punch(stale.cookie, timeIn)).status).toBe(409);
  const history = await api("/api/attendance", stale.cookie);
  expect(history.status).toBe(200);
  expect.soft((await history.json()).items).toEqual([]);

  const open = await api(current, closing.cookie);
  expect(open.status).toBe(200);
  expect(await open.json()).toMatchObject({ canTimeIn: false, canTimeOut: true, openSession: { id: receipt.id } });
  const closed = await punch(closing.cookie, { action: "TIME_OUT", attendanceId: receipt.id });
  expect(closed.status).toBe(200);
  expect(await closed.json()).toMatchObject({ attendance: { timeOut: expect.any(String) }, currentDuty: { canTimeIn: false, canTimeOut: false } });
}, 25_000);

it("rechecks corrected times against the historical Schedule before either bulk approval", async () => {
  const staff = await actor("ADMIN");
  const group = await batch(staff.id);
  const student = await actor("STUDENT", group.id);
  const schedule = await db.schedule.create({
    data: { batchId: group.id, label: "Duty", startTime: "08:15", endTime: "17:00", graceMinutes: 15 },
  });

  async function record(day: string, irregularReason?: string) {
    return db.attendanceLog.create({
      data: {
        studentId: student.id, batchId: group.id, scheduleId: schedule.id,
        shiftDate: new Date(day), timeIn: new Date(`${day}T08:00:00+08:00`),
        timeOut: new Date(`${day}T12:00:00+08:00`), photoInKey: "attendance/fixture.png",
        recordedMinutes: 240, isIrregular: Boolean(irregularReason), irregularReason,
        scheduleStartTime: "08:00", scheduleEndTime: "12:00", scheduleGraceMinutes: 15,
      },
    });
  }
  const selected = await record("2026-01-10");
  const clean = await record("2026-01-11");
  const marked = await record("2026-01-12", "Unverified Evidence");

  async function correct(id: string, timeIn: string, timeOut: string) {
    const response = await api(`/api/attendance/${id}/correct`, staff.cookie, "POST", {
      timeIn, timeOut, correctionReason: "Checked duty record",
    });
    expect(response.status).toBe(200);
    return (await response.json()).attendance;
  }

  expect.soft(await correct(selected.id, "2026-01-10T08:16:00+08:00", "2026-01-10T12:00:00+08:00"))
    .toMatchObject({ isIrregular: true, irregularReason: expect.stringContaining("Late Time-In after 08:00") });
  expect.soft(await correct(clean.id, "2026-01-11T08:00:00+08:00", "2026-01-11T12:16:00+08:00"))
    .toMatchObject({ isIrregular: true, irregularReason: expect.stringContaining("Time-Out outside schedule window"), recordedMinutes: 240 });
  expect.soft(await correct(marked.id, "2026-01-12T08:16:00+08:00", "2026-01-12T12:00:00+08:00"))
    .toMatchObject({ isIrregular: true, irregularReason: expect.stringContaining("Late Time-In after 08:00") });
  expect.soft(await correct(marked.id, "2026-01-12T08:00:00+08:00", "2026-01-12T12:00:00+08:00"))
    .toMatchObject({ isIrregular: true, irregularReason: "Unverified Evidence" });

  const bulk = "/api/admin/attendance";
  const picked = await api(`${bulk}/approve-selected`, staff.cookie, "POST", { ids: [selected.id] });
  expect.soft(picked.status).toBe(409);
  expect.soft(await picked.json()).toMatchObject({
    nonQualifying: [{ id: selected.id, reason: "Irregular shift requires individual review" }],
  });
  const automatic = await api(`${bulk}/approve-clean`, staff.cookie, "POST");
  expect(automatic.status).toBe(200);
  expect.soft(await automatic.json()).toEqual({ approvedCount: 0 });
  const history = await api("/api/attendance", student.cookie);
  expect(history.status).toBe(200);
  expect.soft((await history.json()).items).toEqual(expect.arrayContaining(
    [selected, clean, marked].map(({ id }) => expect.objectContaining({ id, status: "PENDING", creditedMinutes: 0 })),
  ));
}, 25_000);

it("matches Accreditation PDF eligibility for current and historical Technical Staff Scope", async () => {
  const staff = await actor("ADMIN");
  const formerStaff = await actor("ADMIN");
  const head = await actor("SUPERADMIN");
  const current = await batch(staff.id);
  const former = await batch(formerStaff.id);
  const transferred = await account("STUDENT", former.id);
  const ready = await account("STUDENT", current.id);
  const rosterName = `Audit 15 ${randomUUID()}`;
  await db.user.updateMany({
    where: { id: { in: [transferred.id, ready.id] } },
    data: { fullName: rosterName, requiredHours: 1 },
  });

  async function credit(studentId: string, batchId: string, minutes: number) {
    return db.attendanceLog.create({
      data: {
        studentId, batchId, status: "APPROVED", creditedMinutes: minutes, recordedMinutes: minutes,
        shiftDate: new Date("2026-01-15"), timeIn: new Date("2026-01-15T08:00:00+08:00"),
        timeOut: new Date(Date.parse("2026-01-15T08:00:00+08:00") + minutes * 60_000),
        photoInKey: "attendance/fixture.png",
      },
    });
  }
  await credit(transferred.id, former.id, 60);
  await db.user.update({ where: { id: transferred.id }, data: { batchId: current.id } });
  const currentShift = await credit(transferred.id, current.id, 30);
  await credit(ready.id, current.id, 60);

  async function check(cookie: string, studentId: string, minutes: number, pdfStatus: number) {
    const [list, pdf] = await Promise.all([
      api(`/api/attendance?search=${encodeURIComponent(rosterName)}`, cookie),
      api(`/api/attendance/accreditation-pdf?studentId=${studentId}`, cookie),
    ]);
    expect(list.status).toBe(200);
    const { items } = await list.json();
    const matching = items.filter((item: { studentId: string }) => item.studentId === studentId);
    expect(matching.length).toBeGreaterThan(0);
    for (const item of matching) {
      expect.soft(item.student).toMatchObject({
        creditedMinutes: minutes, requiredMinutes: 60, accreditationEligible: pdfStatus === 200,
      });
    }
    expect.soft(pdf.status).toBe(pdfStatus);
    if (pdfStatus === 200) {
      expect.soft(pdf.headers.get("content-type")).toBe("application/pdf");
      expect.soft(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString()).toBe("%PDF");
    }
  }

  await check(staff.cookie, transferred.id, 30, 409);
  await check(formerStaff.cookie, transferred.id, 60, 404);
  await check(head.cookie, transferred.id, 90, 200);
  await check(staff.cookie, ready.id, 60, 200);

  await db.attendanceLog.update({ where: { id: currentShift.id }, data: { creditedMinutes: 60 } });
  const task = await db.task.create({
    data: {
      title: "Outstanding Task", instructions: "Submit work", batchId: former.id,
      createdById: formerStaff.id, deadline: new Date("2027-01-15"),
      assignments: { create: { studentId: transferred.id } },
    },
  });
  await check(staff.cookie, transferred.id, 60, 409);
  await db.taskAssignment.update({
    where: { taskId_studentId: { taskId: task.id, studentId: transferred.id } }, data: { status: "ACCEPTED" },
  });
  await check(staff.cookie, transferred.id, 60, 200);
  await db.user.update({ where: { id: transferred.id }, data: { status: "SUSPENDED" } });
  await check(staff.cookie, transferred.id, 60, 409);
}, 25_000);
