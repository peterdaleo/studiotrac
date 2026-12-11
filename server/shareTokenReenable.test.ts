import { afterEach, describe, expect, it, vi } from "vitest";
import { appRouter } from "./routers";
import * as db from "./db";
import * as tenantAuthorization from "./tenantAuthorization";

function caller(role: "admin" | "pm" | "user", id = 11) {
  return appRouter.createCaller({
    req: {} as any,
    res: {} as any,
    user: { id, role, organizationId: 42, isSuperAdmin: false } as any,
    organizationId: 42,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("client portal share-token re-enable", () => {
  it("restricts re-enable to Admins before any token operation", async () => {
    const assertTenantEntity = vi.spyOn(tenantAuthorization, "assertTenantEntity");
    const reenableShareToken = vi.spyOn(db, "reenableShareToken");

    await expect(caller("pm").shareTokens.reenable({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("user").shareTokens.reenable({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(assertTenantEntity).not.toHaveBeenCalled();
    expect(reenableShareToken).not.toHaveBeenCalled();
  });

  it.each([
    ["project", { id: 7, organizationId: 42, projectId: 3, clientName: null }],
    ["all-client", { id: 8, organizationId: 42, projectId: null, clientName: "Example Client" }],
  ])("allows an Admin to re-enable a non-expired %s link", async (_kind, token) => {
    const assertTenantEntity = vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue(token as any);
    const reenableShareToken = vi.spyOn(db, "reenableShareToken").mockResolvedValue(true);

    await expect(caller("admin").shareTokens.reenable({ id: token.id })).resolves.toEqual({ success: true });
    expect(assertTenantEntity).toHaveBeenCalledWith("shareToken", token.id, 42);
    expect(reenableShareToken).toHaveBeenCalledWith(token.id, 42);
  });

  it("rejects links the scoped update reports as expired or otherwise ineligible", async () => {
    const token = { id: 9, organizationId: 42, projectId: 3, clientName: null, expiresAt: new Date("2026-01-01T00:00:00Z") };
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue(token as any);
    const reenableShareToken = vi.spyOn(db, "reenableShareToken").mockResolvedValue(false);

    await expect(caller("admin").shareTokens.reenable({ id: token.id })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(reenableShareToken).toHaveBeenCalledWith(token.id, 42);
  });
});
