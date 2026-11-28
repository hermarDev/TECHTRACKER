import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";

function parseArgs(argv) {
  const args = {
    out: "docs/ux/screenshots/before",
    base: "http://127.0.0.1:3223",
    widths: [390, 1440],
    themes: ["light"],
    darkRoutes: [],
    measureFlows: true,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--out" && v) { args.out = v; i += 1; }
    else if (k === "--base" && v) { args.base = v.replace(/\/$/, ""); i += 1; }
    else if (k === "--widths" && v) { args.widths = v.split(",").map((n) => Number(n.trim())).filter(Boolean); i += 1; }
    else if (k === "--themes" && v) { args.themes = v.split(",").map((t) => t.trim()).filter(Boolean); i += 1; }
    else if (k === "--dark-routes" && v) { args.darkRoutes = v.split(",").map((r) => r.trim()).filter(Boolean); i += 1; }
    else if (k === "--no-flows") { args.measureFlows = false; }
  }
  return args;
}

const ACCOUNTS = {
  public: null,
  student: {
    email: "edrich.bardilas@student.aclc.edu.ph",
    password: process.env.DEMO_PASSWORD ?? "TechTrack@2026",
    routes: [
      { slug: "student-home", path: "/student" },
      { slug: "attendance", path: "/attendance" },
      { slug: "tasks", path: "/tasks" },
      { slug: "task-detail", discoverFrom: "/tasks", linkSelector: 'a[href^="/tasks/"]' },
      { slug: "inspections", path: "/inspections" },
      { slug: "inspection-room", discoverFrom: "/inspections", linkSelector: 'a[href^="/inspections/"]' },
      { slug: "messages", path: "/messages" },
      { slug: "notifications", path: "/notifications" },
      { slug: "profile", path: "/profile" },
    ],
  },
  pending: {
    email: "pending.applicant@student.aclc.edu.ph",
    password: process.env.DEMO_PASSWORD ?? "TechTrack@2026",
    routes: [
      { slug: "pending-home", path: "/student" },
      { slug: "dashboard", path: "/dashboard" },
    ],
  },
  admin: {
    email: "coordinator@aclc-mandaue.edu.ph",
    password: process.env.DEMO_PASSWORD ?? "TechTrack@2026",
    routes: [
      { slug: "admin-dashboard", path: "/admin" },
      { slug: "admin-attendance", path: "/admin/attendance" },
      { slug: "admin-tasks", path: "/admin/tasks" },
      { slug: "admin-task-detail", discoverFrom: "/admin/tasks", linkSelector: 'a[href^="/admin/tasks/"]' },
      { slug: "inspections", path: "/inspections" },
      { slug: "inspection-room", discoverFrom: "/inspections", linkSelector: 'a[href^="/inspections/"]' },
      { slug: "admin-batches", path: "/admin/batches" },
      { slug: "admin-students", path: "/admin/students" },
      { slug: "admin-reports", path: "/admin/reports" },
      { slug: "admin-logs", path: "/admin/logs" },
      { slug: "messages", path: "/messages" },
      { slug: "notifications", path: "/notifications" },
      { slug: "profile", path: "/profile" },
    ],
  },
  superadmin: {
    email: "superadmin@aclc-mandaue.edu.ph",
    password: process.env.DEMO_PASSWORD ?? "TechTrack@2026",
    routes: [
      { slug: "superadmin-console", path: "/superadmin" },
      { slug: "admin-attendance", path: "/admin/attendance" },
      { slug: "admin-tasks", path: "/admin/tasks" },
      { slug: "inspections", path: "/inspections" },
      { slug: "admin-batches", path: "/admin/batches" },
      { slug: "admin-students", path: "/admin/students" },
      { slug: "admin-reports", path: "/admin/reports" },
      { slug: "admin-logs", path: "/admin/logs" },
      { slug: "notifications", path: "/notifications" },
      { slug: "profile", path: "/profile" },
    ],
  },
};

const PUBLIC_ROUTES = [
  { slug: "landing", path: "/" },
  { slug: "login", path: "/login" },
  { slug: "register", path: "/register" },
  { slug: "forgot-password", path: "/forgot-password" },
];

