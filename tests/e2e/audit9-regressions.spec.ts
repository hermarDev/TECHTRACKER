import { expect, test, type Page } from "@playwright/test";

const photo = {
  name: "evidence.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  ),
};

const photoWithExif = { ...photo, buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAOGVYSWZJSSoACAAAAAEADgECAB4AAAAaAAAAAAAAAFRlY2hUcmFja2VyLWV4aWYtYXVkaXQtbWFya2VyAJN8QvIAAAALSURBVHjaY2T4DwABBQEBJxjjZgAAAABJRU5ErkJggg==", "base64") };
const exifMarker = Buffer.from("TechTracker-exif-audit-marker");

async function mockStudent(page: Page, studentId: () => string = () => "student-a") {
  await page.route("**/api/auth/me", (route) => route.fulfill({ json: {
    user: {
      id: studentId(), fullName: "Audit Student", role: "STUDENT", status: "ACTIVE",
      email: "audit@example.test", preOjtCompleted: false, requiredHours: 100,
      mustChangePassword: false,
    },
  } }));
  await page.route("**/api/notifications**", (route) => route.fulfill({ json: { data: [], unread: 0 } }));
  await page.route("**/api/tasks?**", (route) => route.fulfill({ json: { items: [], total: 0 } }));
}

async function mockRoom(page: Page, roomId: string) {
  await page.route(`**/api/inspections/rooms/${roomId}`, (route) => route.fulfill({ json: {
    room: {
      id: roomId, name: `Lab ${roomId}`, building: "IT",
      units: [{ id: "unit-1", unitCode: "WS-01", condition: "FUNCTIONING" }],
    },
  } }));
}

async function openInspection(page: Page, roomId: string) {
  await page.goto(`/inspections/${roomId}`);
  return page.getByRole("button", { name: "Maintenance", exact: true });
}

async function storedPhotoNames(page: Page) {
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const open = indexedDB.open("techtracker-inspection-drafts");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction("photos", "readonly");
      const photos = transaction.objectStore("photos").getAll();
      transaction.oncomplete = () => {
        resolve(photos.result.map(({ file }: { file: File }) => file.name));
        db.close();
      };
      transaction.onabort = () => {
        reject(transaction.error);
        db.close();
      };
    };
  }));
}

test("recovers inspection photo bytes after the orphan upload expires", async ({ page }) => {
  await mockStudent(page);
  await mockRoom(page, "room-a");
  const oldKey = "uploads/inspection/old.png";
  const newKey = "uploads/inspection/new.png";
  const uploads: Array<Buffer | null> = [];
  let uploadUnavailable = false;
  await page.route("**/api/uploads", (route) => {
    uploads.push(route.request().postDataBuffer());
    if (uploadUnavailable) return route.fulfill({ status: 503, json: { error: "Offline" } });
    return route.fulfill({ json: { file: { key: newKey, name: photo.name } } });
  });
  await page.route(`**/api/files/${oldKey}`, (route) => route.fulfill({ status: 404 }));
  let submittedKey: string | undefined;
  await page.route("**/api/inspections", (route) => {
    submittedKey = route.request().postDataJSON().items[0].photoKey;
    return submittedKey === newKey
      ? route.fulfill({ status: 201, json: { inspection: { id: "inspection-a" } } })
      : route.fulfill({ status: 400, json: { error: "Evidence no longer exists." } });
  });

  await page.goto("/inspections/room-a");
  await page.getByRole("button", { name: "Maintenance", exact: true }).click();
  await page.getByLabel(/Defect remarks/).fill("Intermittent display");
  await page.getByTestId("upload-input-unit-1").setInputFiles(photoWithExif);
  await expect(page.getByText("Attached to draft")).toBeVisible();
  await expect(page.getByRole("img", { name: "Evidence for WS-01" })).toBeVisible();
  expect(photoWithExif.buffer.includes(exifMarker)).toBe(true);
  expect(uploads).toHaveLength(0);
  await page.evaluate((key) => {
    const storageKey = "techtracker-inspection-v2:student-a:room-a";
    const draft = JSON.parse(localStorage.getItem(storageKey)!);
    draft.items["unit-1"].photoKey = key;
    localStorage.setItem(storageKey, JSON.stringify(draft));
  }, oldKey);
  await page.clock.setFixedTime(Date.now() + 26 * 60 * 60 * 1000);
  await page.reload();
  await expect(page.getByLabel(/Defect remarks/)).toHaveValue("Intermittent display");
  expect(await page.evaluate(async (key) => (await fetch(`/api/files/${key}`)).status, oldKey)).toBe(404);

  await page.getByRole("button", { name: "Review & submit" }).click();
  const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
  uploadUnavailable = true;
  await submit.click();
  await expect(page.getByText(/Could not upload the photo for WS-01/)).toBeVisible();
  expect(submittedKey).toBeUndefined();
  expect(await storedPhotoNames(page)).toEqual([photo.name]);

  uploadUnavailable = false;
  await page.reload();
  await page.getByRole("button", { name: "Review & submit" }).click();
  await submit.click();
  await expect.poll(() => submittedKey).toBe(newKey);
  await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual([]);
  expect(uploads).toHaveLength(2);
  for (const upload of uploads) {
    expect(upload?.includes(Buffer.from("filename="))).toBe(true);
    expect(upload?.includes(photo.buffer.subarray(0, 8))).toBe(true);
    expect(upload?.includes(exifMarker)).toBe(false);
  }
});

