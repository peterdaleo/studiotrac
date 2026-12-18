import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDefaultKickoffChecklist,
  KICKOFF_FOLLOWUP_TASK_MARKER,
  UNIVERSAL_KICKOFF_GROUPS,
} from "../shared/kickoffChecklist";
import { appRouter } from "./routers";
import * as db from "./db";
import * as tenantAuthorization from "./tenantAuthorization";
import * as workspaceAccess from "./workspaceAccess";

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
  it("returns checklist answers only to PMs and admins in both project read routes", async () => {
    const checklist = createDefaultKickoffChecklist();
    const id = UNIVERSAL_KICKOFF_GROUPS[0].items[0].id;
    checklist.items[id] = { status: "waived", reason: "Private waiver", details: "Private budget: $123,456" };
    const project = { id: 7, organizationId: 42, kickoffChecklist: checklist };
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue(project as any);
    vi.spyOn(tenantAuthorization, "filterTenantRows").mockImplementation(async (_kind, rows) => rows as any);
    vi.spyOn(db, "getProject").mockResolvedValue(project as any);
    vi.spyOn(db, "listProjects").mockResolvedValue([project] as any);

    for (const role of ["pm", "admin"] as const) {
      expect((await caller(role).projects.get({ id: 7 }))?.kickoffChecklist?.items[id].details).toBe("Private budget: $123,456");
      expect((await caller(role).projects.list())[0].kickoffChecklist?.items[id].reason).toBe("Private waiver");
    }
    const staffGet = await caller("user").projects.get({ id: 7 });
    const staffList = await caller("user").projects.list();
    for (const row of [staffGet, staffList[0]]) {
      expect(row?.kickoffChecklist?.items[id]).toEqual({
        status: "waived", reason: "Reason available to project managers.",
      });
      expect(JSON.stringify(row)).not.toContain("Private budget");
      expect(JSON.stringify(row)).not.toContain("Private waiver");
    }
  });

  it("hides generated task descriptions from staff, including older descriptions with checklist details", async () => {
    const task = { id: 8, organizationId: 42, projectId: 7, description: `${KICKOFF_FOLLOWUP_TASK_MARKER}\nDetails provided: Private budget: $123,456` };
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue(task as any);
    vi.spyOn(tenantAuthorization, "filterTenantRows").mockImplementation(async (_kind, rows) => rows as any);
    vi.spyOn(db, "getTask").mockResolvedValue(task as any);
    vi.spyOn(db, "listTasks").mockResolvedValue([task] as any);

    expect((await caller("pm").tasks.get({ id: 8 }))?.description).toContain("Private budget");
    expect((await caller("user").tasks.get({ id: 8 }))?.description).not.toContain("Private budget");
    expect((await caller("user").tasks.list())[0].description).not.toContain("Private budget");
  });

  it("also redacts checklist answers and older task descriptions in Gantt data", async () => {
    const checklist = createDefaultKickoffChecklist();
    const id = UNIVERSAL_KICKOFF_GROUPS[0].items[0].id;
    checklist.items[id] = { status: "pending", details: "Private budget: $123,456" };
    vi.spyOn(db, "getGanttData").mockResolvedValue({
      projects: [{ id: 7, kickoffChecklist: checklist }],
      tasks: [{ id: 8, description: `${KICKOFF_FOLLOWUP_TASK_MARKER}\nPrivate budget: $123,456` }],
      members: [],
    } as any);

    expect(JSON.stringify(await caller("user").gantt.data())).not.toContain("Private budget");
    expect(JSON.stringify(await caller("pm").gantt.data())).toContain("Private budget");
  });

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

  it("accepts a single PM-defined Other item under an active heading and rejects duplicates", async () => {
    vi.spyOn(tenantAuthorization, "assertTenantEntity").mockResolvedValue({ id: 7, organizationId: 42 } as any);
    const save = vi.spyOn(db, "saveProjectKickoffChecklist").mockResolvedValue({ success: true } as any);
    const checklist = createDefaultKickoffChecklist();
    checklist.customItems = [{ id: "other_12345678", groupId: "goals_scope" }];
    checklist.items["other_12345678"] = { status: "pending", details: "Additional project-specific consideration." };
    await expect(caller("pm").projects.saveKickoffChecklist({
      projectId: 7, projectType: "addition", checklist,
    })).resolves.toEqual({ success: true });
    expect(save).toHaveBeenCalledWith(7, "addition", checklist, 42);

    const duplicateChecklist = {
      ...checklist,
      customItems: [
        ...checklist.customItems,
        { id: "other_87654321", groupId: "goals_scope" },
      ],
      items: { ...checklist.items, "other_87654321": { status: "pending" as const } },
    };
    await expect(caller("pm").projects.saveKickoffChecklist({
      projectId: 7, projectType: "addition", checklist: duplicateChecklist,
    })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(save).toHaveBeenCalledTimes(1);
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

  it("routes client portal item patches through the token-scoped persistence helper", async () => {
    const token = "client-token-value";
    vi.spyOn(db, "getShareToken").mockResolvedValue({
      token,
      organizationId: 42,
      projectId: 7,
      clientName: null,
    } as any);
    vi.spyOn(workspaceAccess, "isOrganizationWorkspaceAccessible").mockResolvedValue(true);
    const save = vi.spyOn(db, "savePublicProjectKickoffItemUpdates")
      .mockResolvedValue({ success: true, followUpTaskId: 22 } as any);
    const updates = {
      "universal.client_contacts": { status: "complete" as const, details: "Client contact is Alex." },
    };

    await expect(caller("user").portal.saveKickoffChecklist({ token, projectId: 7, items: updates }))
      .resolves.toEqual({ success: true, followUpTaskId: 22 });
    expect(save).toHaveBeenCalledWith(token, 7, updates);
  });

  it("rejects portal attempts to update checklist settings or submit an oversized patch", async () => {
    const token = "client-token-value";
    const save = vi.spyOn(db, "savePublicProjectKickoffItemUpdates");
    await expect(caller("user").portal.saveKickoffChecklist({
      token,
      projectId: 7,
      items: { "universal.client_contacts": { status: "complete" } },
      skipped: true,
    } as any)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const tooManyItems = Object.fromEntries(Array.from({ length: 30 }, (_, index) => [
      `item_${index}`,
      { status: "pending" as const },
    ]));
    await expect(caller("user").portal.saveKickoffChecklist({ token, projectId: 7, items: tooManyItems }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(save).not.toHaveBeenCalled();
  });
});
