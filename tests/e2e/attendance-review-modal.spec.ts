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

  test("automatically opens next by default after single-click Approve in modal (no second confirmation)", async ({ page }) => {
    let reviewedId = "";
    const dialog = await openReview(page);
    await page.route("**/api/attendance/*/review", async (route) => {
      reviewedId = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
      await route.fulfill({ json: { ok: true } });
    });

    await expect(dialog.getByRole("checkbox", { name: "Automatically open next record" })).toBeChecked();
    await dialog.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByTestId("confirm-dialog")).toBeHidden();

    await expect.poll(() => reviewedId).toBe("attendance-review-1");
    await expect(dialog.getByText("Jordan Student")).toBeVisible();
    await expect(dialog.getByText(/Pending 2 of 2/)).toBeVisible();
  });

  test("keeps confirmation dialog for quick table-row Approve", async ({ page }) => {
    await openReview(page);
    await page.keyboard.press("Escape");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    await queue.getByRole("button", { name: "Approve", exact: true }).first().click();
    await expect(page.getByTestId("confirm-dialog")).toBeVisible();
  });

  test("supports A (Approve & Next), R (focus remarks), and S (Skip) shortcuts with cross-page auto-advance", async ({ page }) => {
    const page1Record = {
      ...records[0],
      id: "page-1-record",
      student: { id: "student-1", fullName: "Page One Student", studentIdNo: "QA-001", accreditationEligible: false },
    };
    const page2Record = {
      ...records[1],
      id: "page-2-record",
      student: { id: "student-2", fullName: "Page Two Student", studentIdNo: "QA-002", accreditationEligible: true },
    };
    let reviewedId = "";

    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
    await page.route("**/api/attendance?*", (route) => {
      const url = new URL(route.request().url());
      const currentPage = Number(url.searchParams.get("page") ?? "1");
      const items = currentPage === 1 ? [page1Record] : [page2Record];
      return route.fulfill({ json: { items, total: 30, page: currentPage, pageSize: 15, cleanPendingCount: 2 } });
    });
    await page.route("**/api/attendance/*/review", async (route) => {
      reviewedId = new URL(route.request().url()).pathname.split("/").at(-2) ?? "";
      await route.fulfill({ json: { ok: true } });
    });

    await page.goto("/admin/attendance");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    await queue.getByRole("button", { name: "Evidence" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Attendance evidence" });

    // R focuses remarks textarea
    await page.keyboard.press("r");
    await expect(dialog.getByLabel("Review remarks")).toBeFocused();
    await page.keyboard.press("Escape");

    // S skips across pages when total > pageSize
    await queue.getByRole("button", { name: "Evidence" }).first().click();
    await page.keyboard.press("s");
    await expect(dialog.getByText("Page Two Student")).toBeVisible();

    // A approves and advances
    await page.keyboard.press("a");
    await expect.poll(() => reviewedId).toBe("page-2-record");
  });

  test("disables Approve on open Duty Shift (timeOut == null) and blocks bulk approve with 409", async ({ page }) => {
    const openRecord = {
      ...records[0],
      id: "open-shift-1",
      timeOut: null,
      photoOutKey: undefined,
      student: { id: "student-open", fullName: "Open Shift Student", studentIdNo: "QA-003", accreditationEligible: false },
    };
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
    await page.route("**/api/attendance?*", (route) =>
      route.fulfill({ json: { items: [openRecord], total: 1, cleanPendingCount: 0 } }),
    );
    await page.route("**/api/admin/attendance/approve-selected", (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: "Cannot bulk-approve: 1 non-qualifying shift: Open Shift Student (Open shift (missing Time-Out))",
          nonQualifying: [{ id: "open-shift-1", studentName: "Open Shift Student", reason: "Open shift (missing Time-Out)" }],
        },
      }),
    );

    await page.goto("/admin/attendance");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    await expect(queue.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();

    await queue.getByRole("button", { name: "Evidence" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Attendance evidence" });
    await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
    await expect(dialog.getByText(/Open Duty Shift \(missing Time-Out\) cannot be approved/)).toBeVisible();
    await page.keyboard.press("Escape");

    // Atomic bulk approve shows 409 error
    await queue.getByRole("checkbox", { name: /Select Open Shift Student/ }).check();
    await page.getByRole("button", { name: /Approve selected \(1\)/ }).click();
    await page.getByTestId("confirm-dialog-confirm").click();
    await expect(page.getByText(/Cannot bulk-approve: 1 non-qualifying shift/)).toBeVisible();
  });

  test("gates Accreditation PDF link by completion and uses Asia/Manila for time correction", async ({ page }) => {
    const incompleteRecord = {
      ...records[0],
      student: { id: "student-inc", fullName: "Incomplete Student", studentIdNo: "QA-004", accreditationEligible: false },
    };
    let correctedBody: { timeIn: string; timeOut: string | null; correctionReason: string } | null = null;

    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
    await page.route("**/api/attendance?*", (route) =>
      route.fulfill({ json: { items: [incompleteRecord], total: 1, cleanPendingCount: 1 } }),
    );
    await page.route("**/api/attendance/*/correct", async (route) => {
      correctedBody = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });

    await page.goto("/admin/attendance");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    await queue.getByRole("button", { name: /More actions for Incomplete Student/ }).first().click();
    await expect(page.getByRole("menuitem", { name: /Accreditation PDF/ })).toHaveAttribute("aria-disabled", "true");

    await page.getByRole("menuitem", { name: /Correct time/ }).click();
    const correctDialog = page.getByRole("dialog", { name: "Correct Attendance Time" });
    await expect(correctDialog.getByLabel("Corrected Time-In")).toHaveValue("2026-11-30T08:00");
    await correctDialog.getByLabel("Corrected Time-In").fill("2026-11-30T09:00");
    await correctDialog.getByLabel("Correction Reason *").fill("Manila TZ adjustment");
    await correctDialog.getByRole("button", { name: "Save Correction" }).click();
    await expect.poll(() => correctedBody?.timeIn).toBe("2026-11-30T01:00:00.000Z");
  });

  test("preserves unchanged correction timestamps exactly, including seconds (#69)", async ({ page }) => {
    const secondsRecord = {
      ...records[0],
      timeIn: "2026-11-30T00:00:59.123Z",
      timeOut: "2026-11-30T01:00:00.000Z",
    };
    const bodies: { timeIn: string; timeOut: string | null; correctionReason: string }[] = [];
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
    await page.route("**/api/attendance?*", (route) =>
      route.fulfill({ json: { items: [secondsRecord], total: 1, cleanPendingCount: 0 } }),
    );
    await page.route("**/api/attendance/*/correct", async (route) => {
      bodies.push(route.request().postDataJSON());
      await route.fulfill({ json: { ok: true } });
    });

    await page.goto("/admin/attendance");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );

    // Unchanged save: both endpoints verbatim (59 whole minutes, not 60).
    await queue.getByRole("button", { name: /More actions for Alex Student/ }).first().click();
    await page.getByRole("menuitem", { name: /Correct time/ }).click();
    const dialog = page.getByRole("dialog", { name: "Correct Attendance Time" });
    await expect(dialog.getByLabel("Corrected Time-In")).toHaveValue("2026-11-30T08:00");
    await expect(dialog.getByLabel("Time-Out")).toHaveValue("2026-11-30T09:00");
    await dialog.getByLabel("Correction Reason *").fill("No change to times");
    await dialog.getByRole("button", { name: "Save Correction" }).click();
    await expect.poll(() => bodies[0]).toEqual({
      timeIn: "2026-11-30T00:00:59.123Z",
      timeOut: "2026-11-30T01:00:00.000Z",
      correctionReason: "No change to times",
    });

    // One-sided edit: edited endpoint parsed, other preserved exactly.
    await queue.getByRole("button", { name: /More actions for Alex Student/ }).first().click();
    await page.getByRole("menuitem", { name: /Correct time/ }).click();
    await expect(dialog.getByLabel("Time-Out")).toHaveValue("2026-11-30T09:00");
    await dialog.getByLabel("Time-Out").fill("2026-11-30T09:15");
    await dialog.getByLabel("Correction Reason *").fill("Extend time-out only");
    await dialog.getByRole("button", { name: "Save Correction" }).click();
    await expect.poll(() => bodies[1]).toEqual({
      timeIn: "2026-11-30T00:00:59.123Z",
      timeOut: "2026-11-30T01:15:00.000Z",
      correctionReason: "Extend time-out only",
    });
  });

  test("isolates correction and escalation drafts per student on Cancel and Escape (#76)", async ({ page }) => {
    await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: ADMIN } }));
    await page.route("**/api/attendance?*", (route) =>
      route.fulfill({ json: { items: records, total: records.length, cleanPendingCount: 0 } }),
    );
    await page.route("**/api/attendance/*/correct", (route) =>
      route.fulfill({ status: 500, json: { error: "correction rejected" } }),
    );
    await page.route("**/api/attendance/*/escalate", (route) =>
      route.fulfill({ status: 500, json: { error: "escalation rejected" } }),
    );

    await page.goto("/admin/attendance");
    const queue = page.locator(
      '[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible',
    );
    const openAction = async (student: string, action: "Correct time" | "Escalate") => {
      await queue.getByRole("button", { name: new RegExp(`More actions for ${student}`) }).first().click();
      await page.getByRole("menuitem", { name: new RegExp(action) }).click();
    };

    // Correction: Cancel on student 1, then student 2 starts clean.
    await openAction("Alex Student", "Correct time");
    const correctDialog = page.getByRole("dialog", { name: "Correct Attendance Time" });
    await correctDialog.getByLabel("Correction Reason *").fill("Alex correction draft");
    await correctDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(correctDialog).toBeHidden();

    await openAction("Jordan Student", "Correct time");
    await expect(correctDialog.getByLabel("Correction Reason *")).toHaveValue("");
    await expect(correctDialog.getByText("Correction reason is required.")).toHaveCount(0);

    // Failed save retains the current draft in the still-open dialog.
    await correctDialog.getByLabel("Correction Reason *").fill("Jordan draft kept");
    await correctDialog.getByRole("button", { name: "Save Correction" }).click();
    await expect(correctDialog.getByLabel("Correction Reason *")).toHaveValue("Jordan draft kept");

    // Escape cancels too; reopening student 1 shows no earlier text.
    await page.keyboard.press("Escape");
    await expect(correctDialog).toBeHidden();
    await openAction("Alex Student", "Correct time");
    await expect(correctDialog.getByLabel("Correction Reason *")).toHaveValue("");
    await page.keyboard.press("Escape");

    // Escalation: same isolation for summary/policy fields and errors.
    await openAction("Alex Student", "Escalate");
    const escalateDialog = page.getByRole("dialog", { name: "Escalate to the Technical Head" });
    await escalateDialog.getByLabel("Summary *").fill("Alex summary draft");
    await escalateDialog.getByLabel("Policy Details *").fill("Alex policy draft");
    await escalateDialog.getByRole("button", { name: "Escalate", exact: true }).click();
    await expect(escalateDialog.getByLabel("Summary *")).toHaveValue("Alex summary draft");
    await escalateDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(escalateDialog).toBeHidden();

    await openAction("Jordan Student", "Escalate");
    await expect(escalateDialog.getByLabel("Summary *")).toHaveValue("");
    await expect(escalateDialog.getByLabel("Policy Details *")).toHaveValue("");
    await expect(escalateDialog.getByText("Summary is required.")).toHaveCount(0);
    await expect(escalateDialog.getByText("Policy details are required.")).toHaveCount(0);

    await escalateDialog.getByLabel("Summary *").fill("Jordan summary");
    await escalateDialog.getByLabel("Policy Details *").fill("Jordan policy");
    await page.keyboard.press("Escape");
    await expect(escalateDialog).toBeHidden();
    await openAction("Alex Student", "Escalate");
    await expect(escalateDialog.getByLabel("Summary *")).toHaveValue("");
    await expect(escalateDialog.getByLabel("Policy Details *")).toHaveValue("");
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
