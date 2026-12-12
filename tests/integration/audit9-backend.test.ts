import "dotenv/config";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient, type Prisma, type Role } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, expect, it, vi } from "vitest";
import { buildUniquePng } from "./png-fixture";

vi.setConfig({ testTimeout: 25_000 });

const db = new PrismaClient();
const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = randomUUID();
const passwordHash = hash(password, 10);
const users: string[] = [];
const batches: string[] = [];
const conversations: string[] = [];
const importedEmails: string[] = [];

async function api(path: string, cookie?: string, method = "GET", body?: object) {
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body && !(body instanceof FormData)) headers.set("content-type", "application/json");
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
}

async function actor(role: Role, batchId?: string) {
  const email = `audit9-${randomUUID()}@example.test`;
  const user = await db.user.create({
    data: { role, batchId, email, fullName: "Audit 9 Fixture", passwordHash: await passwordHash, status: "ACTIVE" },
  });
  users.push(user.id);
  const login = await api("/api/auth/login", undefined, "POST", { email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie).toMatch(/^techtracker_session=/);
  return { ...user, cookie: cookie! };
}

async function batch(technicalStaffId: string) {
  const result = await db.batch.create({
    data: { technicalStaffId, name: `Audit 9 ${randomUUID()}`, section: "A", academicYear: "2026-2027" },
  });
  batches.push(result.id);
  return result;
}

function photoForm(field: string) {
  const form = new FormData();
  const bytes = new Uint8Array(buildUniquePng(randomUUID()));
  form.set(field, new Blob([bytes], { type: "image/png" }), "evidence.png");
  return form;
}

function manilaDay(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(date);
}

function shiftStamp(day: string, hr: string) {
  return new Date(`${day}T${hr}:00+08:00`);
}

async function scheduleFixture(startTime = "08:00", endTime = "17:00") {
  const staff = await actor("ADMIN");
  const group = await batch(staff.id);
  const student = await actor("STUDENT", group.id);
  const schedule = await db.schedule.create({ data: { batchId: group.id, label: "Shift", startTime, endTime } });
  return { staff, group, student, schedule };
}

function correct(id: string, cookie: string, timeIn: Date, timeOut: Date | null) {
  return api(`/api/attendance/${id}/correct`, cookie, "POST", { timeIn, timeOut, correctionReason: "Verified time" });
}

async function waitForRowLock(tx: Prisma.TransactionClient) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const [result] = await tx.$queryRaw<{ blocked: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity a WHERE pg_backend_pid() = ANY(pg_blocking_pids(a.pid))
      ) AS blocked`;
    if (result.blocked) return;
    await delay(25);
  }
  throw new Error("Import did not wait for the held row");
}

afterAll(async () => {
  const noticeLinks = conversations.map((id) => `/messages?conversationId=${id}`);
  await db.notification.deleteMany({ where: { OR: [{ userId: { in: users } }, { link: { in: noticeLinks } }] } });
  await db.conversation.deleteMany({ where: { id: { in: conversations } } });
  await db.attendanceLog.deleteMany({ where: { batchId: { in: batches } } });
  await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
  await db.user.deleteMany({ where: { email: { in: importedEmails } } });
  await db.user.updateMany({ where: { id: { in: users } }, data: { batchId: null } });
  await db.batch.deleteMany({ where: { id: { in: batches } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

it("moves Batch chat, Evidence and fresh notifications to the assigned Technical Staff", async () => {
  const oldStaff = await actor("ADMIN");
  const newStaff = await actor("ADMIN");
  const head = await actor("SUPERADMIN");
  const group = await batch(oldStaff.id);
  const student = await actor("STUDENT", group.id);
  const chat = await db.conversation.create({
    data: { type: "BATCH", batchId: group.id, members: { create: [{ userId: oldStaff.id }, { userId: head.id }] } },
  });
  const direct = await db.conversation.create({
    data: { type: "DIRECT", members: { create: [{ userId: oldStaff.id }, { userId: head.id }] } },
  });
  conversations.push(chat.id, direct.id);
  const detail = `/api/messages?conversationId=${chat.id}`;
  const send = `/api/messages/${chat.id}`;
  const upload = await api("/api/uploads", student.cookie, "POST", photoForm("file"));
  expect(upload.status).toBe(200);
  const { file } = await upload.json();
  const sent = await api(send, student.cookie, "POST", {
    body: "Batch Evidence",
    attachmentKey: file.key,
    attachmentName: file.name,
    attachmentMime: file.mime,
    attachmentSize: file.size,
  });
  expect(sent.status).toBe(201);
  expect((await api(detail, oldStaff.cookie)).status).toBe(200);
  expect((await api(`/api/files/${file.key}`, oldStaff.cookie)).status).toBe(200);
  const link = `/messages?conversationId=${chat.id}`;
  expect(await db.notification.count({ where: { userId: oldStaff.id, link } })).toBe(1);
  await db.notification.updateMany({ where: { link }, data: { isRead: true } });

  await db.batch.update({ where: { id: group.id }, data: { technicalStaffId: newStaff.id } });

  const oldList = await (await api("/api/messages", oldStaff.cookie)).json();
  expect.soft(oldList.conversations.map(({ id }: { id: string }) => id)).toEqual([direct.id]);
  expect.soft((await api(detail, oldStaff.cookie)).status).toBe(403);
  expect.soft((await api(send, oldStaff.cookie, "POST", { body: "Former staff" })).status).toBe(403);
  expect.soft((await api(`/api/files/${file.key}`, oldStaff.cookie)).status).toBe(404);
  expect.soft((await api(detail, newStaff.cookie)).status).toBe(200);
  expect.soft((await api(`/api/files/${file.key}`, newStaff.cookie)).status).toBe(200);
  expect.soft((await api(detail, head.cookie)).status).toBe(200);
  expect.soft((await api(send, student.cookie, "POST", { body: "Fresh notice" })).status).toBe(201);
  expect.soft(await db.notification.count({ where: { userId: oldStaff.id, link, isRead: false } })).toBe(0);
  expect.soft(await db.notification.count({ where: { userId: newStaff.id, link, isRead: false } })).toBe(1);
  expect.soft((await api(send, newStaff.cookie, "POST", { body: "Assigned staff" })).status).toBe(201);
}, 25_000);

it("serializes Student import authorization against concurrent Batch reassignment", async () => {
  const oldStaff = await actor("ADMIN");
  const newStaff = await actor("ADMIN");
  const group = await batch(oldStaff.id);
  const email = `audit9-import-${randomUUID()}@example.test`;
  importedEmails.push(email);
  const form = new FormData();
  form.set("batchId", group.id);
  form.set("file", new Blob([
    `email,studentIdNo,fullName,password\n${email},${randomUUID()},Import Student,${password}\n`,
  ], { type: "text/csv" }), "students.csv");

  let pending: Promise<Response> | undefined;
  try {
    await db.$transaction(async (tx) => {
      // Hold the Batch row so either the authority lock or the insert's foreign key check waits.
      await tx.$queryRaw`SELECT batch_id FROM "Batch" WHERE batch_id = ${group.id} FOR UPDATE`;
      pending = api("/api/admin/students/import", oldStaff.cookie, "POST", form);
      await waitForRowLock(tx);
      await tx.batch.update({ where: { id: group.id }, data: { technicalStaffId: newStaff.id } });
    }, { timeout: 12_000 });
  } finally {
    if (pending) {
      expect.soft((await pending).status).toBe(403);
      expect.soft(await db.user.count({ where: { email } })).toBe(0);
    }
  }
}, 25_000);

it("checks the overwritten Student's current Batch after waiting for their row", async () => {
  const oldStaff = await actor("ADMIN");
  const newStaff = await actor("ADMIN");
  const destination = await batch(oldStaff.id);
  const outOfScope = await batch(newStaff.id);
  const student = await actor("STUDENT", destination.id);
  const form = new FormData();
  form.set("batchId", destination.id);
  form.set("duplicateResolution", "overwrite");
  form.set("file", new Blob([
    `email,studentIdNo,fullName,password\n${student.email},${randomUUID()},Overwrite Name,${password}\n`,
  ], { type: "text/csv" }), "students.csv");
  let pending: Promise<Response> | undefined;
  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT user_id FROM "User" WHERE user_id=${student.id} FOR UPDATE`;
      pending = api("/api/admin/students/import", oldStaff.cookie, "POST", form);
      await waitForRowLock(tx);
      await tx.user.update({ where: { id: student.id }, data: { batchId: outOfScope.id } });
    }, { timeout: 12_000 });
  } finally {
    if (pending) {
      const response = await pending;
      expect(response.status).toBe(200);
      const result = await response.json();
      expect.soft(result.imported).toBe(0);
      expect.soft(result.errors[0]?.error).toBe("Student is outside your Technical Staff Scope");
      const stored = await db.user.findUniqueOrThrow({ where: { id: student.id } });
      expect.soft(stored.batchId).toBe(outOfScope.id);
      expect.soft(stored.fullName).toBe(student.fullName);
    }
  }
}, 25_000);

