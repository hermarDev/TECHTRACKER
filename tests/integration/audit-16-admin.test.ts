import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PrismaClient();
const baseUrl = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = "Audit16Student@2026";
const passwordHash = hashSync(password, 4);
const run = randomUUID().slice(0, 8);
// Keep this suite's client distinct from legacy suites sharing the loopback proxy.
const clientAddress = `2001:db8::${run.slice(0, 4)}:${run.slice(4)}`;
let superadminCookie: string;

function identity(label: string) {
  return {
    email: `audit16-${label}-${run}@test.aclc.edu.ph`,
    fullName: `Audit 16 ${label}`,
    studentIdNo: `AUDIT16-${label}-${run}`,
  };
}

function user(label: string, fields: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  return db.user.create({
    data: { ...identity(label), passwordHash, status: "ACTIVE", ...fields },
  });
}

function batchInput(label: string, technicalStaffId: string) {
  return { name: `Audit 16 ${label} ${run}`, section: "BSIT-4A", academicYear: "2026-2027", technicalStaffId };
}

function batch(label: string, technicalStaffId: string) {
  return db.batch.create({ data: batchInput(label, technicalStaffId) });
}

function api(path: string, cookie?: string, method = "GET", body?: object) {
  const headers = new Headers({ "x-forwarded-for": clientAddress });
  if (cookie) headers.set("cookie", cookie);
  if (body && !(body instanceof FormData)) headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body instanceof FormData ? body : JSON.stringify(body),
    redirect: "manual",
  });
}

async function login(email: string) {
  const response = await api("/api/auth/login", undefined, "POST", { email, password });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.match(/techtracker_session=[^;]+/)?.[0];
  expect(cookie).toBeDefined();
  return cookie!;
}

async function completeSetup(email: string) {
  const student = await db.user.findUniqueOrThrow({ where: { email } });
  expect(student.status).toBe("PENDING_VERIFICATION");
  expect(student.passwordHash).toBe("");
  const message = await db.emailOutbox.findFirstOrThrow({
    where: { toEmail: email, category: "VERIFICATION" },
  });
  const verification = message.body.match(/\/api\/auth\/verify\?token=([a-f0-9]+)/)?.[1];
  const reset = message.body.match(/\/reset-password\?token=([a-f0-9]+)/)?.[1];
  expect(verification).toBeTruthy();
  expect(reset).toBeTruthy();
  const token = await db.passwordResetToken.findFirstOrThrow({ where: { userId: student.id } });
  expect(token.tokenHash).toBe(createHash("sha256").update(reset!).digest("hex"));
  expect(token.expiresAt.getTime() - token.createdAt.getTime()).toBe(24 * 60 * 60 * 1000);
  const verificationResponse = await api(`/api/auth/verify?token=${verification}`);
  expect(verificationResponse.headers.get("location")).toContain("/login?verified=1");
  expect((await api("/api/auth/reset-password", undefined, "POST", {
    token: reset, password, confirmPassword: password,
  })).status).toBe(200);
  await login(email);
}

function attendance(studentId: string, batchId: string, day: string): Prisma.AttendanceLogCreateManyInput {
  return {
    studentId, batchId,
    shiftDate: new Date(`${day}T15:00:00Z`),
    timeIn: new Date(`${day}T01:00:00Z`),
    timeOut: new Date(`${day}T11:00:00Z`),
    photoInKey: "test-evidence",
    status: "APPROVED",
    recordedMinutes: 600,
    creditedMinutes: 600,
  };
}

beforeAll(async () => {
  const superadmin = await user("superadmin", { role: "SUPERADMIN" });
  superadminCookie = await login(superadmin.email);
});
afterAll(() => db.$disconnect());

