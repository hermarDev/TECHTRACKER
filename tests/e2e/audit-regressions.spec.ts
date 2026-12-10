import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, email: string, destination: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill("TechTrack@2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination}$`));
}

test("expired sessions leave protected pages for sign-in", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    status: 401,
    json: { error: "Session expired." },
  }));
  await page.goto("/admin/attendance");
  await expect(page).toHaveURL(/\/login\?session=inactive$/);
});

test("forced password change continues to the dashboard after one password update", async ({ page }) => {
  let passwordChanged = false;
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: {
    user: {
      id: "forced-password-user",
      fullName: "Forced Password Student",
      email: "edrich.bardilas@student.aclc.edu.ph",
      role: "STUDENT",
      status: "ACTIVE",
      mustChangePassword: !passwordChanged,
    },
  } }));
  await page.route("**/api/profile", async (route) => {
    if (route.request().method() === "PATCH") {
      passwordChanged = true;
      await route.fulfill({ json: { message: "Password changed successfully." } });
      return;
    }
    await route.fulfill({ json: {
      user: {
        id: "forced-password-user",
        fullName: "Forced Password Student",
        email: "edrich.bardilas@student.aclc.edu.ph",
        role: "STUDENT",
        status: "ACTIVE",
        mustChangePassword: true,
        studentIdNo: "2026-0001",
        program: "BSIT",
        section: "BSIT-4A",
        phone: null,
      },
    } });
  });

  await page.goto("/login");
  await page.getByLabel("Email address").fill("edrich.bardilas@student.aclc.edu.ph");
  await page.getByLabel("Password", { exact: true }).fill("TechTrack@2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/profile\?forcePasswordChange=1$/);

  await page.getByLabel("Current password", { exact: true }).fill("TechTrack@2026");
  await page.getByLabel("New password", { exact: true }).fill("FreshPass@2026");
  await page.getByLabel("Confirm new password", { exact: true }).fill("FreshPass@2026");
  await page.getByRole("button", { name: "Change password" }).click();

  await expect(page).toHaveURL(/\/student$/);
  await expect(page.locator("main h1").first()).toBeVisible();
});

test("server duty state ignores stale legacy attendance drafts", async ({ page }) => {
  await login(page, "edrich.bardilas@student.aclc.edu.ph", "/student");
  const legacyDraft = JSON.stringify({ scheduleId: "stale-schedule-id", shiftDate: "2026-11-27" });
  await page.evaluate((draft) => {
    localStorage.setItem(
      "techtracker-attendance-draft",
      draft
    );
  }, legacyDraft);
  await page.route("**/api/attendance/current-duty", (route) => route.fulfill({ json: {
    serverTime: "2026-11-29T02:00:00.000Z",
    shiftDate: "2026-11-29",
    openSession: null,
    schedules: [{ id: "server-shift", label: "Server Morning Shift", startTime: "08:00", endTime: "16:00", graceMinutes: 15, batchId: "qa-batch" }],
    canTimeIn: true,
    canTimeOut: false,
    warning: null,
  } }));
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: { items: [], total: 0, pageSize: 50 } }));
  await page.route("**/api/tasks?*", (route) => route.fulfill({ json: { items: [], total: 0, pageSize: 50 } }));
  await page.goto("/attendance");
  const clock = page.getByTestId("smart-duty-clock");
  await expect(clock).toBeVisible();
  await expect(clock.getByTestId("smart-duty-state")).toHaveText("Ready");
  await expect(clock.getByTestId("smart-duty-shift")).toHaveText("Server Morning Shift");
  const storedDraft = await page.evaluate(() => localStorage.getItem("techtracker-attendance-draft"));
  expect(storedDraft).toBe(legacyDraft);
});

