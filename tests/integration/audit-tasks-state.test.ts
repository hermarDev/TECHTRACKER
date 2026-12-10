import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient, type TaskAssignmentStatus, type User } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:8080";
const run = `audit-tasks-state-${randomUUID()}`;
const password = "AuditTasksState@2026";
const demoPassword = "TechTrack@2026";
const prisma = new PrismaClient();

let batchId: string;
let coordinator: User;
let logger: User;
let teammate: User;
let loggerCookie: string;
let teammateCookie: string;
let coordinatorCookie: string;
const studentIds: string[] = [];

async function api(route: string, cookie: string, body?: object | FormData) {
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

function todayManilaStart() {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
  return new Date(`${day}T00:00:00.000Z`);
}

type ConfigOverrides = {
  allowStudentSelfTasks?: boolean;
  autoAcceptSelfTasks?: boolean;
  requireSelfTaskEvidence?: boolean;
  requireActiveShiftForUnassigned?: boolean;
};

async function withConfig(overrides: ConfigOverrides, run: () => Promise<void>) {
  const previous = await prisma.systemConfig.findUnique({ where: { id: "singleton" } });
  await prisma.systemConfig.upsert({
    where: { id: "singleton" },
    update: overrides,
    create: { id: "singleton", ...overrides },
  });
  try {
    await run();
  } finally {
    if (!previous) {
      await prisma.systemConfig.deleteMany({ where: { id: "singleton" } });
    } else {
      await prisma.systemConfig.update({
        where: { id: "singleton" },
        data: {
          allowStudentSelfTasks: previous.allowStudentSelfTasks,
          autoAcceptSelfTasks: previous.autoAcceptSelfTasks,
          requireSelfTaskEvidence: previous.requireSelfTaskEvidence,
          requireActiveShiftForUnassigned: previous.requireActiveShiftForUnassigned,
        },
      });
    }
  }
}

async function createTask(
  label: string,
  assignments: { studentId: string; status: TaskAssignmentStatus }[],
  options: { origin?: string; deadline?: Date } = {},
) {
  return prisma.task.create({
    data: {
      title: label,
      instructions: "Verify task state handling.",
      deadline: options.deadline ?? new Date(Date.now() - 60 * 60 * 1000),
      batchId,
      origin: options.origin ?? "ASSIGNED",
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
        fullName: `Task State ${label}`,
        passwordHash,
        role: "STUDENT",
        status: "ACTIVE",
        studentIdNo: `${run}-${label}`,
        batchId,
      },
    });
    studentIds.push(user.id);
    return user;
  }
  logger = await makeStudent("logger");
  teammate = await makeStudent("teammate");
  loggerCookie = await login(logger, password);
  teammateCookie = await login(teammate, password);
  coordinatorCookie = await login(coordinator, demoPassword);
});

afterAll(async () => {
  try {
    const tasks = await prisma.task.findMany({
      where: { title: { startsWith: run } },
      include: { assignments: true },
    });
    const taskIds = tasks.map(({ id }) => id);
    const assignmentIds = tasks.flatMap(({ assignments }) => assignments.map(({ id }) => id));
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { entityId: { in: [...taskIds, ...assignmentIds] } },
          { actorId: { in: studentIds } },
        ],
      },
    });
    await prisma.notification.deleteMany({
      where: {
        OR: [
          { userId: { in: studentIds } },
          { link: { in: taskIds.flatMap((id) => [`/tasks/${id}`, `/admin/tasks/${id}`]) } },
        ],
      },
    });
    await prisma.attendanceLog.deleteMany({ where: { studentId: { in: studentIds } } });
    await prisma.task.deleteMany({ where: { id: { in: taskIds } } });
    await prisma.user.deleteMany({ where: { id: { in: studentIds } } });
  } finally {
    await prisma.$disconnect();
  }
});

