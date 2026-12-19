import { afterEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { appRouter } from "./routers";
import * as db from "./db";
import * as tenantAuthorization from "./tenantAuthorization";

function caller() {
  return appRouter.createCaller({
    req: {} as any,
    res: {} as any,
    user: { id: 11, role: "user", organizationId: 42, isSuperAdmin: false } as any,
    organizationId: 42,
  });
}

afterEach(() => vi.restoreAllMocks());

describe("timeEntries.activeTimer route", () => {
  it("returns null, not undefined, when the current user has no active timer", async () => {
    const getActiveTimer = vi.spyOn(db, "getActiveTimer").mockResolvedValue(undefined);
    await expect(caller().timeEntries.activeTimer()).resolves.toBeNull();
    expect(getActiveTimer).toHaveBeenCalledWith(11, 42);
  });

  it("returns the active timer scoped to the current user and organization", async () => {
    const timer = { id: 123, userId: 11, organizationId: 42 } as any;
    const getActiveTimer = vi.spyOn(db, "getActiveTimer").mockResolvedValue(timer);
    await expect(caller().timeEntries.activeTimer()).resolves.toEqual(timer);
    expect(getActiveTimer).toHaveBeenCalledWith(11, 42);
  });

  it("propagates database failures rather than reporting an idle timer", async () => {
    vi.spyOn(db, "getActiveTimer").mockRejectedValue(new Error("Database not available"));
    await expect(caller().timeEntries.activeTimer()).rejects.toThrow("Database not available");
  });
});

describe("timeEntries.startTimer route", () => {
  it("validates the requested project, stops the previous timer, then creates the requested timer", async () => {
    const order: string[] = [];
    const assertTarget = vi.spyOn(tenantAuthorization, "assertTenantEntity").mockImplementation(async (entity, id, organizationId) => {
      order.push("validate-target");
      expect(entity).toBe("project");
      expect(id).toBe(73);
      expect(organizationId).toBe(42);
      return { id, organizationId } as any;
    });
    const stopTimer = vi.spyOn(db, "stopActiveTimer").mockImplementation(async (...args) => {
      order.push("stop-previous-timer");
      expect(args).toEqual([11, undefined, 42]);
      return { id: 31, durationMinutes: 8, stoppedCount: 1 } as any;
    });
    const createEntry = vi.spyOn(db, "createTimeEntry").mockImplementation(async (entry, organizationId) => {
      order.push("create-requested-timer");
      expect(organizationId).toBe(42);
      expect(entry).toEqual(expect.objectContaining({
        userId: 11,
        projectId: 73,
        startTime: expect.any(Date),
        durationMinutes: 0,
        billable: true,
      }));
      return { id: 74, ...entry, organizationId } as any;
    });

    const started = await caller().timeEntries.startTimer({ projectId: 73 });

    expect(started).toMatchObject({ id: 74, projectId: 73, userId: 11, organizationId: 42 });
    expect(order).toEqual(["validate-target", "stop-previous-timer", "create-requested-timer"]);
    expect(assertTarget).toHaveBeenCalledTimes(1);
    expect(stopTimer).toHaveBeenCalledTimes(1);
    expect(createEntry).toHaveBeenCalledTimes(1);
  });

  it("does not stop the current timer or create an entry when target validation fails", async () => {
    const order: string[] = [];
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockImplementation(async () => {
      order.push("validate-target");
      throw new TRPCError({ code: "NOT_FOUND", message: "Record not found" });
    });
    const stopTimer = vi.spyOn(db, "stopActiveTimer");
    const createEntry = vi.spyOn(db, "createTimeEntry");

    await expect(caller().timeEntries.startTimer({ projectId: 999 })).rejects.toMatchObject({ code: "NOT_FOUND" });

    expect(order).toEqual(["validate-target"]);
    expect(stopTimer).not.toHaveBeenCalled();
    expect(createEntry).not.toHaveBeenCalled();
  });
});
