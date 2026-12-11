import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PrismaClient();
const baseUrl = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = "Issue48Test@2026";
const passwordHash = hashSync(password, 4);
const run = randomUUID().slice(0, 8);
const clientAddress = `2001:db8::48:${run.slice(0, 4)}:${run.slice(4)}`;

let superadminCookie = "";
let staffCookie = "";
let staffId = "";

function api(path: string, cookie?: string, method = "GET", body?: object) {
  const headers = new Headers({ "x-forwarded-for": clientAddress });
  if (cookie) headers.set("cookie", cookie);
  if (body) headers.set("content-type", "application/json");
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  });
}

async function login(email: string) {
  const res = await api("/api/auth/login", undefined, "POST", { email, password });
  expect(res.status).toBe(200);
  const cookie = res.headers.get("set-cookie")?.match(/techtracker_session=[^;]+/)?.[0];
  expect(cookie).toBeDefined();
  return cookie!;
}

beforeAll(async () => {
  const saEmail = `issue48-sa-${run}@test.aclc.edu.ph`;
  await db.user.create({
    data: { email: saEmail, fullName: `Issue48 SA ${run}`, passwordHash, role: "SUPERADMIN", status: "ACTIVE" },
  });
  superadminCookie = await login(saEmail);

  const staffEmail = `issue48-staff-${run}@test.aclc.edu.ph`;
  const staff = await db.user.create({
    data: { email: staffEmail, fullName: `Issue48 Staff ${run}`, passwordHash, role: "ADMIN", status: "ACTIVE" },
  });
  staffId = staff.id;
  staffCookie = await login(staffEmail);
});

afterAll(() => db.$disconnect());