describe("task state integrity", () => {
  it("keeps a confirmed teammate out of review until they submit work", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      autoAcceptSelfTasks: false,
      requireSelfTaskEvidence: false,
      requireActiveShiftForUnassigned: false,
    }, async () => {
      const form = new FormData();
      form.set("title", `${run} confirm flow`);
      form.set("category", "PC Assembly");
      form.set("summary", "Logger completed their part.");
      form.set("teammateIds", JSON.stringify([teammate.id]));
      const created = await api("/api/tasks/self", loggerCookie, form);
      expect(created.status).toBe(201);
      const { task } = await created.json() as {
        task: { id: string; assignments: { studentId: string; status: string }[] };
      };
      expect(task.assignments.find(({ studentId }) => studentId === teammate.id)?.status).toBe("ASSIGNED");

      const prematureStart = await api(`/api/tasks/${task.id}/start`, teammateCookie, {});
      expect(prematureStart.status).toBe(409);
      expect(await prematureStart.json()).toMatchObject({
        error: "Confirm participation before starting this task.",
      });

      const confirmed = await api(`/api/tasks/${task.id}/confirm`, teammateCookie, { action: "CONFIRM" });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ assignment: { status: "IN_PROGRESS" } });

      const assignment = await prisma.taskAssignment.findUniqueOrThrow({
        where: { taskId_studentId: { taskId: task.id, studentId: teammate.id } },
        include: { submissions: true },
      });
      expect(assignment.status).toBe("IN_PROGRESS");
      expect(assignment.startedAt).not.toBeNull();
      expect(assignment.acceptedAt).toBeNull();
      expect(assignment.submissions).toHaveLength(0);

      const review = await api(`/api/tasks/${task.id}/review`, coordinatorCookie, {
        assignmentId: assignment.id,
        status: "ACCEPTED",
      });
      expect(review.status).toBe(409);

      const submission = new FormData();
      submission.set("summary", "Teammate completed the assigned checks.");
      const submitted = await api(`/api/tasks/${task.id}/submit`, teammateCookie, submission);
      expect(submitted.status).toBe(201);
      const afterSubmit = await prisma.taskAssignment.findUniqueOrThrow({
        where: { id: assignment.id },
        include: { submissions: true },
      });
      expect(afterSubmit.status).toBe("SUBMITTED");
      expect(afterSubmit.submissions).toHaveLength(1);
    });
  });

  it("enforces consent and active-shift policy on unassigned start without blocking assigned tasks", async () => {
    await withConfig({
      allowStudentSelfTasks: true,
      autoAcceptSelfTasks: false,
      requireSelfTaskEvidence: false,
      requireActiveShiftForUnassigned: true,
    }, async () => {
      const unassigned = await createTask(
        `${run} start shift`,
        [{ studentId: teammate.id, status: "RETURNED" }],
        { origin: "UNASSIGNED", deadline: new Date(Date.now() + 60 * 60 * 1000) },
      );

      const offDuty = await api(`/api/tasks/${unassigned.id}/start`, teammateCookie, {});
      expect(offDuty.status).toBe(403);
      expect(await offDuty.json()).toMatchObject({
        error: "You must be timed in on an active shift to start this task.",
      });
      expect((await prisma.taskAssignment.findFirstOrThrow({
        where: { taskId: unassigned.id, studentId: teammate.id },
      })).status).toBe("RETURNED");

      await prisma.attendanceLog.create({
        data: {
          studentId: teammate.id,
          batchId,
          shiftDate: todayManilaStart(),
          timeIn: new Date(),
          photoInKey: `attendance/${run}-start.png`,
          status: "PENDING",
        },
      });

      const onDuty = await api(`/api/tasks/${unassigned.id}/start`, teammateCookie, {});
      expect(onDuty.status).toBe(200);
      expect(await onDuty.json()).toMatchObject({ assignment: { status: "IN_PROGRESS" } });

      const assigned = await createTask(
        `${run} assigned start`,
        [{ studentId: teammate.id, status: "ASSIGNED" }],
        { origin: "ASSIGNED", deadline: new Date(Date.now() + 60 * 60 * 1000) },
      );
      const assignedStart = await api(`/api/tasks/${assigned.id}/start`, teammateCookie, {});
      expect(assignedStart.status).toBe(200);
      expect(await assignedStart.json()).toMatchObject({ assignment: { status: "IN_PROGRESS" } });
    });
  });

  it("filters overdue tasks by deadline and active assignment state with student scoping", async () => {
    const tag = `${run} overdue`;
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const assigned = await createTask(`${tag} assigned`, [{ studentId: logger.id, status: "ASSIGNED" }], { deadline: past });
    const inProgress = await createTask(`${tag} in progress`, [{ studentId: teammate.id, status: "IN_PROGRESS" }], { deadline: past });
    const returned = await createTask(`${tag} returned`, [{ studentId: logger.id, status: "RETURNED" }], { deadline: past });
    await createTask(`${tag} accepted`, [{ studentId: logger.id, status: "ACCEPTED" }], { deadline: past });
    await createTask(`${tag} submitted`, [{ studentId: logger.id, status: "SUBMITTED" }], { deadline: past });
    await createTask(`${tag} future`, [{ studentId: logger.id, status: "ASSIGNED" }], { deadline: future });
    const mixed = await createTask(`${tag} mixed`, [
      { studentId: logger.id, status: "ACCEPTED" },
      { studentId: teammate.id, status: "ASSIGNED" },
    ], { deadline: past });
    for (let index = 0; index < 16; index += 1) {
      await createTask(`${tag} extra ${index}`, [{ studentId: logger.id, status: "ASSIGNED" }], { deadline: past });
    }

    async function overdue(cookie: string, extra = "") {
      const response = await api(
        `/api/tasks?status=OVERDUE&search=${encodeURIComponent(tag)}${extra}`,
        cookie,
      );
      expect(response.status).toBe(200);
      return await response.json() as {
        items: { id: string; assignments: { studentId: string; status: string }[] }[];
        total: number;
        page: number;
        pageSize: number;
      };
    }

    const coordinatorQueue = await overdue(coordinatorCookie);
    expect(coordinatorQueue.total).toBe(20);
    expect(coordinatorQueue.items).toHaveLength(15);
    expect(coordinatorQueue.items.every(({ assignments }) =>
      assignments.some(({ status }) => ["ASSIGNED", "IN_PROGRESS", "RETURNED"].includes(status)),
    )).toBe(true);

    const loggerQueue = await overdue(loggerCookie);
    expect(loggerQueue.total).toBe(18);
    expect(loggerQueue.items.every(({ assignments }) =>
      assignments.every(({ studentId }) => studentId === logger.id),
    )).toBe(true);

    const teammateQueue = await overdue(teammateCookie);
    expect(teammateQueue.total).toBe(2);
    expect(teammateQueue.items.map(({ id }) => id).sort()).toEqual([inProgress.id, mixed.id].sort());

    const pageOne = await overdue(coordinatorCookie, "&page=1&pageSize=15");
    const pageTwo = await overdue(coordinatorCookie, "&page=2&pageSize=15");
    expect(pageOne.total).toBe(20);
    expect(pageOne.pageSize).toBe(15);
    expect(pageOne.items).toHaveLength(15);
    expect(pageTwo.items).toHaveLength(5);
    expect(pageOne.items.map(({ id }) => id)).not.toEqual(
      expect.arrayContaining(pageTwo.items.map(({ id }) => id)),
    );
    expect([...pageOne.items, ...pageTwo.items].map(({ id }) => id)).toEqual(
      expect.arrayContaining([assigned.id, inProgress.id, returned.id, mixed.id]),
    );
  });
});