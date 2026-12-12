import "dotenv/config";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PrismaClient, type Prisma, type Role } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 25_000 });

const db = new PrismaClient();
const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const password = randomUUID();
const passwordHash = hash(password, 4);
const users: string[] = [];
const batches: string[] = [];
const tasks: string[] = [];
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

async function actor(role: Role, fields: Partial<Prisma.UserUncheckedCreateInput> = {}) {
  const email = `audit15-${randomUUID()}@example.test`;
  const user = await db.user.create({
    data: {
      role,
      email,
      fullName: `Audit 15 ${role}`,
      passwordHash: await passwordHash,
      status: "ACTIVE",
      ...fields,
    },
  });
  users.push(user.id);
  const login = await api("/api/auth/login", undefined, "POST", { email, password });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
  expect(cookie).toMatch(/^techtracker_session=/);
  return { ...user, cookie: cookie! };
}

async function batch(technicalStaffId: string, section = "BSIT-4A") {
  const result = await db.batch.create({
    data: {
      technicalStaffId,
      name: `Audit 15 ${randomUUID()}`,
      section,
      academicYear: "2026-2027",
    },
  });
  batches.push(result.id);
  return result;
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
  throw new Error("Request did not wait for the held transaction lock");
}

function importForm(csv: string, batchId: string, duplicateResolution: string) {
  const form = new FormData();
  form.set("batchId", batchId);
  form.set("duplicateResolution", duplicateResolution);
  form.set("file", new Blob([csv], { type: "text/csv" }), "students.csv");
  return form;
}

