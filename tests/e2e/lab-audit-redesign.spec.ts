import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "TechTrack@2026";
const STUDENT_EMAIL = "edrich.bardilas@student.aclc.edu.ph";
const ADMIN_EMAIL = "coordinator@aclc-mandaue.edu.ph";
const SUPERADMIN_EMAIL = "superadmin@aclc-mandaue.edu.ph";

const MOCK_ROOM = {
  id: "room-audit-1",
  name: "Computer Lab 1",
  building: "IT Building · 2nd Floor",
  units: [
    { id: "u1", unitCode: "COMPLAB1-WS-01", condition: "FUNCTIONING" },
    { id: "u2", unitCode: "COMPLAB1-WS-02", condition: "NEEDS_MAINTENANCE" },
    { id: "u3", unitCode: "COMPLAB1-WS-03", condition: "FUNCTIONING" },
    { id: "u4", unitCode: "COMPLAB1-WS-04", condition: "NEEDS_REPAIR" },
  ],
};

async function login(page: Page, email: string, expectedUrlPattern: RegExp) {
  await page.goto("/login");
  await page.getByLabel("Email address").fill(email);
  await page.locator("#password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(expectedUrlPattern);
}

async function mockRoom(page: Page, room = MOCK_ROOM) {
  await page.route("**/api/inspections/rooms", (route) =>
    route.fulfill({ json: { rooms: [room] } })
  );
  await page.route(`**/api/inspections/rooms/${room.id}`, (route) =>
    route.fulfill({ json: { room } })
  );
}

test.describe("Lab Inspection submission contract", () => {
  test.beforeEach(async ({ page }) => {
    await mockRoom(page);
    await login(page, STUDENT_EMAIL, /\/student$/);
  });

  test("previews eligible units and only marks them after confirmation", async ({ page }) => {
    await page.route(`**/api/inspections/rooms/${MOCK_ROOM.id}`, (route) =>
      route.fulfill({ json: { room: MOCK_ROOM } }),
    );
    await page.goto(`/inspections/${MOCK_ROOM.id}`);
    const bulk = page.getByRole("button", { name: "Mark remaining Functioning" });
    await bulk.click();
    const preview = page.getByRole("alertdialog", { name: "Mark remaining Functioning?" });
    await expect(preview).toContainText("COMPLAB1-WS-01, COMPLAB1-WS-03");
    await expect(preview).not.toContainText("COMPLAB1-WS-02");
    await expect(preview).not.toContainText("COMPLAB1-WS-04");
    await page.keyboard.press("2");
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
    await preview.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
    await bulk.click();
    await preview.getByRole("button", { name: "Mark 2 Functioning" }).click();
    await expect(page.getByText("2 of 4 reviewed")).toBeVisible();
    const saved = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((key) => key.startsWith("techtracker-inspection-v2:"));
      return key && JSON.parse(localStorage.getItem(key)!).items;
    });
    expect(saved).toEqual({
      u1: { condition: "FUNCTIONING", remarks: "", reviewed: true, updatedAt: expect.any(Number) },
      u3: { condition: "FUNCTIONING", remarks: "", reviewed: true, updatedAt: expect.any(Number) },
    });
  });

  test("keeps completed entries on conflict, highlights roster changes, and reuses the retry ID", async ({ page }) => {
    const room = { ...MOCK_ROOM, units: MOCK_ROOM.units.slice(0, 2) };
    const newUnit = { id: "new", unitCode: "COMPLAB1-WS-05", condition: "FUNCTIONING" };
    await mockRoom(page, room);
    const attempts: Array<{ retryId: string; items: Array<{ unitId: string; remarks: string | null }> }> = [];
    await page.route("**/api/inspections", async (route) => {
      attempts.push(route.request().postDataJSON());
      if (attempts.length === 1) {
        await route.fulfill({ status: 409, json: {
          error: "Room units changed. Review the affected units before submitting.",
          rosterChanges: [
            { unitId: newUnit.id, unitCode: newUnit.unitCode, kind: "missing" },
            { unitId: "u2", unitCode: null, kind: "extra" },
          ],
          roomUnits: [room.units[0], newUnit],
        } });
      } else if (attempts.length === 2) {
        await route.abort("failed");
      } else {
        await route.fulfill({ status: 200, json: { inspection: { id: "original" } } });
      }
    });

    await page.goto(`/inspections/${room.id}`);
    await page.getByRole("button", { name: "Maintenance", exact: true }).click();
    await page.getByLabel(/Defect remarks/).fill("Keep this finding");
    await page.getByRole("button", { name: "Save & next" }).click();
    await page.getByRole("button", { name: "Functioning", exact: true }).click();
    const review = page.getByRole("button", { name: "Review & submit" });
    const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
    await review.click();
    await submit.click();
    await expect(page.getByText("Room roster changed", { exact: true })).toBeVisible();
    await expect(page.getByText("COMPLAB1-WS-02 (removed)")).toBeVisible();
    await expect(page.getByText("1 of 2 reviewed")).toBeVisible();
    await expect(
      page.locator('[aria-label="COMPLAB1-WS-05, Not reviewed, Roster changed"]:visible').first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Functioning", exact: true }).click();
    await review.click();
    await submit.click();
    await expect(page.getByText(/Check your connection and retry/).first()).toBeVisible();
    await submit.click();
    await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
    expect(attempts[0].retryId).toBeTruthy();
    expect(attempts[1].retryId).toBe(attempts[0].retryId);
    expect(attempts[2]).toEqual(attempts[1]);
    expect(attempts[2].items).toEqual([
      expect.objectContaining({ unitId: "u1", remarks: "Keep this finding" }),
      expect.objectContaining({ unitId: "new", remarks: null }),
    ]);
  });

  test("keeps the in-memory draft and reports a localStorage write failure", async ({ page }) => {
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("techtracker-inspection-v2:")) {
          throw new DOMException("Storage is full", "QuotaExceededError");
        }
        setItem.call(this, key, value);
      };
    });
    await page.goto(`/inspections/${MOCK_ROOM.id}`);
    await page.getByRole("button", { name: "Functioning", exact: true }).click();
    await expect(page.getByTestId("autosave-status")).toHaveText("Draft saved on this screen only");
    await expect(page.getByText("1 of 4 reviewed")).toBeVisible();
  });

  test("keeps edited draft and explains conflict when retry returns an earlier receipt", async ({ page }) => {
    const room = { ...MOCK_ROOM, units: MOCK_ROOM.units.slice(0, 2) };
    await mockRoom(page, room);
    let committedReceipt: {
      id: string;
      roomId: string;
      summaryNote: string | null;
      items: Array<{ unitId: string; condition: string; remarks: string | null; photoKey: string | null }>;
    } | null = null;
    let attempts = 0;

    await page.route("**/api/inspections", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      attempts += 1;
      const body = route.request().postDataJSON();
      if (attempts === 1) {
        committedReceipt = {
          id: "committed-insp-1",
          roomId: body.roomId,
          summaryNote: body.summaryNote,
          items: body.items,
        };
        await route.abort("failed");
        return;
      }
      await route.fulfill({ status: 200, json: { inspection: committedReceipt } });
    });

    await page.goto(`/inspections/${room.id}`);
    await page.getByRole("button", { name: "Maintenance", exact: true }).click();
    await page.getByLabel(/Defect remarks/).fill("Original remark");
    await page.getByRole("button", { name: "Save & next" }).click();
    await page.getByRole("button", { name: "Functioning", exact: true }).click();

    await page.getByRole("button", { name: "Review & submit" }).click();
    const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
    await submit.click();
    await expect(page.getByText(/Check your connection and retry/).first()).toBeVisible();

    await page.getByRole("button", { name: "Back to inspection" }).first().click();
    await page.getByRole("button", { name: "Previous", exact: true }).click();
    await page.getByRole("button", { name: "Needs repair", exact: true }).click();
    await page.getByLabel(/Defect remarks/).fill("Updated remark after lost response");

    await page.getByRole("button", { name: "Review & submit" }).click();
    await submit.click();

    await expect(page.getByText("Inspection submitted", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: /earlier.*already saved/i })).toBeVisible();

    const saved = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => k.startsWith("techtracker-inspection-v2:"));
      return key ? JSON.parse(localStorage.getItem(key)!) : null;
    });
    expect(saved?.items?.u1?.condition).toBe("NEEDS_REPAIR");
    expect(saved?.items?.u1?.remarks).toBe("Updated remark after lost response");

    await page.getByRole("button", { name: "Back to inspection" }).first().click();
    await expect(page.getByLabel(/Defect remarks/)).toHaveValue("Updated remark after lost response");
  });

  test("clears matching draft on identical retry regardless of receipt unit order", async ({ page }) => {
    const room = { ...MOCK_ROOM, units: MOCK_ROOM.units.slice(0, 2) };
    await mockRoom(page, room);
    let committedReceipt: {
      id: string;
      roomId: string;
      summaryNote: string | null;
      items: Array<{ unitId: string; condition: string; remarks: string | null; photoKey: string | null }>;
    } | null = null;
    let attempts = 0;

    await page.route("**/api/inspections", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      attempts += 1;
      const body = route.request().postDataJSON();
      if (attempts === 1) {
        committedReceipt = {
          id: "committed-insp-2",
          roomId: body.roomId,
          summaryNote: body.summaryNote,
          items: [...body.items].reverse(),
        };
        await route.abort("failed");
        return;
      }
      await route.fulfill({ status: 200, json: { inspection: committedReceipt } });
    });

    await page.goto(`/inspections/${room.id}`);
    await page.getByRole("button", { name: "Mark functioning & next" }).click();
    await page.getByRole("button", { name: "Maintenance", exact: true }).click();
    await page.getByLabel(/Defect remarks/).fill("  Trim test  ");
    await page.getByRole("button", { name: "Review & submit" }).click();
    await page.getByLabel(/Room summary/).fill("  Room summary  ");

    const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
    await submit.click();
    await expect(page.getByText(/Check your connection and retry/).first()).toBeVisible();
    await submit.click();

    await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
    const remainingKeys = await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith("techtracker-inspection-v2:")),
    );
    expect(remainingKeys).toEqual([]);
  });
});

