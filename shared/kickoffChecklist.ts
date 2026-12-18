export const KICKOFF_PROJECT_TYPES = [
  "new_building",
  "addition",
  "retrofit_ti",
] as const;
export type KickoffProjectType = (typeof KICKOFF_PROJECT_TYPES)[number];

export const KICKOFF_PROJECT_TYPE_LABELS: Record<KickoffProjectType, string> = {
  new_building: "New Building",
  addition: "Addition",
  retrofit_ti: "Retrofit / Tenant Improvement (TI)",
};

export type KickoffItemStatus = "pending" | "complete" | "waived";
export type KickoffChecklistItemState = {
  status: KickoffItemStatus;
  reason?: string;
  details?: string;
};
export type KickoffChecklistCustomItem = {
  id: string;
  groupId: string;
};
export type KickoffChecklistRecord = {
  version: 1;
  skipped: boolean;
  items: Record<string, KickoffChecklistItemState>;
  customItems?: KickoffChecklistCustomItem[];
};
export type KickoffChecklistItem = {
  id: string;
  label: string;
};
export type KickoffChecklistGroup = {
  id: string;
  title: string;
  items: KickoffChecklistItem[];
};
export const KICKOFF_OTHER_ITEM_ID_PATTERN = /^other_[A-Za-z0-9_-]{8,64}$/;

export const UNIVERSAL_KICKOFF_GROUPS: KickoffChecklistGroup[] = [
  {
    id: "client_decisions",
    title: "Client & Decision-Making",
    items: [
      {
        id: "universal.client_contacts",
        label: "Client, owner, and key stakeholder contacts identified",
      },
      {
        id: "universal.decision_maker",
        label: "Primary decision-maker and approval process confirmed",
      },
      {
        id: "universal.communication",
        label: "Communication cadence and preferred channels agreed",
      },
    ],
  },
  {
    id: "goals_scope",
    title: "Project Goals & Scope",
    items: [
      {
        id: "universal.project_goals",
        label: "Project goals and measures of success documented",
      },
      {
        id: "universal.program",
        label: "Space needs, intended use, and occupancy assumptions confirmed",
      },
      {
        id: "universal.scope",
        label: "Included scope, exclusions, and known constraints discussed",
      },
    ],
  },
  {
    id: "site_existing_conditions",
    title: "Site & Existing Conditions",
    items: [
      {
        id: "universal.site_access",
        label: "Site location, access, and owner/landlord contact confirmed",
      },
      {
        id: "universal.reference_information",
        label: "Available plans, surveys, and prior reports identified",
      },
      {
        id: "universal.investigations",
        label:
          "Additional site or existing-condition investigations identified",
      },
    ],
  },
  {
    id: "budget_funding",
    title: "Project Budget & Funding",
    items: [
      {
        id: "universal.construction_budget",
        label: "Target construction budget and what it includes confirmed",
      },
      {
        id: "universal.funding",
        label:
          "Funding source, approvals, and budget decision-maker identified",
      },
      {
        id: "universal.cost_assumptions",
        label:
          "Cost assumptions, contingency, and escalation expectations discussed",
      },
    ],
  },
  {
    id: "schedule_constraints",
    title: "Schedule & Constraints",
    items: [
      {
        id: "universal.target_dates",
        label: "Target start, completion, or occupancy dates confirmed",
      },
      {
        id: "universal.key_milestones",
        label: "Critical approvals, funding, and decision dates identified",
      },
      {
        id: "universal.operations",
        label: "Phasing, operating-hours, or occupancy constraints discussed",
      },
    ],
  },
  {
    id: "delivery_coordination",
    title: "Delivery & Coordination",
    items: [
      {
        id: "universal.delivery_method",
        label: "Procurement and construction delivery assumptions discussed",
      },
      {
        id: "universal.consultants",
        label: "Required consultants and responsibility boundaries identified",
      },
      {
        id: "universal.approvals",
        label: "Known permitting, agency, and stakeholder approvals identified",
      },
    ],
  },
];

export const PROJECT_TYPE_KICKOFF_GROUPS: Record<
  KickoffProjectType,
  KickoffChecklistGroup
