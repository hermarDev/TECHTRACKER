import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as draftFormModule from "@/hooks/useDraftForm";
import VerifyEmailPage from "@/app/(auth)/verify/page";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("token=test-token-123456"),
  usePathname: () => "/admin/batches",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/lib/workspace-session", () => ({
  useWorkspaceSession: () => ({
    user: { id: "user-staff-55", role: "ADMIN", fullName: "Staff 55", email: "s55@aclc.edu.ph" },
    error: null,
  }),
  useOptionalWorkspaceSession: () => null,
}));

describe("Issue #55: VerifyEmailPage and user-scoped Batch wizard drafts", () => {
  it("renders confirmation form on /verify instead of auto-activating", () => {
    const html = renderToStaticMarkup(createElement(VerifyEmailPage));
    expect(html).toContain("Verify your email");
    expect(html).toContain("Confirm email verification");
  });

  it("scopes Batch wizard draft storageKey by signed-in user id", async () => {
    const spy = vi.spyOn(draftFormModule, "useDraftForm");
    try {
      const { default: AdminBatchesPage } = await import("@/app/admin/batches/page");
      renderToStaticMarkup(createElement(AdminBatchesPage));
      expect(spy).toHaveBeenCalledWith(
        "techtracker-batch-wizard-user-staff-55",
        expect.objectContaining({ selectedStudentIds: [] }),
      );
      expect(spy).not.toHaveBeenCalledWith("techtracker-batch-wizard", expect.anything());
    } finally {
      spy.mockRestore();
    }
  });
});