it("keeps the original Manila Duty Shift date and permits a late Time-Out correction", async () => {
  const { staff, group, student, schedule } = await scheduleFixture();
  const today = manilaDay();
  const yesterday = manilaDay(new Date(Date.now() - 86_400_000));
  const original = await db.attendanceLog.create({
    data: {
      studentId: student.id, batchId: group.id, scheduleId: schedule.id,
      shiftDate: new Date(yesterday), timeIn: shiftStamp(yesterday, "08:00"),
      timeOut: shiftStamp(yesterday, "17:00"), photoInKey: "attendance/fixture.png",
      status: "APPROVED", recordedMinutes: 540, creditedMinutes: 540,
    },
  });
  const start = shiftStamp(yesterday, "00:00");
  for (const timeIn of [new Date(start.getTime() - 1000), shiftStamp(today, "00:00")]) {
    const timeOut = new Date(timeIn.getTime() + 3_600_000);
    const response = await correct(original.id, staff.cookie, timeIn, timeOut);
    expect.soft(response.status).toBe(400);
    expect.soft(await response.json()).toMatchObject({ error: expect.stringMatching(/original Manila Duty Shift date/i) });
    expect.soft(await db.attendanceLog.findUniqueOrThrow({ where: { id: original.id } })).toEqual(original);
  }
  expect.soft(await db.auditLog.count({ where: { entityId: original.id } })).toBe(0);
  expect.soft(await db.notification.count({ where: { userId: student.id } })).toBe(0);
  const current = await (await api("/api/attendance/current-duty", student.cookie)).json();
  expect.soft(current.completedScheduleIds).not.toContain(schedule.id);
  const history = await (await api("/api/attendance", student.cookie)).json();
  expect.soft(history.items.find(({ id }: { id: string }) => id === original.id).shiftDate.slice(0, 10)).toBe(yesterday);
  const lateTimeOut = shiftStamp(today, "00:01");
  for (const timeIn of [`${yesterday}T00:00:00+08:00`, start.toISOString()]) {
    const response = await api(`/api/attendance/${original.id}/correct`, staff.cookie, "POST", {
      timeIn, timeOut: lateTimeOut, correctionReason: "Verified late Time-Out",
    });
    expect(response.status).toBe(200);
    const { attendance } = await response.json();
    expect.soft(attendance.shiftDate.slice(0, 10)).toBe(yesterday);
    expect.soft(Date.parse(attendance.timeIn)).toBe(start.getTime());
    expect.soft(Date.parse(attendance.timeOut)).toBe(lateTimeOut.getTime());
    expect.soft(attendance.recordedMinutes).toBe(540);
  }
  const removeTimeOut = await correct(original.id, staff.cookie, start, null);
  expect(removeTimeOut.status).toBe(400);
  expect(await removeTimeOut.json()).toMatchObject({ error: "Approved attendance must retain Time-Out." });
});

