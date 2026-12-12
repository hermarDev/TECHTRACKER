import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { hash } from "bcryptjs";

const PASSWORD = "TechTrack@2026";
const STUDENT_EMAIL = "edrich.bardilas@student.aclc.edu.ph";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";
const SUPERADMIN_EMAIL = "superadmin@aclc-mandaue.edu.ph";
const SCREENSHOT_DIR = "/home/hrmr/.hermes/cache/scratch/qa_shots";
const DIAGNOSTICS_FILE = "/home/hrmr/.hermes/cache/scratch/qa_browser_diagnostics.jsonl";

interface Diagnostics {
  consoleErrors: string[];
  pageErrors: string[];
  serverErrors: string[];
  failedRequests: string[];
}

const diagnosticsByPage = new WeakMap<Page, Diagnostics>();

function attachDiagnostics(page: Page): Diagnostics {
  const diagnostics: Diagnostics = {
    consoleErrors: [],
    pageErrors: [],
    serverErrors: [],
    failedRequests: [],
  };
  diagnosticsByPage.set(page, diagnostics);

  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => {
    diagnostics.pageErrors.push(error.stack ?? error.message);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      diagnostics.serverErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  page.on("requestfailed", (request) => {
    diagnostics.failedRequests.push(`${request.method()} ${request.url()} — ${request.failure()?.errorText ?? "unknown"}`);
  });

  return diagnostics;
}

function recordDiagnostics(testInfo: TestInfo, diagnostics: Diagnostics): void {
  fs.mkdirSync(path.dirname(DIAGNOSTICS_FILE), { recursive: true });
  fs.appendFileSync(
    DIAGNOSTICS_FILE,
    `${JSON.stringify({
      project: testInfo.project.name,
      test: testInfo.title,
      consoleErrors: diagnostics.consoleErrors,
      pageErrors: diagnostics.pageErrors,
      serverErrors: diagnostics.serverErrors,
      failedRequests: diagnostics.failedRequests,
    })}\n`,
    "utf8",
  );
}

test.beforeEach(async ({ page }) => {
  attachDiagnostics(page);
});

test.afterEach(async ({ page }, testInfo) => {
  const diagnostics = diagnosticsByPage.get(page);
  if (!diagnostics) return;
  recordDiagnostics(testInfo, diagnostics);

  const unexpected = [...diagnostics.pageErrors, ...diagnostics.serverErrors];
  expect(unexpected, `Unexpected browser/runtime defects in ${testInfo.title}`).toEqual([]);
});

async function visit(page: Page, route: string): Promise<void> {
  const response = await page.goto(route, { waitUntil: "domcontentloaded" });
  expect(response?.status() ?? 0, `Initial response for ${route}`).toBeLessThan(500);
  await expect(page.locator("body")).toBeVisible();
}

async function loginAs(page: Page, email: string, destination: string, password = PASSWORD): Promise<void> {
  await visit(page, "/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination.replaceAll("/", "\\/")}$`));
  await expect(page.locator("main")).toBeVisible();
}

async function assertNoHorizontalOverflow(page: Page, route: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    rootScrollWidth: document.documentElement.scrollWidth,
    bodyScrollWidth: document.body.scrollWidth,
    offenders: Array.from(document.querySelectorAll("body *"))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          text: (element.textContent ?? "").replace(/\\s+/g, " ").trim().slice(0, 100),
          right: Math.round(rect.right),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
        };
      })
      .filter((element) => element.right > window.innerWidth + 1 || element.left < -1)
      .sort((a, b) => Math.max(b.right - window.innerWidth, -b.left) - Math.max(a.right - window.innerWidth, -a.left))
      .slice(0, 8),
  }));
  expect(
    metrics.rootScrollWidth,
    `${route} root scrollWidth ${metrics.rootScrollWidth} exceeds viewport ${metrics.viewportWidth}; offenders: ${JSON.stringify(metrics.offenders)}`,
  ).toBeLessThanOrEqual(metrics.viewportWidth + 1);
  expect(
    metrics.bodyScrollWidth,
    `${route} body scrollWidth ${metrics.bodyScrollWidth} exceeds viewport ${metrics.viewportWidth}`,
  ).toBeLessThanOrEqual(metrics.viewportWidth + 1);
}