test.describe("Lab Audit Redesign — All Roles & Acceptance Criteria", () => {
  test("Student: full IDs, unreviewed != functioning, one-click flow, undo, shortcuts, filters, review & submit", async ({
    page,
  }) => {
    await mockRoom(page);
    let postCount = 0;
    await page.route("**/api/inspections", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      postCount += 1;
      await new Promise((r) => setTimeout(r, 150));
      await route.fulfill({
        status: 201,
        json: { inspection: { id: "insp-1", status: "SUBMITTED" } },
      });
    });

    await login(page, STUDENT_EMAIL, /\/student$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);

    // 1. Complete workstation IDs without truncation & separated previous condition
    const firstTile = page.getByTestId("unit-grid-item").first();
    await expect(firstTile).toContainText("COMPLAB1-WS-01");
    await expect(firstTile).toContainText("Not reviewed");
    const inspector = page.locator("article");
    await expect(inspector.getByText("Previous condition:")).toBeVisible();
    await expect(
      inspector.getByRole("button", { name: "Functioning", exact: true })
    ).toHaveAttribute("aria-pressed", "false");

    // 2. One-click Mark functioning & next + Undo
    await inspector.getByRole("button", { name: "Mark functioning & next" }).click();
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-02" })).toBeVisible();
    await expect(page.getByText("1 of 4 reviewed")).toBeVisible();

    await inspector.getByRole("button", { name: "Undo" }).click();
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-01" })).toBeVisible();
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();

    // 3. Keyboard shortcuts: 1 = Functioning, Enter = Mark functioning & next, disabled when typing
    await page.keyboard.press("Enter");
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-02" })).toBeVisible();

    // Flag WS-02 as Maintenance via shortcut '2'
    await page.keyboard.press("2");
    const remarks = inspector.getByLabel(/Defect remarks/);
    await expect(remarks).toBeVisible();
    await remarks.focus();
    await page.keyboard.type("123 key test");
    // Typing '1' inside textarea must NOT switch condition back to Functioning
    await expect(
      inspector.getByRole("button", { name: "Maintenance", exact: true })
    ).toHaveAttribute("aria-pressed", "true");
    await expect(remarks).toHaveValue("123 key test");

    const viewport = page.viewportSize();
    if (viewport) {
      await page.setViewportSize({ width: 320, height: viewport.height });
      await expect.poll(() => page.evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      )).toBe(0);
      await page.setViewportSize(viewport);
    }

    // 4. Filter tabs: Flagged 1, Unreviewed 2, Incomplete 2
    const allUnitsBtn = page.getByRole("button", { name: /All units/i });
    const isMobileSheet = await allUnitsBtn.isVisible();
    if (isMobileSheet) {
      await allUnitsBtn.click();
    }
    await page.getByRole("button", { name: /^Flagged/ }).click();
    await expect(page.locator('[data-testid="unit-grid-item"]:visible')).toHaveCount(1);
    await page.getByRole("button", { name: /^All/ }).click();
    if (isMobileSheet) {
      await page.keyboard.press("Escape");
    }

    // 5. Open Review & submit -> see 2 unreviewed blockers -> jump to WS-03
    await page.getByRole("button", { name: /Review & submit/i }).click();
    await expect(page.getByRole("heading", { name: "Review room inspection" })).toBeVisible();
    await expect(page.getByText(/Resolve 2 unreviewed units/i)).toBeVisible();
    await expect(page.getByRole("button", { name: "Submit inspection" })).toBeDisabled();

    await page.getByRole("button", { name: "Inspect", exact: true }).first().click();
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-03" })).toBeVisible();
    await inspector.getByRole("button", { name: "Mark functioning & next" }).click();
    await inspector.getByRole("button", { name: "Mark functioning" }).click();

    // 6. Final review, optional room summary, and duplicate-submit prevention
    await page.getByRole("button", { name: /Review & submit/i }).click();
    await page.getByLabel(/Room summary/).fill("All labs checked.");
    const submitBtn = page.getByRole("button", { name: "Submit inspection" });
    await expect(submitBtn).toBeEnabled();
    await submitBtn.dblclick();
    await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
    expect(postCount).toBe(1);

    await page.getByRole("button", { name: "Start another inspection", exact: true }).click();
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-01" })).toBeVisible();
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
  });

  test("Photo evidence: validation, upload failure recovery, camera denial fallback", async ({
    page,
  }) => {
    await mockRoom(page, { ...MOCK_ROOM, units: MOCK_ROOM.units.slice(0, 1) });
    let failUpload = true;
    let uploadRequests = 0;
    await page.route("**/api/uploads", async (route) => {
      uploadRequests += 1;
      if (failUpload) {
        await route.fulfill({ status: 500, json: { error: "Temporary upload error" } });
        return;
      }
      await route.fulfill({
        status: 200,
        json: { file: { key: "uploads/u1/evidence.png", name: "evidence.png" } },
      });
    });

    await page.route("**/api/inspections", (route) => {
      expect(route.request().postDataJSON().items[0].photoKey).toBe("uploads/u1/evidence.png");
      return route.fulfill({ status: 201, json: { inspection: { id: "photo-inspection" } } });
    });

    await login(page, STUDENT_EMAIL, /\/student$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);

    const inspector = page.locator("article");
    await inspector.getByRole("button", { name: "Maintenance", exact: true }).click();
    await inspector.getByLabel(/Defect remarks/).fill("Monitor flicker");

    // Side-by-side Take photo and Upload photo
    await expect(inspector.getByRole("button", { name: /Take photo/i })).toBeVisible();
    await expect(inspector.getByRole("button", { name: /Upload photo/i })).toBeVisible();

    // Camera denial / unavailable fallback
    await inspector.getByRole("button", { name: /Take photo/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();

    // Invalid file type
    const uploadInput = page.getByTestId("upload-input-u1");
    await uploadInput.setInputFiles({
      name: "bad.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("hello"),
    });
    await expect(page.getByText(/Unsupported file type/i)).toBeVisible();
    // Remarks preserved
    await expect(inspector.getByLabel(/Defect remarks/)).toHaveValue("Monitor flicker");

    // Attach locally. Network upload happens when the inspection is submitted.
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    await uploadInput.setInputFiles({
      name: "evidence.png",
      mimeType: "image/png",
      buffer: pngBytes,
    });
    await expect(inspector.getByText("Attached to draft")).toBeVisible();
    expect(uploadRequests).toBe(0);
    await page.reload();
    await expect(inspector.getByText("evidence.png")).toBeVisible();
    await expect(inspector.getByRole("img", { name: "Evidence for COMPLAB1-WS-01" })).toBeVisible();
    await expect(inspector.getByLabel(/Defect remarks/)).toHaveValue("Monitor flicker");

    await page.getByRole("button", { name: "Review & submit" }).click();
    const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
    await expect(page.getByText("Draft photo", { exact: true })).toBeVisible();
    await submit.click();
    await expect(page.getByText(/Could not upload the photo for COMPLAB1-WS-01/)).toBeVisible();
    expect(uploadRequests).toBe(1);

    failUpload = false;
    await submit.click();
    await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
    expect(uploadRequests).toBe(2);
  });

  test("camera stream that arrives after the dialog closes is stopped", async ({ page }) => {
    await mockRoom(page);
    await page.addInitScript(() => {
      const state = window as unknown as {
        __cameraResolve?: (stream: MediaStream) => void;
        __cameraTrack?: MediaStreamTrack;
      };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: () => new Promise<MediaStream>((resolve) => {
          state.__cameraResolve = resolve;
        }),
      });
    });
    await login(page, STUDENT_EMAIL, /\/student$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);
    const inspector = page.locator("article");
    await inspector.getByRole("button", { name: "Maintenance", exact: true }).click();
    await inspector.getByLabel(/Defect remarks/).fill("Camera regression remark");
    await inspector.getByRole("button", { name: /Take photo/i }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await page.evaluate(async () => {
      const state = window as unknown as {
        __cameraResolve?: (stream: MediaStream) => void;
        __cameraTrack?: MediaStreamTrack;
      };
      const canvas = document.createElement("canvas");
      canvas.width = 32;
      canvas.height = 32;
      const stream = canvas.captureStream(5);
      state.__cameraTrack = stream.getVideoTracks()[0];
      state.__cameraResolve?.(stream);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await expect.poll(() => page.evaluate(() => (
      window as unknown as { __cameraTrack?: MediaStreamTrack }
    ).__cameraTrack?.readyState)).toBe("ended");
  });

  test("Draft reload recovery & strict account-switching isolation", async ({ page }) => {
    await mockRoom(page);

    // 1. Student writes a draft and reloads
    await login(page, STUDENT_EMAIL, /\/student$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);
    const inspector = page.locator("article");
    await inspector.getByRole("button", { name: "Needs repair", exact: true }).click();
    await inspector.getByLabel(/Defect remarks/).fill("Student-only draft remark");
    await expect(page.getByTestId("autosave-status")).toContainText("Draft saved");

    await page.reload();
    await expect(page.getByTestId("autosave-status")).toContainText("Draft restored");
    await expect(inspector.getByLabel(/Defect remarks/)).toHaveValue("Student-only draft remark");

    // Switch sessions while preserving this browser's draft storage.
    await page.context().clearCookies();
    await login(page, ADMIN_EMAIL, /\/admin$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);
    await expect(inspector.getByRole("heading", { name: "COMPLAB1-WS-01" })).toBeVisible();
    await expect(
      inspector.getByRole("button", { name: "Needs repair", exact: true })
    ).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText("0 of 4 reviewed")).toBeVisible();
  });

  test("Superadmin & Admin access + responsive 360..1920px zero horizontal overflow + light/dark mode", async ({
    page,
  }) => {
    await mockRoom(page);
    await login(page, SUPERADMIN_EMAIL, /\/superadmin$/);
    await page.goto(`/inspections/${MOCK_ROOM.id}`);

    const widths = [360, 390, 768, 1024, 1280, 1440, 1920];
    for (const width of widths) {
      await page.setViewportSize({ width, height: 844 });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      expect(overflow, `Horizontal overflow at ${width}px`).toBe(false);
    }

    // Dark mode check at 1280px + capture evidence screenshots
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: "test-results/evidence-desktop-light.png", fullPage: false });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await expect(page.getByTestId("unit-grid")).toBeVisible();
    await page.screenshot({ path: "test-results/evidence-desktop-dark.png", fullPage: false });
  });

  test("Admin Lab Audit queue opens detail sheet before marking reviewed and houses Export inside detail", async ({
    page,
  }, testInfo) => {
    let status = "SUBMITTED";
    const photoUrl = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='640' height='480'%3E%3C/svg%3E";
    await page.route("**/api/inspections/rooms", (route) =>
      route.fulfill({ json: { rooms: [MOCK_ROOM], allowOpenLabInspections: true } }),
    );
    await page.route("**/api/inspections?*", (route) =>
      route.fulfill({
        json: {
          page: 1,
          pageSize: 15,
          total: 1,
          data: [
            {
              id: "insp-101",
              roomId: MOCK_ROOM.id,
              status,
              createdAt: "2026-12-02T01:00:00.000Z",
              summaryNote: "Checked all workstations before class",
              room: { name: MOCK_ROOM.name, building: MOCK_ROOM.building },
              inspector: { fullName: "Student Inspector" },
              itemCounts: {
                total: 2,
                functioning: 1,
                maintenance: 0,
                repair: 1,
                photos: 0,
              },
              items: [
                { condition: "NEEDS_REPAIR", remarks: "PSU dead", photoKey: null },
                { condition: "FUNCTIONING", remarks: null, photoKey: null },
              ],
            },
          ],
        },
      }),
    );
    await page.route("**/api/inspections/insp-101", (route) =>
      route.fulfill({
        json: {
          inspection: {
            id: "insp-101",
            roomId: MOCK_ROOM.id,
            inspectorId: "stu-1",
            status,
            summaryNote: "Checked all workstations before class",
            reviewedById: status === "REVIEWED" ? "adm-1" : null,
            reviewedAt: status === "REVIEWED" ? "2026-12-02T01:10:00.000Z" : null,
            createdAt: "2026-12-02T01:00:00.000Z",
            canReview: true,
            room: { id: MOCK_ROOM.id, name: MOCK_ROOM.name, building: MOCK_ROOM.building },
            inspector: { id: "stu-1", fullName: "Student Inspector", email: "stu@test.local" },
            reviewedBy: status === "REVIEWED" ? { id: "adm-1", fullName: "Admin Reviewer" } : null,
            items: [
              {
                id: "item-1",
                unitId: "u4",
                unitCode: "COMPLAB1-WS-04",
                condition: "NEEDS_REPAIR",
                remarks: "PSU dead",
                photoKey: "inspection-photo",
                photoUrl,
              },
              {
                id: "item-2",
                unitId: "u1",
                unitCode: "COMPLAB1-WS-01",
                condition: "FUNCTIONING",
                remarks: null,
                photoKey: null,
                photoUrl: null,
              },
            ],
          },
        },
      }),
    );
    await page.route("**/api/inspections/insp-101/review", (route) => {
      status = "REVIEWED";
      return route.fulfill({ json: { inspection: { id: "insp-101", status: "REVIEWED" } } });
    });

    await login(page, ADMIN_EMAIL, /\/admin$/);
    await page.goto("/inspections");

    const tableContainer = page.getByTestId(
      testInfo.project.name === "mobile" ? "responsive-table-mobile" : "responsive-table-desktop",
    );
    await expect(tableContainer.getByText("1 of 2 flagged")).toBeVisible();
    await expect(tableContainer.getByText("1 repair")).toBeVisible();
    // Export is no longer on every table row
    await expect(tableContainer.getByRole("button", { name: /^Export/ })).toHaveCount(0);

    // Clicking Review opens the detail sheet instead of a blind ConfirmDialog
    await tableContainer.getByRole("button", { name: "Review" }).click();
    await expect(page).toHaveURL(/inspect=insp-101/);
    const sheet = page.locator('[data-slot="sheet-content"]');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("COMPLAB1-WS-04")).toBeVisible();
    await expect(sheet.getByText("PSU dead")).toBeVisible();
    await expect(sheet.getByRole("button", { name: /Export inspection/ })).toBeVisible();

    const photoTrigger = sheet.getByRole("button", { name: "View photo for COMPLAB1-WS-04" });
    await expect(photoTrigger).toBeVisible();
    await expect(photoTrigger.locator("img")).toHaveCSS("height", "40px");
    await expect(sheet.locator('a[target="_blank"]')).toHaveCount(0);
    await photoTrigger.click();
    const lightbox = page.getByRole("dialog", { name: "Evidence photo · COMPLAB1-WS-04" });
    await expect(lightbox.getByRole("img")).toHaveAttribute("src", photoUrl);
    await lightbox.getByRole("button", { name: "Close", exact: true }).click();
    await expect(lightbox).toBeHidden();
    await expect(photoTrigger).toBeFocused();

    await sheet.getByRole("button", { name: "Mark as reviewed" }).click();
    await expect(sheet.getByText(/Reviewed by/)).toBeVisible();
  });
});
