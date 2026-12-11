import "dotenv/config";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { PrismaClient, type TaskAssignmentStatus, type User } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const storage = process.env.STORAGE_ROOT ?? ".storage";
const run = `audit-16-${randomUUID()}`;
const password = "AuditRegress@2026";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const prisma = new PrismaClient();
const studentIds: string[] = [];
const fixtureFiles: string[] = [];
let batchId: string;
let coordinator: User;
let student: User;
let teammate: User;
let studentCookie: string;
let teammateCookie: string;
let outsiderCookie: string;
let coordinatorCookie: string;

function api(route: string, cookie: string, body?: FormData | object) {
  const headers = new Headers({ cookie });
  if (body === undefined) return fetch(`${base}${route}`, { headers });
  if (body instanceof FormData) {
    return fetch(`${base}${route}`, { method: "POST", headers, body });
  }
  headers.set("content-type", "application/json");
  return fetch(`${base}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function login(user: User, secret: string) {
  const response = await api("/api/auth/login", "", { email: user.email, password: secret });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.match(/techtracker_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("Login did not return a session cookie");
  return cookie;
}

function createTask(
  label: string,
  assignments: { studentId: string; status: TaskAssignmentStatus }[],
  origin = "ASSIGNED",
) {
  return prisma.task.create({
    data: {
      title: `${run} ${label}`,
      instructions: "Check the workstation.",
      deadline: new Date(),
      batchId,
      origin,
      createdById: coordinator.id,
      assignments: { create: assignments },
    },
    include: { assignments: true },
  });
}

beforeAll(async () => {
  const batch = await prisma.batch.findUniqueOrThrow({
    where: { name: "BSIT-4A Batch 2026-1" },
    include: { technicalStaff: true },
  });
  batchId = batch.id;
  coordinator = batch.technicalStaff!;
  const passwordHash = await hash(password, 10);
  async function makeStudent(label: string) {
    const user = await prisma.user.create({
      data: {
        email: `${run}-${label}@test.aclc.edu.ph`,
        fullName: `Audit ${label}`,
        passwordHash,
        role: "STUDENT",
        status: "ACTIVE",
        batchId,
      },
    });
    studentIds.push(user.id);
    return user;
  }
  student = await makeStudent("student");
  teammate = await makeStudent("teammate");
  const outsider = await makeStudent("outsider");
  studentCookie = await login(student, password);
  teammateCookie = await login(teammate, password);
  outsiderCookie = await login(outsider, password);
  coordinatorCookie = await login(coordinator, "TechTrack@2026");
});

afterAll(async () => {
  try {
    const tasks = await prisma.task.findMany({
      where: { title: { startsWith: run } },
      include: { assignments: { include: { submissions: true } } },
    });
    const taskIds = tasks.map(({ id }) => id);
    const assignments = tasks.flatMap((task) => task.assignments);
    const conversationRows = await prisma.conversation.findMany({
      where: { members: { some: { userId: { in: studentIds } } } },
      include: { messages: { select: { id: true } } },
    });
    const messageIds = conversationRows.flatMap(({ messages }) => messages.map(({ id }) => id));
    await prisma.auditLog.deleteMany({
      where: { entityId: { in: [...taskIds, ...assignments.map(({ id }) => id), ...messageIds] } },
    });
    await prisma.notification.deleteMany({
      where: { link: { in: taskIds.flatMap((id) => [`/tasks/${id}`, `/admin/tasks/${id}`]) } },
    });
    await prisma.conversation.deleteMany({ where: { id: { in: conversationRows.map(({ id }) => id) } } });
    await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    await prisma.user.deleteMany({ where: { id: { in: studentIds } } });

    for (const task of tasks.filter(({ createdById }) => studentIds.includes(createdById))) {
      for (const { attachmentKeys } of task.assignments.flatMap(({ submissions }) => submissions)) {
        if (Array.isArray(attachmentKeys)) {
          for (const key of attachmentKeys) {
            if (typeof key === "string" && /^tasks\/[a-f0-9-]{36}\.png$/.test(key)) {
              fixtureFiles.push(path.join(storage, key));
            }
          }
        }
      }
    }
    await Promise.all(fixtureFiles.map((file) => rm(file, { force: true })));
  } finally {
    await prisma.$disconnect();
  }
});

describe("Audit 16 tasks, files, and messages", () => {
  it("caps self-task attachments at five and links each notification to its role's task page", async () => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
    await prisma.attendanceLog.createMany({
      data: [student, teammate].map(({ id }) => ({
        studentId: id,
        batchId,
        shiftDate: new Date(`${day}T00:00:00Z`),
        timeIn: new Date(),
        photoInKey: `attendance/${run}/${id}.png`,
      })),
    });
    function formWithAttachments(count: number) {
      const form = new FormData();
      form.set("title", `${run} self task`);
      form.set("category", run);
      form.set("summary", "Checked the workstation.");
      form.set("teammateIds", JSON.stringify([teammate.id]));
      for (let index = 0; index < count; index += 1) {
        form.append("attachments", new Blob([new Uint8Array(png)], { type: "image/png" }), `proof-${index}.png`);
      }
      return form;
    }

    const excess = await api("/api/tasks/self", studentCookie, formWithAttachments(6));
    expect(excess.status).toBe(400);
    expect(await excess.json()).toMatchObject({ error: "Maximum of 5 Evidence items allowed per submission." });

    const created = await api("/api/tasks/self", studentCookie, formWithAttachments(5));
    expect(created.status).toBe(201);
    const { task } = await created.json();
    const submission = await prisma.taskSubmission.findFirstOrThrow({
      where: { assignment: { taskId: task.id, studentId: student.id } },
    });
    expect(submission.attachmentKeys).toHaveLength(5);
    const notifications = await prisma.notification.findMany({ where: { body: { contains: run } } });
    expect(notifications).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: coordinator.id, link: `/admin/tasks/${task.id}` }),
      expect.objectContaining({ userId: teammate.id, link: `/tasks/${task.id}` }),
    ]));
  });

  it("serves object and string task attachment keys only to authorized readers", async () => {
    const task = await createTask("attachments", [
      { studentId: student.id, status: "SUBMITTED" },
      { studentId: teammate.id, status: "ASSIGNED" },
    ], "UNASSIGNED");
    const assignment = task.assignments.find(({ studentId }) => studentId === student.id)!;
    const objectKeys = [`tasks/${run}-object.png`, `uploads/${student.id}/${run}-object.png`];
    const stringKeys = [`tasks/${run}-string.png`, `uploads/${student.id}/${run}-string.png`];
    await prisma.taskSubmission.create({
      data: {
        assignmentId: assignment.id,
        summary: "Imported evidence",
        attachmentKeys: [...objectKeys.map((key) => ({ key, mime: "image/png" })), ...stringKeys],
      },
    });

    for (const key of [...objectKeys, ...stringKeys]) {
      const file = path.join(storage, key);
      await mkdir(path.dirname(file), { recursive: true });
      fixtureFiles.push(file);
      await writeFile(file, png);

      const allowed = await api(`/api/files/${key}`, teammateCookie);
      expect(allowed.status, key).toBe(200);
      expect(allowed.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await allowed.arrayBuffer())).toEqual(png);
      expect((await api(`/api/files/${key}`, outsiderCookie)).status, key).toBe(404);
    }
  });

  it("stores the default review notification for an empty student remark", async () => {
    const task = await createTask("review", [{ studentId: student.id, status: "SUBMITTED" }]);
    const reviewed = await api(`/api/tasks/${task.id}/review`, coordinatorCookie, {
      assignmentId: task.assignments[0].id,
      status: "ACCEPTED",
      studentRemark: "",
    });
    expect(reviewed.status).toBe(200);
    const notification = await prisma.notification.findFirstOrThrow({
      where: { userId: student.id, type: "TASK_REVIEW", link: `/tasks/${task.id}` },
    });
    expect(notification.body).toBe("Your task review was updated.");
  });

  it("filters active assignments within role scope and gives explicit status precedence", async () => {
    const statuses = ["ASSIGNED", "IN_PROGRESS", "RETURNED", "ACCEPTED", "SUBMITTED"] as const;
    const tasks = await Promise.all(statuses.map((status) =>
      createTask(`active ${status}`, [{ studentId: student.id, status }]),
    ));
    const mixed = await createTask("active mixed", [
      { studentId: student.id, status: "ACCEPTED" },
      { studentId: teammate.id, status: "ASSIGNED" },
    ]);

    async function expectTasks(cookie: string, filter: string, ids: string[]) {
      const response = await api(`/api/tasks?search=${encodeURIComponent(`${run} active`)}&${filter}`, cookie);
      expect(response.status).toBe(200);
      const { total, items } = await response.json() as { total: number; items: { id: string }[] };
      expect(total).toBe(ids.length);
      expect(items.map(({ id }) => id).sort()).toEqual(ids.sort());
    }
    const activeIds = tasks.slice(0, 3).map(({ id }) => id);
    const allIds = [...tasks.map(({ id }) => id), mixed.id];
    await expectTasks(studentCookie, "activeOnly=true", [...activeIds]);
    await expectTasks(coordinatorCookie, "activeOnly=true", [...activeIds, mixed.id]);
    await expectTasks(studentCookie, "activeOnly=true&status=ACCEPTED", [tasks[3].id, mixed.id]);
    await expectTasks(studentCookie, "activeOnly=true&status=UNKNOWN", [...allIds]);
    await expectTasks(studentCookie, "activeOnly=false", [...allIds]);
  });

  it("preserves send and reply payloads for both message endpoints", async () => {
    function message(actor: User, conversationId: string, body: string) {
      return {
        id: expect.any(String),
        conversationId,
        senderId: actor.id,
        body,
        attachmentKey: null,
        attachmentName: null,
        attachmentMime: null,
        attachmentSize: null,
        createdAt: expect.any(String),
        sender: { id: actor.id, fullName: actor.fullName, email: actor.email },
      };
    }

    const initial = await api("/api/messages", studentCookie, {
      type: "DIRECT", recipientIds: [teammate.id], body: "Initial message",
    });
    expect(initial.status).toBe(201);
    const sent = await initial.json();
    const id = sent.conversation.id as string;
    expect(sent.message).toEqual(message(student, id, "Initial message"));
    expect(sent.conversation).toMatchObject({ type: "DIRECT", batch: null });
    expect(sent.conversation.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ userId: student.id, user: expect.objectContaining({ id: student.id }) }),
      expect.objectContaining({ userId: teammate.id, user: expect.objectContaining({ id: teammate.id }) }),
    ]));

    const existing = await api("/api/messages", teammateCookie, { conversationId: id, body: "Existing conversation" });
    expect(existing.status).toBe(201);
    const followup = await existing.json();
    expect(followup.message).toEqual(message(teammate, id, "Existing conversation"));
    expect(followup.conversation.id).toBe(id);
    expect(followup.conversation).not.toHaveProperty("batch");
    expect(followup.conversation.members[0]).not.toHaveProperty("user");

    const direct = await api(`/api/messages/${id}`, studentCookie, { body: "Path reply" });
    expect(direct.status).toBe(201);
    const reply = await direct.json();
    expect(reply).toEqual({ message: message(student, id, "Path reply") });
    const ids = [sent.message.id, followup.message.id, reply.message.id];
    const audits = await prisma.auditLog.findMany({
      where: { entityId: { in: ids }, action: "MESSAGE_SENT", entityType: "Message" },
    });
    expect(audits.map(({ entityId }) => entityId).sort()).toEqual([...ids].sort());
    expect(audits.map(({ details }) => details)).toEqual(ids.map(() => ({ conversationId: id })));
  });
});