it("preserves the historical credit window after editing the logical Schedule", async () => {
  const { staff, group, student, schedule } = await scheduleFixture();
  const yesterday = manilaDay(new Date(Date.now() - 86_400_000));
  const original = await db.attendanceLog.create({
    data: {
      studentId: student.id, batchId: group.id, scheduleId: schedule.id,
      shiftDate: new Date(yesterday), timeIn: shiftStamp(yesterday, "08:00"),
      timeOut: shiftStamp(yesterday, "17:01"), photoInKey: "attendance/fixture.png",
      status: "APPROVED", recordedMinutes: 540, creditedMinutes: 540,
    },
  });
  expect((await api(`/api/admin/batches/${group.id}`, staff.cookie, "PATCH", {
    schedule: { id: schedule.id, startTime: "08:00", endTime: "12:00" },
  })).status).toBe(200);
  const correction = await correct(original.id, staff.cookie, shiftStamp(yesterday, "08:00"), shiftStamp(yesterday, "17:00"));
  expect(correction.status).toBe(200);
  const { attendance } = await correction.json();
  expect(attendance.creditedMinutes).toBe(540);
  expect(attendance.scheduleId).toBe(schedule.id);
});

it("returns stored Duty Shift Time-Out only within attendance scope", async () => {
  const { staff, group, student } = await scheduleFixture();
  const outsider = await actor("STUDENT");
  const unaffiliatedStaff = await actor("ADMIN");
  const head = await actor("SUPERADMIN");
  const day = manilaDay();
  const timeOut = shiftStamp(day, "17:00");
  const record = await db.attendanceLog.create({
    data: {
      studentId: student.id, batchId: group.id, shiftDate: new Date(day),
      timeIn: shiftStamp(day, "08:00"), timeOut, status: "APPROVED", photoInKey: "attendance/fixture.png",
    },
  });
  for (const actorCookie of [student.cookie, staff.cookie, head.cookie]) {
    const read = await api(`/api/attendance/${record.id}`, actorCookie);
    expect(read.status).toBe(200);
    expect(read.headers.get("cache-control")).toBe("private, no-store");
    const { attendance } = await read.json();
    expect(attendance).toEqual({ id: record.id, status: "APPROVED", timeOut: expect.any(String) });
    expect(Date.parse(attendance.timeOut)).toBe(timeOut.getTime());
  }
  for (const actorCookie of [outsider.cookie, unaffiliatedStaff.cookie]) {
    expect((await api(`/api/attendance/${record.id}`, actorCookie)).status).toBe(404);
  }
  expect((await api(`/api/attendance/${randomUUID()}`, student.cookie)).status).toBe(404);
  expect((await api(`/api/attendance/${record.id}`)).status).toBe(401);
}, 25_000);