test("scopes stored photos to the signed-in account and room and deletes them on replace, remove and reset", async ({ page }) => {
  let studentId = "student-a";
  await mockStudent(page, () => studentId);
  await mockRoom(page, "room-a");
  await mockRoom(page, "room-b");

  await (await openInspection(page, "room-a")).click();
  const input = page.getByTestId("upload-input-unit-1");
  await input.setInputFiles(photo);
  await expect(page.getByText("Attached to draft")).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual([photo.name]);

  await (await openInspection(page, "room-b")).click();
  await expect(input).toBeAttached();
  await expect(page.getByText("Attached to draft")).toHaveCount(0);
  studentId = "student-b";
  await (await openInspection(page, "room-a")).click();
  await expect(input).toBeAttached();
  await expect(page.getByText("Attached to draft")).toHaveCount(0);

  studentId = "student-a";
  await openInspection(page, "room-a");
  await expect(page.getByText("Attached to draft")).toBeVisible();
  await input.setInputFiles({ ...photo, name: "replacement.png" });
  await expect(page.getByText("replacement.png", { exact: true })).toBeVisible();
  await expect(page.getByText("Attached to draft")).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual(["replacement.png"]);

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("Attached to draft")).toHaveCount(0);
  expect(await storedPhotoNames(page)).toEqual([]);

  await input.setInputFiles(photo);
  await expect(page.getByText("Attached to draft")).toBeVisible();
  await page.getByRole("button", { name: "Reset inspection", exact: true }).click();
  await page.getByRole("button", { name: "Discard checklist draft", exact: true }).click();
  await expect(page.getByText("0 of 1 reviewed")).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual([]);
  await page.reload();
  await expect(page.getByText("0 of 1 reviewed")).toBeVisible();
});

test("flags legacy key-only photos and requires replacement or removal", async ({ page }) => {
  await mockStudent(page);
  await mockRoom(page, "room-a");
  await page.addInitScript(() => localStorage.setItem("techtracker-inspection-v2:student-a:room-a", JSON.stringify({
    sessionId: "legacy",
    summaryNote: "",
    items: { "unit-1": {
      condition: "NEEDS_MAINTENANCE", remarks: "Legacy finding", reviewed: true,
      photoKey: "uploads/expired.png", photoName: "expired.png",
    } },
  })));
  let submits = 0;
  await page.route("**/api/inspections", (route) => {
    submits += 1;
    expect(route.request().postDataJSON().items[0].photoKey).toBeNull();
    return route.fulfill({ status: 201, json: { inspection: { id: "inspection-a" } } });
  });

  await openInspection(page, "room-a");
  await expect(page.getByText(/This draft photo is missing/)).toBeVisible();
  await expect(page.getByTestId("autosave-status")).toHaveCount(0);
  await page.getByRole("button", { name: "Review & submit" }).click();
  const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
  await submit.click();
  await expect(page.getByText(/Upload or remove the missing draft photos for WS-01 before submitting/)).toBeVisible();
  expect(submits).toBe(0);
  await page.getByRole("button", { name: "Back to inspection" }).first().click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText(/This draft photo is missing/)).toHaveCount(0);
  await page.getByRole("button", { name: "Review & submit" }).click();
  await submit.click();
  await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
});

