import { expect, test } from "@playwright/test";

test("a missing source Duty Shift allows only a rejection with a note", async ({ page, isMobile }) => {
  const row = {
    id: "missing-source-case",
    sourceType: "ATTENDANCE",
    sourceId: "missing-shift",
    summary: "Missing Duty Shift",
    policyDetails: "Attendance review",
    status: "OPEN",
    rulingNote: null,
    ruledAt: null,
    createdAt: "2026-11-29T02:00:00.000Z",
    student: { id: "student", fullName: "QA Student", studentIdNo: "QA-001" },
  };
  const submissions: unknown[] = [];
  await page.route("**/api/superadmin/escalations?*", (route) => {
    const open = new URL(route.request().url()).searchParams.get("status") === "OPEN";
    const data = open && submissions.length === 0 ? [row] : [];
    return route.fulfill({ json: { data, total: data.length } });
  });
  await page.route("**/api/superadmin/escalations/missing-source-case", (route) =>
    route.fulfill({ json: { linkedRecord: null } }),
  );
  await page.route("**/api/attendance?*", (route) => route.fulfill({ json: { items: [], total: 0 } }));
  await page.route("**/api/superadmin/escalations", (route) => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ json: { escalation: { ...row, status: "DISMISSED" } } });
  });

  await page.goto("/login");
  await page.getByLabel("Email address").fill("superadmin@aclc-mandaue.edu.ph");
  await page.getByLabel("Password", { exact: true }).fill("TechTrack@2026");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/superadmin$/);
  await page.goto("/superadmin?tab=escalations");
  if (isMobile) await page.getByRole("button", { name: /Missing Duty Shift/ }).click();

  const detail = isMobile
    ? page.getByRole("dialog", { name: "Escalation case details" })
    : page.getByRole("region", { name: "Selected escalation case" });
  await expect(detail.getByText("Source record missing")).toBeVisible();
  await expect(detail.getByRole("button", { name: "Record & Next Open Case" })).toBeDisabled();
  await detail.getByRole("combobox", { name: "Outcome" }).click();
  const outcomes = page.getByRole("listbox");
  await expect(outcomes.getByRole("option")).toHaveCount(2);
  await expect(outcomes.getByRole("option", { name: "Approve", exact: true })).toBeDisabled();
  await outcomes.getByRole("option", { name: "Reject", exact: true }).click();

  const rulingNote = detail.getByRole("textbox", { name: "Ruling note" });
  const reject = detail.getByRole("button", { name: "Record Rejection" });
  await rulingNote.fill("   ");
  await reject.click();
  await expect(detail.getByText("A written ruling note is mandatory.")).toBeVisible();
  expect(submissions).toHaveLength(0);

  await rulingNote.fill("The source Duty Shift was deleted.");
  await reject.click();
  await expect(page.getByText("Case ruled dismissed.")).toBeVisible();
  expect(submissions).toEqual([{
    escalationId: row.id,
    status: "DISMISSED",
    rulingNote: "The source Duty Shift was deleted.",
  }]);
});