it("uses the Time-In Schedule window for Time-Out after a Schedule edit", async () => {
  const { staff, group, student, schedule } = await scheduleFixture();
  const form = photoForm("photo");
  form.set("action", "TIME_IN");
  form.set("scheduleId", schedule.id);
  form.set("shiftDate", manilaDay());
  const punch = await api("/api/attendance", student.cookie, "POST", form);
  expect(punch.status).toBe(201);
  const { attendance: { id } } = await punch.json();

  // Advance elapsed duty time without depending on the local test-run hour.
  const yesterday = manilaDay(new Date(Date.now() - 86_400_000));
  await db.attendanceLog.update({
    where: { id },
    data: { timeIn: shiftStamp(yesterday, "08:00"), shiftDate: new Date(yesterday) },
  });
  expect((await api(`/api/admin/batches/${group.id}`, staff.cookie, "PATCH", {
    schedule: { id: schedule.id, startTime: "08:00", endTime: "12:00" },
  })).status).toBe(200);
  const out = photoForm("photo");
  out.set("action", "TIME_OUT");
  out.set("attendanceId", id);
  const timedOut = await api("/api/attendance", student.cookie, "POST", out);
  expect(timedOut.status).toBe(200);
  expect((await timedOut.json()).attendance.recordedMinutes).toBe(540);
});

it("rejects overlapping and duplicate corrections without moving either record", async () => {
  const { staff, group, student, schedule } = await scheduleFixture();
  const day = manilaDay();
  const otherSchedule = await db.schedule.create({
    data: { batchId: group.id, label: "Other Shift", startTime: "10:00", endTime: "14:00" },
  });
  async function record(date: string, start: string, end: string, scheduleId: string) {
    return db.attendanceLog.create({
      data: { studentId: student.id, batchId: group.id, scheduleId, shiftDate: new Date(date),
        timeIn: shiftStamp(date, start), timeOut: shiftStamp(date, end), photoInKey: "attendance/fixture.png" },
    });
  }
  const existing = await record(day, "08:00", "09:00", schedule.id);
  const original = await record(day, "11:00", "12:00", schedule.id);
  const overlapping = await record(day, "13:00", "14:00", otherSchedule.id);
  const duplicate = await correct(original.id, staff.cookie, shiftStamp(day, "10:00"), shiftStamp(day, "11:00"));
  const overlap = await correct(overlapping.id, staff.cookie, shiftStamp(day, "08:30"), shiftStamp(day, "09:30"));
  expect.soft(duplicate.status).toBe(409);
  expect.soft(overlap.status).toBe(409);
  for (const { id, timeIn } of [existing, original, overlapping]) {
    expect.soft((await db.attendanceLog.findUniqueOrThrow({ where: { id } })).timeIn).toEqual(timeIn);
  }
  expect((await correct(overlapping.id, staff.cookie, shiftStamp(day, "09:00"), shiftStamp(day, "10:00"))).status).toBe(200);
});

