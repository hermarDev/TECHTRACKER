import { expect, test } from "@playwright/test";

test.describe("Issue #53: Returned for Revision tab, configured requiredHours, and atomic Live Duty Tasks", () => {
  test("Student Tasks view has Returned for Revision tab that filters RETURNED tasks", async ({ page }) => {
    const statusRequests: string[] = [];

    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: {
          user: {
            id: "student-1",
            fullName: "Juan Dela Cruz",
            email: "juan@aclc.edu.ph",
            role: "STUDENT",
            status: "ACTIVE",
            studentIdNo: "2026-0001",
            section: "BSIT-4A",
            requiredHours: 120,
            preOjtCompleted: false,
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route("**/api/notifications**", (route) => route.fulfill({ json: { data: [], unread: 0 } }));
    await page.route("**/api/config/options", (route) =>
      route.fulfill({ json: { taskCategories: ["Maintenance"], taskTemplates: [], allowStudentSelfTasks: false, requireSelfTaskEvidence: false } }),
    );
    await page.route("**/api/tasks/batchmates", (route) => route.fulfill({ json: { batchmates: [] } }));
    await page.route("**/api/inspections/rooms", (route) => route.fulfill({ json: { rooms: [] } }));
    await page.route("**/api/tasks?**", (route) => {
      const url = new URL(route.request().url());
      const status = url.searchParams.get("status") ?? "";
      statusRequests.push(status);
      const items = status === "RETURNED"
        ? [
            {
              id: "task-returned-1",
              title: "Re-crimp patch cable",
              deadline: "2026-12-15T09:00:00.000Z",
              category: "Maintenance",
              origin: "ASSIGNED",
              assignments: [{ id: "assign-1", studentId: "student-1", status: "RETURNED" }],
            },
          ]
        : [];
      return route.fulfill({ json: { items, total: items.length } });
    });

    await page.goto("/tasks");
    const returnedTab = page.getByRole("button", { name: "Returned for Revision" });
    await expect(returnedTab).toBeVisible();
    await returnedTab.click();

    await expect(returnedTab).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("link", { name: "Re-crimp patch cable" }).first()).toBeVisible();
    expect(statusRequests).toContain("RETURNED");
  });

  test("DutyProgressPanel displays configured requiredHours instead of hardcoded 100", async ({ page }) => {
    await page.route("**/api/auth/me", (route) =>
      route.fulfill({
        json: {
          user: {
            id: "student-1",
            fullName: "Juan Dela Cruz",
            email: "juan@aclc.edu.ph",
            role: "STUDENT",
            status: "ACTIVE",
            studentIdNo: "2026-0001",
            section: "BSIT-4A",
            requiredHours: 120,
            preOjtCompleted: false,
            mustChangePassword: false,
          },
        },
      }),
    );
    await page.route("**/api/notifications**", (route) => route.fulfill({ json: { data: [], unread: 0 } }));
    await page.route("**/api/tasks?**", (route) => route.fulfill({ json: { items: [], total: 0 } }));
    await page.route("**/api/attendance?**", (route) => route.fulfill({ json: { items: [], total: 0 } }));
    await page.route("**/api/attendance/current-duty", (route) =>
      route.fulfill({
        json: {
          serverTime: "2026-05-01T08:00:00.000Z",
          shiftDate: "2026-05-01",
          openSession: null,
          schedules: [],
          completedScheduleIds: [],
          creditedMinutes: 7200,
          pendingMinutes: 0,
          creditedHours: 120,
          pendingHours: 0,
          allTasksAccepted: true,
          canTimeIn: false,
          canTimeOut: false,
          warning: null,
        },
      }),
    );

    await page.goto("/attendance");
    const lockReason = page.getByTestId("smart-duty-lock-reason");
    await expect(lockReason).toContainText("120 credited hours reached and assigned tasks accepted.");
  });

  test("LiveDutyPanel submits all selected on-duty Students in one POST /api/tasks request", async ({ page }) => {
    await page.route("**/api/admin/live-duty**", (route) =>
      route.fulfill({
        json: {
          serverTime: "2026-12-02T08:00:00.000Z",
          shiftDate: "2026-12-02",
          summary: { onDutyTotal: 2, expectedActiveStudents: 2, priorDayOpenCount: 0, idleCount: 2, bySchedule: [] },
          items: [
            {
              attendanceId: "att-1",
              student: { id: "stu-1", fullName: "Ada Student", studentIdNo: "A-100" },
              batch: { id: "b-1", name: "Batch A", section: "BSIT-4A" },
              schedule: null,
              shiftDate: "2026-12-02",
              timeIn: "2026-12-02T08:00:00.000Z",
              isIrregular: false,
              isPriorDay: false,
              isOverdueTimeOut: false,
              activeTask: null,
            },
            {
              attendanceId: "att-2",
              student: { id: "stu-2", fullName: "Ben Student", studentIdNo: "B-200" },
              batch: { id: "b-1", name: "Batch A", section: "BSIT-4A" },
              schedule: null,
              shiftDate: "2026-12-02",
              timeIn: "2026-12-02T08:05:00.000Z",
              isIrregular: false,
              isPriorDay: false,
              isOverdueTimeOut: false,
              activeTask: null,
            },
          ],
        },
      }),
    );
    await page.route("**/api/config/options", (route) =>
      route.fulfill({ json: { taskCategories: ["Maintenance"], taskTemplates: [] } }),
    );

    const posts: Array<{ studentIds: string[] }> = [];
    await page.route("**/api/tasks", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      posts.push(route.request().postDataJSON() as { studentIds: string[] });
      await route.fulfill({ status: 201, json: { task: { id: "task-multi-1" } } });
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill("superadmin@aclc-mandaue.edu.ph");
    await page.locator("#password").fill("TechTrack@2026");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/superadmin$/);

    await page.goto("/superadmin?tab=live-duty");
    await page.getByRole("checkbox", { name: "Select all visible" }).check();
    await page.getByTestId("live-duty-bulk-actions").getByRole("button", { name: "Assign task" }).click();

    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Title").fill("Check lab switches");
    await dialog.getByLabel("Description").fill("Verify port LEDs on rack 1.");
    await dialog.getByLabel("Due date (Mandaue)").fill("2026-12-03T17:00");
    await expect(dialog.locator("#live-duty-bulk-category")).toContainText("Maintenance");
    await dialog.getByRole("button", { name: "Assign task" }).dispatchEvent("click");

    await expect(dialog).toBeHidden();
    expect(posts).toHaveLength(1);
    expect(posts[0].studentIds.slice().sort()).toEqual(["stu-1", "stu-2"]);
  });
});
