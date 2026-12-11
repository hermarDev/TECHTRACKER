import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";
const SUPERADMIN_EMAIL = "superadmin@aclc-mandaue.edu.ph";

const students = [
  { id: "student-a", fullName: "Ada Student", studentIdNo: "A-100" },
  { id: "student-b", fullName: "Ben Student", studentIdNo: "B-200" },
];

async function login(page: Page, email: string, destination: string) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination.replaceAll("/", "\\/")}$`));
}

async function mockLiveDuty(page: Page) {
  await page.route("**/api/admin/live-duty**", (route) => route.fulfill({ json: {
    serverTime: "2026-12-02T08:00:00.000Z",
    shiftDate: "2026-12-02",
    summary: { onDutyTotal: 2, expectedActiveStudents: 2, priorDayOpenCount: 0, idleCount: 2, bySchedule: [] },
    items: students.map((student, index) => ({
      attendanceId: `attendance-${index}`,
      student,
      batch: { id: "batch-1", name: "Batch A", section: "Section 1" },
      schedule: null,
      shiftDate: "2026-12-02",
      timeIn: "2026-12-02T08:00:00.000Z",
      isIrregular: false,
      isPriorDay: false,
      isOverdueTimeOut: false,
      activeTask: null,
    })),
  } }));
  await page.route("**/api/config/options", (route) => route.fulfill({ json: {
    taskCategories: ["Maintenance", "Inventory"],
    taskTemplates: [],
  } }));
}

async function assertNoOverflow(page: Page) {
  const metrics = await page.evaluate(() => ({ root: document.documentElement.scrollWidth, body: document.body.scrollWidth, width: window.innerWidth }));
  expect(metrics.root).toBeLessThanOrEqual(metrics.width);
  expect(metrics.body).toBeLessThanOrEqual(metrics.width);
}

test("dashboard routes render without horizontal overflow on desktop and 320px mobile", async ({ page }) => {
  for (const [email, route] of [[SUPERADMIN_EMAIL, "/superadmin"], [ADMIN_EMAIL, "/admin"]]) {
    await login(page, email, route);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator("main h1").first()).toBeVisible();
    await assertNoOverflow(page);
    await page.setViewportSize({ width: 320, height: 720 });
    await assertNoOverflow(page);
  }
});

test("Live Duty bulk assignment supports mobile selection and submits one transactional multi-assignee POST", async ({ page }) => {
  await mockLiveDuty(page);
  await login(page, SUPERADMIN_EMAIL, "/superadmin");
  await page.goto("/superadmin?tab=live-duty");

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("checkbox", { name: "Select all visible" }).check();
  await expect(page.getByTestId("live-duty-bulk-actions")).toContainText("2 selected");
  await page.getByTestId("live-duty-bulk-actions").getByRole("button", { name: "Assign task" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Inspect workstations");
  await dialog.getByLabel("Description").fill("Check keyboard and mouse condition.");
  await dialog.getByLabel("Lab room (optional)").fill("Computer Lab 1");
  await dialog.getByLabel("Due date (Mandaue)").fill("2026-12-03T17:00");
  await expect(dialog.locator("#live-duty-bulk-category")).toContainText("Maintenance");

  const posts: Array<{ studentIds: string[] }> = [];
  let shouldFail = true;
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const body = route.request().postDataJSON() as { studentIds: string[] };
    posts.push(body);
    if (shouldFail) {
      shouldFail = false;
      await route.fulfill({ status: 409, json: { error: "One or more students already have this task." } });
    } else {
      await route.fulfill({ status: 201, json: { task: { id: "task-bulk-1" } } });
    }
  });
  await dialog.getByRole("button", { name: "Assign task" }).dispatchEvent("click");
  await expect(dialog.getByRole("alert")).toContainText("One or more students already have this task.");
  expect(posts).toHaveLength(1);
  expect(posts[0].studentIds.slice().sort()).toEqual(["student-a", "student-b"]);

  await dialog.getByRole("button", { name: "Assign task" }).dispatchEvent("click");
  await expect(dialog).toBeHidden();
  expect(posts).toHaveLength(2);
  expect(posts[1].studentIds.slice().sort()).toEqual(["student-a", "student-b"]);

  await page.getByRole("checkbox", { name: "Select all visible" }).check();
  await page.setViewportSize({ width: 320, height: 720 });
  await assertNoOverflow(page);
  const bulkAssign = page.getByTestId("live-duty-bulk-actions").getByRole("button", { name: "Assign task" });
  await expect(bulkAssign).toBeVisible();
  const navBox = await page.getByTestId("mobile-navigation").boundingBox();
  const bulkBox = await page.getByTestId("live-duty-bulk-actions").boundingBox();
  expect(bulkBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  expect(bulkBox!.y + bulkBox!.height).toBeLessThanOrEqual(navBox!.y + 1);
  const checkboxes = page.getByRole("checkbox");
  for (let index = 0; index < await checkboxes.count(); index += 1) {
    const box = checkboxes.nth(index);
    const size = await box.boundingBox();
    expect(size?.width).toBeGreaterThanOrEqual(44);
    expect(size?.height).toBeGreaterThanOrEqual(44);
  }
});
