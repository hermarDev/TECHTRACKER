import { expect, test } from "@playwright/test";

test.describe("Issue #50: eliminate request waterfalls, off-duty ticks, and hidden-tab polling", () => {
  test("student home makes single /api/auth/me and /api/notifications calls without /api/profile or /api/attendance list", async ({ page }) => {
    let meCalls = 0;
    let notifCalls = 0;
    let profileCalls = 0;
    let attendanceListCalls = 0;
    let currentDutyCalls = 0;

    await page.route("**/api/auth/me", (route) => {
      meCalls += 1;
      return route.fulfill({
        json: {
          user: {
            id: "student-1",
            fullName: "Juan Dela Cruz",
            email: "juan@aclc.edu.ph",
            role: "STUDENT",
            status: "ACTIVE",
            studentIdNo: "2026-0001",
            section: "BSIT-4A",
            requiredHours: 100,
            preOjtCompleted: false,
            mustChangePassword: false,
          },
        },
      });
    });

    await page.route("**/api/notifications**", (route) => {
      notifCalls += 1;
      return route.fulfill({ json: { data: [], unread: 2 } });
    });

    await page.route("**/api/profile", (route) => {
      profileCalls += 1;
      return route.fulfill({ json: { user: {} } });
    });

    await page.route("**/api/tasks?**", (route) =>
      route.fulfill({ json: { items: [], total: 0 } }),
    );

    await page.route("**/api/attendance/current-duty", (route) => {
      currentDutyCalls += 1;
      return route.fulfill({
        json: {
          serverTime: "2026-05-01T08:00:00.000Z",
          shiftDate: "2026-05-01",
          openSession: null,
          schedules: [
            {
              id: "sched-1",
              label: "Morning Shift",
              startTime: "08:00",
              endTime: "12:00",
              graceMinutes: 15,
              batchId: "batch-1",
            },
          ],
          completedScheduleIds: [],
          creditedMinutes: 600,
          pendingMinutes: 0,
          creditedHours: 10,
          pendingHours: 0,
          allTasksAccepted: true,
          canTimeIn: true,
          canTimeOut: false,
          warning: null,
        },
      });
    });

    await page.route("**/api/attendance?*", (route) => {
      attendanceListCalls += 1;
      return route.fulfill({ json: { items: [], total: 0 } });
    });

    await page.goto("/student");
    await expect(page.getByText("BSIT-4A")).toBeVisible();
    await expect(page.getByTestId("smart-duty-clock")).toBeVisible();

    expect(meCalls).toBe(1);
    expect(notifCalls).toBe(1);
    expect(profileCalls).toBe(0);
    expect(attendanceListCalls).toBe(0);
    expect(currentDutyCalls).toBe(1);
  });

  test("tasks and admin attendance issue single /api/auth/me and /api/notifications calls", async ({ page }) => {
    let meCalls = 0;
    let notifCalls = 0;

    await page.route("**/api/auth/me", (route) => {
      meCalls += 1;
      return route.fulfill({
        json: {
          user: {
            id: "admin-1",
            fullName: "Staff One",
            email: "staff@aclc.edu.ph",
            role: "ADMIN",
            status: "ACTIVE",
            mustChangePassword: false,
          },
        },
      });
    });

    await page.route("**/api/notifications**", (route) => {
      notifCalls += 1;
      return route.fulfill({ json: { data: [], unread: 0 } });
    });

    await page.route("**/api/attendance?*", (route) =>
      route.fulfill({ json: { items: [], total: 0, cleanPendingCount: 0 } }),
    );
    await page.route("**/api/config/options", (route) =>
      route.fulfill({ json: { taskCategories: ["Hardware"], taskTemplates: [] } }),
    );
    await page.route("**/api/tasks?*", (route) =>
      route.fulfill({ json: { items: [], total: 0 } }),
    );

    await page.goto("/admin/attendance");
    await expect(page.getByRole("heading", { name: "Attendance Review" })).toBeVisible();
    expect(meCalls).toBe(1);
    await expect.poll(() => notifCalls).toBe(1);

    meCalls = 0;
    notifCalls = 0;
    await page.goto("/admin/tasks");
    await expect(page.getByRole("heading", { name: /Task/i }).first()).toBeVisible();
    expect(meCalls).toBe(1);
    await expect.poll(() => notifCalls).toBe(1);
  });

  test("LiveDutyPanel pauses 30s polling when tab is hidden and resumes when visible", async ({ page }) => {
    await page.clock.install();

    let liveDutyCalls = 0;
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: {
          user: {
            id: "super-1",
            fullName: "Tech Head",
            email: "head@aclc.edu.ph",
            role: "SUPERADMIN",
            status: "ACTIVE",
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route("**/api/notifications**", (route) =>
      route.fulfill({ json: { data: [], unread: 0 } }),
    );
    await page.route("**/api/superadmin/overview", (route) =>
      route.fulfill({
        json: {
          usersByRole: [],
          escalationsByStatus: [],
          batchesTotal: 0,
          roomsTotal: 0,
          openEscalations: 0,
          priorDayOpenCount: 0,
          unreadNotifications: 0,
          dailyActivity: [],
        },
      }),
    );
    await page.route("**/api/superadmin/audit?*", (route) =>
      route.fulfill({ json: { data: [] } }),
    );
    await page.route("**/api/admin/live-duty**", (route) => {
      liveDutyCalls += 1;
      return route.fulfill({
        json: {
          serverTime: "2026-05-01T08:00:00.000Z",
          shiftDate: "2026-05-01",
          summary: {
            onDutyTotal: 0,
            expectedActiveStudents: 0,
            priorDayOpenCount: 0,
            idleCount: 0,
            bySchedule: [],
          },
          items: [],
        },
      });
    });

    await page.goto("/superadmin?tab=live-duty");
    await page.clock.runFor(100);
    await expect.poll(() => liveDutyCalls).toBe(1);

    // Hide the browser tab and advance 65s — no polling should occur while hidden.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(65_000);
    expect(liveDutyCalls).toBe(1);

    // Make the tab visible again — should refresh immediately and resume 30s polling.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(100);
    await expect.poll(() => liveDutyCalls).toBe(2);

    await page.clock.runFor(30_000);
    await expect.poll(() => liveDutyCalls).toBe(3);
  });
});