it("keeps open-shift warnings and live-duty indicators on the original window", async () => {
  const { staff, group, student, schedule } = await scheduleFixture("00:00", "23:59");
  const today = manilaDay();
  const before = await (await api("/api/attendance/current-duty", student.cookie)).json();
  const minute = Math.floor((Date.parse(before.serverTime) + 8 * 3_600_000) / 60_000) % 1440;
  const form = photoForm("photo");
  form.set("action", "TIME_IN");
  form.set("scheduleId", schedule.id);
  form.set("shiftDate", today);
  const punch = await api("/api/attendance", student.cookie, "POST", form);
  expect(punch.status).toBe(201);
  const { attendance: { id } } = await punch.json();
  const replacement = minute > 5 ? { startTime: "00:00", endTime: "00:01" } : { startTime: "23:58", endTime: "23:59" };
  expect((await api(`/api/admin/batches/${group.id}`, staff.cookie, "PATCH", {
    schedule: { id: schedule.id, ...replacement, graceMinutes: 0 },
  })).status).toBe(200);
  const current = await (await api("/api/attendance/current-duty", student.cookie)).json();
  expect(current.warning).toBeNull();
  expect(current.openSession.id).toBe(id);
  expect(current.schedules).toContainEqual(expect.objectContaining(replacement));
  const live = await (await api("/api/admin/live-duty", staff.cookie)).json();
  expect(live.items.find(({ attendanceId }: { attendanceId: string }) => attendanceId === id)).toEqual(
    expect.objectContaining({
      isOverdueTimeOut: false,
      schedule: expect.objectContaining({ id: schedule.id, startTime: "00:00", endTime: "23:59", graceMinutes: 15 }),
    }),
  );
});

it("backfills only missing linked windows and preserves credit on repeated runs", async () => {
  const { group, student, schedule } = await scheduleFixture();
  const day = manilaDay();
  const fixture = {
    studentId: student.id, batchId: group.id, shiftDate: new Date(day), photoInKey: "attendance/fixture.png",
    timeIn: shiftStamp(day, "08:00"), timeOut: shiftStamp(day, "17:00"),
    status: "APPROVED" as const, recordedMinutes: 540, creditedMinutes: 540,
  };
  const linked = await db.attendanceLog.create({ data: { ...fixture, scheduleId: schedule.id } });
  const unscheduled = await db.attendanceLog.create({ data: fixture });
  const sql = await readFile(new URL("../../prisma/sql/backfill_attendance_schedule_windows.sql", import.meta.url), "utf8");
  await db.$executeRawUnsafe(sql);
  await db.schedule.update({ where: { id: schedule.id }, data: { endTime: "12:00" } });
  await db.$executeRawUnsafe(sql);
  const rows = await db.$queryRaw`
    SELECT "scheduleStartTime", "scheduleEndTime", "scheduleGraceMinutes", "recordedMinutes", "creditedMinutes"
    FROM "AttendanceLog" WHERE attendance_log_id IN (${linked.id}, ${unscheduled.id})
    ORDER BY "scheduleId" NULLS LAST`;
  expect(rows).toEqual([
    { scheduleStartTime: "08:00", scheduleEndTime: "17:00", scheduleGraceMinutes: 15, recordedMinutes: 540, creditedMinutes: 540 },
    { scheduleStartTime: null, scheduleEndTime: null, scheduleGraceMinutes: null, recordedMinutes: 540, creditedMinutes: 540 },
  ]);
});