test("task assignment dialog loads its roster and preserves a draft when closed", async ({ page }) => {
  await login(page, "coordinator@aclc-mandaue.edu.ph", "/admin");
  await page.goto("/admin/tasks");
  await page.getByRole("button", { name: "Assign New Task" }).click();
  const dialog = page.getByRole("dialog", { name: "Assign New Task" });
  await expect(dialog.getByRole("checkbox").first()).toBeVisible();
  await dialog.getByLabel("Title", { exact: true }).fill("Draft test task");
  await dialog.getByLabel("Instructions", { exact: false }).fill("Draft instructions");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Assign New Task" }).click();
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("Draft test task");
  await expect(dialog.getByLabel("Instructions", { exact: false })).toHaveValue("Draft instructions");
});

test("attendance pagination uses the server total and camera dismissal stops its stream", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      configurable: true,
      value: async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 32;
        const stream = canvas.captureStream(5);
        (window as unknown as { auditTrack: MediaStreamTrack }).auditTrack = stream.getVideoTracks()[0];
        return stream;
      },
    });
  });
  await login(page, "edrich.bardilas@student.aclc.edu.ph", "/student");
  await page.route("**/api/attendance/current-duty", (route) => route.fulfill({ json: {
    serverTime: "2026-11-29T02:00:00.000Z",
    shiftDate: "2026-11-29",
    openSession: null,
    schedules: [{ id: "camera-shift", label: "Camera Test Shift", startTime: "08:00", endTime: "16:00", graceMinutes: 15, batchId: "qa-batch" }],
    canTimeIn: true,
    canTimeOut: false,
    warning: null,
  } }));
  await page.route("**/api/attendance?*", async (route) => {
    const url = new URL(route.request().url());
    const pageNumber = Number(url.searchParams.get("page"));
    const items = Array.from({ length: pageNumber === 1 ? 15 : 1 }, (_, i) => ({
      id: `audit-${pageNumber}-${i}`, status: "PENDING", timeIn: "2026-01-01T00:00:00Z",
      shiftDate: "2026-01-01T00:00:00Z", timeOut: "2026-01-01T01:00:00Z",
      recordedHours: 1, creditedHours: 0, isIrregular: false,
      studentId: "audit", photoInKey: "audit.png",
    }));
    await route.fulfill({ json: { items, total: 16, schedules: [] } });
  });
  await page.goto("/attendance");
  const next = page.getByRole("button", { name: "Next page" });
  await expect(next).toBeEnabled();
  await next.click();
  await expect(page.getByText("Page 2 / 2")).toBeVisible();
  await page.getByTestId("smart-duty-primary").click();
  const camera = page.getByRole("dialog", { name: "Time-In evidence" });
  await expect(camera).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { auditTrack?: MediaStreamTrack }).auditTrack?.readyState)).toBe("live");
  await page.keyboard.press("Escape");
  await expect(camera).toBeHidden();
  await expect.poll(() => page.evaluate(() => (window as unknown as { auditTrack?: MediaStreamTrack }).auditTrack?.readyState)).toBe("ended");
});

test("registration restores non-secret details without storing passwords", async ({ page }) => {
  await page.goto("/register");
  await page.getByLabel("Full name").fill("Draft Student");
  await page.getByLabel("Email address").fill("draft@example.test");
  await page.getByLabel("Password", { exact: true }).fill("private-test-password");
  const stored = await page.evaluate(() => localStorage.getItem("techtracker-registration-draft"));
  expect(stored).toContain("Draft Student");
  expect(stored).not.toContain("private-test-password");
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByLabel("Full name")).toHaveValue("Draft Student");
  await expect(page.getByLabel("Email address")).toHaveValue("draft@example.test");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
});

test("task assignment submits a datetime-local deadline as an ISO timestamp", async ({ page }) => {
  await login(page, "coordinator@aclc-mandaue.edu.ph", "/admin");
  await page.goto("/admin/tasks");
  await page.getByRole("button", { name: "Assign New Task" }).click();
  const dialog = page.getByRole("dialog", { name: "Assign New Task" });
  await expect(dialog.getByRole("checkbox").first()).toBeVisible();
  await dialog.getByLabel("Title", { exact: true }).fill(`Deadline regression ${Date.now()}`);
  await dialog.getByLabel("Instructions", { exact: false }).fill("Verify datetime-local conversion");
  await dialog.locator("#deadline").fill("2026-12-31T13:30");
  await dialog.getByRole("checkbox").first().check();
  await dialog.getByRole("button", { name: "Assign Task" }).click();
  await expect(page.getByText("Task assigned successfully")).toBeVisible();
});