test("flags only missing unit photo on restore while preserving condition, remarks, other valid photos, and surviving transient failures", async ({ page }) => {
  await mockStudent(page);
  let failRoomFetch = true;
  await page.route("**/api/inspections/rooms/room-multi", (route) => {
    if (failRoomFetch) {
      return route.fulfill({ status: 503, json: { error: "Temporary outage" } });
    }
    return route.fulfill({
      json: {
        room: {
          id: "room-multi",
          name: "Lab Multi",
          building: "IT",
          units: [
            { id: "unit-1", unitCode: "WS-01", condition: "FUNCTIONING" },
            { id: "unit-2", unitCode: "WS-02", condition: "FUNCTIONING" },
          ],
        },
      },
    });
  });

  let uploadCount = 0;
  let failUploads = true;
  await page.route("**/api/uploads", (route) => {
    uploadCount += 1;
    if (failUploads) {
      return route.fulfill({ status: 503, json: { error: "Temporary upload outage" } });
    }
    return route.fulfill({ json: { file: { key: `uploads/student-a/photo-${uploadCount}.png`, name: photo.name } } });
  });

  let submittedItems: Array<{ unitId: string; condition: string; remarks: string | null; photoKey: string | null }> = [];
  await page.route("**/api/inspections", (route) => {
    submittedItems = route.request().postDataJSON().items;
    return route.fulfill({ status: 201, json: { inspection: { id: "inspection-multi" } } });
  });

  // Start with a valid draft + photo on WS-02, and an expired key-only photo on WS-01.
  failRoomFetch = false;
  await page.goto("/inspections/room-multi");
  await page.getByRole("button", { name: "Mark functioning & next" }).click();
  await page.getByRole("button", { name: "Needs repair", exact: true }).click();
  await page.getByLabel(/Defect remarks/).fill("Keep WS-02 remarks");
  await page.getByTestId("upload-input-unit-2").setInputFiles({ ...photo, name: "valid-ws02.png" });
  await expect(page.getByText("Attached to draft")).toBeVisible();

  await page.evaluate(() => {
    const storageKey = "techtracker-inspection-v2:student-a:room-multi";
    const draft = JSON.parse(localStorage.getItem(storageKey)!);
    draft.items["unit-1"] = {
      condition: "NEEDS_MAINTENANCE",
      remarks: "Keep WS-01 remarks",
      reviewed: true,
      photoKey: "uploads/student-a/expired-ws01.png",
      photoName: "expired-ws01.png",
    };
    localStorage.setItem(storageKey, JSON.stringify(draft));
  });

  // Simulate a transient network failure on restore, then recover on reload.
  failRoomFetch = true;
  await page.reload();
  await expect(page.getByText(/Laboratory room could not be loaded/)).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual(["valid-ws02.png"]);

  failRoomFetch = false;
  await page.reload();

  // Only WS-01 is flagged as missing; WS-01 condition & remarks are preserved.
  await expect(page.getByText("Upload or remove the missing draft photos for WS-01.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Maintenance", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel(/Defect remarks/)).toHaveValue("Keep WS-01 remarks");
  await expect(page.getByText(/This draft photo is missing/)).toBeVisible();

  // WS-02 condition, remarks, and valid photo remain usable.
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByRole("button", { name: "Needs repair", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel(/Defect remarks/)).toHaveValue("Keep WS-02 remarks");
  await expect(page.getByText("Attached to draft")).toBeVisible();
  await expect(page.getByText(/This draft photo is missing/)).toHaveCount(0);

  // Recover WS-01 by uploading a replacement photo, then hit a transient upload failure.
  await page.getByRole("button", { name: "Previous", exact: true }).click();
  await page.getByTestId("upload-input-unit-1").setInputFiles({ ...photo, name: "recovered-ws01.png" });
  await expect(page.getByText("Attached to draft")).toBeVisible();
  await expect(page.getByText(/This draft photo is missing/)).toHaveCount(0);

  await page.getByRole("button", { name: "Review & submit" }).click();
  const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
  await submit.click();
  await expect(page.getByText(/Could not upload the photo for WS-01/)).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual(["recovered-ws01.png", "valid-ws02.png"]);

  // Transient outage clears -> retry succeeds with both photos.
  failUploads = false;
  await submit.click();
  await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
  expect(submittedItems).toEqual([
    expect.objectContaining({ unitId: "unit-1", condition: "NEEDS_MAINTENANCE", remarks: "Keep WS-01 remarks", photoKey: expect.stringMatching(/^uploads\/student-a\/photo-/) }),
    expect.objectContaining({ unitId: "unit-2", condition: "NEEDS_REPAIR", remarks: "Keep WS-02 remarks", photoKey: expect.stringMatching(/^uploads\/student-a\/photo-/) }),
  ]);
});

test("keeps prepared photo in memory and shows recovery when IndexedDB write fails", async ({ page }) => {
  await mockStudent(page);
  await mockRoom(page, "room-a");
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      IDBObjectStore.prototype.put = put;
      throw new DOMException("Storage is full", "QuotaExceededError");
    };
  });

  await (await openInspection(page, "room-a")).click();
  await page.getByTestId("upload-input-unit-1").setInputFiles(photo);
  await expect(page.getByText(/This browser could not save the photo/)).toBeVisible();
  await expect(page.getByRole("img", { name: "Evidence for WS-01" })).toBeVisible();
  await expect(page.getByTestId("autosave-status")).toHaveCount(0);
  await page.getByRole("button", { name: "Retry saving photo" }).click();
  await expect(page.getByText("Attached to draft")).toBeVisible();
  expect(await storedPhotoNames(page)).toEqual([photo.name]);
});