async function setTheme(page, theme) {
  await page.evaluate((t) => {
    try {
      localStorage.setItem("techtracker_theme", t);
    } catch {
      // ignore
    }
    const isDark = t === "dark";
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.style.colorScheme = isDark ? "dark" : "light";
    window.dispatchEvent(new Event("techtracker-theme-change"));
  }, theme);
  await page.waitForTimeout(200);
}

async function loginAs(page, base, account) {
  await page.goto(`${base}/login`, { waitUntil: "networkidle" });
  await page.fill('input[name="email"], input#email', account.email);
  await page.fill('input[name="password"], input#password', account.password);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15000 }).catch(() => {}),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(400);
}

async function collectMetrics(page, width) {
  return page.evaluate((w) => {
    const doc = document.documentElement;
    const body = document.body;
    const scrollWidth = Math.max(doc.scrollWidth, body ? body.scrollWidth : 0);
    const clientWidth = doc.clientWidth;
    const overflow = scrollWidth > clientWidth;

    const smallTargets = [];
    if (w <= 480) {
      const els = document.querySelectorAll(
        'a, button, input:not([type="hidden"]):not(.sr-only), select, textarea, [role="button"]'
      );
      for (const el of els) {
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        // Ignore sr-only or offscreen
        if (rect.width <= 2 && rect.height <= 2) continue;
        if (rect.height < 44 || rect.width < 44) {
          const text = (el.getAttribute("aria-label") || el.textContent || el.id || el.tagName)
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 60);
          smallTargets.push({
            tag: el.tagName.toLowerCase(),
            text,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          });
        }
      }
    }

    return {
      url: window.location.pathname,
      scrollWidth,
      clientWidth,
      overflow,
      smallTargetCount: smallTargets.length,
      smallTargets: smallTargets.slice(0, 20),
      h1: document.querySelector("h1")?.textContent?.trim() ?? null,
    };
  }, width);
}