test("admin overdue deep link renders the server-filtered queue", async ({ page }) => {
  await login(page, "coordinator@aclc-mandaue.edu.ph", "/admin");
  await page.route("**/api/tasks?*", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("status") !== "OVERDUE") return route.continue();
    await route.fulfill({ json: {
      items: [{
        id: "overdue-task",
        title: "Overdue deep-link task",
        category: "General Technical",
        deadline: "2026-01-01T00:00:00.000Z",
        origin: "ASSIGNED",
        assignments: [{ id: "overdue-assignment", status: "ASSIGNED", student: { fullName: "Audit Student" } }],
      }],
      total: 1,
    } });
  });
  await page.goto("/admin/tasks?status=OVERDUE");
  await expect(page.getByRole("link", { name: "Overdue deep-link task" })).toBeVisible();
});

test("attendance correction sends the picked local time as an ISO timestamp", async ({ page }) => {
  await login(page, "coordinator@aclc-mandaue.edu.ph", "/admin");
  const item = { id: "audit-correct", status: "PENDING", isIrregular: false, recordedHours: 1,
    student: { id: "audit", fullName: "Audit Student", studentIdNo: "AUDIT" },
    photoInKey: "audit.png", shiftDate: "2026-01-01T00:00:00Z", timeIn: "2026-01-01T05:30:00Z", timeOut: null };
  let submitted: { timeIn?: string; timeOut?: string | null } = {};
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: { items: [item], total: 1 } }));
  await page.route("**/api/attendance/audit-correct/correct", async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/admin/attendance");
  const entry = page.locator(
    '[data-testid="responsive-table-desktop"]:visible tr, [data-testid="responsive-table-mobile"]:visible [data-testid="responsive-table-row"]',
  ).filter({ hasText: "Audit Student" }).first();
  await entry.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Correct time" }).click();
  const dialog = page.getByRole("dialog", { name: "Correct Attendance Time" });
  await dialog.locator("#correctTimeIn").fill("2026-01-01T13:30");
  await dialog.getByLabel("Correction Reason").fill("Correcting the recorded shift start.");
  await dialog.getByRole("button", { name: "Save Correction" }).click();
  await expect(page.getByText("Attendance time corrected")).toBeVisible();
  expect(submitted.timeIn).toBe(new Date("2026-01-01T13:30").toISOString());
  expect(submitted.timeOut).toBeNull();
});

test("attendance rejection requires a visible remark before submitting", async ({ page }) => {
  await login(page, "coordinator@aclc-mandaue.edu.ph", "/admin");
  const item = { id: "audit-review", status: "PENDING", isIrregular: false, recordedHours: 1,
    student: { id: "audit", fullName: "Audit Student", studentIdNo: "AUDIT" },
    photoInKey: "audit.png", shiftDate: "2026-01-01T00:00:00Z", timeIn: "2026-01-01T00:00:00Z" };
  let submittedRemark: string | null = null;
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: { items: [item], total: 1 } }));
  await page.route("**/api/attendance/audit-review/review", async (route) => {
    submittedRemark = route.request().postDataJSON().remarks as string;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto("/admin/attendance");
  const entry = page.locator(
    '[data-testid="responsive-table-desktop"]:visible tr, [data-testid="responsive-table-mobile"]:visible [data-testid="responsive-table-row"]',
  ).filter({ hasText: "Audit Student" }).first();
  await entry.getByRole("button", { name: "Reject" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(dialog.getByText("Rejection remarks are required.")).toBeVisible();
  expect(submittedRemark).toBeNull();
  await dialog.getByLabel("Review remarks").fill("Photo does not show the required evidence.");
  await dialog.getByRole("button", { name: "Confirm rejection", exact: true }).click();
  await expect.poll(() => submittedRemark).toBe("Photo does not show the required evidence.");
  await expect(dialog).toBeHidden();
});