test("reports blocked IndexedDB before it can discard unseen evidence", async ({ page }) => {
  await mockStudent(page);
  await mockRoom(page, "room-a");
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException("Storage denied", "SecurityError"); };
  });
  let submits = 0;
  await page.route("**/api/inspections", (route) => {
    submits += 1;
    return route.fulfill({ status: 201, json: { inspection: { id: "unexpected" } } });
  });

  await (await openInspection(page, "room-a")).click();
  await page.getByLabel(/Defect remarks/).fill("Keep this finding");
  await expect(page.getByText(/Draft photos could not be read/)).toBeVisible();
  await expect(page.getByTestId("autosave-status")).toHaveCount(0);
  await page.getByRole("button", { name: "Review & submit" }).click();
  await page.getByRole("button", { name: "Submit inspection", exact: true }).click();
  await expect(page.getByText(/Draft photos could not be read/).first()).toBeVisible();
  expect(submits).toBe(0);
});

test("reuses a verified upload when the inspection response is lost", async ({ page }) => {
  await mockStudent(page);
  await mockRoom(page, "room-a");
  const photoKey = "uploads/inspection/saved.png";
  let uploads = 0;
  await page.route("**/api/uploads", (route) => {
    uploads += 1;
    return route.fulfill({ json: { file: { key: photoKey, name: photo.name } } });
  });
  let verified = false;
  await page.route(`**/api/files/${photoKey}`, (route) => {
    expect(route.request().method()).toBe("HEAD");
    verified = true;
    return route.fulfill({ status: 200 });
  });
  const attempts: Array<{ retryId: string; items: Array<{ photoKey: string }> }> = [];
  await page.route("**/api/inspections", (route) => {
    attempts.push(route.request().postDataJSON());
    return attempts.length === 1
      ? route.abort("failed")
      : route.fulfill({ status: 200, json: { inspection: { id: "same-inspection" } } });
  });

  await (await openInspection(page, "room-a")).click();
  await page.getByLabel(/Defect remarks/).fill("Monitor flicker");
  await page.getByTestId("upload-input-unit-1").setInputFiles(photo);
  await expect(page.getByText("Attached to draft")).toBeVisible();
  expect(uploads).toBe(0);

  await page.getByRole("button", { name: "Review & submit" }).click();
  const submit = page.getByRole("button", { name: "Submit inspection", exact: true });
  await submit.click();
  await expect(page.getByText(/The inspection could not be submitted/).first()).toBeVisible();
  await submit.click();
  await expect(page.getByText("Inspection submitted", { exact: true })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[0].items[0].photoKey).toBe(photoKey);
  expect(uploads).toBe(1);
  expect(verified).toBe(true);
});

