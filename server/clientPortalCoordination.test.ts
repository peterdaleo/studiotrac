import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getClientCoordinationPath } from "../shared/clientPortalCoordination";
import { REQUIRED_DATABASE_SCHEMA } from "./databaseSchema";

const dbSource = readFileSync(new URL("./db.ts", import.meta.url), "utf8");
const routerSource = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
const projectViewSource = readFileSync(new URL("../client/src/pages/ProjectDetail.tsx", import.meta.url), "utf8");
const portalSource = readFileSync(new URL("../client/src/pages/ClientPortal.tsx", import.meta.url), "utf8");
const migrationSource = readFileSync(new URL("../drizzle/0022_client_portal_coordination_sheet.sql", import.meta.url), "utf8");

describe("client portal coordination visibility", () => {
  it("returns no route when disabled, unconfigured, inactive, or missing the client token", () => {
    const sheet = { isActive: true, clientToken: "client-capability" };
    expect(getClientCoordinationPath(false, sheet)).toBeNull();
    expect(getClientCoordinationPath(true, null)).toBeNull();
    expect(getClientCoordinationPath(true, { isActive: false, clientToken: "client-capability" })).toBeNull();
    expect(getClientCoordinationPath(true, { isActive: true, clientToken: null })).toBeNull();
  });

  it("uses only the dedicated client token route when explicitly enabled", () => {
    expect(getClientCoordinationPath(true, { isActive: true, clientToken: "client token" }))
      .toBe("/coordination/client/client%20token");
  });

  it("gates the client coordination path in both portal response shapes", () => {
    expect(dbSource.match(/clientCoordinationPath: getClientCoordinationPath\(project(?:\[0\])?\.clientPortalCoordinationVisible, coordinationSheet\)/g))
      .toHaveLength(2);
    expect(dbSource).toContain("? await getCoordinationSheetByProject(project.id)");
    expect(dbSource).toContain("? await getCoordinationSheetByProject(projectId)");
  });

  it("keeps the client token response free of team/collaborator tokens and shared-folder links", () => {
    expect(routerSource).toContain("sharedFolderUrl: _sharedFolderUrl");
    expect(routerSource).toContain("clientToken: _clientToken");
    expect(routerSource).toContain("collaboratorToken: _collaboratorToken");
  });

  it("keeps all project notes available to the team and filters public updates by the existing client flag", () => {
    expect(dbSource).toContain("return db.select().from(projectNotes).where(eq(projectNotes.projectId, projectId))");
    expect(dbSource.match(/eq\(projectNotes\.isClientVisible, true\)/g)).toHaveLength(2);
    expect(projectViewSource).toContain("Client visible");
    expect(projectViewSource).toContain("Internal only");
  });

  it("defaults portal display off and exposes an Admin/PM-only project toggle", () => {
    expect(migrationSource).toMatch(/ADD COLUMN clientPortalCoordinationVisible boolean NOT NULL DEFAULT false/i);
    expect(REQUIRED_DATABASE_SCHEMA.projects).toContain("clientPortalCoordinationVisible");
    expect(projectViewSource).toContain("(isAdmin || effectiveRole === \"pm\") && (");
    expect(projectViewSource).toContain("clientPortalCoordinationVisible: checked === true");
    expect(routerSource).toContain("clientPortalCoordinationVisible: z.boolean().optional()");
    expect(routerSource).toContain("Create an active coordination sheet with a client view before showing it in the portal.");
  });

  it("renders only the gated client path, with a responsive embed and separate full-sheet link", () => {
    expect(portalSource).toContain("{project.clientCoordinationPath && (");
    expect(portalSource).toContain("src={project.clientCoordinationPath}");
    expect(portalSource).toContain('title={`${project.name} client coordination sheet`}');
    expect(portalSource).toContain("Open full sheet");
    expect(portalSource).toContain('style={{ height: "min(65vh, 560px)", minHeight: 320 }}');
  });
});
