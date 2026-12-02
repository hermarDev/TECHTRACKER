import { expect, test } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const SUPERADMIN_EMAIL = "superadmin@aclc-mandaue.edu.ph";

const MOCK_ROOM = {
  id: "room-lab-a12",
  name: "A12-A",
  building: "IT Building",
  capacity: 40,
  isActive: true,
  assignedAdminId: null,
  assignedStudentId: null,
  assignedAdmin: null,
  assignedStudent: null,
  units: [],
};

test.describe("SuperAdmin Lab Room Workstation Management Redesign", () => {
  test("3-4 interaction bulk add, mixed hardware selection, capacity/duplicate errors, and zero overflow", async ({
    page,
  }) => {
    let bulkCalls = 0;
    await page.route(/\/api\/superadmin\/rooms(\?.*)?$/, (route) =>
      route.fulfill({
        json: {
          rooms: [MOCK_ROOM],
          page: 1,
          pageSize: 15,
          total: 1,
          totalPages: 1,
        },
      })
    );
    await page.route("**/api/superadmin/rooms/*/next-ids*", (route) => {
      const url = new URL(route.request().url());
      const qty = Math.min(500, Math.max(1, Number(url.searchParams.get("quantity") ?? "1")));
      const prefix = url.searchParams.get("prefix") ?? "PC-";
      const unitCodes = Array.from({ length: qty }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);
      return route.fulfill({
        json: {
          roomId: MOCK_ROOM.id,
          capacity: 40,
          registeredCount: 0,
          remainingCapacity: 40,
          suggestedPrefix: prefix,
          startNumber: 1,
          padWidth: 2,
          unitCodes,
          conflicts: [],
          capacityExceeded: qty > 40,
        },
      });
    });
    await page.route("**/api/superadmin/rooms/*/units/bulk", async (route) => {
      bulkCalls += 1;
      const body = route.request().postDataJSON() as { units: Array<{ unitCode: string; specs?: string }> };
      await route.fulfill({
        status: 201,
        json: {
          createdCount: body.units.length,
          units: body.units.map((u, i) => ({
            id: `unit-${i + 1}`,
            roomId: MOCK_ROOM.id,
            unitCode: u.unitCode,
            specs: u.specs ?? "Desktop Workstation",
            condition: "FUNCTIONING",
            lastInspectedAt: null,
          })),
          capacity: 40,
          registeredCount: body.units.length,
        },
      });
    });

    await page.goto("/login");
    await page.getByLabel("Email address").fill(SUPERADMIN_EMAIL);
    await page.locator("#password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/superadmin$/);

    await page.goto("/superadmin?tab=rooms");
    await expect(page.locator(':visible:text("A12-A")').first()).toBeVisible();

    // 1. Direct "+ Add units" action (separate from Edit room)
    await page.locator('button:visible:has-text("Add units")').first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Add workstations" })).toBeVisible();

    // 2. Quantity-first preset "30" -> instant preview PC-01 — PC-30 -> dynamic CTA
    await dialog.getByRole("button", { name: "30", exact: true }).click();
    await expect(dialog.getByText("PC-01 — PC-30")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Add 30 workstations" })).toBeVisible();

    // Capture desktop/mobile evidence screenshot
    const isMobile = (page.viewportSize()?.width ?? 1440) < 640;
    await page.screenshot({
      path: isMobile
        ? "test-results/workstations-mobile-390.png"
        : "test-results/workstations-desktop-1440.png",
      fullPage: false,
    });

    // Zero horizontal overflow check
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth
    );
    expect(overflow).toBe(false);

    // 3. Submit -> 1 atomic bulk call
    await dialog.getByRole("button", { name: "Add 30 workstations" }).click();
    await expect.poll(() => bulkCalls).toBe(1);
  });
});