> = {
  new_building: {
    id: "new_building_readiness",
    title: "New Building Readiness",
    items: [
      {
        id: "new_building.site_control",
        label: "Site control, survey, and boundary information confirmed",
      },
      {
        id: "new_building.zoning",
        label: "Zoning, land-use, and permitting due diligence identified",
      },
      {
        id: "new_building.site_services",
        label:
          "Geotechnical, environmental, utility, and access needs identified",
      },
    ],
  },
  addition: {
    id: "addition_readiness",
    title: "Addition Readiness",
    items: [
      {
        id: "addition.existing_documents",
        label: "Existing building drawings and record information located",
      },
      {
        id: "addition.connections",
        label: "Structural, envelope, and building-system tie-ins identified",
      },
      {
        id: "addition.code_phasing",
        label:
          "Code impacts, occupied-area phasing, and access constraints identified",
      },
    ],
  },
  retrofit_ti: {
    id: "retrofit_ti_readiness",
    title: "Retrofit / TI Readiness",
    items: [
      {
        id: "retrofit_ti.existing_conditions",
        label:
          "Existing conditions and tenant scope verification needs identified",
      },
      {
        id: "retrofit_ti.landlord",
        label: "Lease, landlord approvals, and building standards reviewed",
      },
      {
        id: "retrofit_ti.systems_hazards",
        label:
          "MEP capacity, code review, and hazardous-material needs identified",
      },
      {
        id: "retrofit_ti.operations",
        label:
          "Occupied-building, shutdown, and after-hours constraints confirmed",
      },
    ],
  },
};

export function getAllKickoffChecklistGroups(): KickoffChecklistGroup[] {
  return [...UNIVERSAL_KICKOFF_GROUPS, ...Object.values(PROJECT_TYPE_KICKOFF_GROUPS)];
}

export function getKickoffChecklistGroups(
  projectType: KickoffProjectType | null | undefined,
  customItems: KickoffChecklistCustomItem[] = [],
): KickoffChecklistGroup[] {
  const groups = projectType && PROJECT_TYPE_KICKOFF_GROUPS[projectType]
    ? [...UNIVERSAL_KICKOFF_GROUPS, PROJECT_TYPE_KICKOFF_GROUPS[projectType]]
    : [...UNIVERSAL_KICKOFF_GROUPS];
  return groups.map(group => ({
    ...group,
    items: [
      ...group.items,
      ...customItems
        .filter(item => item.groupId === group.id)
        .map(item => ({ id: item.id, label: "Other" })),
    ],
  }));
}

export function createDefaultKickoffChecklist(): KickoffChecklistRecord {
  const items: Record<string, KickoffChecklistItemState> = {};
  for (const group of [
    ...UNIVERSAL_KICKOFF_GROUPS,
    ...Object.values(PROJECT_TYPE_KICKOFF_GROUPS),
  ]) {
    for (const item of group.items)
      items[item.id] = { status: "pending", reason: "" };
  }
  return { version: 1, skipped: false, items, customItems: [] };
}

export function normalizeKickoffChecklist(
  value: unknown
): KickoffChecklistRecord {
  const fallback = createDefaultKickoffChecklist();
  if (!value || typeof value !== "object") return fallback;
  const candidate = value as Partial<KickoffChecklistRecord>;
  if (
    candidate.version !== 1 ||
    !candidate.items ||
    typeof candidate.items !== "object"
  )
    return fallback;
  const normalized = createDefaultKickoffChecklist();
  const validGroups = new Set(getAllKickoffChecklistGroups().map(group => group.id));
  const usedGroups = new Set<string>();
  const usedIds = new Set(Object.keys(normalized.items));
  const customItems: KickoffChecklistCustomItem[] = [];
  if (Array.isArray(candidate.customItems)) {
    for (const item of candidate.customItems) {
      if (!item || typeof item !== "object") continue;
      const { id, groupId } = item as KickoffChecklistCustomItem;
      if (
        typeof id !== "string" ||
        !KICKOFF_OTHER_ITEM_ID_PATTERN.test(id) ||
        typeof groupId !== "string" ||
        !validGroups.has(groupId) ||
        usedGroups.has(groupId) ||
        usedIds.has(id) ||
        customItems.length >= validGroups.size
      ) continue;
      usedGroups.add(groupId);
      usedIds.add(id);
      customItems.push({ id, groupId });
      normalized.items[id] = { status: "pending", reason: "" };
    }
  }
  normalized.customItems = customItems;
  for (const [id, state] of Object.entries(candidate.items)) {
    if (!(id in normalized.items) || !state || typeof state !== "object")
      continue;
    if (!["pending", "complete", "waived"].includes(state.status)) continue;
    normalized.items[id] = {
      status: state.status,
      reason: typeof state.reason === "string" ? state.reason : "",
      ...(typeof state.details === "string" ? { details: state.details } : {}),
    };
  }
  normalized.skipped = candidate.skipped === true;
  return normalized;
}