describe("Issue #48: Batch & Student lifecycle fixes", () => {
  it("handles nullable Batch.technical_staff_id without 500s and enforces technicalStaffId: null consistency", async () => {
    const nullBatch = await db.batch.create({
      data: { name: `Unassigned Batch ${run}`, section: "BSIT-4X", academicYear: "2026-2027", technicalStaffId: null },
    });
    const staffBatch = await db.batch.create({
      data: { name: `Staff Batch ${run}`, section: "BSIT-4Y", academicYear: "2026-2027", technicalStaffId: staffId },
    });
    const student = await db.user.create({
      data: {
        email: `issue48-null-batch-${run}@student.aclc.edu.ph`,
        fullName: "Null Batch Student",
        studentIdNo: `I48-NB-${run}`,
        passwordHash,
        role: "STUDENT",
        status: "ACTIVE",
        batchId: nullBatch.id,
      },
    });

    // Updating a student currently in a NULL-staff batch must not 500
    const transferRes = await api("/api/admin/students", superadminCookie, "PATCH", {
      id: student.id,
      batchId: staffBatch.id,
    });
    expect(transferRes.status).toBe(200);

    // Creating a batch with technicalStaffId: null via wizard payload succeeds
    const createRes = await api("/api/admin/batches", staffCookie, "POST", {
      batch: { name: `Wizard Null Staff ${run}`, section: "4Z", academicYear: "2026", technicalStaffId: null },
      schedule: { label: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: 15 },
    });
    expect(createRes.status).toBe(201);

    // Superadmin can clear technicalStaffId to null via PATCH; ADMIN cannot
    expect(
      (await api(`/api/admin/batches/${staffBatch.id}`, staffCookie, "PATCH", { technicalStaffId: null })).status,
    ).toBe(403);
    const cleared = await api(`/api/admin/batches/${staffBatch.id}`, superadminCookie, "PATCH", {
      technicalStaffId: null,
    });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).batch.technicalStaffId).toBeNull();
  });

  it("persists validated schedule updates in PATCH /api/admin/batches/:id", async () => {
    const created = await api("/api/admin/batches", staffCookie, "POST", {
      batch: { name: `Sched Batch ${run}`, section: "4S", academicYear: "2026" },
      schedule: { label: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: 15 },
    });
    expect(created.status).toBe(201);
    const batchId = (await created.json()).batch.id as string;

    // Invalid overnight schedule rejected
    const bad = await api(`/api/admin/batches/${batchId}`, staffCookie, "PATCH", {
      schedule: { label: "Night", startTime: "22:00", endTime: "06:00" },
    });
    expect(bad.status).toBe(400);

    // Valid schedule persisted
    const good = await api(`/api/admin/batches/${batchId}`, staffCookie, "PATCH", {
      schedule: { label: "Afternoon", startTime: "13:00", endTime: "17:00", graceMinutes: 10 },
    });
    expect(good.status).toBe(200);
    const body = await good.json();
    expect(body.batch.schedules[0]).toMatchObject({
      label: "Afternoon",
      startTime: "13:00",
      endTime: "17:00",
      graceMinutes: 10,
    });
  });

  it("enforces Student activation, transition guards, bulk verify, and audit logs", async () => {
    const batchA = await db.batch.create({
      data: { name: `Lifecycle A ${run}`, section: "4A", academicYear: "2026", technicalStaffId: staffId },
    });
    const batchB = await db.batch.create({
      data: { name: `Lifecycle B ${run}`, section: "4B", academicYear: "2026", technicalStaffId: staffId },
    });
    const s1 = await db.user.create({
      data: {
        email: `issue48-s1-${run}@student.aclc.edu.ph`,
        fullName: "Student One",
        studentIdNo: `I48-S1-${run}`,
        passwordHash,
        role: "STUDENT",
        status: "PENDING_VERIFICATION",
      },
    });
    const s2 = await db.user.create({
      data: {
        email: `issue48-s2-${run}@student.aclc.edu.ph`,
        fullName: "Student Two",
        studentIdNo: `I48-S2-${run}`,
        passwordHash,
        role: "STUDENT",
        status: "PENDING_VERIFICATION",
      },
    });
    const s3 = await db.user.create({
      data: {
        email: `issue48-s3-${run}@student.aclc.edu.ph`,
        fullName: "Student Three",
        studentIdNo: `I48-S3-${run}`,
        passwordHash,
        role: "STUDENT",
        status: "PENDING_VERIFICATION",
      },
    });

    // Cannot activate without a Batch (via general PATCH or quick-verify)
    expect((await api("/api/admin/students", staffCookie, "PATCH", { id: s1.id, status: "ACTIVE" })).status).toBe(400);
    expect((await api("/api/admin/students", staffCookie, "PATCH", { studentId: s1.id })).status).toBe(400);

    // Quick-verify with batchId succeeds
    const verifyRes = await api("/api/admin/students", staffCookie, "PATCH", {
      studentId: s1.id,
      batchId: batchA.id,
    });
    expect(verifyRes.status).toBe(200);
    expect((await verifyRes.json()).student).toMatchObject({ status: "ACTIVE", batchId: batchA.id });

    // Quick-verify on already ACTIVE student is blocked
    expect((await api("/api/admin/students", staffCookie, "PATCH", { studentId: s1.id, batchId: batchA.id })).status).toBe(400);

    // ACTIVE -> PENDING_VERIFICATION is blocked
    expect(
      (await api("/api/admin/students", staffCookie, "PATCH", { id: s1.id, status: "PENDING_VERIFICATION" })).status,
    ).toBe(400);

    // Removing batchId from ACTIVE student is blocked
    expect((await api("/api/admin/students", staffCookie, "PATCH", { id: s1.id, batchId: null })).status).toBe(400);

    // Suspend + Batch transfer write audit logs
    expect((await api("/api/admin/students", staffCookie, "PATCH", { id: s1.id, status: "SUSPENDED" })).status).toBe(200);
    expect((await api("/api/admin/students", staffCookie, "PATCH", { id: s1.id, batchId: batchB.id })).status).toBe(200);

    // Bulk verify & assign to Batch
    const bulkRes = await api("/api/admin/students", staffCookie, "PATCH", {
      studentIds: [s2.id, s3.id],
      batchId: batchA.id,
    });
    expect(bulkRes.status).toBe(200);
    expect(await bulkRes.json()).toMatchObject({ verifiedCount: 2, batchId: batchA.id });

    const audits = await db.auditLog.findMany({
      where: { entityType: "User", entityId: { in: [s1.id, s2.id, s3.id] } },
      select: { action: true, entityId: true },
    });
    expect(audits).toEqual(
      expect.arrayContaining([
        { action: "STUDENT_VERIFIED", entityId: s1.id },
        { action: "STUDENT_SUSPENDED", entityId: s1.id },
        { action: "STUDENT_BATCH_TRANSFERRED", entityId: s1.id },
        { action: "STUDENT_VERIFIED", entityId: s2.id },
        { action: "STUDENT_VERIFIED", entityId: s3.id },
      ]),
    );
  });
});
