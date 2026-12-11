import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { expect, test } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";

test("Issue #55: email verification confirmation page and user-scoped Batch wizard draft", async ({
  page,
}) => {
  const db = new PrismaClient();
  const run = randomUUID().slice(0, 8);
  const passwordHash = hashSync(PASSWORD, 4);
  const email = `e2e-i55-${run}@student.aclc.edu.ph`;

  // 1. Register a student and capture verification token from EmailOutbox
  await page.request.post("/api/auth/register", {
    data: {
      email,
      fullName: `E2E Verify ${run}`,
      studentIdNo: `E2E55-${run}`,
      program: "BSIT",
      section: "BSIT-4A",
      password: PASSWORD,
      confirmPassword: PASSWORD,
    },
  });
  const outbox = await db.emailOutbox.findFirstOrThrow({
    where: { toEmail: email, category: "VERIFICATION" },
    orderBy: { createdAt: "desc" },
  });
  const token = outbox.body.match(/\/verify\?token=([a-f0-9]+)/i)?.[1];
  expect(token).toBeTruthy();

  // Visiting /verify?token=... must NOT activate on GET
  await page.goto(`/verify?token=${token}`);
  await expect(page.getByRole("button", { name: "Confirm email verification" })).toBeVisible();
  const stillPending = await db.user.findUniqueOrThrow({ where: { email } });
  expect(stillPending.status).toBe("PENDING_VERIFICATION");

  // Clicking the confirmation button submits POST /api/auth/verify and activates
  await page.getByRole("button", { name: "Confirm email verification" }).click();
  await expect(page.getByText(/Email verified\. Your account is now active/i)).toBeVisible();
  const activated = await db.user.findUniqueOrThrow({ where: { email } });
  expect(activated.status).toBe("ACTIVE");

  // 2. Shared workstation Batch wizard draft is scoped per signed-in user ID
  const staff = await db.user.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
  const otherAdmin = await db.user.create({
    data: {
      email: `e2e-admin2-${run}@aclc-mandaue.edu.ph`,
      fullName: `Other Staff ${run}`,
      passwordHash,
      role: "ADMIN",
      status: "ACTIVE",
    },
  });

  await page.goto("/login");
  await page.getByLabel("Institutional Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/batches");
  await page.getByRole("button", { name: "Create batch" }).click();
  await page.getByLabel("Batch name").fill(`Draft Batch ${run}`);

  const scopedKey = await page.evaluate(
    (uid) => window.localStorage.getItem(`techtracker-batch-wizard-${uid}`),
    staff.id,
  );
  expect(scopedKey).toContain(`Draft Batch ${run}`);

  // Switch user on the same browser workstation: otherAdmin must not see staff's draft
  await page.request.post("/api/auth/logout");
  await page.goto("/login");
  await page.getByLabel("Institutional Email").fill(otherAdmin.email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page.goto("/admin/batches");
  await page.getByRole("button", { name: "Create batch" }).click();
  await expect(page.getByLabel("Batch name")).toHaveValue("");

  await db.user.deleteMany({ where: { id: { in: [activated.id, otherAdmin.id] } } });
  await db.$disconnect();
});
