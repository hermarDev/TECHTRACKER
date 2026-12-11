import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const db = new PrismaClient();
const baseUrl = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = "Issue53Test@2026";
const passwordHash = hashSync(password, 4);
const run = randomUUID().slice(0, 8);
const clientAddress = `2001:db8::53:${run.slice(0, 4)}:${run.slice(4)}`;

let staffCookie = "";
let staffId = "";
let student1Id = "";
let student1Cookie = "";
let student2Id = "";
let outOfScopeStudentId = "";
let batchId = "";
let outOfScopeBatchId = "";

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
  const staffEmail = `issue53-staff-${run}@test.aclc.edu.ph`;
  const staff = await db.user.create({
    data: { email: staffEmail, fullName: `Issue53 Staff ${run}`, passwordHash, role: "ADMIN", status: "ACTIVE" },
  });
  staffId = staff.id;
  staffCookie = await login(staffEmail);

  const batch = await db.batch.create({
    data: { name: `Issue53 Batch ${run}`, section: "BSIT-4A", academicYear: "2026-2027", technicalStaffId: staffId },
  });
  batchId = batch.id;

  const otherBatch = await db.batch.create({
    data: { name: `Issue53 Other ${run}`, section: "BSIT-4B", academicYear: "2026-2027", technicalStaffId: null },
  });
  outOfScopeBatchId = otherBatch.id;

  const s1Email = `issue53-s1-${run}@test.aclc.edu.ph`;
  const s1 = await db.user.create({
    data: { email: s1Email, fullName: `Issue53 Student 1 ${run}`, passwordHash, role: "STUDENT", status: "ACTIVE", batchId },
  });
  student1Id = s1.id;
  student1Cookie = await login(s1Email);

  const s2 = await db.user.create({
    data: { email: `issue53-s2-${run}@test.aclc.edu.ph`, fullName: `Issue53 Student 2 ${run}`, passwordHash, role: "STUDENT", status: "ACTIVE", batchId },
  });
  student2Id = s2.id;

  const s3 = await db.user.create({
    data: { email: `issue53-s3-${run}@test.aclc.edu.ph`, fullName: `Issue53 Student 3 ${run}`, passwordHash, role: "STUDENT", status: "ACTIVE", batchId: outOfScopeBatchId },
  });
  outOfScopeStudentId = s3.id;
});

afterAll(async () => {
  await db.task.deleteMany({ where: { createdById: staffId } });
  await db.user.deleteMany({ where: { id: { in: [student1Id, student2Id, outOfScopeStudentId] } } });
  await db.batch.deleteMany({ where: { id: { in: [batchId, outOfScopeBatchId] } } });
  await db.user.deleteMany({ where: { id: staffId } });
  await db.$disconnect();
});

describe("Issue #53: Returned tasks, requiredHours, and atomic multi-assignee tasks", () => {
  it("filters RETURNED tasks for student via GET /api/tasks?status=RETURNED", async () => {
    const task = await db.task.create({
      data: {
        title: `Returned Task ${run}`,
        instructions: "Fix cabling and resubmit.",
        category: "Maintenance",
        deadline: new Date(Date.now() + 86_400_000),
        createdById: staffId,
        assignments: {
          create: { studentId: student1Id, status: "RETURNED" },
        },
      },
    });
    const assignedTask = await db.task.create({
      data: {
        title: `Assigned Task ${run}`,
        instructions: "Initial check.",
        category: "Maintenance",
        deadline: new Date(Date.now() + 86_400_000),
        createdById: staffId,
        assignments: {
          create: { studentId: student1Id, status: "ASSIGNED" },
        },
      },
    });

    const res = await api("/api/tasks?status=RETURNED", student1Cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<{ id: string; assignments: Array<{ status: string }> }> };
    expect(body.items.some((item) => item.id === task.id && item.assignments[0]?.status === "RETURNED")).toBe(true);
    expect(body.items.some((item) => item.id === assignedTask.id)).toBe(false);
  });

  it("creates one Task with multiple TaskAssignments transactionally and rejects partial out-of-scope batches atomically", async () => {
    const title = `Multi-Assignee Task ${run}`;
    const res = await api("/api/tasks", staffCookie, "POST", {
      title,
      category: "Maintenance",
      instructions: "Check all lab PCs.",
      targetLab: "Lab 1",
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [student1Id, student2Id],
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { task: { id: string } };
    expect(created.task?.id).toBeTruthy();

    const assignments = await db.taskAssignment.findMany({ where: { taskId: created.task.id } });
    expect(assignments).toHaveLength(2);
    expect(assignments.map((a) => a.studentId).sort()).toEqual([student1Id, student2Id].sort());

    const atomicFailTitle = `Atomic Fail ${run}`;
    const failRes = await api("/api/tasks", staffCookie, "POST", {
      title: atomicFailTitle,
      category: "Maintenance",
      instructions: "Should fail atomically.",
      deadline: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [student1Id, outOfScopeStudentId],
    });
    expect(failRes.status).toBeGreaterThanOrEqual(400);
    const leaked = await db.task.findMany({ where: { title: atomicFailTitle } });
    expect(leaked).toHaveLength(0);
  });

  it("exposes configured requiredHours in /api/auth/me", async () => {
    const res = await api("/api/auth/me", student1Cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { requiredHours: number } };
    expect(typeof body.user.requiredHours).toBe("number");
    expect(body.user.requiredHours).toBeGreaterThan(0);
  });
});
