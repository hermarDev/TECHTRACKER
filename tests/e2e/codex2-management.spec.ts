import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const STUDENT_EMAIL = "edrich.bardilas@student.aclc.edu.ph";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";
const SUPERADMIN_EMAIL = "superadmin@aclc-mandaue.edu.ph";
const SCREENSHOT_DIR = path.join(process.cwd(), "docs/ux/screenshots/codex2");
const DUTY_PHOTO = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function login(page: Page, email: string, destination: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination.replaceAll("/", "\\/")}$`));
}

async function assertNoHorizontalOverflow(page: Page, route: string): Promise<void> {
  const sizes = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    offenders: Array.from(document.querySelectorAll("body *"))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === "string" ? element.className.slice(0, 120) : "",
          testId: element.getAttribute("data-testid"),
          text: (element.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 70),
          right: Math.round(rect.right),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
        };
      })
      .filter((element) => element.right > window.innerWidth + 1 || element.left < -1)
      .sort((a, b) => (b.right - window.innerWidth) - (a.right - window.innerWidth))
      .slice(0, 8),
  }));
  expect(sizes.document, `${route} document overflows at ${sizes.viewport}px: ${JSON.stringify(sizes.offenders)}`).toBeLessThanOrEqual(sizes.viewport + 1);
  expect(sizes.body, `${route} body overflows at ${sizes.viewport}px`).toBeLessThanOrEqual(sizes.viewport + 1);
}

const schedule = {
  id: "qa-schedule",
  label: "QA Morning Shift",
  startTime: "08:00",
  endTime: "16:00",
  graceMinutes: 15,
  batchId: "qa-batch",
};
const serverTime = "2026-11-29T02:00:00.000Z";
type TestAttendance = {
  id: string;
  status: string;
  shiftDate: string;
  timeIn: string;
  timeOut: string | null;
  recordedHours: number;
  creditedHours: number;
  isIrregular: boolean;
  schedule: { label: string };
};

async function installStudentClock(page: Page, options: { openSession?: boolean; delayMs?: number } = {}) {
  let openSession = options.openSession
    ? { id: "qa-open-attendance", scheduleId: schedule.id, timeIn: "2026-11-29T01:00:00.000Z", shiftDate: "2026-11-29" }
    : null;
  let records: TestAttendance[] = openSession
    ? [{
        id: openSession.id,
        status: "PENDING",
        shiftDate: "2026-11-29T00:00:00.000Z",
        timeIn: openSession.timeIn,
        timeOut: null,
        recordedHours: 0,
        creditedHours: 0,
        isIrregular: false,
        schedule: { label: schedule.label },
      }]
    : [];
  const submitted: string[] = [];

  await page.route("**/api/auth/me", (route) => route.fulfill({ json: {
    user: {
      id: "qa-student",
      fullName: "QA Student",
      email: STUDENT_EMAIL,
      role: "STUDENT",
      studentIdNo: "QA-001",
      section: "BSIT-4A",
      preOjtCompleted: false,
    },
  } }));
  await page.route("**/api/profile", (route) => route.fulfill({ json: { user: { requiredHours: 100 } } }));
  await page.route("**/api/attendance/current-duty", (route) => route.fulfill({ json: {
    serverTime,
    shiftDate: "2026-11-29",
    openSession,
    schedules: [schedule],
    canTimeIn: openSession === null,
    canTimeOut: openSession !== null,
    warning: null,
  } }));
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: {
    items: records,
    total: records.length,
    pageSize: 50,
  } }));
  await page.route("**/api/tasks?*", (route) => route.fulfill({ json: { items: [], total: 0, pageSize: 50 } }));
  await page.route("**/api/attendance", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataBuffer()?.toString("latin1") ?? "";
    const action = body.includes("TIME_OUT") ? "TIME_OUT" : "TIME_IN";
    submitted.push(action);
    if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    if (action === "TIME_IN") {
      openSession = {
        id: "qa-open-attendance",
        scheduleId: schedule.id,
        timeIn: serverTime,
        shiftDate: "2026-11-29",
      };
      records = [{
        id: openSession.id,
        status: "PENDING",
        shiftDate: "2026-11-29T00:00:00.000Z",
        timeIn: serverTime,
        timeOut: null,
        recordedHours: 0,
        creditedHours: 0,
        isIrregular: false,
        schedule: { label: schedule.label },
      }];
    } else {
      openSession = null;
      records = records.map((record) => ({ ...record, timeOut: serverTime, recordedHours: 1 }));
    }
    await route.fulfill({ json: {
      receipt: { id: "qa-receipt", action, confirmedAt: serverTime },
    } });
  });

  return submitted;
}

async function attachDutyPhoto(page: Page): Promise<void> {
  await page.getByTestId("smart-duty-clock").locator("#smart-duty-photo").setInputFiles({
    name: "duty-evidence.png",
    mimeType: "image/png",
    buffer: DUTY_PHOTO,
  });
  await expect(page.getByTestId("smart-duty-photo-ready")).toBeVisible();
}

test("SmartDutyClock records Time-In in two interactions using server duty state", async ({ page }) => {
  const submitted = await installStudentClock(page);
  await page.goto("/attendance");

  const clock = page.getByTestId("smart-duty-clock");
  await expect(clock).toBeVisible();
  await expect(clock.getByTestId("smart-duty-state")).toHaveText("Ready");
  await expect(clock.getByTestId("smart-duty-shift")).toHaveText(schedule.label);

  // With one eligible shift selected by the server state, upload + submit is two interactions.
  await attachDutyPhoto(page);
  await clock.getByTestId("smart-duty-primary").click();
  await expect(clock.getByTestId("smart-duty-receipt")).toContainText("Time-In recorded");
  expect(submitted).toEqual(["TIME_IN"]);
});

test("SmartDutyClock shows photo upload only after camera failure inside the capture modal", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => { throw new Error("camera blocked"); } },
    });
  });
  await installStudentClock(page);
  await page.goto("/attendance");

  const clock = page.getByTestId("smart-duty-clock");
  await expect(clock.locator("#smart-duty-photo")).toHaveCount(1);
  await expect(clock.getByText("Upload a photo instead (max 5 MB)")).toHaveCount(0);
  await clock.getByTestId("smart-duty-primary").click();

  const dialog = page.getByTestId("smart-duty-capture-dialog");
  await expect(dialog.getByText("Capture your attendance evidence.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Upload photo instead" })).toBeVisible();
});

test("SmartDutyClock records Time-Out against the open session", async ({ page }) => {
  const submitted = await installStudentClock(page, { openSession: true });
  await page.goto("/attendance");

  const clock = page.getByTestId("smart-duty-clock");
  await expect(clock.getByTestId("smart-duty-state")).toHaveText("On duty");
  await attachDutyPhoto(page);
  await clock.getByTestId("smart-duty-primary").click();
  await expect(clock.getByTestId("smart-duty-receipt")).toContainText("Time-Out recorded");
  expect(submitted).toEqual(["TIME_OUT"]);
});

test("SmartDutyClock prevents duplicate punches during a rapid double click", async ({ page }) => {
  const submitted = await installStudentClock(page, { delayMs: 400 });
  await page.goto("/attendance");
  await expect(page.getByTestId("smart-duty-state")).toHaveText("Ready");
  await attachDutyPhoto(page);

  const primary = page.getByTestId("smart-duty-primary");
  await primary.dblclick({ delay: 40 });
  await expect(primary).toBeDisabled();
  await expect(page.getByTestId("smart-duty-receipt")).toContainText("Time-In recorded");
  expect(submitted).toEqual(["TIME_IN"]);
});

test("SmartDutyClock clears stale photoFile when an invalid replacement photo fails validation", async ({ page }) => {
  const submitted = await installStudentClock(page);
  await page.goto("/attendance");

  const clock = page.getByTestId("smart-duty-clock");
  await expect(clock.getByTestId("smart-duty-state")).toHaveText("Ready");

  await attachDutyPhoto(page);
  await expect(clock.getByText(/Photo ready/i)).toBeVisible();
  await expect(clock.getByTestId("smart-duty-primary")).toBeEnabled();

  await clock.locator("#smart-duty-photo").setInputFiles({
    name: "not-an-image.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("plain text"),
  });

  await expect(clock.getByText("Choose a JPEG, PNG, or WebP photo.")).toBeVisible();
  await expect(clock.getByText(/Photo ready/i)).toHaveCount(0);
  await expect(clock.getByTestId("smart-duty-primary")).toBeDisabled();
  expect(submitted).toEqual([]);
});

test("Admin approval sends an optional remark after confirmation", async ({ page }) => {
  const item = {
    id: "qa-approval",
    status: "PENDING",
    isIrregular: false,
    recordedHours: 2,
    student: { id: "qa-student", fullName: "QA Attendance Student", studentIdNo: "QA-001" },
    photoInKey: "qa.png",
    shiftDate: "2026-11-29T00:00:00.000Z",
    timeIn: "2026-11-29T01:00:00.000Z",
    timeOut: "2026-11-29T03:00:00.000Z",
  };
  let review: { status?: string; remarks?: string } | null = null;
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: {
    id: "qa-admin", fullName: "QA Technical Staff", email: ADMIN_EMAIL, role: "ADMIN",
  } } }));
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: { items: [item], total: 1 } }));
  await page.route("**/api/attendance/qa-approval/review", async (route) => {
    review = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/admin/attendance");
  await page.getByRole("button", { name: "Evidence", exact: true }).first().click();
  const evidence = page.getByRole("dialog", { name: "Attendance evidence" });
  await evidence.getByRole("button", { name: /Add review note/ }).click();
  await evidence.getByLabel("Review remarks").fill("Photo and shift details are verified.");
  await evidence.getByRole("button", { name: "Approve", exact: true }).click();
  const confirm = page.getByTestId("confirm-dialog");
  await expect(confirm).toBeVisible();
  expect(review).toBeNull();

  await confirm.getByTestId("confirm-dialog-confirm").click();
  await expect.poll(() => review).toEqual({ status: "APPROVED", remarks: "Photo and shift details are verified." });
});

test("Admin can approve all clean pending attendance in one action", async ({ page }) => {
  let cleanCount = 3;
  let approvedRequest = false;
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: {
    id: "qa-admin", fullName: "QA Technical Staff", email: ADMIN_EMAIL, role: "ADMIN",
  } } }));
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: {
    items: [], total: 0, cleanPendingCount: cleanCount,
  } }));
  await page.route("**/api/admin/attendance/approve-clean", async (route) => {
    approvedRequest = route.request().method() === "POST";
    cleanCount = 0;
    await route.fulfill({ json: { approvedCount: 3 } });
  });

  await page.goto("/admin/attendance");
  await page.getByRole("button", { name: "Approve All Clean (3)" }).click();
  const confirm = page.getByTestId("confirm-dialog");
  await expect(confirm).toContainText("3 clean pending records will be credited");
  await confirm.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByText("3 clean attendance records approved.", { exact: true })).toBeVisible();
  expect(approvedRequest).toBe(true);
});

test("Admin task return requires student remarks and keeps staff notes separate", async ({ page }) => {
  let review: Record<string, unknown> | null = null;
  const task = {
    task: {
      title: "QA Documentation Task",
      instructions: "Submit the signed equipment checklist.",
      category: "Documentation",
      deadline: "2026-12-31T00:00:00.000Z",
      createdById: "qa-admin",
      assignments: [{
        id: "qa-assignment",
        status: "SUBMITTED",
        student: { id: "qa-student", fullName: "QA Task Student", studentIdNo: "QA-002" },
        submissions: [{
          id: "qa-submission",
          version: 1,
          summary: "Checklist attached.",
          attachmentKeys: [],
          submittedAt: "2026-11-29T02:00:00.000Z",
        }],
        remarks: [],
      }],
    },
  };
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: { user: {
    id: "qa-admin", fullName: "QA Technical Staff", email: ADMIN_EMAIL, role: "ADMIN",
  } } }));
  await page.route("**/api/tasks/qa-task", (route) => route.fulfill({ json: task }));
  await page.route("**/api/tasks/qa-task/review", async (route) => {
    review = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto("/admin/tasks/qa-task");
  await page.getByRole("button", { name: "Return", exact: true }).click();
  await expect(page.getByText("Student-visible return remarks are mandatory.", { exact: true })).toBeVisible();
  expect(review).toBeNull();

  await page.getByLabel(/Student-visible return remarks/).fill("Please attach the signed checklist.");
  await page.getByLabel("Private staff-only notes").fill("Check legibility on the next review.");
  await page.getByRole("button", { name: "Return", exact: true }).click();
  await expect.poll(() => review).toEqual({
    assignmentId: "qa-assignment",
    status: "RETURNED",
    studentRemark: "Please attach the signed checklist.",
    internalNote: "Check legibility on the next review.",
  });
});

test("student and SuperAdmin management boundaries remain enforced", async ({ page }) => {
  await login(page, STUDENT_EMAIL, "/student");
  await page.goto("/admin/students");
  await expect(page.getByRole("alert").getByText("The student directory is limited to Technical Staff accounts.")).toBeVisible();
  const studentDirectoryStatus = await page.evaluate(async () => {
    const response = await fetch("/api/admin/students?page=1&pageSize=15");
    return response.status;
  });
  expect(studentDirectoryStatus).toBe(403);

  await login(page, SUPERADMIN_EMAIL, "/superadmin");
  await page.goto("/messages");
  await expect(page.getByRole("button", { name: "New Conversation" })).toBeVisible();
  const messageStatus = await page.evaluate(async () => {
    const response = await fetch("/api/messages?page=1&pageSize=5");
    return response.status;
  });
  expect(messageStatus).toBe(200);
});

test("Admin and SuperAdmin management views fit 320px and 430px and save screenshots", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const adminRoutes = [
    "/admin",
    "/admin/attendance",
    "/admin/tasks",
    "/admin/students",
    "/admin/batches",
    "/admin/reports",
    "/admin/logs",
  ];
  const superadminTabs = ["overview", "admins", "config", "escalations", "audit", "rooms", "live-duty"];
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

  await login(page, ADMIN_EMAIL, "/admin");
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of adminRoutes) {
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await expect(page.locator("h1").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await assertNoHorizontalOverflow(page, route);
      if (route === "/admin" && testInfo.project.name === "desktop") {
        await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, `admin-${width}.png`) });
      }
    }
  }

  await login(page, SUPERADMIN_EMAIL, "/superadmin");
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 900 });
    for (const tab of superadminTabs) {
      const route = `/superadmin?tab=${tab}`;
      await page.goto(route, { waitUntil: "domcontentloaded" });
      if (tab === "overview") {
        await expect(page.getByRole("heading", { name: "Action center" })).toBeVisible();
      } else {
        await expect(page.locator('[aria-label="Subsystem workspace"]')).toBeVisible();
      }
      await page.waitForLoadState("networkidle");
      await assertNoHorizontalOverflow(page, route);
      if (tab === "admins" && testInfo.project.name === "desktop") {
        await page.getByLabel("Search Technical Staff by name or email").fill(ADMIN_EMAIL);
        await expect(
          page.locator('[data-testid="responsive-table-desktop"]:visible, [data-testid="responsive-table-mobile"]:visible')
            .getByText(ADMIN_EMAIL, { exact: true }),
        ).toBeVisible();
        await page.waitForLoadState("networkidle");
        await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, `superadmin-${width}.png`) });
      }
    }
  }
});