afterAll(async () => {
  await db.auditLog.deleteMany({
    where: { OR: [{ actorId: { in: users } }, { entityId: { in: [...users, ...batches, ...tasks] } }] },
  });
  await db.notification.deleteMany({ where: { userId: { in: users } } });
  await db.task.deleteMany({ where: { id: { in: tasks } } });
  await db.conversationMember.deleteMany({ where: { userId: { in: users } } });
  await db.passwordResetToken.deleteMany({ where: { user: { email: { in: importedEmails } } } });
  await db.emailOutbox.deleteMany({ where: { toEmail: { in: importedEmails } } });
  await db.user.deleteMany({ where: { email: { in: importedEmails } } });
  await db.user.updateMany({ where: { id: { in: users } }, data: { batchId: null } });
  await db.batch.deleteMany({ where: { id: { in: batches } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

it("GH #72: rejects mixed email and studentIdNo identities during overwrite without modifying either Student", async () => {
  const staff = await actor("ADMIN");
  const batch1 = await batch(staff.id, "BSIT-4A");
  const batch2 = await batch(staff.id, "BSIT-4B");

  const s1 = `STU-${randomUUID()}`;
  const s2 = `STU-${randomUUID()}`;
  const studentA = await actor("STUDENT", {
    batchId: batch1.id,
    studentIdNo: s1,
    fullName: "Alice Original",
    program: "BSIT",
    section: "BSIT-4A",
  });
  const studentB = await actor("STUDENT", {
    batchId: batch2.id,
    studentIdNo: s2,
    fullName: "Bob Original",
    program: "BSCS",
    section: "BSIT-4B",
  });

  const e3 = `audit15-${randomUUID()}@example.test`;
  const s3 = `STU-${randomUUID()}`;
  const e4 = `audit15-${randomUUID()}@example.test`;
  const s4 = `STU-${randomUUID()}`;
  const e5 = `audit15-${randomUUID()}@example.test`;
  const s5 = `STU-${randomUUID()}`;
  const e6 = `audit15-${randomUUID()}@example.test`;
  const s6 = `STU-${randomUUID()}`;
  importedEmails.push(e3, e4, e5, e6);

  const conflictCsv = [
    "email,studentIdNo,fullName,program,section,password",
    `${e3},${s3},Charlie Original,BSIT,BSIT-4A,${password}`,
    `${e4},${s4},Dana Original,BSIT,BSIT-4B,${password}`,
    `${studentA.email},${s2},Mixed Existing,BSIS,BSIT-4C,${password}`,
    `${e3},${s4},Mixed Same File,BSIS,BSIT-4C,${password}`,
  ].join("\n");

  const conflictRes = await api(
    "/api/admin/students/import",
    staff.cookie,
    "POST",
    importForm(conflictCsv, batch2.id, "overwrite"),
  );
  expect(conflictRes.status).toBe(200);
  const conflictBody = await conflictRes.json();
  expect(conflictBody.summary).toMatchObject({ created: 2, overwritten: 0, errors: 2 });
  expect(conflictBody.imported).toBe(2);
  expect(conflictBody.errors).toHaveLength(2);
  expect(conflictBody.errors.map((e: { row: { email: string } }) => e.row.email)).toEqual([
    studentA.email,
    e3,
  ]);
  for (const err of conflictBody.errors) {
    expect(err.error).toMatch(/different|conflict/i);
  }

  expect(await db.user.findUniqueOrThrow({ where: { id: studentA.id } })).toMatchObject({
    fullName: "Alice Original",
    program: "BSIT",
    section: "BSIT-4A",
    batchId: batch1.id,
  });
  expect(await db.user.findUniqueOrThrow({ where: { id: studentB.id } })).toMatchObject({
    fullName: "Bob Original",
    program: "BSCS",
    section: "BSIT-4B",
    batchId: batch2.id,
  });
  expect(await db.user.findUniqueOrThrow({ where: { email: e3 } })).toMatchObject({
    fullName: "Charlie Original",
    section: "BSIT-4A",
    batchId: batch2.id,
  });
  expect(await db.user.findUniqueOrThrow({ where: { email: e4 } })).toMatchObject({
    fullName: "Dana Original",
    section: "BSIT-4B",
    batchId: batch2.id,
  });

  // Valid overwrite, skip, and flag still work
  const validOverwriteCsv = [
    "email,studentIdNo,fullName,program,section,password",
    `${studentA.email},${s1},Alice Overwritten,BSIS,BSIT-4B,${password}`,
  ].join("\n");
  const overwriteRes = await api(
    "/api/admin/students/import",
    staff.cookie,
    "POST",
    importForm(validOverwriteCsv, batch2.id, "overwrite"),
  );
  expect(overwriteRes.status).toBe(200);
  expect(await overwriteRes.json()).toMatchObject({ summary: { overwritten: 1, errors: 0 } });
  expect(await db.user.findUniqueOrThrow({ where: { id: studentA.id } })).toMatchObject({
    fullName: "Alice Overwritten",
    program: "BSIS",
    section: "BSIT-4B",
    batchId: batch2.id,
  });

  const skipCsv = [
    "email,studentIdNo,fullName,program,section,password",
    `${studentA.email},${s1},Alice Skipped,BSIT,BSIT-4A,${password}`,
    `${e5},${s5},Eve Created,BSIT,BSIT-4A,${password}`,
  ].join("\n");
  const skipRes = await api(
    "/api/admin/students/import",
    staff.cookie,
    "POST",
    importForm(skipCsv, batch2.id, "skip"),
  );
  expect(skipRes.status).toBe(200);
  expect(await skipRes.json()).toMatchObject({ summary: { created: 1, skipped: 1, errors: 0 } });
  expect((await db.user.findUniqueOrThrow({ where: { id: studentA.id } })).fullName).toBe(
    "Alice Overwritten",
  );

  const flagCsv = [
    "email,studentIdNo,fullName,program,section,password",
    `${studentA.email},${s1},Alice Flagged,BSIT,BSIT-4A,${password}`,
    `${e6},${s6},Frank Created,BSIT,BSIT-4A,${password}`,
  ].join("\n");
  const flagRes = await api(
    "/api/admin/students/import",
    staff.cookie,
    "POST",
    importForm(flagCsv, batch2.id, "flag"),
  );
  expect(flagRes.status).toBe(200);
  expect(await flagRes.json()).toMatchObject({ summary: { created: 1, flagged: 1, errors: 0 } });
  expect((await db.user.findUniqueOrThrow({ where: { id: studentA.id } })).fullName).toBe(
    "Alice Overwritten",
  );
});

it("GH #72: rejects mixed identities during overwrite after a concurrent duplicate insert", async () => {
  const staff = await actor("ADMIN");
  const batch1 = await batch(staff.id, "BSIT-4A");
  const batch2 = await batch(staff.id, "BSIT-4B");

  const e1 = `audit15-race1-${randomUUID()}@example.test`;
  const s1 = `STU-RACE1-${randomUUID()}`;
  const e2 = `audit15-race2-${randomUUID()}@example.test`;
  const s2 = `STU-RACE2-${randomUUID()}`;
  importedEmails.push(e1, e2);

  const raceCsv = [
    "email,studentIdNo,fullName,program,section,password",
    `${e1},${s2},Race Mixed,BSIS,BSIT-4C,${password}`,
  ].join("\n");

  let pending: Promise<Response> | undefined;
  try {
    await db.$transaction(async (tx) => {
      await tx.user.create({
        data: {
          email: e1,
          studentIdNo: s1,
          fullName: "Race One",
          program: "BSIT",
          section: "BSIT-4A",
          passwordHash: await passwordHash,
          status: "ACTIVE",
          batchId: batch1.id,
        },
      });
      await tx.user.create({
        data: {
          email: e2,
          studentIdNo: s2,
          fullName: "Race Two",
          program: "BSCS",
          section: "BSIT-4B",
          passwordHash: await passwordHash,
          status: "ACTIVE",
          batchId: batch2.id,
        },
      });
      pending = api(
        "/api/admin/students/import",
        staff.cookie,
        "POST",
        importForm(raceCsv, batch2.id, "overwrite"),
      );
      await waitForRowLock(tx);
    }, { timeout: 12_000 });
  } finally {
    if (pending) {
      const response = await pending;
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.summary).toMatchObject({ created: 0, overwritten: 0, errors: 1 });
      expect(body.errors[0]?.row?.email).toBe(e1);
      expect(await db.user.findUniqueOrThrow({ where: { email: e1 } })).toMatchObject({
        fullName: "Race One",
        program: "BSIT",
        section: "BSIT-4A",
        batchId: batch1.id,
      });
      expect(await db.user.findUniqueOrThrow({ where: { email: e2 } })).toMatchObject({
        fullName: "Race Two",
        program: "BSCS",
        section: "BSIT-4B",
        batchId: batch2.id,
      });
    }
  }
});

it("GH #77: records exactly one audit entry per verification, student status/transfer, and batch create/update", async () => {
  const head = await actor("SUPERADMIN");
  const staff = await actor("ADMIN");
  const rawToken = randomUUID().replaceAll("-", "") + "abcdef";
  const tokenHash = createHash("sha256").update(rawToken).digest("hex");
  const pendingEmail = `audit15-verify-${randomUUID()}@example.test`;
  const pending = await db.user.create({
    data: {
      email: pendingEmail,
      fullName: "Pending Verify",
      passwordHash: await passwordHash,
      role: "STUDENT",
      status: "PENDING_VERIFICATION",
      studentIdNo: `STU-V-${randomUUID()}`,
      verificationToken: tokenHash,
      verificationSentAt: new Date(),
    },
  });
  users.push(pending.id);

  const verifyRes = await api("/api/auth/verify", undefined, "POST", { token: rawToken });
  expect(verifyRes.status).toBe(200);
  expect(
    await db.auditLog.count({ where: { entityId: pending.id, action: "AUTH_EMAIL_VERIFIED" } }),
  ).toBe(1);

  const createBatchRes = await api("/api/admin/batches", head.cookie, "POST", {
    name: `Audit 15 Created ${randomUUID()}`,
    section: "BSIT-4A",
    academicYear: "2026-2027",
    technicalStaffId: staff.id,
  });
  expect(createBatchRes.status).toBe(201);
  const { batch: createdBatch } = await createBatchRes.json();
  batches.push(createdBatch.id);
  expect(
    await db.auditLog.count({ where: { entityId: createdBatch.id, action: "BATCH_CREATED" } }),
  ).toBe(1);

  const secondBatch = await batch(staff.id, "BSIT-4B");
  const patchBatchRes = await api(`/api/admin/batches/${createdBatch.id}`, head.cookie, "PATCH", {
    section: "BSIT-4C",
  });
  expect(patchBatchRes.status).toBe(200);
  expect(
    await db.auditLog.count({ where: { entityId: createdBatch.id, action: "BATCH_UPDATED" } }),
  ).toBe(1);

  const assignRes = await api("/api/admin/students", head.cookie, "PATCH", {
    id: pending.id,
    batchId: createdBatch.id,
  });
  expect(assignRes.status).toBe(200);
  const transferRes = await api("/api/admin/students", head.cookie, "PATCH", {
    id: pending.id,
    status: "SUSPENDED",
    batchId: secondBatch.id,
  });
  expect(transferRes.status).toBe(200);
  expect(
    await db.auditLog.count({ where: { entityId: pending.id, action: "STUDENT_SUSPENDED" } }),
  ).toBe(1);
  expect(
    await db.auditLog.count({
      where: { entityId: pending.id, action: "STUDENT_BATCH_TRANSFERRED" },
    }),
  ).toBe(2);
});

it("GH #75: filters task-progress by Student section and inclusive Manila assignment creation dates across JSON, CSV, and PDF", async () => {
  const head = await actor("SUPERADMIN");
  const staff1 = await actor("ADMIN");
  const staff2 = await actor("ADMIN");
  const batchA = await batch(staff1.id, "BSIT-4A");
  const batchB = await batch(staff2.id, "BSIT-4B");

  const stuA1 = await actor("STUDENT", {
    batchId: batchA.id,
    fullName: "SecA Student",
    section: "BSIT-4A",
  });
  const stuA2 = await actor("STUDENT", {
    batchId: batchA.id,
    fullName: "SecB Student",
    section: "BSIT-4B",
  });
  const stuOther = await actor("STUDENT", {
    batchId: batchB.id,
    fullName: "Other Staff Student",
    section: "BSIT-4A",
  });

  const boundaries = [
    { name: "BeforeFrom", at: new Date("2026-10-09T15:59:59Z"), bothSections: true },
    { name: "AtFromStart", at: new Date("2026-10-09T16:00:00Z"), bothSections: true },
    { name: "Mid1", at: new Date("2026-10-10T01:00:00Z"), bothSections: false },
    { name: "Mid2", at: new Date("2026-10-10T02:00:00Z"), bothSections: false },
    { name: "Mid3", at: new Date("2026-10-10T03:00:00Z"), bothSections: false },
    { name: "Mid4", at: new Date("2026-10-10T04:00:00Z"), bothSections: false },
    { name: "AtToEnd", at: new Date("2026-10-11T15:59:59Z"), bothSections: true },
    { name: "AfterTo", at: new Date("2026-10-11T16:00:00Z"), bothSections: true },
  ];

  const run = randomUUID().slice(0, 8);
  for (const { name, at, bothSections } of boundaries) {
    const task = await db.task.create({
      data: {
        title: `Task ${name} ${run}`,
        instructions: "Boundary test",
        deadline: new Date("2026-10-15T00:00:00Z"),
        batchId: batchA.id,
        createdById: staff1.id,
        assignments: {
          create: bothSections
            ? [
                { studentId: stuA1.id, status: "ASSIGNED", createdAt: at },
                { studentId: stuA2.id, status: "SUBMITTED", createdAt: at },
              ]
            : [{ studentId: stuA1.id, status: "ASSIGNED", createdAt: at }],
        },
      },
    });
    tasks.push(task.id);
  }

  const otherTask = await db.task.create({
    data: {
      title: `Other Task ${run}`,
      instructions: "Scope check",
      deadline: new Date("2026-10-15T00:00:00Z"),
      batchId: batchB.id,
      createdById: staff2.id,
      assignments: {
        create: [{ studentId: stuOther.id, status: "ASSIGNED", createdAt: new Date("2026-10-09T16:00:00Z") }],
      },
    },
  });
  tasks.push(otherTask.id);

  const baseParams = `type=task-progress&dateFrom=2026-10-10&dateTo=2026-10-11`;
  const secAPage1 = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4A&page=1&pageSize=5`,
    staff1.cookie,
  );
  expect(secAPage1.status).toBe(200);
  const secABody1 = await secAPage1.json();
  expect(secABody1).toMatchObject({ total: 6, totalPages: 2, page: 1, pageSize: 5 });
  expect(secABody1.data).toHaveLength(5);

  const secAPage2 = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4A&page=2&pageSize=5`,
    staff1.cookie,
  );
  const secABody2 = await secAPage2.json();
  expect(secABody2.data).toHaveLength(1);
  const secALabels = [...secABody1.data, ...secABody2.data].map((r: { label: string }) => r.label);
  expect(secALabels[0]).toContain("SecA Student - Task AtToEnd");
  expect(secALabels[5]).toContain("SecA Student - Task AtFromStart");

  const secACsv = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4A&format=csv`,
    staff1.cookie,
  );
  expect(secACsv.status).toBe(200);
  expect((await secACsv.text()).trim().split("\n")).toHaveLength(7);

  const secBJsonRes = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4B`,
    staff1.cookie,
  );
  expect(secBJsonRes.status).toBe(200);
  const secBBody = await secBJsonRes.json();
  expect(secBBody.total).toBe(2);
  expect(secBBody.data).toEqual([
    expect.objectContaining({
      section: "BSIT-4B",
      value: "SUBMITTED",
      label: expect.stringContaining("SecB Student - Task AtToEnd"),
    }),
    expect.objectContaining({
      section: "BSIT-4B",
      value: "SUBMITTED",
      label: expect.stringContaining("SecB Student - Task AtFromStart"),
    }),
  ]);

  const csvRes = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4B&format=csv`,
    staff1.cookie,
  );
  expect(csvRes.status).toBe(200);
  const csvLines = (await csvRes.text()).trim().split("\n");
  expect(csvLines).toHaveLength(3);
  expect(csvLines[1]).toContain("BSIT-4B");
  expect(csvLines[1]).toContain("SecB Student - Task AtToEnd");
  expect(csvLines[2]).toContain("SecB Student - Task AtFromStart");

  const pdfRes = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchA.id}&section=BSIT-4B&format=pdf`,
    staff1.cookie,
  );
  expect(pdfRes.status).toBe(200);
  expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
  const pdfBytes = new Uint8Array(await pdfRes.arrayBuffer());
  expect(Buffer.from(pdfBytes.slice(0, 5)).toString("ascii")).toBe("%PDF-");

  // Role and Batch scope preserved
  const staff1UnfilteredBatch = await api(
    `/api/admin/reports?${baseParams}&section=BSIT-4A`,
    staff1.cookie,
  );
  expect((await staff1UnfilteredBatch.json()).total).toBe(6);

  const staff1ForeignBatch = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchB.id}&section=BSIT-4A`,
    staff1.cookie,
  );
  expect((await staff1ForeignBatch.json()).total).toBe(0);

  const headForeignBatch = await api(
    `/api/admin/reports?${baseParams}&batchId=${batchB.id}&section=BSIT-4A`,
    head.cookie,
  );
  expect((await headForeignBatch.json()).total).toBe(1);
});

it("GH #80: assigns a Task to 200 Students with one assignment and notice each and intact validation", async () => {
  const staff = await actor("ADMIN");
  const otherStaff = await actor("ADMIN");
  const ownBatch = await batch(staff.id, "BSIT-4A");
  const otherBatch = await batch(otherStaff.id, "BSIT-4B");
  const run = randomUUID().slice(0, 8);
  const hashPw = await passwordHash;

  const studentRows = Array.from({ length: 200 }, (_, i) => ({
    id: randomUUID(),
    email: `audit15-bulk-${run}-${i}@example.test`,
    fullName: `Bulk Student ${i}`,
    passwordHash: hashPw,
    role: "STUDENT" as const,
    status: "ACTIVE" as const,
    studentIdNo: `BULK-${run}-${i}`,
    batchId: ownBatch.id,
  }));
  await db.user.createMany({ data: studentRows });
  const studentIds = studentRows.map((s) => s.id);
  users.push(...studentIds);

  const outsider = await actor("STUDENT", { batchId: otherBatch.id });
  const badRes = await api("/api/tasks", staff.cookie, "POST", {
    title: `Rejected Bulk ${run}`,
    instructions: "Should fail scope validation",
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
    studentIds: [studentIds[0], outsider.id],
  });
  expect(badRes.status).toBe(403);
  expect(await db.task.count({ where: { title: `Rejected Bulk ${run}` } })).toBe(0);
  expect(await db.taskAssignment.count({ where: { studentId: studentIds[0] } })).toBe(0);
  expect(await db.notification.count({ where: { userId: studentIds[0] } })).toBe(0);

  const res = await api("/api/tasks", staff.cookie, "POST", {
    title: `Cohort Bulk Task ${run}`,
    instructions: "Verify workstation inventory",
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
    studentIds,
  });
  expect(res.status).toBe(201);
  const { task } = await res.json();
  tasks.push(task.id);

  const assignments = await db.taskAssignment.findMany({
    where: { taskId: task.id },
    select: { studentId: true, status: true },
  });
  expect(assignments).toHaveLength(200);
  expect(new Set(assignments.map((a) => a.studentId)).size).toBe(200);
  expect(assignments.every((a) => a.status === "ASSIGNED")).toBe(true);

  const notifications = await db.notification.findMany({
    where: { userId: { in: studentIds }, link: `/tasks/${task.id}` },
    select: { userId: true, type: true, title: true, body: true },
  });
  expect(notifications).toHaveLength(200);
  expect(new Set(notifications.map((n) => n.userId)).size).toBe(200);
  expect(
    notifications.every(
      (n) => n.type === "ASSIGNMENT" && n.title === "New task assigned" && n.body === `Cohort Bulk Task ${run}`,
    ),
  ).toBe(true);
});
