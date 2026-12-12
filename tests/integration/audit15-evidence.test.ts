import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { afterAll, describe, expect, it } from "vitest";
import {
  type InspectionSubmissionPayload,
  inspectionReceiptMatchesSubmission,
} from "@/components/inspections/types";

const db = new PrismaClient();
const base = process.env.RUST_BACKEND_URL ?? "http://127.0.0.1:18083";
const password = randomUUID();
const passwordHash = hash(password, 10);
const users: string[] = [];
const rooms: string[] = [];

async function api(path: string, cookie?: string, method = "GET", body?: object) {
  const headers = new Headers(cookie ? { cookie } : undefined);
  if (body) headers.set("content-type", "application/json");
  return fetch(`${base}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

afterAll(async () => {
  await db.auditLog.deleteMany({ where: { actorId: { in: users } } });
  await db.notification.deleteMany({ where: { userId: { in: users } } });
  await db.inspection.deleteMany({ where: { roomId: { in: rooms } } });
  await db.computerUnit.deleteMany({ where: { roomId: { in: rooms } } });
  await db.labRoom.deleteMany({ where: { id: { in: rooms } } });
  await db.user.deleteMany({ where: { id: { in: users } } });
  await db.$disconnect();
});

describe("GH #73 inspection receipt comparison & replay semantics", () => {
  it("matches normalized receipts regardless of unit ordering and rejects edited retries", () => {
    const submission: InspectionSubmissionPayload = {
      roomId: "room-1",
      summaryNote: "Checked room",
      items: [
        { unitId: "u1", condition: "FUNCTIONING", remarks: null, photoKey: null },
        {
          unitId: "u2",
          condition: "NEEDS_MAINTENANCE",
          remarks: "Loose HDMI",
          photoKey: "uploads/u/a.png",
        },
      ],
    };

    expect(
      inspectionReceiptMatchesSubmission(
        {
          id: "insp-1",
          roomId: "room-1",
          summaryNote: "  Checked room  ",
          items: [
            {
              unitId: "u2",
              condition: "NEEDS_MAINTENANCE",
              remarks: " Loose HDMI ",
              photoKey: "uploads/u/a.png",
            },
            { unitId: "u1", condition: "FUNCTIONING", remarks: "", photoKey: null },
          ],
        },
        submission,
      ),
    ).toBe(true);

    expect(
      inspectionReceiptMatchesSubmission(
        {
          id: "insp-1",
          roomId: "room-1",
          summaryNote: "Checked room",
          items: [
            { unitId: "u1", condition: "FUNCTIONING", remarks: null, photoKey: null },
            {
              unitId: "u2",
              condition: "NEEDS_MAINTENANCE",
              remarks: "Earlier remark",
              photoKey: "uploads/u/a.png",
            },
          ],
        },
        submission,
      ),
    ).toBe(false);

    expect(
      inspectionReceiptMatchesSubmission(
        {
          id: "insp-1",
          roomId: "room-1",
          summaryNote: "Checked room",
          items: [
            { unitId: "u1", condition: "NEEDS_REPAIR", remarks: null, photoKey: null },
            {
              unitId: "u2",
              condition: "NEEDS_MAINTENANCE",
              remarks: "Loose HDMI",
              photoKey: "uploads/u/a.png",
            },
          ],
        },
        submission,
      ),
    ).toBe(false);
  });

  it("preserves replay semantics on backend while distinguishing identical vs edited retries", async () => {
    const tag = randomUUID();
    const email = `audit15-insp-${tag}@example.test`;
    const inspector = await db.user.create({
      data: {
        role: "STUDENT",
        email,
        fullName: "Inspection Retry Tester",
        passwordHash: await passwordHash,
        status: "ACTIVE",
      },
    });
    users.push(inspector.id);

    const room = await db.labRoom.create({
      data: {
        name: `Lab ${tag}`,
        building: "IT Building",
        capacity: 2,
        assignedStudentId: inspector.id,
        units: {
          create: [
            { unitCode: `WS-${tag}-01`, condition: "FUNCTIONING" },
            { unitCode: `WS-${tag}-02`, condition: "FUNCTIONING" },
          ],
        },
      },
      include: { units: true },
    });
    rooms.push(room.id);

    const login = await api("/api/auth/login", undefined, "POST", { email, password });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
    expect(cookie).toMatch(/^techtracker_session=/);

    const retryId = randomUUID();
    const initialSubmission: InspectionSubmissionPayload = {
      roomId: room.id,
      summaryNote: "Initial summary",
      items: [
        { unitId: room.units[0].id, condition: "FUNCTIONING", remarks: null, photoKey: null },
        {
          unitId: room.units[1].id,
          condition: "NEEDS_MAINTENANCE",
          remarks: "Initial remark",
          photoKey: null,
        },
      ],
    };

    const firstRes = await api("/api/inspections", cookie, "POST", {
      ...initialSubmission,
      retryId,
    });
    expect(firstRes.status).toBe(201);
    const firstBody = await firstRes.json();

    const identicalReordered: InspectionSubmissionPayload = {
      ...initialSubmission,
      items: [...initialSubmission.items].reverse(),
    };
    const identicalRetryRes = await api("/api/inspections", cookie, "POST", {
      ...identicalReordered,
      retryId,
    });
    expect(identicalRetryRes.status).toBe(200);
    const identicalRetryBody = await identicalRetryRes.json();
    expect(identicalRetryBody.inspection.id).toBe(firstBody.inspection.id);
    expect(
      inspectionReceiptMatchesSubmission(identicalRetryBody.inspection, identicalReordered),
    ).toBe(true);

    const editedSubmission: InspectionSubmissionPayload = {
      roomId: room.id,
      summaryNote: "Initial summary",
      items: [
        { unitId: room.units[0].id, condition: "FUNCTIONING", remarks: null, photoKey: null },
        {
          unitId: room.units[1].id,
          condition: "NEEDS_REPAIR",
          remarks: "Updated remark after lost response",
          photoKey: null,
        },
      ],
    };
    const editedRetryRes = await api("/api/inspections", cookie, "POST", {
      ...editedSubmission,
      retryId,
    });
    expect(editedRetryRes.status).toBe(200);
    const editedRetryBody = await editedRetryRes.json();
    expect(editedRetryBody.inspection.id).toBe(firstBody.inspection.id);
    expect(
      inspectionReceiptMatchesSubmission(editedRetryBody.inspection, editedSubmission),
    ).toBe(false);

    const storedCount = await db.inspection.count({ where: { roomId: room.id } });
    expect(storedCount).toBe(1);
  });
});
