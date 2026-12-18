import { describe, expect, it } from "vitest";
import {
  applyPublicKickoffItemUpdates,
  buildKickoffFollowupDescription,
  createDefaultKickoffChecklist,
  doesKickoffShareTokenCoverProject,
  getKickoffChecklistGroups,
  getPendingKickoffItems,
  hasWaivedItemsWithoutReason,
  KICKOFF_PROJECT_TYPES,
  normalizeKickoffChecklist,
  PROJECT_TYPE_KICKOFF_GROUPS,
  UNIVERSAL_KICKOFF_GROUPS,
} from "../shared/kickoffChecklist";

describe("StudioTrac kickoff checklist", () => {
  it("has six universal readiness groups and a compact module for each project type", () => {
    expect(UNIVERSAL_KICKOFF_GROUPS).toHaveLength(6);
    expect(KICKOFF_PROJECT_TYPES).toEqual([
      "new_building",
      "addition",
      "retrofit_ti",
    ]);
    expect(Object.keys(PROJECT_TYPE_KICKOFF_GROUPS)).toEqual([
      ...KICKOFF_PROJECT_TYPES,
    ]);
    for (const type of KICKOFF_PROJECT_TYPES) {
      expect(getKickoffChecklistGroups(type)).toHaveLength(7);
      expect(
        PROJECT_TYPE_KICKOFF_GROUPS[type].items.length
      ).toBeLessThanOrEqual(4);
    }
    expect(getKickoffChecklistGroups(null)).toHaveLength(6);
  });

  it("surfaces every unconfirmed item as a PM follow-up task and honors completed/waived items", () => {
    const checklist = createDefaultKickoffChecklist();
    const universalItems = UNIVERSAL_KICKOFF_GROUPS.flatMap(
      group => group.items
    );
    checklist.items[universalItems[0].id] = { status: "complete" };
    checklist.items[universalItems[1].id] = {
      status: "waived",
      reason: "Confirmed not applicable",
    };
    const pending = getPendingKickoffItems(checklist, null);
    expect(pending).toHaveLength(universalItems.length - 2);
    expect(buildKickoffFollowupDescription(checklist, null)).toContain(
      "Follow up on the project information"
    );
    expect(buildKickoffFollowupDescription(checklist, null)).toContain(
      "Items to confirm:"
    );
    expect(buildKickoffFollowupDescription(checklist, null)).toContain(
      pending[0].item.label
    );
  });

  it("preserves inline details without copying them into broadly readable tasks", () => {
    const checklist = createDefaultKickoffChecklist();
    const item = UNIVERSAL_KICKOFF_GROUPS[0].items[0];
    const details = "Project sponsor is the facilities director; approvals meet monthly.";
    checklist.items[item.id] = { status: "pending", details };

    expect(normalizeKickoffChecklist(checklist).items[item.id]?.details).toBe(details);
    expect(buildKickoffFollowupDescription(checklist, null)).toContain(item.label);
    expect(buildKickoffFollowupDescription(checklist, null)).not.toContain(details);
  });

  it("lets the whole checklist be skipped with a warning and keeps unconfirmed items in the task", () => {
    const checklist = { ...createDefaultKickoffChecklist(), skipped: true };
    const followUp = buildKickoffFollowupDescription(checklist, "addition");
    expect(followUp).toContain("checklist was skipped");
    expect(followUp).toContain("essential information is missed");
    expect(followUp).toContain("Addition Readiness");
    expect(
      getPendingKickoffItems(checklist, "addition").length
    ).toBeGreaterThan(0);
  });

  it("requires reasons for waived items unless the entire checklist is skipped", () => {
    const checklist = createDefaultKickoffChecklist();
    const firstItem = UNIVERSAL_KICKOFF_GROUPS[0].items[0];
    checklist.items[firstItem.id] = { status: "waived", reason: "  " };
    expect(hasWaivedItemsWithoutReason(checklist, null)).toBe(true);
    checklist.skipped = true;
    expect(buildKickoffFollowupDescription(checklist, null)).toContain(
      firstItem.label
    );
  });

  it("does not create a follow-up task once all visible items are complete or reasoned waived", () => {
    const checklist = createDefaultKickoffChecklist();
    for (const group of getKickoffChecklistGroups("new_building")) {
      for (const item of group.items)
        checklist.items[item.id] = { status: "complete" };
    }
    expect(
      buildKickoffFollowupDescription(checklist, "new_building")
    ).toBeNull();
  });

  it("normalizes one fixed-label Other item per known heading and includes it in PM follow-up", () => {
    const checklist = createDefaultKickoffChecklist();
    checklist.customItems = [
      { id: "other_12345678", groupId: "goals_scope" },
      { id: "other_abcdefgh", groupId: "goals_scope" },
      { id: "not-other-id", groupId: "site_existing_conditions" },
      { id: "other_87654321", groupId: "unknown-heading" },
    ];
    const normalized = normalizeKickoffChecklist(checklist);
    expect(normalized.customItems).toEqual([
      { id: "other_12345678", groupId: "goals_scope" },
    ]);
    expect(getKickoffChecklistGroups(null, normalized.customItems)
      .find(group => group.id === "goals_scope")?.items.at(-1))
      .toEqual({ id: "other_12345678", label: "Other" });
    expect(getPendingKickoffItems(normalized, null).some(({ item }) => item.id === "other_12345678")).toBe(true);
    expect(buildKickoffFollowupDescription(normalized, null)).toContain("Project Goals & Scope: Other");
  });

  it("accepts only visible item-field patches, preserves checklist controls, and requires waiver reasons", () => {
    const checklist = createDefaultKickoffChecklist();
    checklist.skipped = true;
    checklist.customItems = [{ id: "other_12345678", groupId: "goals_scope" }];
    checklist.items["other_12345678"] = { status: "pending", details: "Before update" };
    const applied = applyPublicKickoffItemUpdates(checklist, null, {
      "other_12345678": { status: "complete", details: "Client supplied detail" },
    });
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.checklist.skipped).toBe(true);
      expect(applied.checklist.customItems).toEqual(checklist.customItems);
      expect(applied.checklist.items["other_12345678"]).toEqual({
        status: "complete", reason: "", details: "Client supplied detail",
      });
    }
    expect(applyPublicKickoffItemUpdates(checklist, null, {
      "new_building.site_control": { status: "complete" },
    })).toEqual({ ok: false, reason: "item" });
    expect(applyPublicKickoffItemUpdates(checklist, null, {
      "universal.client_contacts": { status: "complete", projectType: "addition" } as any,
    })).toEqual({ ok: false, reason: "patch" });
    expect(applyPublicKickoffItemUpdates(checklist, null, {
      "universal.client_contacts": { status: "waived", reason: " " },
    })).toEqual({ ok: false, reason: "waiver" });
  });

  it("limits checklist share links to their exact project or same-organization client", () => {
    const project = { id: 7, clientName: "Acme", organizationId: 42 };
    expect(doesKickoffShareTokenCoverProject(
      { projectId: 7, clientName: null, organizationId: 42 }, project,
    )).toBe(true);
    expect(doesKickoffShareTokenCoverProject(
      { projectId: 8, clientName: null, organizationId: 42 }, project,
    )).toBe(false);
    expect(doesKickoffShareTokenCoverProject(
      { projectId: null, clientName: "Acme", organizationId: 42 }, project,
    )).toBe(true);
    expect(doesKickoffShareTokenCoverProject(
      { projectId: null, clientName: "Other Client", organizationId: 42 }, project,
    )).toBe(false);
    expect(doesKickoffShareTokenCoverProject(
      { projectId: null, clientName: "Acme", organizationId: 99 }, project,
    )).toBe(false);
  });
});
