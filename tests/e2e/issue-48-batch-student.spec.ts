import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hashSync } from "bcryptjs";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";

async function loginAsAdmin(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(ADMIN_EMAIL);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/admin$/);
}

test("Issue #48: dashboard KPI, inline batch schedule edit, manage student dropdown, filters, and bulk verify", async ({
  page,
}) => {
  const db = new PrismaClient();
  const run = randomUUID().slice(0, 8);
  const passwordHash = hashSync(PASSWORD, 4);
  const coordinator = await db.user.findUniqueOrThrow({ where: { email: ADMIN_EMAIL } });
  const batch = await db.batch.create({
    data: {
      name: `E2E Batch ${run}`,
      section: "BSIT-4E",
      academicYear: "2026-2027",
      technicalStaffId: coordinator.id,
      schedules: {
        create: { label: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: 15 },
      },
    },
  });
  const pending1 = await db.user.create({
    data: {
      email: `e2e-p1-${run}@student.aclc.edu.ph`,
      fullName: `Pending One ${run}`,
      studentIdNo: `E2E-P1-${run}`,
      passwordHash,
      role: "STUDENT",
      status: "PENDING_VERIFICATION",
    },
  });
  const pending2 = await db.user.create({
    data: {
      email: `e2e-p2-${run}@student.aclc.edu.ph`,
      fullName: `Pending Two ${run}`,
      studentIdNo: `E2E-P2-${run}`,
      passwordHash,
      role: "STUDENT",
      status: "PENDING_VERIFICATION",
    },
  });

  try {
    await loginAsAdmin(page);

    // 1. Account: 1 KPI card removed from dashboard
    const program = page.getByRole("region", { name: "Program overview" });
    await expect(program.getByRole("link", { name: /^Account/ })).toHaveCount(0);
    await expect(program.getByRole("link", { name: /^Tasks/ })).toHaveAttribute("href", "/admin/tasks");

    // 2. Inline batch schedule editor on Batches screen
    await page.goto("/admin/batches");
    const batchRow = page
      .locator('[data-testid="responsive-table-desktop"]:visible tr, [data-testid="responsive-table-mobile"]:visible [data-testid="responsive-table-row"]')
      .filter({ hasText: `E2E Batch ${run}` });
    await batchRow.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Schedule label").fill("Afternoon");
    await page.getByLabel("Start time").fill("13:00");
    await page.getByLabel("End time").fill("17:00");
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByText("Batch details saved.")).toBeVisible();
    await expect(batchRow).toContainText("Afternoon");

    // 3. Student filters, Manage Student Batch dropdown, and bulk Verify & assign to Batch
    await page.goto("/admin/students");
    await page.getByRole("button", { name: "Pending Verification" }).click();
    await page.getByRole("button", { name: "Unassigned" }).click();

    const visibleTable = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    await page.getByPlaceholder("Search name, ID, email, or section").fill(run);
    await expect(visibleTable.getByText(pending1.fullName)).toBeVisible();

    // Open Manage Student modal directly (without opening Import wizard first) and verify Batch dropdown is populated
    await visibleTable.getByRole("button", { name: `More actions for ${pending1.fullName}` }).click();
    await page.getByRole("menuitem", { name: "Manage account" }).click();
    await page.getByRole("combobox", { name: "Batch" }).click();
    await expect(page.getByRole("option", { name: new RegExp(`E2E Batch ${run}`) })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Cancel" }).click();

    // Multi-select Verify & assign to Batch
    await page.getByRole("checkbox", { name: `Select ${pending1.fullName}` }).click();
    await page.getByRole("checkbox", { name: `Select ${pending2.fullName}` }).click();
    await page.getByRole("button", { name: "Verify & assign to Batch" }).click();
    await page.getByRole("combobox", { name: "Batch" }).click();
    await page.getByRole("option", { name: new RegExp(`E2E Batch ${run}`) }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Verify & assign to Batch" }).click();

    await expect(page.getByText(/Verified and assigned 2 student/)).toBeVisible();
    const updated1 = await db.user.findUniqueOrThrow({ where: { id: pending1.id } });
    const updated2 = await db.user.findUniqueOrThrow({ where: { id: pending2.id } });
    expect(updated1.status).toBe("ACTIVE");
    expect(updated1.batchId).toBe(batch.id);
    expect(updated2.status).toBe("ACTIVE");
    expect(updated2.batchId).toBe(batch.id);
  } finally {
    await db.auditLog.deleteMany({ where: { entityId: { in: [pending1.id, pending2.id, batch.id] } } });
    await db.user.deleteMany({ where: { id: { in: [pending1.id, pending2.id] } } });
    await db.batch.deleteMany({ where: { id: batch.id } });
    await db.$disconnect();
  }
});
