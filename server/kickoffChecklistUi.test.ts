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
    }),
    projects: {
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
    const markup = renderToStaticMarkup(
      React.createElement(KickoffChecklist, {
        mode: "create",
        projectType: "new_building",
        checklistValue: createDefaultKickoffChecklist(),
        canEdit: true,
      })
    );

    expect(markup).toContain("Client &amp; Decision-Making");
    expect(markup).toContain("New Building Readiness");
    expect(markup).toContain("Skip checklist");
    expect(markup).not.toContain("Save checklist");
  });
});