async function resolveRoute(page, base, routeSpec) {
  if (routeSpec.path) return routeSpec.path;
  if (routeSpec.discoverFrom && routeSpec.linkSelector) {
    await page.goto(`${base}${routeSpec.discoverFrom}`, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(400);
    const href = await page
      .locator(routeSpec.linkSelector)
      .first()
      .getAttribute("href")
      .catch(() => null);
    return href || null;
  }
  return null;
}

async function measureKeyFlows(browser, base) {
  const flows = {};

  // 1. Student Time-In click count estimate (open /attendance, inspect required controls)
  const sCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sPage = await sCtx.newPage();
  await loginAs(sPage, base, ACCOUNTS.student);
  await sPage.goto(`${base}/attendance`, { waitUntil: "networkidle" }).catch(() => {});
  await sPage.waitForTimeout(500);
  flows.studentAttendance = await sPage.evaluate(() => {
    const hasSmartClock = Boolean(document.querySelector('[data-testid="smart-duty-clock"]'));
    const selects = document.querySelectorAll("select, [role='combobox']").length;
    const dateInputs = document.querySelectorAll('input[type="date"]').length;
    const buttons = Array.from(document.querySelectorAll("button"))
      .map((b) => b.textContent?.trim())
      .filter(Boolean);
    return {
      hasSmartClock,
      selects,
      dateInputs,
      estimatedTapsToTimeIn: hasSmartClock ? 2 : 6 + selects + dateInputs,
      visibleButtons: buttons.slice(0, 15),
    };
  });
  await sCtx.close();

  // 2. Admin Attendance Approve & Task Review
  const aCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const aPage = await aCtx.newPage();
  await loginAs(aPage, base, ACCOUNTS.admin);
  await aPage.goto(`${base}/admin/attendance`, { waitUntil: "networkidle" }).catch(() => {});
  await aPage.waitForTimeout(500);
  flows.adminAttendance = await aPage.evaluate(() => {
    const rows = document.querySelectorAll("tbody tr").length;
    const approveButtons = Array.from(document.querySelectorAll("button")).filter((b) =>
      /approve/i.test(b.textContent || "")
    ).length;
    return { rows, approveButtons };
  });
  await aPage.goto(`${base}/admin/tasks`, { waitUntil: "networkidle" }).catch(() => {});
  await aPage.waitForTimeout(500);
  flows.adminTasks = await aPage.evaluate(() => {
    const rows = document.querySelectorAll("tbody tr, a[href^='/admin/tasks/']").length;
    return { itemsVisible: rows };
  });
  await aCtx.close();

  return flows;
}

async function main() {
  const args = parseArgs(process.argv);
  const outRoot = path.resolve(process.cwd(), args.out);
  await fs.mkdir(outRoot, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const report = {
    base: args.base,
    capturedAt: new Date().toISOString(),
    widths: args.widths,
    themes: args.themes,
    pages: [],
    flows: {},
    summary: {
      totalCaptures: 0,
      overflowCount: 0,
      mobileSmallTargetPages: 0,
      consoleErrorCount: 0,
    },
  };

  try {
    // Public routes
    for (const width of args.widths) {
      const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 } });
      const page = await ctx.newPage();
      const consoleErrors = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      page.on("pageerror", (err) => consoleErrors.push(String(err)));

      for (const r of PUBLIC_ROUTES) {
        for (const theme of args.themes) {
          consoleErrors.length = 0;
          await page.goto(`${args.base}${r.path}`, { waitUntil: "networkidle" }).catch(() => {});
          await setTheme(page, theme);
          await page.waitForTimeout(300);
          const dir = path.join(outRoot, "public");
          await fs.mkdir(dir, { recursive: true });
          const file = path.join(dir, `${r.slug}-${width}-${theme}.png`);
          await page.screenshot({ path: file, fullPage: true });
          const metrics = await collectMetrics(page, width);
          report.pages.push({ role: "public", route: r.slug, path: r.path, width, theme, file, consoleErrors: [...consoleErrors], ...metrics });
          report.summary.totalCaptures += 1;
          if (metrics.overflow) report.summary.overflowCount += 1;
          if (metrics.smallTargetCount > 0) report.summary.mobileSmallTargetPages += 1;
          report.summary.consoleErrorCount += consoleErrors.length;
        }
      }
      await ctx.close();
    }

    // Authenticated roles
    for (const [role, account] of Object.entries(ACCOUNTS)) {
      if (!account) continue;
      for (const width of args.widths) {
        const ctx = await browser.newContext({ viewport: { width, height: width < 768 ? 844 : 900 } });
        const page = await ctx.newPage();
        const consoleErrors = [];
        page.on("console", (msg) => {
          if (msg.type() === "error") consoleErrors.push(msg.text());
        });
        page.on("pageerror", (err) => consoleErrors.push(String(err)));

        await loginAs(page, args.base, account);

        const resolvedCache = new Map();
        for (const r of account.routes) {
          const targetPath = await resolveRoute(page, args.base, r);
          if (!targetPath) continue;
          resolvedCache.set(r.slug, targetPath);

          const themesForRoute = [...args.themes];
          if (
            width === 390 &&
            !themesForRoute.includes("dark") &&
            args.darkRoutes.includes(`${role}:${r.slug}`)
          ) {
            themesForRoute.push("dark");
          }

          for (const theme of themesForRoute) {
            consoleErrors.length = 0;
            await page.goto(`${args.base}${targetPath}`, { waitUntil: "networkidle" }).catch(() => {});
            await setTheme(page, theme);
            await page.waitForTimeout(400);
            const dir = path.join(outRoot, role);
            await fs.mkdir(dir, { recursive: true });
            const file = path.join(dir, `${r.slug}-${width}-${theme}.png`);
            await page.screenshot({ path: file, fullPage: true });
            const metrics = await collectMetrics(page, width);
            report.pages.push({
              role,
              route: r.slug,
              path: targetPath,
              width,
              theme,
              file,
              consoleErrors: [...consoleErrors],
              ...metrics,
            });
            report.summary.totalCaptures += 1;
            if (metrics.overflow) report.summary.overflowCount += 1;
            if (metrics.smallTargetCount > 0) report.summary.mobileSmallTargetPages += 1;
            report.summary.consoleErrorCount += consoleErrors.length;
          }
        }
        await ctx.close();
      }
    }

    if (args.measureFlows) {
      report.flows = await measureKeyFlows(browser, args.base);
    }

    await fs.writeFile(path.join(outRoot, "metrics.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report.summary));
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
