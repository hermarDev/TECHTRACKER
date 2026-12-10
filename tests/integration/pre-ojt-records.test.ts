import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const prisma = new PrismaClient();
const api = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const fixture = randomUUID();
const studentId = `${fixture}-student`;
const otherStudentId = `${fixture}-other`;
const otherCoordinatorId = `${fixture}-coordinator`;
const batchId = `${fixture}-batch`;
const otherBatchId = `${fixture}-old-batch`;
const dutyId = `${fixture}-duty`;
const otherDutyId = `${fixture}-old-duty`;
const taskId = `${fixture}-task`;
const otherTaskId = `${fixture}-old-task`;
const assignmentId = `${fixture}-assignment`;
const staffRemark = "Private staff-only remark";
const date = new Date("2026-11-09T00:00:00Z");
const timeIn = new Date("2026-11-09T01:00:00Z");
const timeOut = new Date("2026-11-09T06:00:00Z");
let studentCookie: string;
let coordinatorCookie: string;
let ownerCookie: string;

async function login(email: string) {
  const response = await fetch(`${api}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "TechTrack@2026" }),
  });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";")[0];
}

function record(kind: string, cookie?: string, selected?: string) {
  const query = selected === undefined ? "" : `?${new URLSearchParams({ studentId: selected })}`;
  return fetch(`${api}/api/pre-ojt-records/${kind}${query}`, { headers: cookie ? { cookie } : undefined });
}

beforeAll(async () => {
  const coordinator = await prisma.user.findUniqueOrThrow({ where: { email: "coordinator@aclc-mandaue.edu.ph" } });
  const demoStudent = await prisma.user.findUniqueOrThrow({ where: { email: "edrich.bardilas@student.aclc.edu.ph" } });
  const email = `${fixture}@example.test`;
  await prisma.$transaction(async (tx) => {
    await tx.user.create({ data: { id: otherCoordinatorId, email: `coordinator-${email}`, fullName: "Other coordinator", role: "ADMIN", status: "ACTIVE", passwordHash: coordinator.passwordHash } });
    await tx.batch.createMany({ data: [
      { id: batchId, name: batchId, section: "A", technicalStaffId: coordinator.id, academicYear: "2026-2027" },
      { id: otherBatchId, name: otherBatchId, section: "B", technicalStaffId: otherCoordinatorId, academicYear: "2026-2027" },
    ] });
    await tx.user.createMany({ data: [
      { id: studentId, email, fullName: "Printable Student", status: "ACTIVE", passwordHash: demoStudent.passwordHash, batchId, requiredHours: 5 },
      { id: otherStudentId, email: `other-${email}`, fullName: "Other Student", status: "ACTIVE", passwordHash: demoStudent.passwordHash, batchId: otherBatchId },
    ] });
    const shift = { studentId, shiftDate: date, timeIn, timeOut, photoInKey: "private-evidence", recordedMinutes: 300, creditedMinutes: 300, status: "APPROVED" } as const;
    await tx.attendanceLog.createMany({ data: [
      { ...shift, id: dutyId, batchId },
      { ...shift, id: otherDutyId, batchId: otherBatchId, creditedMinutes: 60 },
    ] });
    const task = { instructions: "Review equipment", deadline: timeOut };
    await tx.task.createMany({ data: [
      { ...task, id: taskId, title: "Scoped lab work", batchId, createdById: coordinator.id },
      { ...task, id: otherTaskId, title: "Previous batch work", batchId: otherBatchId, createdById: otherCoordinatorId },
    ] });
    await tx.taskAssignment.createMany({ data: [
      { id: assignmentId, taskId, studentId, status: "ACCEPTED", acceptedAt: timeOut },
      { taskId: otherTaskId, studentId, status: "ACCEPTED", acceptedAt: timeOut },
    ] });
    await tx.taskSubmission.create({ data: { assignmentId, summary: "Checked keyboards", submittedAt: timeOut } });
    await tx.taskRemark.create({ data: { assignmentId, authorId: coordinator.id, visibility: "INTERNAL_STAFF_ONLY", body: staffRemark } });
  });
  studentCookie = await login(email);
  coordinatorCookie = await login(coordinator.email);
  ownerCookie = await login("superadmin@aclc-mandaue.edu.ph");
});

afterAll(async () => {
  await prisma.$transaction([
    prisma.task.deleteMany({ where: { id: { in: [taskId, otherTaskId] } } }),
    prisma.user.deleteMany({ where: { id: { in: [studentId, otherStudentId] } } }),
    prisma.batch.deleteMany({ where: { id: { in: [batchId, otherBatchId] } } }),
    prisma.user.deleteMany({ where: { id: otherCoordinatorId } }),
  ]);
  await prisma.$disconnect();
});

describe("printable Pre-OJT records", () => {
  it("enforces role and historical batch scope and omits evidence and staff remarks", async () => {
    expect((await record("daily-time-record")).status).toBe(401);
    for (const kind of ["daily-time-record", "ojt-log", "certificate"]) {
      expect((await record(kind, studentCookie, otherStudentId)).status).toBe(404);
      expect((await record(kind, coordinatorCookie, otherStudentId)).status).toBe(404);
      expect((await record(kind, coordinatorCookie)).status).toBe(400);
    }
    const ownDtr = await record("daily-time-record", studentCookie);
    expect(ownDtr.status).toBe(200);
    expect(ownDtr.headers.get("cache-control")).toBe("private, no-store");
    const ownBody = await ownDtr.json();
    expect(ownBody.document.entries.map((shift: { id: string }) => shift.id)).toEqual([dutyId, otherDutyId]);
    expect(JSON.stringify(ownBody)).not.toContain("private-evidence");
    const scopedDtr = await (await record("daily-time-record", coordinatorCookie, studentId)).json();
    expect(scopedDtr.document.entries.map((shift: { id: string }) => shift.id)).toEqual([dutyId]);
    const scopedLog = await (await record("ojt-log", coordinatorCookie, studentId)).json();
    expect(scopedLog.document.entries).toEqual([expect.objectContaining({ title: "Scoped lab work", summary: "Checked keyboards" })]);
    const ownLog = await (await record("ojt-log", studentCookie)).json();
    expect(ownLog.document.entries).toHaveLength(2);
    expect(JSON.stringify(ownLog)).not.toContain(staffRemark);
    expect(JSON.stringify(ownLog)).not.toContain("INTERNAL_STAFF_ONLY");
    const ownerDtr = await (await record("daily-time-record", ownerCookie, studentId)).json();
    expect(ownerDtr.document.entries).toHaveLength(2);
  });

  it("issues certificates from approved closed shifts and live task eligibility", async () => {
    const response = await record("certificate", coordinatorCookie, studentId);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      student: { fullName: "Printable Student" },
      document: { creditedHours: 5, requiredHours: 5, firstShiftDate: "2026-11-09", lastShiftDate: "2026-11-09" },
    });
    const own = await (await record("certificate", studentCookie)).json();
    expect(own.document.creditedHours).toBe(6);
    await prisma.taskAssignment.update({ where: { id: assignmentId }, data: { status: "RETURNED" } });
    expect((await record("certificate", studentCookie)).status).toBe(409);
    await prisma.taskAssignment.update({ where: { id: assignmentId }, data: { status: "ACCEPTED" } });
    await prisma.attendanceLog.update({ where: { id: dutyId }, data: { status: "PENDING" } });
    expect((await record("certificate", studentCookie)).status).toBe(409);
    const dtr = await (await record("daily-time-record", studentCookie)).json();
    expect(dtr.document.entries[0]).toMatchObject({ status: "PENDING", creditedHours: 0 });
  });
});