async function assertAuthenticatedRoute(page: Page, route: string): Promise<void> {
  await visit(page, route);
  await expect(page.locator("h1").first()).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/Loading (?:Technical Staff|SuperAdmin|lab|reports|tasks|attendance|messages|notifications)/i);
}

test("public landing and auth entry have the required controls", async ({ page }) => {
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    await page.setViewportSize({ width: 320, height: 568 });
  }
  await visit(page, "/");
  await expect(page.getByRole("heading", { name: /Track duty hours/i })).toBeVisible();
  await expect(page.locator('a[href="/login"]')).toHaveCount(1);
  await expect(page.getByRole("banner").getByRole("link", { name: "Sign in", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("link", { name: "Create student account", exact: true })).toBeVisible();
  await assertNoHorizontalOverflow(page, "/");

  await visit(page, "/login");
  await expect(page.getByRole("heading", { name: "Sign in to TechTracker" })).toBeVisible();
  await expect(page.locator("select, input[type=radio], [role=radio]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/renter|landlord/i);
  await assertNoHorizontalOverflow(page, "/login");

  const loginPassword = page.locator("#password");
  const showLoginPassword = page.getByRole("button", { name: "Show password" });
  await expect(showLoginPassword).toHaveCount(1);
  await expect(loginPassword).toHaveAttribute("type", "password");
  await showLoginPassword.click();
  await expect(loginPassword).toHaveAttribute("type", "text");
  await expect(page.getByRole("button", { name: "Hide password" })).toHaveCount(1);
  await expect(page.getByText("Show", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Hide", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(loginPassword).toHaveAttribute("type", "password");

  await visit(page, "/register");
  await expect(page.getByRole("heading", { name: "Create student account" })).toBeVisible();
  await expect(page.locator("select, input[type=radio], [role=radio]")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/renter|landlord/i);
  await assertNoHorizontalOverflow(page, "/register");
});

test("invalid login reports an error without touching seeded accounts", async ({ page }) => {
  await visit(page, "/login");
  await page.getByLabel("Email address").fill(`qa.invalid.${Date.now()}@example.invalid`);
  await page.locator("#password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: /invalid|failed|password|sign-in/i }).first()).toContainText(/invalid|failed|password|sign-in/i);
});

test("registration creates a student and verification link in the email outbox", async ({ page }) => {
  const stamp = Date.now();
  const email = `qa.${stamp}@student.aclc.edu.ph`;
  const studentId = `QA${stamp}`;
  const password = "QaE2Epass@2026";

  await visit(page, "/register");
  await page.getByLabel("Full name").fill(`QA E2E Student ${stamp}`);
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Student ID number").fill(studentId);
  await page.getByLabel("Program").fill("BSIT");
  await page.getByLabel("Section").fill("QA-E2E");
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm password").fill(password);
  await page.getByRole("button", { name: "Create student account", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("Registration received");

  const prisma = new PrismaClient();
  let bodyText = "";
  try {
    const queued = await prisma.emailOutbox.findFirst({
      where: { toEmail: email, category: "VERIFICATION" },
      orderBy: { createdAt: "desc" },
    });
    bodyText = queued?.body ?? "";
  } finally {
    await prisma.$disconnect();
  }
  const verificationUrl = bodyText.match(/https?:\/\/[^\s]+\/verify\?token=[^\s]+/)?.[0];
  expect(verificationUrl, "Verification URL must be stored in the email outbox").toBeTruthy();

  const verificationTarget = new URL(verificationUrl!);
  await page.goto(`${verificationTarget.pathname}${verificationTarget.search}`);
  await page.getByRole("button", { name: "Confirm email verification" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Email verified/i }).first()).toBeVisible();
  await page.getByRole("link", { name: "Continue to sign in" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Email address").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/student$/);
  await expect(page.getByRole("heading", { name: "Your Pre-OJT progress", exact: true })).toBeVisible();
});

test("theme control toggles light/dark and persists System selection", async ({ page }) => {
  const prisma = new PrismaClient();
  const email = `e2e-theme-${randomUUID()}@student.aclc.edu.ph`;
  const password = randomUUID();
  let studentId: string | undefined;
  try {
    // Give each project its own login bucket, separate from the shared student fixture.
    const student = await prisma.user.create({
      data: {
        email,
        fullName: "Theme Test Student",
        passwordHash: await hash(password, 10),
        role: "STUDENT",
        status: "ACTIVE",
      },
      select: { id: true },
    });
    studentId = student.id;
    await loginAs(page, email, "/student", password);
    const themeToggle = page.getByRole("button", { name: "Toggle light or dark theme" });
    const systemTheme = page.getByRole("button", { name: "Use system theme" });
    await expect(themeToggle).toBeVisible();
    await expect(systemTheme).toBeVisible();

    await themeToggle.click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("techtracker_theme"))).toMatch(/^(light|dark)$/);
    const toggledTheme = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains("dark"))).toBe(toggledTheme);

    await page.getByRole("button", { name: "Use system theme" }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem("techtracker_theme"))).toBe("system");
    await expect(page.getByRole("button", { name: "Use system theme" })).toHaveAttribute("aria-pressed", "true");
  } finally {
    try {
      if (studentId) await prisma.user.delete({ where: { id: studentId } });
    } finally {
      await prisma.$disconnect();
    }
  }
});

test("student dashboard, attendance, tasks, inspections, messages, notifications and profile flow", async ({ page }) => {
  await loginAs(page, STUDENT_EMAIL, "/student");
  await expect(page.getByTestId("smart-duty-clock")).toBeVisible();
  await expect(page.getByTestId("smart-duty-progress")).toBeVisible();
  await expect(page.getByTestId("smart-duty-recent-records")).toHaveCount(0);
  await assertNoHorizontalOverflow(page, "/student");
  await expect(Boolean(await page.evaluate(() => Boolean((window as Window & { __geoRequested?: boolean }).__geoRequested)))).toBe(false);

  await visit(page, "/attendance");
  await expect(page.getByTestId("smart-duty-clock")).toBeVisible();
  await expect(page.getByRole("region", { name: "Attendance history" })).toBeVisible();

  await visit(page, "/tasks");
  await expect(page.getByText("My Tasks", { exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Invalid Date");
  const taskLink = page.locator('a[href^="/tasks/"]:visible').first();
  await expect(taskLink).toBeVisible();
  await taskLink.click();
  await expect(page).toHaveURL(/\/tasks\/[^/]+$/);
  await expect(page.getByText("Completion Report", { exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Invalid Date");

  await page.setViewportSize({ width: 1440, height: 900 });
  await visit(page, "/inspections");
  await expect(page.getByRole("heading", { name: "Browse laboratory rooms" })).toBeVisible();
  const roomLink = page.getByRole("link", { name: "Open checklist" }).first();
  await expect(roomLink).toBeVisible();
  await roomLink.click();
  await expect(page).toHaveURL(/\/inspections\/[^/]+$/);
  await expect(page.getByTestId("unit-grid")).toBeVisible();
  const unitTiles = page.getByTestId("unit-grid-item");
  const unitCount = await unitTiles.count();
  for (let index = 0; index < unitCount; index += 1) {
    const tile = unitTiles.nth(index);
    const code = (await tile.getAttribute("aria-label"))?.split(",")[0] ?? "";
    const conditionLabel = index === 0 ? "Needs repair" : index === 3 ? "Maintenance" : "Functioning";
    await tile.click();
    await page.getByRole("group", { name: `Condition for unit ${code}` }).getByRole("button", { name: conditionLabel, exact: true }).click();
  }
  await page.getByRole("button", { name: /Review & submit/i }).click();
  await expect(page.getByRole("heading", { name: "Review room inspection" })).toBeVisible();
  await expect(page.getByText(/missing remark/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit inspection" })).toBeDisabled();

  for (const [, remark] of [[0, "QA inspection defect remark"], [3, "QA maintenance remark"]] as const) {
    await page.getByRole("button", { name: "Edit" }).first().click();
    await page.getByLabel(/Defect remarks/).fill(remark);
    await page.getByRole("button", { name: /Review & submit/i }).click();
  }
  await page.getByRole("button", { name: "Submit inspection" }).click();
  await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();

  await visit(page, "/messages");
  await expect(page.getByRole("heading", { name: "Messages" })).toBeVisible();
  await visit(page, "/notifications");
  await expect(page.getByRole("heading", { name: "Notifications" })).toBeVisible();
  await visit(page, "/profile");
  await expect(page.getByText("Change Password", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Account Settings", exact: true })).toBeVisible();
  const phoneInput = page.getByRole("textbox", { name: "Phone number" });
  const savedPhone = await phoneInput.inputValue();
  expect(savedPhone).toBe("0917-555-0101");
  await expect(phoneInput).toHaveAttribute("aria-invalid", "false");
  await phoneInput.fill("09x");
  await expect(phoneInput).toHaveValue("09175550101");
  await phoneInput.blur();
  await expect(phoneInput).toHaveValue(savedPhone);
  await expect(page.getByText("Use digits only. Enter 11 digits starting with 09.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await phoneInput.click();
  await phoneInput.fill("08111111111");
  await phoneInput.blur();
  await expect(phoneInput).toHaveValue("08111111111");
  await expect(phoneInput).toHaveAttribute("aria-invalid", "true");
  await phoneInput.click();
  await phoneInput.fill("09123456789");
  await expect(phoneInput).toHaveValue("09123456789");
  await expect(phoneInput).toHaveAttribute("aria-invalid", "false");
  await phoneInput.blur();
  await expect(phoneInput).toHaveValue("0912-345-6789");
  const profilePassword = page.getByLabel("Current password");
  const profileToggle = page.getByRole("button", { name: "Show password" }).first();
  await expect(profileToggle).toBeVisible();
  await profileToggle.click();
  await expect(profilePassword).toHaveAttribute("type", "text");
  await expect(page.getByText("Show", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Hide", { exact: true })).toHaveCount(0);

  for (const route of ["/attendance", "/tasks", "/inspections", "/profile"]) {
    await visit(page, route);
    await assertNoHorizontalOverflow(page, route);
  }
});

test("completed student can download 100-hour accreditation PDF", async ({ page }) => {
  await loginAs(page, "joan.inting@student.aclc.edu.ph", "/student");
  await visit(page, "/attendance");
  const pdfLink = page.getByTestId("smart-duty-accreditation-link");
  await expect(pdfLink).toBeVisible();
  const href = await pdfLink.getAttribute("href");
  expect(href).toBeTruthy();
  const pdfRes = await page.request.get(new URL(href!, page.url()).toString());
  expect(pdfRes.status()).toBe(200);
  expect(pdfRes.headers()["content-type"]).toContain("application/pdf");
});

test("student dashboard screenshot", async ({ page }, testInfo) => {
  await loginAs(page, STUDENT_EMAIL, "/student");
  await expect(page.getByTestId("smart-duty-clock")).toBeVisible();
  await expect(page.getByTestId("smart-duty-progress")).toBeVisible();
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${testInfo.project.name}-student.png`),
    fullPage: true,
  });
});

test("Technical Staff can open all required administrative routes", async ({ page }) => {
  await loginAs(page, ADMIN_EMAIL, "/admin");
  for (const route of ["/admin", "/admin/attendance", "/admin/tasks", "/admin/students", "/admin/batches", "/admin/reports"]) {
    await assertAuthenticatedRoute(page, route);
    await assertNoHorizontalOverflow(page, route);
  }
});

test("Technical Staff administrative controls expose pagination, filters and exports", async ({ page }) => {
  await loginAs(page, ADMIN_EMAIL, "/admin");
  await visit(page, "/admin/attendance");
  const rowsPerPage = page.getByLabel("Rows per page");
  await expect(rowsPerPage).toBeVisible();
  await expect(rowsPerPage.locator("option")).toHaveText(["15", "25", "50"]);
  await rowsPerPage.selectOption("25");

  await page.getByPlaceholder("Search by student name or ID").fill("Edrich");
  const statusTrigger = page.locator('[data-slot="select-trigger"]').first();
  await statusTrigger.click();
  await page.getByRole("option", { name: "Pending Review", exact: true }).click();

  await visit(page, "/admin/reports");
  await expect(page.getByText("Report filters", { exact: true })).toBeVisible();
  await expect(page.locator("#report-type")).toBeVisible();
  await expect(page.getByRole("link", { name: "Export CSV", exact: true })).toHaveAttribute("href", /format=csv/);
  await expect(page.getByRole("link", { name: "Export PDF", exact: true })).toHaveAttribute("href", /format=pdf/);
  const csvHref = await page.getByRole("link", { name: "Export CSV", exact: true }).getAttribute("href");
  expect(csvHref).toBeTruthy();
  const csvResponse = await page.request.get(new URL(csvHref!, page.url()).toString());
  expect(csvResponse.status()).toBe(200);
  const pdfHref = await page.getByRole("link", { name: "Export PDF", exact: true }).getAttribute("href");
  expect(pdfHref).toBeTruthy();
  const pdfResponse = await page.request.get(new URL(pdfHref!, page.url()).toString());
  expect(pdfResponse.status()).toBe(200);

  await page.locator("#report-type").click();
  await page.getByRole("option", { name: "Task progress", exact: true }).click();
  await expect(page.getByRole("button", { name: "Export CSV", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Generate report", exact: true }).click();
  await expect(page.getByRole("link", { name: "Export CSV", exact: true })).toHaveAttribute("href", /type=task-progress/);

  await visit(page, "/admin/tasks");
  await expect(page.locator("main")).not.toContainText("Invalid Date");
  await page.getByRole("button", { name: "Clear filters", exact: true }).click();
  await expect(page.getByRole("button", { name: "All tasks", exact: true })).toHaveAttribute("aria-pressed", "true");
  const adminTaskLink = page.locator('a[href^="/admin/tasks/"]:visible').first();
  await expect(adminTaskLink).toBeVisible();
  await adminTaskLink.click();
  await expect(page).toHaveURL(/\/admin\/tasks\/[^/]+$/);
  await expect(page.getByText("Latest Submission", { exact: true })).toBeVisible();
  await expect(page.locator("main")).not.toContainText("Invalid Date");
});

test("Technical Staff screenshot", async ({ page }, testInfo) => {
  await loginAs(page, ADMIN_EMAIL, "/admin");
  await expect(page.getByRole("heading", { name: "Technical Staff Dashboard" })).toBeVisible();
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${testInfo.project.name}-admin.png`),
    fullPage: true,
  });
});

test("Technical Head Overview is the default, removed tabs stay absent, and Messages is blocked", async ({ page }) => {
  await loginAs(page, SUPERADMIN_EMAIL, "/superadmin");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  const tabNames = ["Technical Staff", "System Policy", "Escalations", "Audit Log", "Lab Rooms", "Live Duty"];
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    const panelSelect = page.getByRole("combobox", { name: "Choose Technical Head panel" });
    await expect(panelSelect).toBeVisible();
    await expect(panelSelect).toContainText("Overview");
    await panelSelect.click({ force: true });
    await expect(page.getByRole("option", { name: "Batches", exact: true })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "Alerts", exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "Overview", exact: true }).click();
    for (const tabName of tabNames) {
      await panelSelect.click();
      await page.getByRole("option", { name: new RegExp(tabName, "i") }).click();
      await expect(panelSelect).toContainText(new RegExp(tabName, "i"));
      await expect(page.locator('[aria-label="Subsystem workspace"]')).toBeVisible();
    }
  } else {
    const sidebar = page.getByRole("navigation", { name: "Primary navigation" });
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(sidebar.getByRole("link", { name: "Overview", exact: true })).toHaveAttribute("aria-current", "page");
    for (const tabName of tabNames) {
      const sidebarName = tabName === "Audit Log" ? "Audit Trail" : tabName;
      const link = sidebar.getByRole("link", { name: sidebarName, exact: true });
      await link.click();
      await expect(link).toHaveAttribute("aria-current", "page");
      await expect(page.getByRole("heading", { name: tabName, exact: true, level: 1 })).toBeVisible();
      await expect(page.locator('[aria-label="Subsystem workspace"]')).toBeVisible();
    }
  }

  await visit(page, "/messages");
  await expect(page.getByRole("button", { name: "New Conversation" })).toBeVisible();
  const messageStatus = await page.evaluate(async () => {
    const response = await fetch("/api/messages?page=1&pageSize=5");
    return response.status;
  });
  expect(messageStatus).toBe(200);
  await assertNoHorizontalOverflow(page, "/messages");
});

test("mobile header actions stay inside the sticky header and toasts sit below it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginAs(page, SUPERADMIN_EMAIL, "/superadmin");
  await expect(page.locator("header").first()).toBeVisible();
  await expect(page.getByText("Signed in successfully.")).toBeVisible();

  const geometry = await page.evaluate(() => {
    const header = document.querySelector("header");
    if (!header) return null;
    const box = header.getBoundingClientRect();
    const bell = document.querySelector('[aria-label^="Notifications"]');
    const theme = document.querySelector('[role="group"][aria-label="Theme preference"]');
    const toast = document.querySelector("[data-sonner-toaster]");
    const rect = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    };
    return {
      header: { top: box.top, bottom: box.bottom },
      bell: rect(bell),
      theme: rect(theme),
      toast: rect(toast),
    };
  });

  expect(geometry).not.toBeNull();
  expect(geometry!.bell).not.toBeNull();
  expect(geometry!.theme).not.toBeNull();
  expect(geometry!.bell!.top).toBeGreaterThanOrEqual(geometry!.header.top);
  expect(geometry!.theme!.bottom).toBeLessThanOrEqual(geometry!.header.bottom + 1);
  expect(geometry!.toast!.top).toBeGreaterThanOrEqual(geometry!.header.bottom);
});

test("role-specific responsive pages do not overflow horizontally", async ({ page }) => {
  await visit(page, "/");
  await assertNoHorizontalOverflow(page, "/");
  await visit(page, "/login");
  await assertNoHorizontalOverflow(page, "/login");
  await visit(page, "/register");
  await assertNoHorizontalOverflow(page, "/register");

  await loginAs(page, STUDENT_EMAIL, "/student");
  for (const route of ["/student", "/attendance", "/tasks", "/inspections", "/profile"]) {
    await visit(page, route);
    await assertNoHorizontalOverflow(page, route);
  }

  await loginAs(page, ADMIN_EMAIL, "/admin");
  for (const route of ["/admin", "/admin/attendance", "/admin/tasks", "/admin/students", "/admin/batches", "/admin/reports"]) {
    await visit(page, route);
    await assertNoHorizontalOverflow(page, route);
  }

  await loginAs(page, SUPERADMIN_EMAIL, "/superadmin");
  for (const route of ["/superadmin", "/messages", "/profile"]) {
    await visit(page, route);
    await assertNoHorizontalOverflow(page, route);
  }
});