const timeIn = "2026-12-11T00:00:00Z";
const timeOut = "2026-12-11T04:00:00Z";

for (const scenario of [
  { name: "rejected", status: "REJECTED", outcome: "unconfirmed" },
  { name: "escalated", status: "ESCALATED", outcome: "unconfirmed" },
  { name: "deleted", status: null, outcome: "unconfirmed" },
  { name: "different open shift", status: "PENDING", otherOpen: true, outcome: "unconfirmed" },
  { name: "stored Time-Out", status: "PENDING", outcome: "confirmed" },
  { name: "approved Time-Out", status: "APPROVED", outcome: "confirmed" },
  { name: "stored Time-Out behind a proxy error", status: "PENDING", proxyError: true, outcome: "confirmed" },
  { name: "wrong id in the lookup", status: "PENDING", wrongId: true, outcome: "unconfirmed" },
] as const) {
  test(`uncertain Time-Out POST recovers original shift only: ${scenario.name}`, async ({ page }) => {
    await mockStudent(page);
    let submitted = false;
    const original = { id: "original-shift", timeIn, scheduleId: "schedule-a", shiftDate: "2026-12-11" };
    await page.route("**/api/attendance/current-duty", (route) => route.fulfill({ json: {
      serverTime: "2026-12-11T04:04:00Z", shiftDate: original.shiftDate,
      openSession: submitted ? ("otherOpen" in scenario ? { ...original, id: "other-shift" } : null) : original,
      schedules: [{ id: "schedule-a", label: "Morning", startTime: "08:00", endTime: "12:00", graceMinutes: 15, batchId: "batch-a" }],
      canTimeIn: false, canTimeOut: !submitted || "otherOpen" in scenario, warning: null,
      completedScheduleIds: [],
    } }));
    await page.route("**/api/attendance", (route) => {
      expect(route.request().postData()).toContain("original-shift");
      submitted = true;
      return "proxyError" in scenario ? route.fulfill({ status: 502 }) : route.abort("failed");
    });
    let lookedUp = false;
    await page.route("**/api/attendance/original-shift", (route) => {
      lookedUp = true;
      return scenario.status
        ? route.fulfill({ json: { attendance: {
            id: "wrongId" in scenario ? "other-shift" : original.id,
            status: scenario.status, timeOut: "otherOpen" in scenario ? null : timeOut,
          } } })
        : route.fulfill({ status: 404, json: { error: "Not found" } });
    });

    await page.goto("/student");
    await page.getByTestId("smart-duty-primary").click();
    const dialog = page.getByTestId("smart-duty-capture-dialog");
    await page.locator("#smart-duty-photo").setInputFiles(photo);
    await dialog.getByTestId("smart-duty-capture-confirm").click();
    const receipt = page.getByTestId("smart-duty-receipt");
    if (scenario.outcome === "confirmed") {
      await expect(receipt).toContainText("Time-Out recorded");
      await expect(receipt).toContainText("12:00 PM");
      await expect(dialog).toBeHidden();
    } else {
      await expect(dialog.getByText(/did not confirm this Duty Shift/)).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Change photo" })).toBeVisible();
      await expect(receipt).toHaveCount(0);
      await expect(dialog.getByTestId("smart-duty-capture-confirm")).toBeDisabled();
    }
    expect(lookedUp).toBe(true);
  });
}
