import { expect, test, type Page } from "@playwright/test";

const ADMIN = {
  id: "qa-admin",
  fullName: "QA Technical Staff",
  email: "coordinator@aclc-mandaue.edu.ph",
  role: "ADMIN",
};

const records = [
  {
    id: "attendance-review-1",
    status: "PENDING",
    isIrregular: false,
    recordedHours: 7.5,
    student: { id: "student-1", fullName: "Alex Student", studentIdNo: "QA-001" },
    photoInKey: "evidence/time-in-1.jpg",
    photoOutKey: "evidence/time-out-1.jpg",
    shiftDate: "2026-11-30T00:00:00.000Z",
    timeIn: "2026-11-30T00:00:00.000Z",
    timeOut: "2026-11-30T08:00:00.000Z",
  },
  {
    id: "attendance-review-2",
    status: "PENDING",
    isIrregular: false,
    recordedHours: 6,
    student: { id: "student-2", fullName: "Jordan Student", studentIdNo: "QA-002" },
    photoInKey: "evidence/time-in-2.jpg",
    photoOutKey: "evidence/time-out-2.jpg",
    shiftDate: "2026-11-29T00:00:00.000Z",
    timeIn: "2026-11-29T01:00:00.000Z",
    timeOut: "2026-11-29T07:00:00.000Z",
  },
];

async function openReview(page: Page) {
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
  await page.route("**/api/attendance?*", (route) =>
    route.fulfill({ json: { items: records, total: records.length, cleanPendingCount: 0 } }),
  );
  await page.route("**/api/attendance/*/review", (route) =>
    route.fulfill({ json: { ok: true } }),
  );

  await page.goto("/admin/attendance");
  const queue = page.locator(
    '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
  );
  await queue.getByRole("button", { name: "Evidence" }).first().click();
  return page.getByRole("dialog", { name: "Attendance evidence" });
}

test.describe("Attendance evidence review modal", () => {
  test("opens evidence first with pending counter and Skip advances to record 2", async ({ page }) => {
    const dialog = await openReview(page);

    await expect(dialog.getByText("Alex Student")).toBeVisible();
    await expect(dialog.getByText(/Pending 1 of 2/)).toBeVisible();
    await expect(dialog.getByText("Time-In Photo")).toBeVisible();
    await expect(dialog.getByText("Time-Out Photo")).toBeVisible();
    await dialog.getByRole("button", { name: "Skip", exact: true }).click();

    await expect(dialog.getByText("Jordan Student")).toBeVisible();
    await expect(dialog.getByText(/Pending 2 of 2/)).toBeVisible();
  });

  test("reject view validates mandatory remarks and submits REJECTED with quick reason", async ({ page }) => {
    let submitted: { status: string; remarks: string } | null = null;
    const dialog = await openReview(page);
    await page.route("**/api/attendance/*/review", async (route) => {
      submitted = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });

    await dialog.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(dialog.getByRole("heading", { name: "Reject attendance" })).toBeVisible();
    await dialog.getByRole("button", { name: "Confirm rejection" }).click();
    await expect(dialog.getByText("Rejection remarks are required.", { exact: true })).toBeVisible();
    expect(submitted).toBeNull();

    await dialog.getByRole("button", { name: /Unclear \/ blurry photo/ }).click();
    await dialog.getByRole("button", { name: "Confirm rejection" }).click();
    await expect.poll(() => submitted).toEqual({ status: "REJECTED", remarks: "Unclear / blurry photo" });
  });

  test("reject view submits typed review remarks as REJECTED", async ({ page }) => {
    let submitted: { status: string; remarks: string } | null = null;
    const dialog = await openReview(page);
    await page.route("**/api/attendance/*/review", async (route) => {
      submitted = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });

    await dialog.getByRole("button", { name: "Reject", exact: true }).click();
    await dialog.getByLabel("Review remarks").fill("The time-in photo is unreadable.");
    await dialog.getByRole("button", { name: "Confirm rejection" }).click();
    await expect.poll(() => submitted).toEqual({
      status: "REJECTED",
      remarks: "The time-in photo is unreadable.",
    });
  });

  test("automatically opens next by default after Approve", async ({ page }) => {
    let reviewedId = "";
    const dialog = await openReview(page);
    await page.route("**/api/attendance/*/review", async (route) => {
      reviewedId = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
      await route.fulfill({ json: { ok: true } });
    });

    await expect(dialog.getByRole("checkbox", { name: "Automatically open next record" })).toBeChecked();
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    const confirmDialog = page.getByTestId("confirm-dialog");
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByTestId("confirm-dialog-confirm").click();

    await expect.poll(() => reviewedId).toBe("attendance-review-1");
    await expect(dialog.getByText("Jordan Student")).toBeVisible();
    await expect(dialog.getByText(/Pending 2 of 2/)).toBeVisible();
  });

  test("fits 320px viewport without horizontal overflow while open", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    const dialog = await openReview(page);
    await expect(dialog).toBeVisible();

    const dimensions = await page.evaluate(() => ({
      viewport: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }));
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.viewport);
  });
});