export function getPendingKickoffItems(
  checklist: KickoffChecklistRecord,
  projectType: KickoffProjectType | null | undefined
): Array<{ groupTitle: string; item: KickoffChecklistItem }> {
  return getKickoffChecklistGroups(projectType, checklist.customItems).flatMap(group =>
    group.items
      .filter(item => {
        const state = checklist.items[item.id];
        return (
          state?.status !== "complete" &&
          (state?.status !== "waived" || !state.reason?.trim())
        );
      })
      .map(item => ({ groupTitle: group.title, item }))
  );
}

export const KICKOFF_FOLLOWUP_TASK_TITLE = "Kickoff readiness follow-up";
export const KICKOFF_FOLLOWUP_TASK_MARKER =
  "Generated by StudioTrac from the kickoff checklist.";

export function buildKickoffFollowupDescription(
  checklist: KickoffChecklistRecord,
  projectType: KickoffProjectType | null | undefined
): string | null {
  const pending = getPendingKickoffItems(checklist, projectType);
  if (pending.length === 0) return null;
  const intro = checklist.skipped
    ? "The kickoff checklist was skipped. Confirm the missing readiness information below; proceeding without it may mean essential information is missed."
    : "Follow up on the project information that is still unconfirmed in the kickoff checklist.";
  const lines = pending.map(
    ({ groupTitle, item }) => `- ${groupTitle}: ${item.label}`
  );
  return `${KICKOFF_FOLLOWUP_TASK_MARKER}\n${intro}\n\nItems to confirm:\n${lines.join("\n")}`;
}

export function hasWaivedItemsWithoutReason(
  checklist: KickoffChecklistRecord,
  projectType: KickoffProjectType | null | undefined
): boolean {
  return getKickoffChecklistGroups(projectType, checklist.customItems).some(group =>
    group.items.some(
      item =>
        checklist.items[item.id]?.status === "waived" &&
        !checklist.items[item.id]?.reason?.trim()
    )
  );
}

export function doesKickoffShareTokenCoverProject(
  token: { projectId: number | null; clientName: string | null; organizationId: number | null },
  project: { id: number; clientName: string | null; organizationId: number | null },
): boolean {
  if (token.organizationId == null || token.organizationId !== project.organizationId) return false;
  return token.projectId === project.id || (
    token.projectId == null &&
    token.clientName != null &&
    token.clientName === project.clientName
  );
}

export type PublicKickoffPatchResult =
  | { ok: true; checklist: KickoffChecklistRecord }
  | { ok: false; reason: "item" | "patch" | "text" | "waiver" };

export function applyPublicKickoffItemUpdates(
  value: unknown,
  projectType: KickoffProjectType | null,
  updates: Record<string, Partial<KickoffChecklistItemState>>,
): PublicKickoffPatchResult {
  const updateCount = Object.keys(updates).length;
  if (updateCount < 1 || updateCount > 29) return { ok: false, reason: "patch" };
  const checklist = normalizeKickoffChecklist(value);
  const visibleIds = new Set(
    getKickoffChecklistGroups(projectType, checklist.customItems).flatMap(group => group.items.map(item => item.id)),
  );
  for (const [itemId, update] of Object.entries(updates)) {
    if (!visibleIds.has(itemId)) return { ok: false, reason: "item" };
    if (!update || Object.keys(update).length === 0 || Object.keys(update).some(key => !["status", "reason", "details"].includes(key))) {
      return { ok: false, reason: "patch" };
    }
    if (
      (update.status !== undefined && !["pending", "complete", "waived"].includes(update.status)) ||
      (update.reason !== undefined && typeof update.reason !== "string") ||
      (update.details !== undefined && typeof update.details !== "string")
    ) return { ok: false, reason: "patch" };
    if (
      (update.reason?.length ?? 0) > 1000 ||
      (update.details?.length ?? 0) > 1000
    ) return { ok: false, reason: "text" };
    checklist.items[itemId] = { ...checklist.items[itemId], ...update };
  }
  if (hasWaivedItemsWithoutReason(checklist, projectType)) return { ok: false, reason: "waiver" };
  return { ok: true, checklist };
}
