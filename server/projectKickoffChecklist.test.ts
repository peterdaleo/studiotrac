import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDefaultKickoffChecklist,
  UNIVERSAL_KICKOFF_GROUPS,
} from "../shared/kickoffChecklist";
import { appRouter } from "./routers";
import * as db from "./db";
import * as tenantAuthorization from "./tenantAuthorization";

function caller(role: "admin" | "pm" | "user", id = 11, isSuperAdmin = false) {
  return appRouter.createCaller({
    req: {} as any,
    res: {} as any,
    user: { id, role, organizationId: 42, isSuperAdmin } as any,
    organizationId: 42,
  });
}

afterEach(() => vi.restoreAllMocks());

describe("project kickoff checklist route", () => {
  it("passes a skipped creation checklist into project persistence", async () => {
    vi.spyOn(db, "listProjects").mockResolvedValue([] as any);
    const create = vi
      .spyOn(db, "createProject")
      .mockResolvedValue({ id: 91 } as any);
    const checklist = createDefaultKickoffChecklist();
    checklist.skipped = true;
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "waived",
      reason: "",
      details: "Owner contact is pending confirmation.",
    };

    await expect(
      caller("pm", 11, true).projects.create({
        name: "Synthetic kickoff creation",
        projectType: "addition",
        kickoffChecklist: checklist,
      })
    ).resolves.toEqual({ id: 91 });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectType: "addition",
        kickoffChecklist: checklist,
      }),
      42
    );
  });

  it("rejects a waived creation item without a reason unless the whole checklist is skipped", async () => {
    const create = vi.spyOn(db, "createProject");
    const checklist = createDefaultKickoffChecklist();
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "waived",
      reason: " ",
    };

    await expect(
      caller("admin", 11, true).projects.create({
        name: "Synthetic invalid kickoff creation",
        projectType: "new_building",
        kickoffChecklist: checklist,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(create).not.toHaveBeenCalled();
  });

  it("does not block creation on an invisible waiver from a previously selected project type", async () => {
    vi.spyOn(db, "listProjects").mockResolvedValue([] as any);
    const create = vi.spyOn(db, "createProject").mockResolvedValue({ id: 92 } as any);
    const checklist = createDefaultKickoffChecklist();
    checklist.items["addition.existing_documents"] = { status: "waived", reason: "" };

    await expect(caller("pm", 11, true).projects.create({
      name: "Synthetic type change",
      projectType: "new_building",
      kickoffChecklist: checklist,
    })).resolves.toEqual({ id: 92 });
    expect(create).toHaveBeenCalled();
  });

  it("allows a PM to save a valid checklist and scopes the save to the project workspace", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
    } as any);
    const save = vi
      .spyOn(db, "saveProjectKickoffChecklist")
      .mockResolvedValue({ success: true, followUpTaskId: 22 } as any);
    const checklist = createDefaultKickoffChecklist();
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "pending",
      details: "Client owner contact will be confirmed at kickoff.",
    };

    await expect(
      caller("pm").projects.saveKickoffChecklist({
        projectId: 7,
        projectType: "new_building",
        checklist,
      })
    ).resolves.toEqual({ success: true, followUpTaskId: 22 });
    expect(save).toHaveBeenCalledWith(7, "new_building", checklist, 42);
  });

  it("rejects inline details longer than the supported limit", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
    } as any);
    const save = vi.spyOn(db, "saveProjectKickoffChecklist");
    const checklist = createDefaultKickoffChecklist();
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "pending",
      details: "x".repeat(1001),
    };

    await expect(
      caller("pm").projects.saveKickoffChecklist({
        projectId: 7,
        projectType: null,
        checklist,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(save).not.toHaveBeenCalled();
  });

  it("denies ordinary staff before invoking checklist persistence", async () => {
    const save = vi.spyOn(db, "saveProjectKickoffChecklist");
    await expect(
      caller("user").projects.saveKickoffChecklist({
        projectId: 7,
        projectType: null,
        checklist: createDefaultKickoffChecklist(),
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(save).not.toHaveBeenCalled();
  });

  it("requires a reason for a waived item before saving a non-skipped checklist", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
    } as any);
    const save = vi.spyOn(db, "saveProjectKickoffChecklist");
    const checklist = createDefaultKickoffChecklist();
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "waived",
      reason: " ",
    };

    await expect(
      caller("admin").projects.saveKickoffChecklist({
        projectId: 7,
        projectType: "addition",
        checklist,
      })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(save).not.toHaveBeenCalled();
  });

  it("accepts skipping the entire checklist without per-item waiver reasons and still saves PM follow-up state", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({
      id: 7,
      organizationId: 42,
    } as any);
    const save = vi
      .spyOn(db, "saveProjectKickoffChecklist")
      .mockResolvedValue({ success: true, followUpTaskId: 23 } as any);
    const checklist = createDefaultKickoffChecklist();
    checklist.skipped = true;
    checklist.items[UNIVERSAL_KICKOFF_GROUPS[0].items[0].id] = {
      status: "waived",
      reason: "",
    };

    await expect(
      caller("pm").projects.saveKickoffChecklist({
        projectId: 7,
        projectType: "retrofit_ti",
        checklist,
      })
    ).resolves.toEqual({ success: true, followUpTaskId: 23 });
    expect(save).toHaveBeenCalledWith(7, "retrofit_ti", checklist, 42);
  });
});
