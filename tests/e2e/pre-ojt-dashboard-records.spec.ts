import { expect, test, type Page } from "@playwright/test";

async function login(page: Page, email: string, destination: RegExp) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("#password").fill("TechTrack@2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(destination);
}

test("overview charts switch by focus and touch, with linked KPI cards and responsive disclosure", async ({ page }, testInfo) => {
  await login(page, "superadmin@aclc-mandaue.edu.ph", /\/superadmin$/);
  for (const width of [1920, 1024, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  const disclosure = page.getByRole("button", { name: "Recent system activity" });
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");
  expect((await disclosure.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await disclosure.press("Enter");
  await expect(disclosure).toHaveAttribute("aria-expanded", "true");
  await disclosure.press("Space");
  await expect(disclosure).toHaveAttribute("aria-expanded", "false");

  const overview = page.getByRole("region", { name: "Institution summary" });
  const controls = overview.getByRole("group", { name: "Choose overview chart" });
  const batches = overview.getByRole("link", { name: /^Batches/ });
  await batches.focus();
  await expect(overview.getByRole("heading", { name: "Batch status" })).toBeVisible();
  await expect(batches).toHaveAttribute("href", "/admin/batches");
  const counts = batches.locator(".tabular-nums");
  await expect(counts).toHaveCSS("text-align", "right");
  if (testInfo.project.name === "desktop") {
    await overview.getByRole("link", { name: /^Technical Staff/ }).hover();
    await expect(overview.getByRole("heading", { name: "Staff accounts by role" })).toBeVisible();
  }
  const inspections = controls.getByRole("button", { name: "Lab Inspections" });
  if (testInfo.project.name === "mobile") await inspections.tap();
  else await inspections.press("Space");
  await expect(inspections).toHaveAttribute("aria-pressed", "true");
  await expect(overview.getByRole("heading", { name: "Lab inspection outcomes" })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByText("Signed in successfully.")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("overview-320.png"), fullPage: true });
  await overview.getByRole("link", { name: /^Technical Staff/ }).click();
  await expect(page).toHaveURL(/tab=admins$/);

  await login(page, "coordinator@aclc-mandaue.edu.ph", /\/admin$/);
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/admin$/);
  const program = page.getByRole("region", { name: "Program overview" });
  await expect(program.getByRole("link", { name: /^Account/ })).toHaveCount(0);
  await expect(program.getByRole("link", { name: /^Tasks/ })).toHaveAttribute("href", "/admin/tasks");
  await expect(page.getByRole("button", { name: "Program snapshot" })).toHaveAttribute("aria-expanded", "false");
  for (const width of [320, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await expect(page.getByRole("button", { name: "Program snapshot" })).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: testInfo.outputPath("Technical Staff-1920.png"), fullPage: true });
});

test("student previews and prints the selected Pre-OJT record", async ({ page }, testInfo) => {
  await login(page, "edrich.bardilas@student.aclc.edu.ph", /\/student$/);
  const preview = { student: { fullName: "Printable Student", studentIdNo: "ST-001", program: "BSIT", section: "4A", batchName: "Batch A" }, generatedOn: "2026-12-09" };
  await page.route("**/api/pre-ojt-records/daily-time-record", (route) => route.fulfill({ json: {
    ...preview,
    document: { kind: "daily-time-record", entries: [{ id: "shift", shiftDate: "2026-12-08", timeIn: "2026-12-08T01:00:00Z", timeOut: "2026-12-08T06:00:00Z", status: "APPROVED", recordedHours: 5, creditedHours: 5 }] },
  } }));
  await page.route("**/api/pre-ojt-records/certificate", (route) => route.fulfill({ json: {
    ...preview,
    document: { kind: "certificate", creditedHours: 100, requiredHours: 100, firstShiftDate: "2026-11-09", lastShiftDate: "2026-12-09" },
  } }));
  await page.route("**/api/pre-ojt-records/ojt-log", (route) => route.fulfill({ json: {
    ...preview,
    document: { kind: "ojt-log", entries: [{ id: "task", activityAt: "2026-12-08T18:00:00Z", title: "Lab inventory", category: "Maintenance", summary: "A".repeat(300), status: "ACCEPTED" }] },
  } }));
  await page.getByRole("link", { name: "Pre-OJT records" }).click();
  const recordNav = page.getByRole("navigation", { name: "Pre-OJT record type" });
  await expect(page.getByRole("heading", { name: "Daily Time Record" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("table", { name: "Duty shifts in Asia/Manila" })).toBeVisible();
  await page.pdf({ path: testInfo.outputPath("dtr.pdf"), preferCSSPageSize: true });
  await page.emulateMedia({ media: "screen" });
  await recordNav.getByRole("link", { name: "OJT Log" }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole("heading", { name: "Lab inventory" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("table", { name: "OJT activities in Asia/Manila" })).toBeVisible();
  await expect(recordNav).toBeHidden();
  await page.pdf({ path: testInfo.outputPath("ojt-log.pdf"), preferCSSPageSize: true });
  await page.emulateMedia({ media: "screen" });
  await recordNav.getByRole("link", { name: "Certificate of Completion" }).click();
  await expect(page.getByText("100h 00m Accredited Hours")).toBeVisible();
  const print = page.getByRole("button", { name: "Print / Save as PDF" });
  expect((await print.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => { window.print = () => { document.body.dataset.printInvoked = "true"; }; });
  await print.click();
  await expect(page.locator("body")).toHaveAttribute("data-print-invoked", "true");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByText("Signed in successfully.")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("certificate-320.png"), fullPage: true });
  await page.emulateMedia({ media: "print" });
  await expect(print).toBeHidden();
  await expect(page.getByRole("heading", { name: "Certificate of Completion" })).toBeVisible();
  await page.pdf({ path: testInfo.outputPath("certificate.pdf"), preferCSSPageSize: true });
});
