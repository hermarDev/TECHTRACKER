import { describe, expect, it } from "vitest";
import { buildPaginatedUrl, type PaginatedFetcher } from "@/lib/paginated-resource";

describe("PaginatedResource URL & fetcher seam", () => {
  it("builds paginated URLs omitting blank filters and trimming whitespace", () => {
    expect(
      buildPaginatedUrl("/api/admin/audit", 2, 25, {
        search: "  task  ",
        action: "",
        entityType: "   ",
      }),
    ).toBe("/api/admin/audit?page=2&pageSize=25&search=task");
  });

  it("works with an in-memory PaginatedFetcher adapter and propagates errors", async () => {
    const adapter: PaginatedFetcher = {
      async fetchJson<T>(url: string) {
        if (url.includes("error=1")) {
          return {
            ok: false,
            status: 500,
            body: { error: "Failed to query" } as T & { error?: string },
          };
        }
        return {
          ok: true,
          status: 200,
          body: { data: [{ id: "1" }], total: 1 } as unknown as T & { error?: string },
        };
      },
    };

    const okRes = await adapter.fetchJson<{ data: { id: string }[]; total: number }>(
      buildPaginatedUrl("/api/admin/audit", 1, 15, { search: "" }),
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.body.total).toBe(1);

    const errRes = await adapter.fetchJson<{ data: unknown[] }>(
      buildPaginatedUrl("/api/admin/audit", 1, 15, { error: "1" }),
    );
    expect(errRes.ok).toBe(false);
    expect(errRes.body.error).toBe("Failed to query");
  });
});
