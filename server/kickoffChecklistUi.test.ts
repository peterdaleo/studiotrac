import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createDefaultKickoffChecklist } from "../shared/kickoffChecklist";

vi.stubGlobal("React", React);

vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      projects: { get: { invalidate: vi.fn() } },
      tasks: { list: { invalidate: vi.fn() } },
      portal: { getProject: { invalidate: vi.fn() } },
    }),
    projects: {
      saveKickoffChecklist: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
    portal: {
      saveKickoffChecklist: {
        useMutation: () => ({ mutate: vi.fn(), isPending: false }),
      },
    },
  },
}));

import { KickoffChecklist } from "../client/src/components/KickoffChecklist";

describe("kickoff checklist presentation", () => {
  it("starts collapsed to a single summary line on existing projects", () => {
    const markup = renderToStaticMarkup(
      React.createElement(KickoffChecklist, {
        projectId: 7,
        projectType: "addition",
        checklistValue: createDefaultKickoffChecklist(),
        canEdit: true,
      })
    );

    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("Kickoff readiness");
    expect(markup).toContain("Addition · 0/21 complete · 21 to confirm");
    expect(markup).not.toContain("Client &amp; Decision-Making");
    expect(markup).not.toContain("Save checklist");
  });

  it("shows the full checklist editor expanded during new-project creation", () => {
    const checklist = createDefaultKickoffChecklist();
    checklist.items["universal.client_contacts"] = {
      status: "pending",
      details: "Project sponsor is the facilities director.",
    };
    const markup = renderToStaticMarkup(
      React.createElement(KickoffChecklist, {
        mode: "create",
        projectType: "new_building",
        checklistValue: checklist,
        canEdit: true,
      })
    );

    expect(markup).toContain("Client &amp; Decision-Making");
    expect(markup).toContain("New Building Readiness");
    expect(markup).toContain("Skip checklist");
    expect(markup).toContain("Relevant information (optional)");
    expect(markup).toContain("Project sponsor is the facilities director.");
    expect(markup.match(/Add Other/g)).toHaveLength(7);
    expect(markup).not.toContain("Save checklist");
  });

  it("shows saved item details when a viewer cannot edit the checklist", () => {
    const checklist = createDefaultKickoffChecklist();
    checklist.items["universal.client_contacts"] = {
      status: "complete",
      details: "Project sponsor is the facilities director.",
    };
    const markup = renderToStaticMarkup(
      React.createElement(KickoffChecklist, {
        mode: "create",
        projectType: "addition",
        checklistValue: checklist,
        canEdit: false,
      })
    );

    expect(markup).toContain("Project sponsor is the facilities director.");
    expect(markup).not.toContain("<textarea");
  });

  it("renders an expanded editable shared checklist in the client portal without PM-only controls", () => {
    const checklist = createDefaultKickoffChecklist();
    checklist.customItems = [{ id: "other_12345678", groupId: "goals_scope" }];
    checklist.items["other_12345678"] = {
      status: "complete",
      details: "Client provided the additional scope note.",
    };
    const markup = renderToStaticMarkup(
      React.createElement(KickoffChecklist, {
        mode: "portal",
        portalToken: "token",
        projectId: 7,
        projectType: "addition",
        checklistValue: checklist,
        canEdit: true,
      })
    );

    expect(markup).toContain("Kickoff readiness");
    expect(markup).toContain("Save updates");
    expect(markup).toContain("Update the shared checklist with your project team");
    expect(markup).toContain("Other project details remain read-only");
    expect(markup).toContain("Client provided the additional scope note.");
    expect(markup).toContain("Relevant information (optional)");
    expect(markup).not.toContain("Skip checklist");
    expect(markup).not.toContain("Add Other");
    expect(markup).not.toContain('id="kickoff-project-type-7"');
  });
});