describe("audit fixes for admin and superadmin", () => {
  it("rejects invalid passwords per row and provisions imported students with both setup links", async () => {
    const weak = identity("weak");
    const overlong = identity("overlong");
    const invited = identity("import-invite");
    const valid = identity("import-active");
    const rows = [[weak, "short"], [overlong, "é".repeat(37)], [invited, ""], [valid, password]] as const;
    const csv = [
      "email,studentIdNo,fullName,password",
      ...rows.map(([student, secret]) => [student.email, student.studentIdNo, student.fullName, secret].join(",")),
    ].join("\n");
    const form = new FormData();
    form.set("file", new Blob([csv], { type: "text/csv" }), "students.csv");
    const response = await api("/api/admin/students/import", superadminCookie, "POST", form);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.imported).toBe(2);
    expect(body.errors).toEqual([weak, overlong].map(({ email }) => ({
      row: expect.objectContaining({ email }),
      message: expect.stringContaining("72 UTF-8 bytes"),
      error: expect.stringContaining("72 UTF-8 bytes"),
    })));
    expect(body.errors.every(({ row }: { row: { password?: string } }) => row.password === undefined)).toBe(true);
    expect(await db.user.count({ where: { email: { in: [weak.email, overlong.email] } } })).toBe(0);
    await login(valid.email);
    await completeSetup(invited.email);
  });

  it("queues both setup links for a student created with a batch", async () => {
    const coordinator = await user("batch-invite", { role: "ADMIN" });
    const student = identity("wizard-invite");
    const response = await api("/api/admin/batches", superadminCookie, "POST", {
      batch: batchInput("invite", coordinator.id),
      schedule: { label: "Morning", startTime: "08:00", endTime: "12:00" },
      students: [student],
    });
    expect(response.status).toBe(201);
    const { batch: createdBatch } = await response.json();
    expect(await db.user.findUnique({ where: { email: student.email } })).toMatchObject({ batchId: createdBatch.id });
    await completeSetup(student.email);
  });

  it("requires Time-Out for approval and reserves UPHELD for historical rulings", async () => {
    const coordinator = await user("escalation", { role: "ADMIN" });
    const assignedBatch = await batch("escalation", coordinator.id);
    const student = await user("open-shift", { batchId: assignedBatch.id });
    const log = await db.attendanceLog.create({
      data: {
        ...attendance(student.id, assignedBatch.id, "2026-11-01"),
        timeOut: null, status: "ESCALATED", creditedMinutes: 0,
      },
    });
    const escalation = await db.escalationCase.create({
      data: {
        sourceType: "ATTENDANCE", sourceId: log.id, raisedById: student.id,
        studentId: student.id, summary: "Open shift", policyDetails: "Attendance review",
      },
    });
    const openShift = await api("/api/superadmin/escalations", superadminCookie, "PATCH", {
      id: escalation.id, status: "APPROVED", rulingNote: "Test ruling",
    });
    expect(openShift.status).toBe(400);
    expect(await openShift.json()).toMatchObject({ error: "Cannot approve an open shift without Time-Out." });

    const upheld = await api("/api/superadmin/escalations", superadminCookie, "PATCH", {
      id: escalation.id, status: "UPHELD", rulingNote: "Test historical ruling",
    });
    expect(upheld.status).toBe(400);
    expect(await upheld.json()).toMatchObject({ error: "Invalid escalation status" });
    expect(await db.escalationCase.findUnique({ where: { id: escalation.id } })).toMatchObject({ status: "OPEN" });
    expect(await db.attendanceLog.findUnique({ where: { id: log.id } })).toMatchObject({ creditedMinutes: 0, status: "ESCALATED" });
    await db.attendanceLog.update({ where: { id: log.id }, data: { timeOut: new Date("2026-11-01T11:00:00Z") } });
    const approved = await api("/api/superadmin/escalations", superadminCookie, "PATCH", {
      id: escalation.id, status: "APPROVED", rulingNote: "Shift now complete",
    });
    expect(approved.status).toBe(200);
  });

  it("allows only a documented rejection when the source Duty Shift is missing", async () => {
    const student = await user("missing-shift");
    const escalation = await db.escalationCase.create({
      data: {
        sourceType: "ATTENDANCE", sourceId: randomUUID(), raisedById: student.id,
        studentId: student.id, summary: "Missing Duty Shift", policyDetails: "Attendance review",
      },
    });
    const patch = (status: string, rulingNote: string) => api(
      "/api/superadmin/escalations", superadminCookie, "PATCH", { id: escalation.id, status, rulingNote },
    );

    const approval = await patch("APPROVED", "Approve the missing shift");
    expect(approval.status).toBe(400);
    expect(await approval.json()).toEqual({ error: "Source record missing" });
    expect((await patch("DISMISSED", "   ")).status).toBe(400);
    expect(await db.escalationCase.findUnique({ where: { id: escalation.id } })).toMatchObject({ status: "OPEN" });
    expect(await db.notification.count({ where: { userId: student.id, type: "ESCALATION" } })).toBe(0);

    const rejection = await patch("DISMISSED", "The source Duty Shift was deleted.");
    expect(rejection.status).toBe(200);
    expect(await rejection.json()).toMatchObject({ escalation: { id: escalation.id, status: "DISMISSED" } });
    expect(await db.notification.count({ where: { userId: student.id, type: "ESCALATION" } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityId: escalation.id, action: "ESCALATION_RULED" } })).toBe(1);

    const history = await db.escalationCase.create({
      data: {
        sourceType: "ATTENDANCE", sourceId: randomUUID(), raisedById: student.id,
        studentId: student.id, summary: "Historical ruling", policyDetails: "Attendance review", status: "UPHELD",
      },
    });
    const resolved = await api("/api/superadmin/escalations?status=UPHELD", superadminCookie);
    expect(resolved.status).toBe(200);
    expect((await resolved.json()).data).toContainEqual(expect.objectContaining({ id: history.id, status: "UPHELD" }));
  });

  it("paginates the unassigned directory while preserving default coordinator scope", async () => {
    const coordinator = await user("directory", { role: "ADMIN" });
    const otherCoordinator = await user("directory-peer", { role: "ADMIN" });
    const ownBatch = await batch("directory-own", coordinator.id);
    const otherBatch = await batch("directory-other", otherCoordinator.id);
    const program = `directory-${run}`;
    const ownStudent = await user("directory-own", { batchId: ownBatch.id, program });
    await user("directory-other", { batchId: otherBatch.id, program });
    const unassigned = await user("directory-unassigned", { program });
    const cookie = await login(coordinator.email);
    const url = `/api/admin/students?pageSize=1&program=${program}&status=ACTIVE`;
    for (const filter of ["", "&unassigned=false"]) {
      const listed = await api(url + filter, cookie);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ total: 1, data: [{ id: ownStudent.id }] });
    }
    for (const staffCookie of [cookie, superadminCookie]) {
      const listed = await api(url + "&unassigned=true", staffCookie);
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ total: 1, data: [{ id: unassigned.id, batchId: null }] });
    }
  });

  it("includes non-midnight attendance on dateTo and uses individual hour requirements in filtered batch progress", async () => {
    const coordinator = await user("reporting", { role: "ADMIN" });
    const assignedBatch = await batch("reporting", coordinator.id);
    const roster = { batchId: assignedBatch.id, section: "BSIT-4A", program: "BSIT" };
    const lowTarget = await user("low-target", { ...roster, requiredHours: 8 });
    const highTarget = await user("high-target", { ...roster, requiredHours: 12 });
    const filtered = await user("filtered-target", { ...roster, program: "BSCS", requiredHours: 1 });
    const date = "2026-11-02";
    await db.attendanceLog.createMany({
      data: [
        attendance(lowTarget.id, assignedBatch.id, date),
        attendance(highTarget.id, assignedBatch.id, date),
        attendance(highTarget.id, assignedBatch.id, "2026-11-03"),
        attendance(filtered.id, assignedBatch.id, date),
      ],
    });
    const config = await db.systemConfig.findUniqueOrThrow({ where: { id: "singleton" } });
    await db.systemConfig.update({ where: { id: "singleton" }, data: { requiredPreOjtHours: 80 } });
    try {
      const cookie = await login(coordinator.email);
      const response = await api(
        `/api/admin/reports?type=duty-hours&batchId=${assignedBatch.id}&dateFrom=${date}&dateTo=${date}&section=BSIT-4A&program=BSIT`,
        cookie,
      );
      expect(response.status).toBe(200);
      const result = await response.json();
      expect(result).toMatchObject({
        total: 2,
        batchDutyProgress: [
          { batchId: assignedBatch.id, totalStudents: 2, avgHours: 10, completedCount: 1, targetHours: 80 },
        ],
      });
      expect(result.data).toHaveLength(2);
    } finally {
      await db.systemConfig.update({
        where: { id: "singleton" }, data: { requiredPreOjtHours: config.requiredPreOjtHours },
      });
    }
  });

  it("enforces room capacity and active, correctly typed assignees", async () => {
    const admin = await user("room-admin", { role: "ADMIN" });
    const student = await user("room-student");
    const inactiveAdmin = await user("room-inactive-admin", { role: "ADMIN", status: "DEACTIVATED" });
    const inactiveStudent = await user("room-inactive-student", { status: "SUSPENDED" });
    const endpoint = "/api/superadmin/rooms";
    const room = { name: `Audit 16 room ${run}`, building: "Engineering", capacity: 2 };
    const units = [{ unitCode: "PC-1" }, { unitCode: "PC-2" }, { unitCode: "PC-3" }];
    expect((await api(endpoint, superadminCookie, "POST", { ...room, units })).status).toBe(409);
    expect(await db.labRoom.findUnique({ where: { name: room.name } })).toBeNull();
    expect((await api(endpoint, superadminCookie, "POST", { ...room, assignedAdminId: inactiveAdmin.id })).status).toBe(404);

    const created = await api(endpoint, superadminCookie, "POST", {
      ...room, assignedAdminId: admin.id, assignedStudentId: student.id, units: units.slice(0, 1),
    });
    expect(created.status).toBe(201);
    const { room: { id } } = await created.json();
    for (const [fields, status] of [
      [{ assignedStudentId: inactiveStudent.id }, 404],
      [{ assignedAdminId: 1 }, 400],
      [{ assignedStudentId: [] }, 400],
      [{ newUnits: units.slice(1) }, 409],
    ] as const) {
      expect((await api(endpoint, superadminCookie, "PATCH", { id, ...fields })).status).toBe(status);
    }
    expect(await db.labRoom.findUnique({ where: { id } })).toMatchObject({
      assignedAdminId: admin.id, assignedStudentId: student.id,
    });
    const raced = await Promise.all(units.slice(1).map((unit) =>
      api(endpoint, superadminCookie, "PATCH", { id, newUnits: [unit] }),
    ));
    expect(raced.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(await db.computerUnit.count({ where: { roomId: id } })).toBe(2);
    const cleared = await api(endpoint, superadminCookie, "PATCH", {
      id, assignedAdminId: null, assignedStudentId: null,
    });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ room: { assignedAdminId: null, assignedStudentId: null } });
  });

  it("revokes existing admin and student sessions through reactivation", async () => {
    const staff = await user("status-staff", { role: "ADMIN" });
    const studentBatch = await batch("status-batch", staff.id);
    for (const role of ["ADMIN", "STUDENT"] as const) {
      const account = await user(`status-${role.toLowerCase()}`, {
        role,
        ...(role === "STUDENT" ? { batchId: studentBatch.id } : {}),
      });
      const cookie = await login(account.email);
      const endpoint = role === "ADMIN" ? "/api/superadmin/admins" : "/api/admin/students";
      const restrictedStatus = role === "ADMIN" ? "DEACTIVATED" : "SUSPENDED";
      for (const status of [restrictedStatus, restrictedStatus, "ACTIVE"]) {
        expect((await api(endpoint, superadminCookie, "PATCH", { id: account.id, status })).status).toBe(200);
      }
      expect((await api("/api/auth/me", cookie)).status).toBe(401);
      expect(await db.user.findUnique({ where: { id: account.id } })).toMatchObject({
        status: "ACTIVE", tokenVersion: account.tokenVersion + 1,
      });
      await login(account.email);
    }
  });

  it("validates the target batch and coordinator before writing", async () => {
    const student = await user("batch-member");
    const missing = randomUUID();
    const endpoint = "/api/admin/students";
    expect((await api(endpoint, superadminCookie, "PATCH", { id: student.id, batchId: missing })).status).toBe(404);
    expect((await api(endpoint, superadminCookie, "PATCH", { id: student.id, batchId: 1 })).status).toBe(400);
    const inactive = await user("batch-inactive", { role: "ADMIN", status: "DEACTIVATED" });
    for (const coordinator of [missing, student.id, inactive.id]) {
      const batch = batchInput("invalid", coordinator);
      expect((await api("/api/admin/batches", superadminCookie, "POST", batch)).status).toBe(404);
      expect((await api("/api/admin/batches", superadminCookie, "POST", {
        batch, schedule: { label: "Morning", startTime: "08:00", endTime: "12:00" },
      })).status).toBe(404);
    }
    const malformed = { ...batchInput("invalid", missing), technicalStaffId: 1 };
    expect((await api("/api/admin/batches", superadminCookie, "POST", malformed)).status).toBe(400);
    expect((await api("/api/admin/batches", superadminCookie, "POST", {
      batch: malformed, schedule: { label: "Morning", startTime: "08:00", endTime: "12:00" },
    })).status).toBe(400);
    const coordinator = await user("batch-move", { role: "ADMIN" });
    const destination = await batch("batch-move", coordinator.id);
    expect((await api(endpoint, superadminCookie, "PATCH", {
      id: student.id, batchId: destination.id, program: "BSIT", section: "BSIT-4A",
    })).status).toBe(200);
    expect(await db.user.findUnique({ where: { id: student.id } })).toMatchObject({
      batchId: destination.id, program: "BSIT", section: "BSIT-4A",
    });
  });

  it("returns untruncated and coordinator-scoped overview metrics and seven Manila days", async () => {
    const coordinator = await user("overview", { role: "ADMIN" });
    const peer = await user("overview-peer", { role: "ADMIN" });
    const ownBatch = await batch("overview", coordinator.id);
    const peerBatch = await batch("overview-peer", peer.id);
    const student = await user("overview-student", { batchId: ownBatch.id });
    const peerStudent = await user("overview-peer-student", { batchId: peerBatch.id });
    const date = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const previousDay = new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10);
    await db.attendanceLog.createMany({
      data: [
        ...Array.from({ length: 260 }, () => attendance(student.id, ownBatch.id, date)),
        { ...attendance(student.id, ownBatch.id, date), status: "PENDING", recordedMinutes: 120, creditedMinutes: 0 },
        { ...attendance(student.id, ownBatch.id, date), status: "ESCALATED", recordedMinutes: 180, creditedMinutes: 0, timeOut: null },
        attendance(peerStudent.id, peerBatch.id, date),
      ],
    });
    const room = await db.labRoom.create({
      data: { name: `Audit 16 overview room ${run}`, building: "Engineering", assignedAdminId: coordinator.id },
    });
    await db.computerUnit.create({ data: { roomId: room.id, unitCode: "PC-1", condition: "NEEDS_REPAIR" } });
    await db.inspection.create({ data: { roomId: room.id, inspectorId: student.id } });
    await db.task.create({
      data: {
        title: "Overview task", instructions: "Check the assigned unit", deadline: new Date(),
        batchId: ownBatch.id, createdById: coordinator.id,
        assignments: { create: { studentId: student.id, status: "SUBMITTED" } },
      },
    });

    const endpoint = "/api/admin/overview";
    const response = await api(endpoint, await login(coordinator.email));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      studentsTotal: 1, studentsPending: 0, batchesTotal: 1,
      attendancePending: 1, attendanceEscalated: 1, dutyHours: 2605, creditedHours: 2600, pendingHours: 5,
      tasksTotal: 1, tasksPendingReview: 1, assignmentsTotal: 1,
      inspectionsTotal: 1, inspectionsPendingReview: 1, defectRooms: 1, flaggedUnits: 1,
      batchDutyProgress: [{ batchId: ownBatch.id, totalStudents: 1, completedCount: 0, avgHours: 2600 }],
    });
    expect(body.dailyActivity).toHaveLength(7);
    expect(body.dailyActivity[5]).toEqual({ date: previousDay, completed: 0, open: 0, hours: 0 });
    expect(body.dailyActivity[6]).toEqual({ date, completed: 260, open: 0, hours: 2600 });
    const global = await api(endpoint, superadminCookie);
    expect(global.status).toBe(200);
    expect((await global.json()).batchDutyProgress).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchId: ownBatch.id }), expect.objectContaining({ batchId: peerBatch.id }),
    ]));
    expect((await api(endpoint, await login(student.email))).status).toBe(403);
  });
});
