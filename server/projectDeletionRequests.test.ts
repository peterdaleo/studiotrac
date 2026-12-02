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

describe("project deletion request permissions", () => {
  it("allows a PM to request deletion but only records the request", async () => {
    const project = { id: 7, organizationId: 42, deletionRequestedAt: null };
    const assertTenantEntity = vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue(project as any);
    const requestProjectDeletion = vi.spyOn(db, "requestProjectDeletion").mockResolvedValue({ success: true } as any);
    const deleteProject = vi.spyOn(db, "deleteProject");

    await expect(caller("pm", 19).projects.requestDeletion({ id: 7 })).resolves.toEqual({ success: true });
    expect(assertTenantEntity).toHaveBeenCalledWith("project", 7, 42);
    expect(requestProjectDeletion).toHaveBeenCalledWith(7, 19, 42);
    expect(deleteProject).not.toHaveBeenCalled();
  });

  it("denies ordinary staff request access and denies PM access to admin review actions", async () => {
    const requestProjectDeletion = vi.spyOn(db, "requestProjectDeletion");
    const dismissProjectDeletionRequest = vi.spyOn(db, "dismissProjectDeletionRequest");
    const deleteProject = vi.spyOn(db, "deleteProject");

    await expect(caller("user").projects.requestDeletion({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("pm").projects.deletionRequests()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("pm").projects.dismissDeletionRequest({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("pm").projects.confirmDeletionRequest({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller("pm").projects.delete({ id: 7 })).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(requestProjectDeletion).not.toHaveBeenCalled();
    expect(dismissProjectDeletionRequest).not.toHaveBeenCalled();
    expect(deleteProject).not.toHaveBeenCalled();
  });

  it("requires an existing request before an admin can confirm deletion", async () => {
    const assertTenantEntity = vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
      deletionRequestedAt: null,
    } as any);
    const deleteProject = vi.spyOn(db, "deleteProject");

    await expect(caller("admin").projects.confirmDeletionRequest({ id: 7 })).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
    });
    expect(assertTenantEntity).toHaveBeenCalledWith("project", 7, 42);
    expect(deleteProject).not.toHaveBeenCalled();
  });

  it("lets an admin confirm a pending request and dispatches only the existing admin delete operation", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
      deletionRequestedAt: new Date("2026-12-01T12:00:00Z"),
    } as any);
    const deleteProject = vi.spyOn(db, "deleteProject").mockResolvedValue(undefined as any);

    await expect(caller("admin").projects.confirmDeletionRequest({ id: 7 })).resolves.toBeUndefined();
    expect(deleteProject).toHaveBeenCalledWith(7);
  });

  it("restricts pending-request dismissal to admins", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({ id: 7, organizationId: 42 } as any);
    const dismissProjectDeletionRequest = vi.spyOn(db, "dismissProjectDeletionRequest").mockResolvedValue({ success: true } as any);

    await expect(caller("admin").projects.dismissDeletionRequest({ id: 7 })).resolves.toEqual({ success: true });
    expect(dismissProjectDeletionRequest).toHaveBeenCalledWith(7, 42);
  });

  it("restricts the review queue to admins", async () => {
    const requests = [{ id: 7, name: "Requested project", requesterName: "Alex" }];
    const listProjectDeletionRequests = vi.spyOn(db, "listProjectDeletionRequests").mockResolvedValue(requests as any);

    await expect(caller("admin").projects.deletionRequests()).resolves.toEqual(requests);
    expect(listProjectDeletionRequests).toHaveBeenCalledWith(42);
  });
});
